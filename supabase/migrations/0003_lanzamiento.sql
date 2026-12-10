-- 0003 Lanzamiento: confirmar_pago (reembolsos/doble pago), privacidad, rate_limit, webhook unique
BEGIN;

-- U-1: idempotencia por (proveedor, evento_id, payment_status)
ALTER TABLE webhook_eventos
  ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT '';

UPDATE webhook_eventos SET payment_status = '' WHERE payment_status IS NULL;

ALTER TABLE webhook_eventos
  DROP CONSTRAINT IF EXISTS webhook_eventos_proveedor_evento_id_key;

DROP INDEX IF EXISTS webhook_eventos_proveedor_evento_uidx;

CREATE UNIQUE INDEX IF NOT EXISTS webhook_eventos_prov_evt_status_uidx
  ON webhook_eventos (proveedor, evento_id, payment_status);

-- U-2: confirmar_pago reordenado
CREATE OR REPLACE FUNCTION confirmar_pago(
  p_external_reference TEXT,
  p_payment_id TEXT,
  p_payment_status TEXT,
  p_amount_cents INTEGER,
  p_currency TEXT DEFAULT 'CLP'
)
RETURNS TABLE (
  resultado TEXT,
  reserva_id UUID,
  numero TEXT,
  estado_nuevo TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reserva reservas%ROWTYPE;
  v_lock_key BIGINT;
BEGIN
  v_lock_key := hashtextextended(p_external_reference, 0);
  PERFORM pg_advisory_xact_lock(v_lock_key);

  SELECT * INTO v_reserva FROM reservas
    WHERE mp_external_reference = p_external_reference
    FOR UPDATE;

  IF NOT FOUND THEN
    resultado := 'reserva_no_encontrada';
    reserva_id := NULL; numero := NULL; estado_nuevo := NULL;
    RETURN NEXT; RETURN;
  END IF;

  IF p_payment_status IN ('refunded', 'charged_back') THEN
    IF v_reserva.estado = 'confirmada' THEN
      IF p_amount_cents IS NULL OR p_amount_cents >= v_reserva.precio_total_clp THEN
        UPDATE reservas SET
          estado = 'cancelada',
          mp_payment_id = p_payment_id,
          mp_payment_status = p_payment_status,
          updated_at = NOW()
        WHERE id = v_reserva.id
        RETURNING * INTO v_reserva;

        INSERT INTO reembolsos (reserva_id, mp_payment_id, monto_clp, motivo, estado)
        VALUES (
          v_reserva.id,
          p_payment_id,
          COALESCE(p_amount_cents, v_reserva.precio_total_clp),
          p_payment_status,
          'registrado'
        );

        resultado := CASE WHEN p_payment_status = 'charged_back' THEN 'contracargo' ELSE 'reembolsada' END;
        reserva_id := v_reserva.id; numero := v_reserva.numero; estado_nuevo := 'cancelada';
        RETURN NEXT; RETURN;
      ELSE
        INSERT INTO reembolsos (reserva_id, mp_payment_id, monto_clp, motivo, estado)
        VALUES (v_reserva.id, p_payment_id, p_amount_cents, 'parcial_' || p_payment_status, 'registrado');

        UPDATE reservas SET
          mp_payment_status = p_payment_status,
          updated_at = NOW()
        WHERE id = v_reserva.id;

        resultado := 'reembolso_parcial';
        reserva_id := v_reserva.id; numero := v_reserva.numero; estado_nuevo := v_reserva.estado;
        RETURN NEXT; RETURN;
      END IF;
    END IF;

    IF v_reserva.estado = 'pendiente' THEN
      UPDATE reservas SET
        estado = 'cancelada',
        mp_payment_id = p_payment_id,
        mp_payment_status = p_payment_status,
        updated_at = NOW()
      WHERE id = v_reserva.id
      RETURNING * INTO v_reserva;
      resultado := p_payment_status;
      reserva_id := v_reserva.id; numero := v_reserva.numero; estado_nuevo := 'cancelada';
      RETURN NEXT; RETURN;
    END IF;

    resultado := p_payment_status;
    reserva_id := v_reserva.id; numero := v_reserva.numero; estado_nuevo := v_reserva.estado;
    RETURN NEXT; RETURN;
  END IF;

  IF v_reserva.estado = 'confirmada' AND v_reserva.mp_payment_id = p_payment_id THEN
    resultado := 'ya_confirmada';
    reserva_id := v_reserva.id; numero := v_reserva.numero; estado_nuevo := 'confirmada';
    RETURN NEXT; RETURN;
  END IF;

  IF v_reserva.estado = 'confirmada' AND p_payment_status = 'approved' THEN
    UPDATE reservas SET
      pago_inconsistente = TRUE,
      updated_at = NOW()
    WHERE id = v_reserva.id;
    resultado := 'ya_confirmada_otro_pago';
    reserva_id := v_reserva.id; numero := v_reserva.numero; estado_nuevo := 'confirmada';
    RETURN NEXT; RETURN;
  END IF;

  IF p_payment_status = 'approved' THEN
    IF upper(COALESCE(p_currency, 'CLP')) <> 'CLP' THEN
      UPDATE reservas SET pago_inconsistente = TRUE, mp_payment_id = p_payment_id,
        mp_payment_status = p_payment_status, updated_at = NOW()
      WHERE id = v_reserva.id;
      resultado := 'moneda_invalida';
      reserva_id := v_reserva.id; numero := v_reserva.numero; estado_nuevo := v_reserva.estado;
      RETURN NEXT; RETURN;
    END IF;

    IF p_amount_cents IS NULL OR p_amount_cents <> v_reserva.precio_total_clp THEN
      UPDATE reservas SET pago_inconsistente = TRUE, mp_payment_id = p_payment_id,
        mp_payment_status = p_payment_status, updated_at = NOW()
      WHERE id = v_reserva.id;
      resultado := 'monto_invalido';
      reserva_id := v_reserva.id; numero := v_reserva.numero; estado_nuevo := v_reserva.estado;
      RETURN NEXT; RETURN;
    END IF;

    IF v_reserva.estado IN ('expirada', 'cancelada')
       OR (v_reserva.estado = 'pendiente' AND v_reserva.expira_at IS NOT NULL AND v_reserva.expira_at < NOW()) THEN
      UPDATE reservas SET pago_huerfano = TRUE, mp_payment_id = p_payment_id,
        mp_payment_status = p_payment_status, updated_at = NOW()
      WHERE id = v_reserva.id;
      resultado := 'pago_huerfano';
      reserva_id := v_reserva.id; numero := v_reserva.numero; estado_nuevo := v_reserva.estado;
      RETURN NEXT; RETURN;
    END IF;

    IF v_reserva.estado = 'pendiente' THEN
      UPDATE reservas SET estado = 'confirmada', mp_payment_id = p_payment_id,
        mp_payment_status = p_payment_status, expira_at = NULL, updated_at = NOW()
      WHERE id = v_reserva.id RETURNING * INTO v_reserva;
      resultado := 'confirmada';
      reserva_id := v_reserva.id; numero := v_reserva.numero; estado_nuevo := 'confirmada';
      RETURN NEXT; RETURN;
    END IF;
  END IF;

  UPDATE reservas SET
    mp_payment_id = COALESCE(p_payment_id, mp_payment_id),
    mp_payment_status = p_payment_status,
    updated_at = NOW()
  WHERE id = v_reserva.id;

  IF p_payment_status IN ('rejected', 'cancelled') AND v_reserva.estado = 'pendiente' THEN
    UPDATE reservas SET estado = 'cancelada', updated_at = NOW()
    WHERE id = v_reserva.id RETURNING * INTO v_reserva;
    resultado := p_payment_status;
  ELSE
    resultado := 'actualizado';
  END IF;

  reserva_id := v_reserva.id; numero := v_reserva.numero; estado_nuevo := v_reserva.estado;
  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION confirmar_pago FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION confirmar_pago FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION confirmar_pago TO service_role;

-- U-3: privacidad
DROP POLICY IF EXISTS "productos_select_public" ON productos;
REVOKE ALL ON TABLE productos FROM anon, authenticated;
GRANT SELECT ON productos_publicos TO anon, authenticated;

ALTER TABLE rate_limit_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE rate_limit_buckets FROM anon, authenticated;

REVOKE EXECUTE ON FUNCTION check_rate_limit FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION check_rate_limit FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION check_rate_limit TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;

CREATE OR REPLACE FUNCTION check_rate_limit(
  p_key TEXT, p_max INTEGER, p_window_seconds INTEGER
)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_hits INTEGER; v_start TIMESTAMPTZ;
BEGIN
  INSERT INTO rate_limit_buckets (bucket_key, hits, window_start)
  VALUES (p_key, 1, NOW())
  ON CONFLICT (bucket_key) DO NOTHING;

  SELECT hits, window_start INTO v_hits, v_start
  FROM rate_limit_buckets WHERE bucket_key = p_key FOR UPDATE;

  IF v_start < NOW() - (p_window_seconds || ' seconds')::interval THEN
    UPDATE rate_limit_buckets SET hits = 1, window_start = NOW() WHERE bucket_key = p_key;
    RETURN TRUE;
  END IF;

  IF v_hits >= p_max THEN
    RETURN FALSE;
  END IF;

  UPDATE rate_limit_buckets SET hits = hits + 1 WHERE bucket_key = p_key;
  RETURN TRUE;
END;
$$;

REVOKE EXECUTE ON FUNCTION check_rate_limit FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION check_rate_limit FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION check_rate_limit TO service_role;

COMMIT;
