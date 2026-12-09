import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { supabaseAdmin } from "@/lib/supabase";
import { enviarTelegram } from "@/lib/telegram";
import { enviarCorreoConfirmacion } from "@/lib/email";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Cron diario: expira holds, outbox (correo), alerta huérfanos,
 * U-6 plan B: lista de pendiente/expirada 48h con preference para revisión manual.
 */
export async function GET(req: NextRequest) {
  const auth = req.headers.get("authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();
  const secret = process.env.CRON_SECRET || "";

  if (!secret || secret.length < 16) {
    return NextResponse.json({ error: "CRON_SECRET no configurado" }, { status: 500 });
  }

  try {
    const a = Buffer.from(token.padEnd(64));
    const b = Buffer.from(secret.padEnd(64));
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const summary: Record<string, number | string> = {};

  const { data: expiradas, error: expErr } = await supabaseAdmin
    .from("reservas")
    .update({ estado: "expirada" })
    .eq("estado", "pendiente")
    .lt("expira_at", new Date().toISOString())
    .select("id");

  if (expErr) logger.error("[cron/daily] expira holds", expErr);
  summary.holds_expirados = expiradas?.length ?? 0;

  const { data: huerfanos } = await supabaseAdmin
    .from("reservas")
    .select("numero, mp_payment_id, precio_total_clp")
    .or("pago_huerfano.eq.true,pago_inconsistente.eq.true")
    .gte("updated_at", new Date(Date.now() - 48 * 3600 * 1000).toISOString())
    .limit(20);

  if (huerfanos && huerfanos.length > 0) {
    await enviarTelegram(
      `📋 Cron: ${huerfanos.length} pago(s) huérfano/inconsistente\n` +
        huerfanos.map((h) => `• ${h.numero} MP:${h.mp_payment_id}`).join("\n")
    );
  }
  summary.huerfanos = huerfanos?.length ?? 0;

  const since = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  const { data: sospechosas } = await supabaseAdmin
    .from("reservas")
    .select("numero, estado, mp_preference_id, mp_external_reference, precio_total_clp, created_at")
    .in("estado", ["pendiente", "expirada"])
    .not("mp_preference_id", "is", null)
    .gte("created_at", since)
    .limit(30);

  if (sospechosas && sospechosas.length > 0) {
    await enviarTelegram(
      `🔎 U-6 revisión manual MP (${sospechosas.length} reservas 48h):\n` +
        sospechosas
          .map(
            (r) =>
              `• ${r.numero} [${r.estado}] pref:${r.mp_preference_id} $${r.precio_total_clp}`
          )
          .join("\n")
    );
  }
  summary.revision_manual_mp = sospechosas?.length ?? 0;

  const { data: outbox } = await supabaseAdmin
    .from("outbox")
    .select("id, tipo, payload, intentos, max_intentos")
    .eq("estado", "pendiente")
    .lte("proximo_intento", new Date().toISOString())
    .limit(50);

  let outboxOk = 0;
  let outboxFail = 0;
  for (const item of outbox ?? []) {
    const intentos = (item.intentos as number) + 1;
    const payload = (item.payload || {}) as Record<string, unknown>;

    if (item.tipo === "reserva_confirmada" && payload.email) {
      const send = await enviarCorreoConfirmacion({
        to: String(payload.email),
        numero: String(payload.numero || ""),
        nombre: payload.nombre ? String(payload.nombre) : undefined,
        producto: payload.producto ? String(payload.producto) : undefined,
        fecha_inicio: payload.fecha_inicio ? String(payload.fecha_inicio) : undefined,
        fecha_fin: payload.fecha_fin ? String(payload.fecha_fin) : undefined,
        monto: typeof payload.monto === "number" ? payload.monto : undefined,
      });
      if (send.ok) {
        await supabaseAdmin
          .from("outbox")
          .update({
            estado: "completado",
            intentos,
            updated_at: new Date().toISOString(),
          })
          .eq("id", item.id);
        outboxOk++;
        continue;
      }
    }

    if (intentos >= (item.max_intentos as number)) {
      await supabaseAdmin
        .from("outbox")
        .update({
          estado: "fallido",
          intentos,
          updated_at: new Date().toISOString(),
        })
        .eq("id", item.id);
      outboxFail++;
    } else {
      await supabaseAdmin
        .from("outbox")
        .update({
          intentos,
          proximo_intento: new Date(Date.now() + intentos * 3600 * 1000).toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", item.id);
      outboxFail++;
    }
  }
  summary.outbox_ok = outboxOk;
  summary.outbox_fail = outboxFail;

  const { count } = await supabaseAdmin
    .from("productos")
    .select("id", { count: "exact", head: true });
  summary.productos = count ?? 0;
  summary.ran_at = new Date().toISOString();

  logger.info("[cron/daily] ok", summary);
  return NextResponse.json({ ok: true, summary });
}
