-- Reversa parcial de 0003 (no restaura la política insegura de productos)
BEGIN;
DROP INDEX IF EXISTS webhook_eventos_prov_evt_status_uidx;
CREATE UNIQUE INDEX IF NOT EXISTS webhook_eventos_proveedor_evento_uidx
  ON webhook_eventos (proveedor, evento_id);
-- confirmar_pago y check_rate_limit: reaplicar 0002 si es necesario
COMMIT;
