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

async function ensureBucket(): Promise<
  { ok: true } | { ok: false; status: number; error: string }
> {
  const { data: buckets, error: listErr } = await supabaseAdmin.storage.listBuckets();
  if (listErr) {
    logger.error("[upload] listBuckets", listErr);
    return {
      ok: false,
      status: 500,
      error: "No se pudo acceder a Storage. Revisa SUPABASE_SERVICE_ROLE_KEY.",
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
      status: 500,
      error:
        "Crea el bucket público 'product-images' en Supabase → Storage (Public) y vuelve a intentar.",
    };
  }
  return { ok: true };
}

/**
 * Flujo principal (fiable):
 *   POST JSON { action: "sign", filename, contentType, size? }
 *   → { signedUrl, path, publicUrl, token, contentType }
 * El navegador hace PUT del archivo directo a Supabase (no pasa por Next).
 *
 * Fallback opcional:
 *   POST JSON { action: "base64", filename, contentType, dataBase64 }
 *   para archivos muy pequeños si el signed upload falla.
 */
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (auth instanceof NextResponse) return auth;

  if (!isSupabaseConfigured()) {
    return NextResponse.json({ error: "Supabase no configurado" }, { status: 503 });
  }

  let body: {
    action?: string;
    filename?: string;
    contentType?: string;
    size?: number;
    dataBase64?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "Se espera JSON { action, filename, contentType }" },
      { status: 400 }
    );
  }

  const filename = (body.filename || "foto.jpg").slice(0, 180);
  const mime = resolveMime(body.contentType, filename);
  if (!mime) {
    return NextResponse.json(
      {
        error:
          "Formato no soportado. Usa JPEG, PNG o WebP (convierte HEIC antes de subir).",
      },
      { status: 400 }
    );
  }

  if (typeof body.size === "number" && (body.size <= 0 || body.size > MAX_BYTES)) {
    return NextResponse.json(
      { error: "La imagen debe pesar entre 1 byte y 2,5 MB" },
      { status: 400 }
    );
  }

  const bucketOk = await ensureBucket();
  if (!bucketOk.ok) {
    return NextResponse.json({ error: bucketOk.error }, { status: bucketOk.status });
  }

  const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const path = `catalog/${new Date().toISOString().slice(0, 10)}/${randomBytes(12).toString("hex")}.${ext}`;

  const action = body.action || "sign";

  // --- Signed URL (recomendado) ---
  if (action === "sign") {
    const { data, error } = await supabaseAdmin.storage
      .from(BUCKET)
      .createSignedUploadUrl(path);

    if (error || !data?.signedUrl) {
      logger.error("[upload] createSignedUploadUrl", error);
      return NextResponse.json(
        {
          error:
            error?.message ||
            "No se pudo firmar la subida. Verifica el bucket product-images.",
        },
        { status: 500 }
      );
    }

    const { data: pub } = supabaseAdmin.storage.from(BUCKET).getPublicUrl(path);

    logger.info("[upload] signed", { path });
    return NextResponse.json({
      mode: "signed",
      signedUrl: data.signedUrl,
      token: data.token,
      path: data.path || path,
      publicUrl: pub?.publicUrl,
      contentType: mime,
    });
  }

  // --- Base64 fallback ---
  if (action === "base64") {
    const raw = body.dataBase64;
    if (!raw || typeof raw !== "string") {
      return NextResponse.json({ error: "dataBase64 requerido" }, { status: 400 });
    }
    const i = raw.indexOf("base64,");
    const b64 = i >= 0 ? raw.slice(i + 7) : raw;
    let buffer: Buffer;
    try {
      buffer = Buffer.from(b64, "base64");
    } catch {
      return NextResponse.json({ error: "Base64 inválido" }, { status: 400 });
    }
    if (buffer.length <= 0 || buffer.length > MAX_BYTES) {
      return NextResponse.json(
        { error: "La imagen debe pesar entre 1 byte y 2,5 MB" },
        { status: 400 }
      );
    }

    const { error: upErr } = await supabaseAdmin.storage.from(BUCKET).upload(path, buffer, {
      contentType: mime,
      upsert: false,
    });
    if (upErr) {
      logger.error("[upload] storage base64", upErr);
      return NextResponse.json(
        { error: upErr.message || "Error al subir" },
        { status: 500 }
      );
    }
    const { data: pub } = supabaseAdmin.storage.from(BUCKET).getPublicUrl(path);
    if (!pub?.publicUrl) {
      return NextResponse.json({ error: "URL pública no disponible" }, { status: 500 });
    }
    logger.info("[upload] base64 ok", { path, size: buffer.length });
    return NextResponse.json({ mode: "base64", url: pub.publicUrl, path, size: buffer.length });
  }

  return NextResponse.json(
    { error: "action debe ser 'sign' o 'base64'" },
    { status: 400 }
  );
}
