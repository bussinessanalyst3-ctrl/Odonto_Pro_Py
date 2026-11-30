-- ============================================================================
-- MIGRACIÓN ADITIVA: Numeración correlativa atómica de Recibos de Pago internos
-- por sucursal + campo opcional de factura externa (sin tocar datos históricos)
-- ============================================================================

-- 1. Tabla de secuencias atómicas de recibos por organización y sucursal
CREATE TABLE IF NOT EXISTS branch_receipt_sequences (
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  branch_prefix VARCHAR(16) NOT NULL,
  last_sequence BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, branch_id)
);

-- 2. Campo aditivo opcional para referencia de factura emitida fuera del sistema
--    (separado de la columna legacy invoice_number para no mezclar datos ficticios previos)
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS external_invoice_number VARCHAR(60);

-- 3. Unicidad global de número de recibo por organización (incluye recibos ANULADOS
--    para garantizar que un número anulado nunca vuelva a reutilizarse)
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_org_receipt_all
  ON payments (organization_id, receipt_number);
