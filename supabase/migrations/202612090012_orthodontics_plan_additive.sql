-- ============================================================================
-- MIGRACIÓN ADITIVA (AJUSTE 2 — PLAN DE ORTODONCIA Y TABLA DE CUOTAS)
-- NO destruye ni modifica datos existentes.
-- Los tratamientos existentes heredan plan_category = 'GENERAL' y has_agreed_total = TRUE.
-- IMPORTANTE: Hacer respaldo previo de Supabase antes de aplicar en producción.
-- ============================================================================

ALTER TABLE treatments
  ADD COLUMN IF NOT EXISTS plan_category VARCHAR(25) NOT NULL DEFAULT 'GENERAL',
  ADD COLUMN IF NOT EXISTS orthodontics_payment_mode VARCHAR(25),
  ADD COLUMN IF NOT EXISTS orthodontics_appliance VARCHAR(150),
  ADD COLUMN IF NOT EXISTS orthodontics_due_day INTEGER,
  ADD COLUMN IF NOT EXISTS has_agreed_total BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS treatment_installments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  treatment_id UUID NOT NULL REFERENCES treatments(id) ON DELETE RESTRICT,
  patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
  installment_number INTEGER NOT NULL,
  due_date DATE NOT NULL,
  expected_amount BIGINT NOT NULL,
  paid_amount BIGINT NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (treatment_id, installment_number)
);

CREATE INDEX IF NOT EXISTS idx_treatment_installments_org_treatment
  ON treatment_installments (organization_id, treatment_id, installment_number);

CREATE INDEX IF NOT EXISTS idx_treatment_installments_org_patient
  ON treatment_installments (organization_id, patient_id);

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS treatment_installment_id UUID REFERENCES treatment_installments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS installment_allocations JSONB;

-- Blindaje Supabase: tabla de cuotas accesible exclusivamente vía backend autenticado
ALTER TABLE treatment_installments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_direct_treatment_installments ON treatment_installments;
CREATE POLICY deny_direct_treatment_installments ON treatment_installments USING (FALSE);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE treatment_installments FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE treatment_installments FROM authenticated;
  END IF;
END $$;
