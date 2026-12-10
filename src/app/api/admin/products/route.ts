import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase";
import { requireAdmin } from "@/lib/auth";
import { isSupabaseConfigured, allowDemoMode } from "@/lib/env";
import { logger } from "@/lib/logger";
import { randomBytes } from "crypto";
import { revalidatePath } from "next/cache";

const PUBLIC_SAFE_SELECT =
  "id, nombre, descripcion, tipo, precio_clp, capacidad, imagen_url, activo, duracion_noches, duracion_horas, stock_actual, stock_minimo, socio_responsable, created_at, updated_at";

const productSchema = z.object({
  nombre: z.string().min(2).max(120),
  descripcion: z.string().max(2000).optional().nullable(),
  tipo: z.enum(["alojamiento", "experiencia", "producto"]),
  precio_clp: z.number().int().min(0).max(50_000_000),
  capacidad: z.number().int().min(1).max(100).optional().default(1),
  imagen_url: z.string().url().max(2000).optional().nullable().or(z.literal("")),
  activo: z.boolean().optional().default(true),
  duracion_noches: z.number().int().min(1).max(90).optional().nullable(),
  duracion_horas: z.number().min(0.5).max(72).optional().nullable(),
  stock_actual: z.number().int().min(0).optional().nullable(),
  stock_minimo: z.number().int().min(0).optional().nullable(),
  socio_responsable: z.string().max(120).optional().nullable(),
});

const patchSchema = productSchema.partial().extend({
  id: z.string().uuid(),
});

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (auth instanceof NextResponse) return auth;

  const { searchParams } = new URL(req.url);
  const tipo = searchParams.get("tipo");
  const includeInactivos = searchParams.get("todos") !== "0";

  if (!isSupabaseConfigured()) {
    if (allowDemoMode()) {
      return NextResponse.json([], { headers: { "X-Data-Source": "demo" } });
    }
    return NextResponse.json({ error: "Servicio no disponible" }, { status: 503 });
  }

  let query = supabaseAdmin
    .from("productos")
    .select(PUBLIC_SAFE_SELECT)
    .order("tipo")
    .order("nombre");

  if (!includeInactivos) query = query.eq("activo", true);
  if (tipo && ["alojamiento", "experiencia", "producto"].includes(tipo)) {
    query = query.eq("tipo", tipo);
  }

  const { data, error } = await query;
  if (error) {
    logger.error("[admin/products GET]", error);
    return NextResponse.json({ error: "Error cargando catálogo" }, { status: 500 });
  }
  return NextResponse.json(data ?? []);
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (auth instanceof NextResponse) return auth;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "Supabase no configurado" }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
  }

  const parsed = productSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Datos inválidos", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const d = parsed.data;
  const imagen =
    d.imagen_url && String(d.imagen_url).trim() !== "" ? String(d.imagen_url).trim() : null;

  const row: Record<string, unknown> = {
    nombre: d.nombre.trim(),
    descripcion: d.descripcion?.trim() || null,
    tipo: d.tipo,
    precio_clp: d.precio_clp,
    capacidad: d.capacidad ?? 1,
    imagen_url: imagen,
    activo: d.activo ?? true,
    socio_responsable: d.socio_responsable?.trim() || null,
    ics_token: randomBytes(24).toString("hex"),
    updated_at: new Date().toISOString(),
  };

  if (d.tipo === "alojamiento") {
    row.duracion_noches = d.duracion_noches ?? 1;
    row.duracion_horas = null;
    row.stock_actual = null;
    row.stock_minimo = null;
  } else if (d.tipo === "experiencia") {
    row.duracion_horas = d.duracion_horas ?? 2;
    row.duracion_noches = null;
    row.stock_actual = null;
    row.stock_minimo = null;
  } else {
    row.stock_actual = d.stock_actual ?? 0;
    row.stock_minimo = d.stock_minimo ?? 5;
    row.duracion_noches = null;
    row.duracion_horas = null;
    row.capacidad = 1;
  }

  const { data, error } = await supabaseAdmin
    .from("productos")
    .insert(row)
    .select(PUBLIC_SAFE_SELECT)
    .single();

  if (error) {
    logger.error("[admin/products POST]", error);
    return NextResponse.json({ error: error.message || "Error al crear" }, { status: 500 });
  }

  logger.info("[admin/products] creado", { id: data?.id, tipo: d.tipo, nombre: d.nombre });
  // La portada y el calendario leen este catálogo: refrescar al instante.
  revalidatePath("/");
  return NextResponse.json(data, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (auth instanceof NextResponse) return auth;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "Supabase no configurado" }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Datos inválidos", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { id, ...rest } = parsed.data;
  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };

  for (const [k, v] of Object.entries(rest)) {
    if (v === undefined) continue;
    if (k === "imagen_url" && (v === "" || v === null)) updates.imagen_url = null;
    else if (typeof v === "string") updates[k] = v.trim();
    else updates[k] = v;
  }

  const { data, error } = await supabaseAdmin
    .from("productos")
    .update(updates)
    .eq("id", id)
    .select(PUBLIC_SAFE_SELECT)
    .single();

  if (error) {
    logger.error("[admin/products PATCH]", error);
    return NextResponse.json({ error: error.message || "Error al actualizar" }, { status: 500 });
  }

  revalidatePath("/");
  return NextResponse.json(data);
}

export async function DELETE(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (auth instanceof NextResponse) return auth;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "Supabase no configurado" }, { status: 503 });
  }

  const id = new URL(req.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "id requerido" }, { status: 400 });

  const { data, error } = await supabaseAdmin
    .from("productos")
    .update({ activo: false, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select(PUBLIC_SAFE_SELECT)
    .single();

  if (error) return NextResponse.json({ error: "Error al desactivar" }, { status: 500 });
  revalidatePath("/");
  return NextResponse.json(data);
}
