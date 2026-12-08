import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { requireAdmin } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase";
import { isSupabaseConfigured } from "@/lib/env";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";
export const maxDuration = 30;

const BUCKET = "product-images";
const MAX_BYTES = 2.5 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

function resolveMime(contentType: string | undefined, filename: string): string | null {
  const raw = (contentType || "").toLowerCase().split(";")[0].trim();
  if (raw === "image/jpg" || raw === "image/jpeg") return "image/jpeg";
  if (raw === "image/png" || raw === "image/webp") return raw;

  const name = (filename || "").toLowerCase();
  const ext = name.includes(".") ? name.split(".").pop() || "" : "";
  return MIME_BY_EXT[ext] ?? null;
}

function mimeFromMagic(buffer: Buffer): string | null {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return "image/jpeg";
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47)
    return "image/png";
  if (
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  return null;
}

async function ensureBucket(): Promise<{ ok: true } | { ok: false; error: string }> {
  const { data: buckets, error: listErr } = await supabaseAdmin.storage.listBuckets();
  if (listErr) {
    logger.error("[upload] listBuckets", listErr);
    return {
      ok: false,
      error: `Storage inaccesible (${listErr.message}). Revisa SUPABASE_SERVICE_ROLE_KEY.`,
    };
  }
  if ((buckets ?? []).some((b) => b.name === BUCKET)) return { ok: true };

  const { error: createErr } = await supabaseAdmin.storage.createBucket(BUCKET, {
    public: true,
    fileSizeLimit: Math.ceil(MAX_BYTES),
    allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
  });
  if (createErr) {
    logger.error("[upload] createBucket", createErr);
    return {
      ok: false,
      error:
        "Crea el bucket público 'product-images' en Supabase → Storage (Public = sí) y reintenta.",
    };
  }
  return { ok: true };
}

async function uploadBuffer(
  buffer: Buffer,
  mime: string
): Promise<{ ok: true; url: string; path: string } | { ok: false; error: string }> {
  const bucketOk = await ensureBucket();
  if (!bucketOk.ok) return bucketOk;

  const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const path = `catalog/${new Date().toISOString().slice(0, 10)}/${randomBytes(12).toString("hex")}.${ext}`;

  const { error: upErr } = await supabaseAdmin.storage.from(BUCKET).upload(path, buffer, {
    contentType: mime,
    upsert: false,
    cacheControl: "3600",
  });
  if (upErr) {
    logger.error("[upload] storage.upload", upErr);
    return { ok: false, error: upErr.message || "Error al subir a Storage" };
  }

  const { data: pub } = supabaseAdmin.storage.from(BUCKET).getPublicUrl(path);
  if (!pub?.publicUrl) return { ok: false, error: "URL pública no disponible" };

  return { ok: true, url: pub.publicUrl, path };
}

/**
 * POST /api/admin/products/upload
 *
 * Principal: cuerpo binario + headers X-Filename / X-Content-Type
 * Fallback: JSON { dataBase64, filename, contentType }
 */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (auth instanceof NextResponse) return auth;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "Supabase no configurado" }, { status: 503 });
  }

  const headerCt = (req.headers.get("content-type") || "").toLowerCase();

  let buffer: Buffer;
  let filename = "foto.jpg";
  let declaredType: string | undefined;

  if (headerCt.includes("application/json")) {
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
        { error: "Envía binario (X-Filename) o JSON con dataBase64" },
        { status: 400 }
      );
    }
    const i = raw.indexOf("base64,");
    const b64 = i >= 0 ? raw.slice(i + 7) : raw;
    try {
      buffer = Buffer.from(b64, "base64");
    } catch {
      return NextResponse.json({ error: "Base64 inválido" }, { status: 400 });
    }
    filename = (body.filename || "foto.jpg").slice(0, 180);
    declaredType = body.contentType;
  } else {
    try {
      buffer = Buffer.from(await req.arrayBuffer());
    } catch (err) {
      logger.error("[upload] arrayBuffer", err);
      return NextResponse.json({ error: "No se pudo leer el cuerpo" }, { status: 400 });
    }
    const rawName = req.headers.get("x-filename") || "foto.jpg";
    try {
      filename = decodeURIComponent(rawName).slice(0, 180);
    } catch {
      filename = rawName.slice(0, 180);
    }
    declaredType =
      req.headers.get("x-content-type") || headerCt.split(";")[0] || undefined;
  }

  if (!buffer || buffer.length <= 0) {
    return NextResponse.json({ error: "Archivo vacío" }, { status: 400 });
  }
  if (buffer.length > MAX_BYTES) {
    return NextResponse.json(
      { error: "La imagen debe pesar máximo 2,5 MB" },
      { status: 400 }
    );
  }

  const mime = resolveMime(declaredType, filename) || mimeFromMagic(buffer);
  if (!mime) {
    return NextResponse.json(
      { error: "Formato no soportado. Usa JPEG, PNG o WebP (no HEIC)." },
      { status: 400 }
    );
  }

  const result = await uploadBuffer(buffer, mime);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 500 });
  }

  logger.info("[upload] ok", { path: result.path, size: buffer.length, mime });
  return NextResponse.json({
    url: result.url,
    path: result.path,
    size: buffer.length,
    contentType: mime,
  });
}
