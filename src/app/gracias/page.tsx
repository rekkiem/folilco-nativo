import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "¡Reserva Confirmada!" };

interface Props {
  searchParams: Promise<{ ref?: string; estado?: string; numero?: string; desde?: string; hasta?: string }>;
}

export default async function GraciasPage({ searchParams }: Props) {
  const params = await searchParams;
  const isPendiente = params.estado === "pendiente";
  const numero = params.numero || params.ref;
  const desde = params.desde;
  const hasta = params.hasta;
  const waContacto = process.env.NEXT_PUBLIC_WHATSAPP_CONTACTO || "56989024643";

  return (
    <div className="min-h-screen bg-forest-900 flex items-center justify-center px-4">
      <div className="max-w-lg w-full text-center">
        <div className="text-8xl mb-6">{isPendiente ? "⏳" : "🎉"}</div>

        <h1 className="font-display text-4xl text-cream-50 mb-4">
          {isPendiente ? "Pago en proceso" : "¡Reserva registrada!"}
        </h1>

        <p className="text-cream-300 text-lg mb-4">
          {isPendiente
            ? "Tu pago está siendo procesado. Te avisaremos en cuanto se confirme."
            : "Recibirás la confirmación por correo. Si no te llega, escríbenos por WhatsApp."}
        </p>

        {(numero || desde) && (
          <div className="bg-forest-800/80 border border-forest-600 rounded-xl p-4 mb-6 text-left text-cream-100 text-sm space-y-1">
            {numero && (
              <div>
                <span className="text-cream-400">Nº reserva: </span>
                <strong>{numero}</strong>
              </div>
            )}
            {desde && (
              <div>
                <span className="text-cream-400">Fechas: </span>
                {desde}
                {hasta ? ` → ${hasta}` : ""}
              </div>
            )}
          </div>
        )}

        <div className="bg-forest-800/60 border border-forest-700/50 rounded-2xl p-6 mb-8 text-left space-y-3">
          {[
            {
              icon: "📧",
              titulo: "Correo de confirmación",
              desc: "Revisa tu bandeja y spam si no lo ves en unos minutos.",
            },
            {
              icon: "💬",
              titulo: "WhatsApp de la cooperativa",
              desc: "Escríbenos si necesitas indicaciones de llegada.",
            },
            {
              icon: "🕐",
              titulo: "Check-in desde las 15:00 hrs",
              desc: "Te contactaremos antes de tu llegada.",
            },
          ].map((item) => (
            <div key={item.titulo} className="flex items-start gap-3 text-cream-200 text-sm">
              <span className="text-2xl">{item.icon}</span>
              <div>
                <div className="font-medium text-cream-100">{item.titulo}</div>
                <div className="text-cream-400">{item.desc}</div>
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row gap-4 justify-center">
          <Link
            href="/"
            className="btn-secondary border-cream-400 text-cream-200 hover:bg-cream-200 hover:text-forest-900"
          >
            Volver al inicio
          </Link>
          <a
            href={`https://wa.me/${waContacto.replace(/\D/g, "")}`}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-honey"
          >
            💬 Contactar a la cooperativa
          </a>
        </div>
      </div>
    </div>
  );
}
