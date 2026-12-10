# Informe de lanzamiento – Folilco Nativo

**Rama:** `ola-0` · **Fecha:** 2026-12-08  
**Alcance:** tickets U-1 … U-6 (PROMPT-DEV-URGENTE-RELEASE)

## Por ticket

| Ticket | Antes | Después | Cómo probar |
|--------|--------|---------|-------------|
| **U-1** Webhook | Idempotencia solo por `payment_id`; 2º aviso `approved` se descartaba; errores → HTTP 200 | Idempotencia por `(payment_id, status)`; `error`/`recibido` se reprocesan; fallo RPC/MP → **5xx**; Telegram timeout 3s | Jest mock + humo sandbox: pending→approved confirma; mismo aviso×3 = 1 efecto |
| **U-2** Reembolsos | Atajo “ya confirmada” antes del estado; refund no cancelaba | `refunded`/`charged_back` total → `cancelada` + `reembolsos`; parcial solo registra; 2º approved → `pago_inconsistente` | SQL/RPC en proyecto test + panel MP sandbox |
| **U-3** Privacidad | `anon` leía `productos` y podía tocar rate limit | REVOKE + drop policy; solo vista `productos_publicos`; `check_rate_limit` ON CONFLICT | `npm run verify:db` |
| **U-4** Comunicación | Promesa WhatsApp falsa; sin correo | Texto honesto; `/gracias` con nº/fechas; Telegram con wa.me; outbox + Resend en cron | Reserva sandbox → Telegram; correo si hay RESEND_* |
| **U-5** Extras | Extra inválido se ignoraba | Extra inválido/inactivo → **400**; fallo insert extras cancela reserva | Test ruta con extra falso → 400 |
| **U-6** Red de seguridad | Cron no avisaba pendientes sin webhook | Lista Telegram de pendiente/expirada 48h con preference (plan B) | Forzar cron con CRON_SECRET |

**Producto suelto cantidad > 1:** el sitio multiplica cantidad en **extras**; el ítem principal tipo `producto` se cobra 1× `precio_clp` (sin compra multi-unidad suelta en UI). Documentado; no es regresión de este PR.

## Lista de humo (rellenar en ejecución)

1. Monto pantalla = API = MP: ___  
2. Pago approved → confirmada + Telegram: ___  
3. Mismo aviso ×3: ___  
4. pending → approved: ___  
5. Doble fecha simultánea → 1×409: ___  
6. Hold 30 min libera: ___  
7. Pago tardío → huérfano: ___  
8. Reembolso total → cancelada: ___  
9. `npm run verify:db`: ___  
10. `npm test` / `tsc` / `lint` / `next build`: ___

## Revertir

```bash
# SQL
# ejecutar supabase/migrations/0003_down.sql
# y reaplicar confirmar_pago de 0002 si hace falta

git revert <merge-sha-del-PR>
```

## Config ops (Rafa)

Aplicar **0002** (si falta) y **0003** en SQL Editor de producción **antes** del deploy.  
Variables: ver §4 del prompt de lanzamiento.  
Webhook MP: `https://folilco-nativo.vercel.app/api/webhooks/mercadopago`.
