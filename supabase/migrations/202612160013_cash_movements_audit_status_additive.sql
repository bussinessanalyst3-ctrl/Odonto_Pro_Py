-- ============================================================================
-- MIGRACIÓN ADITIVA: AUDITORÍA, EDICIÓN Y ANULACIÓN LÓGICA EN cash_movements
-- ============================================================================
-- Reglas aplicadas:
-- 1. Estrictamente ADITIVA: no elimina ni modifica columnas ni registros previos.
-- 2. Todos los movimientos históricos heredan status = 'ACTIVO' automáticamente.
-- 3. Idempotente (IF NOT EXISTS) para ejecutar de forma segura en Supabase SQL Editor.
-- ============================================================================

ALTER TABLE cash_movements
  ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'ACTIVO',
  ADD COLUMN IF NOT EXISTS annulled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS annulled_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS annulled_reason TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_cash_movements_register_status
  ON cash_movements (cash_register_id, status);
