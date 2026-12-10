"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

type Tipo = "alojamiento" | "experiencia" | "producto";

/** Límite que acepta el servidor (debe coincidir con upload/route.ts). */
const MAX_BYTES = 2.5 * 1024 * 1024;
/** Lado mayor tras optimizar: suficiente para la web y cuida el 1 GB gratuito de Storage. */
const MAX_LADO_PX = 1600;
/** Bajo este peso y tamaño se sube tal cual, sin recomprimir. */
const SUBIR_TAL_CUAL_BYTES = 800 * 1024;

/**
 * Lee la foto elegida y la optimiza en el navegador (redimensiona y recomprime),
 * para que el usuario pueda elegir cualquier foto del equipo aunque pese 8 MB.
 */
async function prepararImagen(file: File): Promise<{ data: Blob; name: string; type: string }> {
  let bmp: ImageBitmap;
  try {
    try {
      bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      bmp = await createImageBitmap(file);
    }
  } catch {
    throw new Error(
      "No se pudo leer la imagen. Usa un archivo JPEG, PNG o WebP válido (las fotos HEIC del iPhone no se pueden abrir: expórtalas como JPEG)."
    );
  }

  const escala = Math.min(1, MAX_LADO_PX / Math.max(bmp.width, bmp.height));
  const tipoOriginal = ["image/jpeg", "image/png", "image/webp"].includes(file.type) ? file.type : "";
  if (escala === 1 && file.size <= SUBIR_TAL_CUAL_BYTES && tipoOriginal) {
    bmp.close();
    return { data: file, name: file.name || "foto", type: tipoOriginal };
  }

  const w = Math.max(1, Math.round(bmp.width * escala));
  const h = Math.max(1, Math.round(bmp.height * escala));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bmp.close();
    throw new Error("Tu navegador no pudo procesar la imagen.");
  }
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();

  const base = (file.name || "foto").replace(/\.[^.]+$/, "") || "foto";
  const intentos: [string, number][] = [
    ["image/webp", 0.85],
    ["image/jpeg", 0.85],
    ["image/jpeg", 0.7],
  ];
  for (const [type, calidad] of intentos) {
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, calidad));
    if (blob && blob.type === type && blob.size > 0 && blob.size <= MAX_BYTES) {
      return { data: blob, name: `${base}.${type === "image/webp" ? "webp" : "jpg"}`, type };
    }
  }
  throw new Error("La imagen sigue siendo demasiado pesada tras optimizarla. Prueba con otra foto.");
}

interface ProductoAdmin {
  id: string;
  nombre: string;
  descripcion: string | null;
  tipo: Tipo;
  precio_clp: number;
  capacidad: number;
  imagen_url: string | null;
  activo: boolean;
  duracion_noches: number | null;
  duracion_horas: number | null;
  stock_actual: number | null;
  stock_minimo: number | null;
  socio_responsable: string | null;
}

type FormState = {
  nombre: string;
  descripcion: string;
  tipo: Tipo;
  precio_clp: string;
  capacidad: string;
  imagen_url: string;
  activo: boolean;
  duracion_noches: string;
  duracion_horas: string;
  stock_actual: string;
  stock_minimo: string;
  socio_responsable: string;
};

const emptyForm = (tipo: Tipo = "alojamiento"): FormState => ({
  nombre: "",
  descripcion: "",
  tipo,
  precio_clp: "",
  capacidad: tipo === "producto" ? "1" : "2",
  imagen_url: "",
  activo: true,
  duracion_noches: "1",
  duracion_horas: "2",
  stock_actual: "0",
  stock_minimo: "5",
  socio_responsable: "",
});

function formatCLP(n: number) {
  return new Intl.NumberFormat("es-CL", {
    style: "currency",
    currency: "CLP",
    minimumFractionDigits: 0,
  }).format(n);
}

const TIPO_LABEL: Record<Tipo, string> = {
  alojamiento: "Estancia / cabaña",
  experiencia: "Experiencia / servicio",
  producto: "Producto artesanal",
};

export default function AdminProductosClient() {
  const [items, setItems] = useState<ProductoAdmin[]>([]);
  const [loading, setLoading] = useState(true);
  const [filtro, setFiltro] = useState<"todos" | Tipo>("todos");
  const [soloActivos, setSoloActivos] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [modal, setModal] = useState<"nuevo" | "editar" | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  /** URL de foto que el navegador no pudo cargar (para avisar en la vista previa). */
  const [fotoRota, setFotoRota] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/products?todos=1");
      if (!res.ok) throw new Error("No se pudo cargar el catálogo");
      const data = await res.json();
      setItems(Array.isArray(data) ? data : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error de carga");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const filtrados = useMemo(() => {
    return items.filter((p) => {
      if (filtro !== "todos" && p.tipo !== filtro) return false;
      if (soloActivos && !p.activo) return false;
      return true;
    });
  }, [items, filtro, soloActivos]);

  const openNuevo = (tipo: Tipo = "alojamiento") => {
    setForm(emptyForm(tipo));
    setEditId(null);
    setModal("nuevo");
    setMsg(null);
  };

  const openEditar = (p: ProductoAdmin) => {
    setForm({
      nombre: p.nombre,
      descripcion: p.descripcion ?? "",
      tipo: p.tipo,
      precio_clp: String(p.precio_clp),
      capacidad: String(p.capacidad ?? 1),
      imagen_url: p.imagen_url ?? "",
      activo: p.activo,
      duracion_noches: String(p.duracion_noches ?? 1),
      duracion_horas: String(p.duracion_horas ?? 2),
      stock_actual: String(p.stock_actual ?? 0),
      stock_minimo: String(p.stock_minimo ?? 5),
      socio_responsable: p.socio_responsable ?? "",
    });
    setEditId(p.id);
    setModal("editar");
    setMsg(null);
  };

  const buildPayload = () => {
    const precio = parseInt(form.precio_clp.replace(/\D/g, ""), 10);
    const base: Record<string, unknown> = {
      nombre: form.nombre.trim(),
      descripcion: form.descripcion.trim() || null,
      tipo: form.tipo,
      precio_clp: Number.isFinite(precio) ? precio : 0,
      capacidad: parseInt(form.capacidad, 10) || 1,
      imagen_url: form.imagen_url.trim() || null,
      activo: form.activo,
      socio_responsable: form.socio_responsable.trim() || null,
    };
    if (form.tipo === "alojamiento") {
      base.duracion_noches = parseInt(form.duracion_noches, 10) || 1;
      base.duracion_horas = null;
      base.stock_actual = null;
      base.stock_minimo = null;
    } else if (form.tipo === "experiencia") {
      base.duracion_horas = parseFloat(form.duracion_horas) || 2;
      base.duracion_noches = null;
      base.stock_actual = null;
      base.stock_minimo = null;
    } else {
      base.stock_actual = parseInt(form.stock_actual, 10) || 0;
      base.stock_minimo = parseInt(form.stock_minimo, 10) || 5;
      base.capacidad = 1;
      base.duracion_noches = null;
      base.duracion_horas = null;
    }
    return base;
  };

  const guardar = async () => {
    if (!form.nombre.trim() || !form.precio_clp) {
      setError("Nombre y precio son obligatorios");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = buildPayload();
      const res =
        modal === "editar" && editId
          ? await fetch("/api/admin/products", {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id: editId, ...payload }),
            })
          : await fetch("/api/admin/products", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Error al guardar");
      setMsg(modal === "editar" ? "Producto actualizado" : "Producto creado");
      setModal(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error al guardar");
    } finally {
      setSaving(false);
    }
  };

  const subirFoto = async (file: File | null) => {
    if (!file) return;
    const lower = (file.name || "").toLowerCase();
    if (lower.endsWith(".heic") || lower.endsWith(".heif")) {
      setMsg(null);
      setError("Formato HEIC no soportado. Exporta la foto como JPEG o PNG.");
      return;
    }
    setUploading(true);
    setError(null);
    setMsg("Optimizando y subiendo foto…");
    try {
      // Cualquier foto del equipo sirve: se optimiza aquí antes de subirla.
      const { data: blob, name, type } = await prepararImagen(file);
      const bytes = await blob.arrayBuffer();
      const res = await fetch("/api/admin/products/upload", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": type,
          "X-Filename": encodeURIComponent(name),
          "X-Content-Type": type,
        },
        body: bytes,
      });
      let data: { url?: string; error?: string } = {};
      try {
        data = await res.json();
      } catch {
        throw new Error(`Respuesta inválida del servidor (${res.status})`);
      }
      if (!res.ok) throw new Error(data.error || `Error ${res.status} al subir`);
      if (!data.url) throw new Error("El servidor no devolvió URL");
      setForm((f) => ({ ...f, imagen_url: data.url as string }));
      setMsg("Foto subida — pulsa Guardar para aplicarla");
    } catch (e) {
      setMsg(null);
      setError(e instanceof Error ? e.message : "Error al subir foto");
    } finally {
      setUploading(false);
    }
  };

  const toggleActivo = async (p: ProductoAdmin) => {
    const res = await fetch("/api/admin/products", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: p.id, activo: !p.activo }),
    });
    if (res.ok) {
      setMsg(p.activo ? "Desactivado (ya no se ofrece en /reservar)" : "Activado");
      await load();
    }
  };

  const inputCls =
    "w-full rounded-lg bg-gray-800 border border-gray-700 px-3 py-2 text-sm text-gray-100 placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:ring-emerald-600";
  const labelCls = "block text-xs text-gray-400 mb-1";

  return (
    <div className="p-6 max-w-6xl">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-100">Catálogo de la cooperativa</h1>
          <p className="text-gray-400 text-sm mt-1">
            Estancias, experiencias y productos artesanales ofrecidos en la web
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => openNuevo("alojamiento")} className="px-3 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-sm text-white">
            + Estancia
          </button>
          <button type="button" onClick={() => openNuevo("experiencia")} className="px-3 py-2 rounded-lg bg-teal-800 hover:bg-teal-700 text-sm text-white">
            + Experiencia
          </button>
          <button type="button" onClick={() => openNuevo("producto")} className="px-3 py-2 rounded-lg bg-amber-800 hover:bg-amber-700 text-sm text-white">
            + Producto
          </button>
        </div>
      </div>

      {/* Con el modal abierto estos avisos quedarían tapados: se muestran dentro del modal. */}
      {!modal && msg && (
        <div className="mb-4 rounded-lg border border-emerald-700/50 bg-emerald-900/20 px-4 py-2 text-sm text-emerald-300">{msg}</div>
      )}
      {!modal && error && (
        <div className="mb-4 rounded-lg border border-red-700/50 bg-red-900/20 px-4 py-2 text-sm text-red-300">{error}</div>
      )}

      <div className="flex flex-wrap items-center gap-2 mb-4">
        {(["todos", "alojamiento", "experiencia", "producto"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setFiltro(t)}
            className={`px-3 py-1.5 rounded-full text-xs ${
              filtro === t ? "bg-emerald-800 text-emerald-200" : "bg-gray-800 text-gray-400 hover:text-gray-200"
            }`}
          >
            {t === "todos" ? "Todos" : TIPO_LABEL[t]}
          </button>
        ))}
        <label className="ml-auto flex items-center gap-2 text-xs text-gray-400">
          <input type="checkbox" checked={soloActivos} onChange={(e) => setSoloActivos(e.target.checked)} />
          Solo activos
        </label>
      </div>

      {loading ? (
        <div className="space-y-3">{[1, 2, 3].map((i) => <div key={i} className="h-24 rounded-xl bg-gray-800 animate-pulse" />)}</div>
      ) : filtrados.length === 0 ? (
        <div className="rounded-xl border border-gray-800 bg-gray-900 p-8 text-center text-sm text-gray-400">
          No hay ítems en este filtro. Crea el primero con los botones de arriba.
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {filtrados.map((p) => (
            <div
              key={p.id}
              className={`rounded-xl border bg-gray-900 overflow-hidden flex ${
                p.activo ? "border-gray-800" : "border-gray-800/60 opacity-60"
              }`}
            >
              <div className="w-28 h-28 shrink-0 bg-gray-800 relative">
                {p.imagen_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.imagen_url} alt="" className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-3xl text-gray-600">
                    {p.tipo === "alojamiento" ? "🏡" : p.tipo === "experiencia" ? "🌿" : "🍯"}
                  </div>
                )}
              </div>
              <div className="flex-1 p-3 min-w-0 flex flex-col">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[10px] uppercase tracking-wide text-gray-500">
                      {TIPO_LABEL[p.tipo]}
                      {!p.activo && " · inactivo"}
                    </div>
                    <div className="font-medium text-gray-100 truncate">{p.nombre}</div>
                  </div>
                  <div className="text-emerald-400 text-sm font-semibold whitespace-nowrap">
                    {formatCLP(p.precio_clp)}
                    <span className="text-gray-500 font-normal text-xs">
                      {p.tipo === "alojamiento" ? "/noche" : p.tipo === "experiencia" ? "/pers." : ""}
                    </span>
                  </div>
                </div>
                <p className="text-xs text-gray-500 line-clamp-2 mt-1">{p.descripcion || "Sin descripción"}</p>
                <div className="mt-auto pt-2 flex flex-wrap gap-2">
                  <button type="button" onClick={() => openEditar(p)} className="text-xs px-2 py-1 rounded bg-gray-800 text-gray-300 hover:bg-gray-700">
                    Editar
                  </button>
                  <button type="button" onClick={() => toggleActivo(p)} className="text-xs px-2 py-1 rounded bg-gray-800 text-gray-300 hover:bg-gray-700">
                    {p.activo ? "Desactivar" : "Activar"}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="mt-6 p-4 bg-gray-900 border border-gray-800 rounded-xl text-xs text-gray-500">
        <strong className="text-gray-400">Fotos:</strong> sube JPEG/PNG/WebP (máx. 2,5 MB) o pega una URL.
        Los inactivos no aparecen en <code className="bg-gray-800 px-1 rounded">/reservar</code>.
      </div>

      {modal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl bg-gray-900 border border-gray-700 shadow-xl">
            <div className="sticky top-0 bg-gray-900 border-b border-gray-800 px-5 py-4 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-gray-100">
                {modal === "nuevo" ? "Nuevo" : "Editar"} · {TIPO_LABEL[form.tipo]}
              </h2>
              <button type="button" onClick={() => setModal(null)} className="text-gray-400 hover:text-white text-xl leading-none">
                ×
              </button>
            </div>
            <div className="p-5 space-y-4">
              {msg && (
                <div role="status" className="rounded-lg border border-emerald-700/50 bg-emerald-900/20 px-3 py-2 text-sm text-emerald-300">{msg}</div>
              )}
              {error && (
                <div role="alert" className="rounded-lg border border-red-700/50 bg-red-900/20 px-3 py-2 text-sm text-red-300">{error}</div>
              )}
              {modal === "nuevo" && (
                <div>
                  <label className={labelCls}>Tipo</label>
                  <select className={inputCls} value={form.tipo} onChange={(e) => setForm((f) => ({ ...f, tipo: e.target.value as Tipo }))}>
                    <option value="alojamiento">Estancia / cabaña</option>
                    <option value="experiencia">Experiencia / servicio</option>
                    <option value="producto">Producto artesanal</option>
                  </select>
                </div>
              )}
              <div>
                <label className={labelCls}>Nombre *</label>
                <input className={inputCls} value={form.nombre} onChange={(e) => setForm((f) => ({ ...f, nombre: e.target.value }))} placeholder="Ej. Cabaña del Roble" />
              </div>
              <div>
                <label className={labelCls}>Descripción</label>
                <textarea className={inputCls + " min-h-[80px]"} value={form.descripcion} onChange={(e) => setForm((f) => ({ ...f, descripcion: e.target.value }))} placeholder="Qué incluye, ubicación…" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Precio CLP *</label>
                  <input className={inputCls} inputMode="numeric" value={form.precio_clp} onChange={(e) => setForm((f) => ({ ...f, precio_clp: e.target.value }))} placeholder="85000" />
                </div>
                {form.tipo !== "producto" && (
                  <div>
                    <label className={labelCls}>{form.tipo === "alojamiento" ? "Capacidad (personas)" : "Cupo máx."}</label>
                    <input className={inputCls} inputMode="numeric" value={form.capacidad} onChange={(e) => setForm((f) => ({ ...f, capacidad: e.target.value }))} />
                  </div>
                )}
                {form.tipo === "alojamiento" && (
                  <div>
                    <label className={labelCls}>Noches mín.</label>
                    <input className={inputCls} inputMode="numeric" value={form.duracion_noches} onChange={(e) => setForm((f) => ({ ...f, duracion_noches: e.target.value }))} />
                  </div>
                )}
                {form.tipo === "experiencia" && (
                  <div>
                    <label className={labelCls}>Duración (horas)</label>
                    <input className={inputCls} inputMode="decimal" value={form.duracion_horas} onChange={(e) => setForm((f) => ({ ...f, duracion_horas: e.target.value }))} />
                  </div>
                )}
                {form.tipo === "producto" && (
                  <>
                    <div>
                      <label className={labelCls}>Stock actual</label>
                      <input className={inputCls} inputMode="numeric" value={form.stock_actual} onChange={(e) => setForm((f) => ({ ...f, stock_actual: e.target.value }))} />
                    </div>
                    <div>
                      <label className={labelCls}>Stock mínimo</label>
                      <input className={inputCls} inputMode="numeric" value={form.stock_minimo} onChange={(e) => setForm((f) => ({ ...f, stock_minimo: e.target.value }))} />
                    </div>
                  </>
                )}
              </div>
              <div>
                <label className={labelCls}>Foto (subir o URL)</label>
                <div className="flex flex-col gap-2">
                  <label className="flex items-center justify-center gap-2 cursor-pointer rounded-lg border border-dashed border-gray-600 bg-gray-800/50 px-3 py-3 text-sm text-gray-300 hover:border-emerald-600 hover:text-emerald-300">
                    <span>{uploading ? "Subiendo…" : "📁 Elegir archivo del equipo"}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                      className="hidden"
                      disabled={uploading}
                      onChange={(e) => {
                        const f = e.target.files?.[0] ?? null;
                        void subirFoto(f);
                        e.target.value = "";
                      }}
                    />
                  </label>
                  <input
                    className={inputCls}
                    value={form.imagen_url}
                    onChange={(e) => setForm((f) => ({ ...f, imagen_url: e.target.value }))}
                    placeholder="o pega una URL https://…"
                  />
                </div>
                {form.imagen_url ? (
                  <div className="mt-2 h-32 rounded-lg overflow-hidden bg-gray-800 border border-gray-700 relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      key={form.imagen_url}
                      src={form.imagen_url}
                      alt="Vista previa"
                      className="w-full h-full object-cover"
                      onLoad={() => setFotoRota(null)}
                      onError={() => setFotoRota(form.imagen_url)}
                    />
                    {fotoRota === form.imagen_url && (
                      <div className="absolute inset-0 flex items-center justify-center bg-gray-900 px-4 text-center text-xs text-amber-300">
                        Esta dirección no devuelve una imagen (puede haber sido eliminada). Sube una foto del equipo o prueba otra URL.
                      </div>
                    )}
                  </div>
                ) : null}
                <p className="mt-1 text-[11px] text-gray-500">JPEG, PNG o WebP de cualquier peso (se optimiza sola) · luego pulsa Guardar</p>
              </div>
              <div>
                <label className={labelCls}>Socio / responsable</label>
                <input className={inputCls} value={form.socio_responsable} onChange={(e) => setForm((f) => ({ ...f, socio_responsable: e.target.value }))} placeholder="Nombre del socio" />
              </div>
              <label className="flex items-center gap-2 text-sm text-gray-300">
                <input type="checkbox" checked={form.activo} onChange={(e) => setForm((f) => ({ ...f, activo: e.target.checked }))} />
                Visible en el sitio (activo)
              </label>
            </div>
            <div className="sticky bottom-0 bg-gray-900 border-t border-gray-800 px-5 py-4 flex justify-end gap-2">
              <button type="button" onClick={() => setModal(null)} className="px-4 py-2 rounded-lg text-sm text-gray-300 hover:bg-gray-800">
                Cancelar
              </button>
              <button type="button" disabled={saving || uploading} onClick={guardar} className="px-4 py-2 rounded-lg text-sm bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50">
                {saving ? "Guardando…" : "Guardar"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
