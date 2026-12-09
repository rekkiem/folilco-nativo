import { logger } from "./logger";

function resendConfigured(): boolean {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM;
  if (!key || !from) return false;
  if (key.includes("tu-")) return false;
  return true;
}

export async function enviarCorreoConfirmacion(opts: {
  to: string;
  numero: string;
  nombre?: string;
  producto?: string;
  fecha_inicio?: string;
  fecha_fin?: string;
  monto?: number;
}): Promise<{ ok: boolean; error?: string }> {
  if (!resendConfigured()) {
    return { ok: false, error: "resend_not_configured" };
  }

  const from = process.env.RESEND_FROM!;
  const key = process.env.RESEND_API_KEY!;
  const contacto =
    process.env.NEXT_PUBLIC_WHATSAPP_CONTACTO ||
    process.env.WHATSAPP_CONTACTO ||
    "";

  const subject = `Confirmación de reserva ${opts.numero} – Folilco Nativo`;
  const html = `
    <p>Hola ${opts.nombre || ""},</p>
    <p>Tu reserva <strong>${opts.numero}</strong> está confirmada.</p>
    <ul>
      <li>Producto: ${opts.producto || "—"}</li>
      <li>Fechas: ${opts.fecha_inicio || "?"} → ${opts.fecha_fin || "?"}</li>
      <li>Monto: $${opts.monto ?? "—"} CLP</li>
    </ul>
    <p>Te contactaremos con indicaciones de llegada.
    ${contacto ? `WhatsApp de contacto: ${contacto}` : ""}</p>
    <p>Folilco Nativo – Región de los Ríos</p>
  `;

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [opts.to],
        subject,
        html,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const body = await res.text();
      logger.error("[Resend] error", { status: res.status, body: body.slice(0, 200) });
      return { ok: false, error: body.slice(0, 120) };
    }
    return { ok: true };
  } catch (err) {
    logger.error("[Resend] fallo", err);
    return { ok: false, error: err instanceof Error ? err.message : "network" };
  }
}

export function emailConfigurado(): boolean {
  return resendConfigured();
}
