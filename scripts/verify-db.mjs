/**
 * U-3: verifica que anon no lea tablas sensibles ni ejecute RPC críticas.
 * Uso: npm run verify:db
 */
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "").replace(/\/$/, "");
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || "";

if (!url || !anon) {
  console.error("Faltan NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY");
  process.exit(2);
}

const tables = [
  "productos",
  "reservas",
  "reserva_extras",
  "rate_limit_buckets",
  "webhook_eventos",
  "outbox",
  "reembolsos",
  "bloqueos",
  "admins",
];
const rpcs = ["crear_reserva", "confirmar_pago", "check_rate_limit"];

let failed = 0;

async function checkTable(name) {
  const res = await fetch(`${url}/rest/v1/${name}?select=*&limit=1`, {
    headers: {
      apikey: anon,
      Authorization: `Bearer ${anon}`,
    },
  });
  const text = await res.text();
  let rows = [];
  try {
    rows = JSON.parse(text);
  } catch {
    /* ignore */
  }
  if (res.status === 200 && Array.isArray(rows) && rows.length > 0) {
    console.error(`FAIL ${name}: anon leyó ${rows.length} fila(s)`);
    failed++;
  } else if (res.status === 200 && Array.isArray(rows)) {
    console.log(`OK   ${name}: 200 sin filas (o vacío)`);
  } else {
    console.log(`OK   ${name}: HTTP ${res.status}`);
  }
}

async function checkRpc(name) {
  const res = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: anon,
      Authorization: `Bearer ${anon}`,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  if (res.status === 200 || res.status === 201) {
    console.error(`FAIL rpc ${name}: HTTP ${res.status}`);
    failed++;
  } else {
    console.log(`OK   rpc ${name}: HTTP ${res.status}`);
  }
}

async function checkPublicView() {
  const res = await fetch(`${url}/rest/v1/productos_publicos?select=id&limit=1`, {
    headers: { apikey: anon, Authorization: `Bearer ${anon}` },
  });
  console.log(`INFO productos_publicos: HTTP ${res.status}`);
}

for (const t of tables) await checkTable(t);
for (const r of rpcs) await checkRpc(r);
await checkPublicView();

if (failed) {
  console.error(`\n${failed} fallo(s)`);
  process.exit(1);
}
console.log("\nverify:db OK");
