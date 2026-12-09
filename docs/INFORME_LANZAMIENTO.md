# Informe de lanzamiento – Folilco Nativo

**Rama:** `ola-0` · **Fecha:** 2026-12-09  
**Alcance:** tickets U-1 … U-6 (PROMPT-DEV-URGENTE-RELEASE)

## Por ticket

| Ticket | Antes | Después | Cómo probar |
|--------|--------|---------|-------------|
| **U-1** Webhook | Idempotencia solo por `payment_id`; 2º aviso `approved` se descartaba; errores → HTTP 200 | Idempotencia por `(payment_id, status)`; `error`/`recibido` se reprocesan; fallo RPC/MP → **5xx**; Telegram timeout 3s | Jest + humo sandbox: pending→approved confirma; mismo aviso×3 = 1 efecto |
| **U-2** Reembolsos | Atajo “ya confirmada” antes del estado | `refunded`/`charged_back` total → `cancelada` + `reembolsos`; parcial registra; 2º approved → `pago_inconsistente` | RPC en proyecto test + panel MP |
| **U-3** Privacidad | `anon` leía `productos` | REVOKE + drop policy; solo `productos_publicos`; rate_limit cerrado | `npm run verify:db` |
| **U-4** Comunicación | Promesa WhatsApp falsa | Texto honesto; `/gracias` con nº/fechas; Telegram con wa.me; outbox + Resend en cron | Reserva sandbox → Telegram |
| **U-5** Extras | Extra inválido ignorado | Extra inválido → **400**; fallo insert cancela reserva | Test ruta |
| **U-6** Red seguridad | Cron sin avisar pendientes | Lista Telegram pendiente/expirada 48h (plan B) | Cron con CRON_SECRET |

**Producto suelto cantidad > 1:** multiplica solo en **extras**; ítem principal tipo `producto` se cobra 1×.

## Lista de humo

1–10: ejecutar en sandbox y marcar en el PR.

## Revertir

```bash
# SQL: 0003_down.sql + reaplicar confirmar_pago de 0002 si hace falta
git revert <merge-sha-del-PR>
```

## Ops (Rafa)

Aplicar **0002** (si falta) y **0003** en SQL Editor de producción **antes** del deploy.
