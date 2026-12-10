import { isSupabaseConfigured } from "@/lib/env";
import { logger } from "@/lib/logger";

/**
 * Catálogo que ve el cliente en la portada.
 * Fuente única: la tabla `productos` (lo mismo que edita el admin en "Catálogo").
 * Solo campos públicos; nunca ics_token, stock ni socio responsable.
 */
export interface ItemCatalogo {
  id: string;
  nombre: string;
  descripcion: string | null;
  precio_clp: number;
  imagen_url: string | null;
}

export interface CatalogoPublico {
  alojamientos: ItemCatalogo[];
  experiencias: ItemCatalogo[];
  productos: ItemCatalogo[];
  /** "db" = datos reales del catálogo; "respaldo" = contenido fijo (sin base o con error). */
  origen: "db" | "respaldo";
}

/** Contenido de respaldo: solo se usa si no hay base configurada o la consulta falla. */
export const CATALOGO_RESPALDO: CatalogoPublico = {
  origen: "respaldo",
  alojamientos: [
    {
      id: "alojamiento-1",
      nombre: "Cabaña del Bosque",
      descripcion: "Rodeada de bosque nativo para 2 personas. Incluye desayuno artesanal.",
      precio_clp: 85000,
      imagen_url: null,
    },
    {
      id: "alojamiento-2",
      nombre: "Domo Patagónico",
      descripcion: "Vista al lago y cielo estrellado. Perfecta para desconectarse.",
      precio_clp: 120000,
      imagen_url: "https://images.unsplash.com/photo-1510798831971-661eb04b3739?w=600&q=80",
    },
    {
      id: "alojamiento-3",
      nombre: "Cabaña Familiar",
      descripcion: "Espaciosa cabaña para hasta 5 personas con fogón exterior.",
      precio_clp: 150000,
      imagen_url: "https://images.unsplash.com/photo-1518780664697-55e3ad937233?w=600&q=80",
    },
  ],
  experiencias: [
    { id: "experiencia-1", nombre: "Cabalgata al Volcán", descripcion: "4 horas a caballo con guía local incluido.", precio_clp: 35000, imagen_url: null },
    { id: "experiencia-2", nombre: "Día de Campo", descripcion: "Ordeña, queso artesanal y almuerzo campestre.", precio_clp: 28000, imagen_url: null },
  ],
  productos: [
    {
      id: "producto-1",
      nombre: "Miel artesanal 500g",
      descripcion: "Miel de abeja melífera de bosque nativo. Sin aditivos, cosechada a mano.",
      precio_clp: 9500,
      imagen_url: "https://images.unsplash.com/photo-1558618666-fcd25c85cd64?w=700&q=80",
    },
  ],
};

export async function getCatalogoPublico(): Promise<CatalogoPublico> {
  if (!isSupabaseConfigured()) return CATALOGO_RESPALDO;

  try {
    const { supabaseAdmin } = await import("@/lib/supabase");
    const { data, error } = await supabaseAdmin
      .from("productos")
      .select("id, nombre, descripcion, tipo, precio_clp, imagen_url")
      .eq("activo", true)
      .order("nombre");

    if (error) throw error;

    const items = (data ?? []) as (ItemCatalogo & { tipo: string })[];
    const limpio = ({ id, nombre, descripcion, precio_clp, imagen_url }: ItemCatalogo): ItemCatalogo => ({
      id,
      nombre,
      descripcion,
      precio_clp,
      imagen_url: imagen_url && /^https?:\/\//i.test(imagen_url) ? imagen_url : null,
    });

    return {
      origen: "db",
      alojamientos: items.filter((p) => p.tipo === "alojamiento").map(limpio),
      experiencias: items.filter((p) => p.tipo === "experiencia").map(limpio),
      productos: items.filter((p) => p.tipo === "producto").map(limpio),
    };
  } catch (err) {
    logger.error("[Portada] No se pudo leer el catálogo; se usa contenido de respaldo", err);
    return CATALOGO_RESPALDO;
  }
}
