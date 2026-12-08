import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { requireAdmin } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase";
import { isSupabaseConfigured } from "@/lib/env";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const BUCKET = "product-images";
const MAX_BYTES = 2.5 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

function resolveMime(contentType: string | undefined, filename: string): string | null {
  const raw = (contentType || "").toLowerCase().trim();
  if (raw === "image/jpg" || raw === "image/jpeg") return "image/jpeg";
  if (raw === "image/png" || raw === "image/webp") return raw;

  const name = (filename || "").toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop() || "" : "";
  return MIME_BY_EXT[ext] ?? null;
}

function stripDataUrl(b64: string): string {
  const i = b64.indexOf("base64,");
  return i >= 0 ? b64.slice(i + 7) : b64;
}

async function ensureBucket(): Promise<{ ok: true } | { ok: false; status: number; error: string; detail?: string }> {
  const { data: buckets, error: listErr } = await supabaseAdmin.storage.listBuckets();
  if (listErr) {
    logger.error("[upload] listBuckets", listErr);
    return {
      ok: false,
      status: 500,
      error: "No se pudo acceder a Storage. Revisa SUPABASE_SERVICE_ROLE_KEY.",
      detail: listErr.message,
    };
  }

  const exists = (buckets ?? []).some((b) => b.name === BUCKET);
  if (exists) return { ok: true };

  const { error: createErr } = await supabaseAdmin.storage.createBucket(BUCKET, {
    public: true,
    fileSizeLimit: Math.ceil(MAX_BYTES),
    allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
  });
  if (createErr) {
    logger.error("[upload] createBucket", createErr);
    return {
      ok: false,
      status: 500,
      error: "Crea el bucket público 'product-images' en Supabase → Storage y vuelve a intentar.",
      detail: createErr.message,
    };
  }
  return { ok: true };
}

async function storeImage(
  buffer: Buffer,
  mime: string
): Promise<{ ok: true; url: string; path: string; size: number } | { ok: false; status: number; error: string }> {
  const bucketOk = await ensureBucket();
  if (!bucketOk.ok) {
    return { ok: false, status: bucketOk.status, error: bucketOk.error };
  }

  const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const path = `catalog/${new Date().toISOString().slice(0, 10)}/${randomBytes(12).toString("hex")}.${ext}`;

  const { error: upErr } = await supabaseAdmin.storage.from(BUCKET).upload(path, buffer, {
    contentType: mime,
    upsert: false,
  });
  if (upErr) {
    logger.error("[upload] storage", upErr);
    return { ok: false, status: 500, error: upErr.message || "Error al subir la imagen" };
  }

  const { data: pub } = supabaseAdmin.storage.from(BUCKET).getPublicUrl(path);
  if (!pub?.publicUrl) {
    return { ok: false, status: 500, error: "URL pública no disponible" };
  }

  return { ok: true, url: pub.publicUrl, path, size: buffer.length };
}

/**
 * Acepta:
 * 1) JSON { filename, contentType?, dataBase64 }  ← preferido (Windows/Next fiable)
 * 2) multipart/form-data campo "file"
 */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (auth instanceof NextResponse) return auth;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "Supabase no configurado" }, { status: 503 });
  }

  const contentTypeHeader = (req.headers.get("content-type") || "").toLowerCase();

  let buffer: Buffer | null = null;
  let filename = "upload.jpg";
  let declaredType: string | undefined;

  // --- JSON base64 ---
  if (contentTypeHeader.includes("application/json")) {
    let body: {
      filename?: string;
      contentType?: string;
      dataBase64?: string;
    };
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
    }

    const raw = body.dataBase64;
    if (!raw || typeof raw !== "string") {
      return NextResponse.json(
        { error: "dataBase64 requerido" },
        { status: 400 }
      );
    }

    try {
      buffer = Buffer.from(stripDataUrl(raw), "base64");
    } catch {
      return NextResponse.json({ error: "Base64 inválido" }, { status: 400 });
    }

    filename = (body.filename || "upload.jpg").slice(0, 180);
    declaredType = body.contentType;
  } else {
    // --- multipart fallback ---
    let form: FormData;
    try {
      form = await req.formData();
    } catch (err) {
      logger.error("[upload] formData", err);
      return NextResponse.json({ error: "Formulario inválido" }, { status: 400 });
    }

    const entry = form.get("file");
    if (entry == null || typeof entry === "string") {
      return NextResponse.json(
        {
          error:
            "Archivo no recibido. Usa JPEG/PNG/WebP o actualiza el cliente (JSON base64).",
        },
        { status: 400 }
      );
    }

    const blob = entry as Blob & { name?: string; type?: string };
    if (typeof blob.arrayBuffer !== "function") {
      return NextResponse.json({ error: "Archivo no legible" }, { status: 400 });
    }

    try {
      buffer = Buffer.from(await blob.arrayBuffer());
    } catch (err) {
      logger.error("[upload] arrayBuffer", err);
      return NextResponse.json({ error: "No se pudo leer el archivo" }, { status: 400 });
    }

    filename = blob.name || "upload.jpg";
    declaredType = blob.type;
  }

  if (!buffer || buffer.length <= 0 || buffer.length > MAX_BYTES) {
    return NextResponse.json(
      { error: "La imagen debe pesar entre 1 byte y 2,5 MB" },
      { status: 400 }
    );
  }

  // magic bytes si no hay MIME
  let mime = resolveMime(declaredType, filename);
  if (!mime) {
    if (buffer[0] === 0xff && buffer[1] === 0xd8) mime = "image/jpeg";
    else if (buffer[0] === 0x89 && buffer[1] === 0x50) mime = "image/png";
    else if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP")
      mime = "image/webp";
  }

  if (!mime) {
    return NextResponse.json(
      {
        error:
          "Formato no soportado. Usa JPEG, PNG o WebP (convierte HEIC antes de subir).",
      },
      { status: 400 }
    );
  }

  const result = await storeImage(buffer, mime);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  logger.info("[upload] ok", { path: result.path, size: result.size, mime });
  return NextResponse.json({
    url: result.url,
    path: result.path,
    size: result.size,
  });
}
