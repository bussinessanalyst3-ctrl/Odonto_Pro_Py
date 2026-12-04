-- =============================================================================
-- ODONTOPRO — MIGRACIÓN ESTRICTAMENTE ADITIVA (PUNTO 3: AISLAMIENTO MULTIEMPRESA)
-- =============================================================================
-- RECOMENDACIÓN OBLIGATORIA ANTES DE EJECUTAR:
--   1. Realice un respaldo (backup/snapshot) de su base de datos Supabase.
--   2. Ejecute primero `supabase/migrations/scripts/audit_multi_tenant_dry_run.sql`
--      para confirmar 0 duplicados en códigos de servicio, presupuestos y reclamos.
--
-- Esta migración SOLO crea índices (no altera ni elimina tablas ni datos).
-- =============================================================================

-- Índices compuestos por empresa para consultas y aislamiento eficiente
CREATE INDEX IF NOT EXISTS idx_dental_chairs_org_branch
  ON dental_chairs (organization_id, branch_id);

CREATE INDEX IF NOT EXISTS idx_appointments_org_date
  ON appointments (organization_id, appointment_date DESC);

CREATE INDEX IF NOT EXISTS idx_clinical_records_org_patient
  ON clinical_records (organization_id, patient_id);

CREATE INDEX IF NOT EXISTS idx_odontograms_org_patient
  ON odontograms (organization_id, patient_id);

CREATE INDEX IF NOT EXISTS idx_cash_registers_org_status
  ON cash_registers (organization_id, status);

CREATE INDEX IF NOT EXISTS idx_employee_salaries_org
  ON employee_salaries (organization_id, employee_id);

CREATE INDEX IF NOT EXISTS idx_generated_commissions_org_period
  ON generated_commissions (organization_id, period_month);

CREATE INDEX IF NOT EXISTS idx_staff_payments_org_date
  ON staff_payments (organization_id, payment_date DESC);

-- Restricciones de unicidad estrictamente por empresa (nunca globales)
CREATE UNIQUE INDEX IF NOT EXISTS idx_services_org_code_unique
  ON services (organization_id, code)
  WHERE code IS NOT NULL AND deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_quotes_org_number_unique
  ON quotes (organization_id, quote_number);

CREATE UNIQUE INDEX IF NOT EXISTS idx_insurance_claims_org_number_unique
  ON insurance_claims (organization_id, claim_number);
