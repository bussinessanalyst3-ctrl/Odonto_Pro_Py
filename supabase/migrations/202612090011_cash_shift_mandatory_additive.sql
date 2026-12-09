-- ============================================================================
-- MIGRACIÓN ADITIVA (AJUSTE 1 — CAJA OBLIGATORIA)
-- NO destruye ni modifica datos existentes.
-- Los cobros históricos previos conservan cash_register_id = NULL ("Histórico").
-- IMPORTANTE: Hacer respaldo previo de Supabase antes de aplicar en producción.
-- ============================================================================

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS cash_register_id UUID REFERENCES cash_registers(id) ON DELETE RESTRICT;

ALTER TABLE cash_movements
  ADD COLUMN IF NOT EXISTS reversed_payment_id UUID REFERENCES payments(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS reversal_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_payments_org_branch_cash_register
  ON payments (organization_id, branch_id, cash_register_id);

CREATE INDEX IF NOT EXISTS idx_cash_movements_reversed_payment_id
  ON cash_movements (reversed_payment_id)
  WHERE reversed_payment_id IS NOT NULL;
