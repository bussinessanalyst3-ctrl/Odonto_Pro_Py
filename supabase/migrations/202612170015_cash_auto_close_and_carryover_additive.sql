-- Migración 100% aditiva y retrocompatible:
-- Cierre automático de caja (sin arqueo físico), retiro al cierre, arrastre de saldo
-- y trazabilidad de ajustes manuales al fondo de apertura.

ALTER TABLE cash_registers
  ADD COLUMN IF NOT EXISTS closure_type VARCHAR(30) NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN IF NOT EXISTS withdrawal_amount BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS carryover_amount BIGINT,
  ADD COLUMN IF NOT EXISTS carryover_source_register_id UUID REFERENCES cash_registers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS opening_adjusted BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS opening_adjustment_reason TEXT,
  ADD COLUMN IF NOT EXISTS auto_closed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS auto_closed_responsible_user_id UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_cash_registers_branch_status_closed
  ON cash_registers (branch_id, status, closed_at DESC);
