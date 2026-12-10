import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { obtenerPago, verificarFirmaWebhook } from "@/lib/mercadopago";
import { enviarTelegram } from "@/lib/telegram";
import { webhookLimiter, getClientIP } from "@/lib/rate-limit";
import type { MercadoPagoWebhookBody } from "@/types";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

/**
 * U-1: idempotencia por (payment_id + status).
 * Eventos en error/recibido se reprocesan.
 * Errores transitorios → HTTP 5xx (MP reintenta).
 * Firma inválida / sin ref → 200.
 */
export async function POST(req: NextRequest) {
  const ip = getClientIP(req);
  const rl = webhookLimiter(ip);
  if (!rl.allowed) {
    logger.warn(`[Webhook MP] Rate limit desde ${ip}`);
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const xSignature = req.headers.get("x-signature") ?? "";
  const xRequestId = req.headers.get("x-request-id") ?? "";
  const rawText = await req.text();

  let body: MercadoPagoWebhookBody;
  try {
    body = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
  }

  const sigParts = xSignature.split(",");
  const tsPart = sigParts.find((p) => p.startsWith("ts="));
  const ts = tsPart ? tsPart.split("=")[1] : "";
  const dataId = String(body?.data?.id ?? "");

  if (!verificarFirmaWebhook(xSignature, xRequestId, dataId, ts)) {
    logger.warn("[Webhook MP] Firma inválida");
    return NextResponse.json({ received: true });
  }

  if (body.type !== "payment" || !dataId) {
    return NextResponse.json({ received: true });
  }

  const paymentId = dataId;

  let pago: Awaited<ReturnType<typeof obtenerPago>>;
  try {
    pago = await obtenerPago(paymentId);
  } catch (err) {
    logger.error("[Webhook MP] Error consultando pago MP", err);
    return NextResponse.json({ error: "mp_fetch_failed" }, { status: 502 });
  }

  const externalRef = pago.external_reference as string | undefined;
  const status = String(pago.status ?? "");
  const amount =
    typeof pago.transaction_amount === "number"
      ? Math.round(pago.transaction_amount)
      : null;
  const currency = String(pago.currency_id ?? "CLP");

  if (!externalRef) {
    logger.warn(`[Webhook MP] Pago ${paymentId} sin external_reference`);
    return NextResponse.json({ received: true });
  }

  logger.info(`[Webhook MP] Pago ${paymentId} status=${status} ref=${externalRef}`);

  const { data: existing } = await supabaseAdmin
    .from("webhook_eventos")
    .select("id, estado")
    .eq("proveedor", "mercadopago")
    .eq("evento_id", paymentId)
    .eq("payment_status", status)
    .maybeSingle();

  if (existing?.estado === "procesado") {
    logger.info(`[Webhook MP] ${paymentId}:${status} ya procesado`);
    return NextResponse.json({ received: true, duplicate: true });
  }

  if (!existing) {
    const { error: insertEvtErr } = await supabaseAdmin.from("webhook_eventos").insert({
      proveedor: "mercadopago",
      evento_id: paymentId,
      payment_status: status,
      tipo: body.type,
      payload: body as unknown as Record<string, unknown>,
      estado: "recibido",
    });
    if (insertEvtErr && insertEvtErr.code !== "23505") {
      logger.error("[Webhook MP] Error insert webhook_eventos", insertEvtErr);
      return NextResponse.json({ error: "event_log_failed" }, { status: 500 });
    }
  }

  try {
    const { data: rpcRows, error: rpcErr } = await supabaseAdmin.rpc("confirmar_pago", {
      p_external_reference: externalRef,
      p_payment_id: paymentId,
      p_payment_status: status,
      p_amount_cents: amount,
      p_currency: currency,
    });

    if (rpcErr) {
      logger.error("[Webhook MP] RPC confirmar_pago", rpcErr);
      await supabaseAdmin
        .from("webhook_eventos")
        .update({
          estado: "error",
          error: rpcErr.message,
          procesado_at: new Date().toISOString(),
        })
        .eq("proveedor", "mercadopago")
        .eq("evento_id", paymentId)
        .eq("payment_status", status);
      return NextResponse.json({ error: "rpc_failed" }, { status: 500 });
    }

    const row = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
    const resultado = String(row?.resultado ?? "unknown");
    const numero = row?.numero as string | undefined;
    const estadoNuevo = row?.estado_nuevo as string | undefined;

    logger.info(`[Webhook MP] confirmar_pago → ${resultado}`, { numero, estadoNuevo });

    if (resultado === "confirmada" && row?.reserva_id) {
      const { data: resFull } = await supabaseAdmin
        .from("reservas")
        .select(
          "numero, cliente_nombre, cliente_telefono, cliente_email, fecha_inicio, fecha_fin, precio_total_clp, producto_id"
        )
        .eq("id", row.reserva_id)
        .maybeSingle();

      let productoNombre = "";
      if (resFull?.producto_id) {
        const { data: prod } = await supabaseAdmin
          .from("productos")
          .select("nombre")
          .eq("id", resFull.producto_id)
          .maybeSingle();
        productoNombre = prod?.nombre ?? "";
      }

      const tel = (resFull?.cliente_telefono || "").replace(/\D/g, "");
      const wa = tel ? `https://wa.me/${tel.startsWith("56") ? tel : "56" + tel}` : "";
      const msg = [
        `✅ Reserva confirmada ${resFull?.numero ?? numero}`,
        `Cliente: ${resFull?.cliente_nombre ?? "—"}`,
        `Tel: ${resFull?.cliente_telefono ?? "—"} ${wa ? `\n${wa}` : ""}`,
        `Email: ${resFull?.cliente_email ?? "—"}`,
        `Producto: ${productoNombre}`,
        `Fechas: ${resFull?.fecha_inicio ?? "?"} → ${resFull?.fecha_fin ?? "?"}`,
        `Monto: $${resFull?.precio_total_clp ?? amount ?? "?"} CLP`,
      ].join("\n");

      await enviarTelegram(msg);

      if (resFull?.cliente_email) {
        await supabaseAdmin.from("outbox").insert({
          tipo: "reserva_confirmada",
          payload: {
            email: resFull.cliente_email,
            numero: resFull.numero,
            nombre: resFull.cliente_nombre,
            fecha_inicio: resFull.fecha_inicio,
            fecha_fin: resFull.fecha_fin,
            producto: productoNombre,
            monto: resFull.precio_total_clp,
          },
          estado: "pendiente",
          intentos: 0,
          max_intentos: 5,
          proximo_intento: new Date().toISOString(),
        });
      }
    } else if (
      [
        "reembolsada",
        "contracargo",
        "reembolso_parcial",
        "ya_confirmada_otro_pago",
        "pago_huerfano",
        "monto_invalido",
        "moneda_invalida",
        "reserva_no_encontrada",
      ].includes(resultado)
    ) {
      const critico = ["monto_invalido", "moneda_invalida", "reserva_no_encontrada", "pago_huerfano"].includes(resultado);
      await enviarTelegram(
        `${critico ? "🚨 REVISAR A MANO" : "🔔"} MP ${resultado}: pago ${paymentId} ` +
          `($${amount ?? "?"} ${currency}) ref ${externalRef} reserva ${numero ?? "—"}`
      );
    }

    await supabaseAdmin
      .from("webhook_eventos")
      .update({ estado: "procesado", procesado_at: new Date().toISOString(), error: null })
      .eq("proveedor", "mercadopago")
      .eq("evento_id", paymentId)
      .eq("payment_status", status);

    return NextResponse.json({ received: true, resultado });
  } catch (err) {
    logger.error("[Webhook MP] Error:", err);
    await supabaseAdmin
      .from("webhook_eventos")
      .update({
        estado: "error",
        error: err instanceof Error ? err.message : "unknown",
        procesado_at: new Date().toISOString(),
      })
      .eq("proveedor", "mercadopago")
      .eq("evento_id", paymentId)
      .eq("payment_status", status);
    return NextResponse.json({ error: "processing_failed" }, { status: 500 });
  }
}
