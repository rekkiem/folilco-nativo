import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { requireAdmin } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase";
import { isSupabaseConfigured } from "@/lib/env";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const BUCKET = "product-images";
const MAX_BYTES = 2.5 * 1024 * 1024; // 2.5 MB

const MIME_BY_EXT: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

function isUploadable(value: FormDataEntryValue | null): value is Blob {
  // En Node/Next, formData a veces no pasa `instanceof File` aunque sea un Blob con name/size.
  if (value == null || typeof value === "string") return false;
  const b = value as Blob;
  return typeof b.size === "number" && typeof b.arrayBuffer === "function";
}

function resolveMime(file: Blob & { name?: string; type?: string }): string | null {
  const raw = (file.type || "").toLowerCase().trim();
  if (raw === "image/jpg" || raw === "image/jpeg") return "image/jpeg";
  if (raw === "image/png" || raw === "image/webp") return raw;

  const name = (file.name || "").toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop() || "" : "";
  return MIME_BY_EXT[ext] ?? null;
}

/**
 * Sube imagen al bucket público product-images (Supabase Storage).
 * Crear el bucket una vez en Dashboard → Storage si createBucket falla.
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
  } catch (err) {
    logger.error("[upload] formData parse", err);
    return NextResponse.json({ error: "Formulario inválido" }, { status: 400 });
  }

  const entry = form.get("file");
  if (!isUploadable(entry)) {
    logger.warn("[upload] campo file inválido", {
      type: entry == null ? "null" : typeof entry,
      ctor: entry && typeof entry === "object" ? (entry as object).constructor?.name : null,
    });
    return NextResponse.json(
      { error: "Archivo requerido (elige una imagen JPEG, PNG o WebP)" },
      { status: 400 }
    );
  }

  const file = entry as Blob & { name?: string; type?: string };

  if (file.size <= 0 || file.size > MAX_BYTES) {
    return NextResponse.json(
      { error: "La imagen debe pesar entre 1 byte y 2,5 MB" },
      { status: 400 }
    );
  }

  const mime = resolveMime(file);
  if (!mime) {
    return NextResponse.json(
      {
        error:
          "Formato no soportado. Usa JPEG, PNG o WebP (evita HEIC de iPhone sin convertir).",
      },
      { status: 400 }
    );
  }

  const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const path = `catalog/${new Date().toISOString().slice(0, 10)}/${randomBytes(12).toString("hex")}.${ext}`;

  let buffer: Buffer;
  try {
    buffer = Buffer.from(await file.arrayBuffer());
  } catch (err) {
    logger.error("[upload] arrayBuffer", err);
    return NextResponse.json({ error: "No se pudo leer el archivo" }, { status: 400 });
  }

  const { data: buckets, error: listErr } = await supabaseAdmin.storage.listBuckets();
  if (listErr) {
    logger.error("[upload] listBuckets", listErr);
    return NextResponse.json(
      { error: "No se pudo acceder a Storage. Revisa SUPABASE_SERVICE_ROLE_KEY." },
      { status: 500 }
    );
  }

  const exists = (buckets ?? []).some((b) => b.name === BUCKET);
  if (!exists) {
    const { error: createErr } = await supabaseAdmin.storage.createBucket(BUCKET, {
      public: true,
      fileSizeLimit: Math.ceil(MAX_BYTES),
      allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
    });
    if (createErr) {
      logger.error("[upload] createBucket", createErr);
      return NextResponse.json(
        {
          error:
            "Crea el bucket público 'product-images' en Supabase → Storage y vuelve a intentar.",
          detail: createErr.message,
        },
        { status: 500 }
      );
    }
  }

  const { error: upErr } = await supabaseAdmin.storage.from(BUCKET).upload(path, buffer, {
    contentType: mime,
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

  logger.info("[upload] ok", { path, size: file.size, mime });
  return NextResponse.json({ url, path, size: file.size });
}
