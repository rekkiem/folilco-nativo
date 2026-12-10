"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Foto de un producto del catálogo.
 * - Usa <img> simple: la foto puede venir de Supabase Storage o de cualquier URL que pegue el admin,
 *   y next/image falla con dominios no configurados.
 * - Si la foto no existe o no carga (404), muestra un recuadro con un emoji en vez de la imagen rota.
 * El contenedor padre debe ser `relative` y tener alto definido.
 */
export default function FotoCatalogo({
  src,
  alt,
  className = "",
  fallback = "🌿",
}: {
  src: string | null | undefined;
  alt: string;
  className?: string;
  fallback?: ReactNode;
}) {
  const [fallo, setFallo] = useState(false);
  const ref = useRef<HTMLImageElement>(null);

  // Si la foto falló ANTES de que React tomara el control (render en servidor),
  // el evento onError ya pasó: se revisa al montar.
  useEffect(() => {
    const el = ref.current;
    if (el && el.complete && el.naturalWidth === 0) setFallo(true);
  }, [src]);

  if (!src || fallo) {
    return (
      <div
        role="img"
        aria-label={alt}
        className="absolute inset-0 flex items-center justify-center bg-forest-100 text-6xl"
      >
        {fallback}
      </div>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={ref}
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFallo(true)}
      className={`absolute inset-0 h-full w-full ${className}`}
    />
  );
}
