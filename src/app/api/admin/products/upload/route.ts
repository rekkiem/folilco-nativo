import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { requireAdmin } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase";
import { isSupabaseConfigured } from "@/lib/env";
import { logger } from "@/lib/logger";

const BUCKET = "product-images";
const MAX_BYTES = 2.5 * 1024 * 1024; // 2.5 MB
const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp", "image/jpg"]);

/**
 * Sube imagen al bucket público product-images (Supabase Storage).
 * Si el bucket no existe, intenta crearlo (público).
 */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (auth instanceof NextResponse) return auth;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "Supabase no configurado" }, { status: 503 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Formulario inválido" }, { status: 400 });
  }

  const file = form.get("file");
  if (!file || !(file instanceof File)) {
    return NextResponse.json({ error: "Archivo requerido (campo file)" }, { status: 400 });
  }

  if (file.size <= 0 || file.size > MAX_BYTES) {
    return NextResponse.json(
      { error: "La imagen debe pesar entre 1 byte y 2,5 MB" },
      { status: 400 }
    );
  }

  const type = (file.type || "").toLowerCase();
  if (!ALLOWED.has(type)) {
    return NextResponse.json({ error: "Solo JPEG, PNG o WebP" }, { status: 400 });
  }

  const ext =
    type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
  const path = `catalog/${new Date().toISOString().slice(0, 10)}/${randomBytes(12).toString("hex")}.${ext}`;

  const buffer = Buffer.from(await file.arrayBuffer());

  const { data: buckets } = await supabaseAdmin.storage.listBuckets();
  const exists = (buckets ?? []).some((b) => b.name === BUCKET);
  if (!exists) {
    const { error: createErr } = await supabaseAdmin.storage.createBucket(BUCKET, {
      public: true,
      fileSizeLimit: MAX_BYTES,
      allowedMimeTypes: ["image/jpeg", "image/png", "image/webp", "image/jpg"],
    });
    if (createErr) {
      logger.error("[upload] createBucket", createErr);
      return NextResponse.json(
        {
          error:
            "No se pudo crear el bucket product-images. Créalo en Supabase → Storage (público).",
          detail: createErr.message,
        },
        { status: 500 }
      );
    }
  }

  const { error: upErr } = await supabaseAdmin.storage.from(BUCKET).upload(path, buffer, {
    contentType: type === "image/jpg" ? "image/jpeg" : type,
    upsert: false,
  });

  if (upErr) {
    logger.error("[upload] storage", upErr);
    return NextResponse.json(
      { error: upErr.message || "Error al subir la imagen" },
      { status: 500 }
    );
  }

  const { data: pub } = supabaseAdmin.storage.from(BUCKET).getPublicUrl(path);
  const url = pub?.publicUrl;
  if (!url) {
    return NextResponse.json({ error: "URL pública no disponible" }, { status: 500 });
  }

  logger.info("[upload] ok", { path, size: file.size });
  return NextResponse.json({ url, path, size: file.size });
}
