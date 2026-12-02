-- ============================================================================
-- MIGRACIÓN SQL ADITIVA (ETAPA 1): Códigos cortos legibles por clínica
-- Versión: 202612010007_short_entity_codes.sql
--
-- REGLAS CUMPLIDAS:
--   - NO modifica ni altera ninguna llave primaria o foránea UUID existente.
--   - NO borra ni reescribe datos existentes.
--   - Agrega tabla atómica org_entity_sequences (con RLS y bloqueo a anon/authenticated).
--   - Agrega columnas nullable: patients.patient_code, treatments.treatment_code,
--     appointments.appointment_code y clinical_records.record_code.
--   - Crea índices únicos parciales por organización (garantiza unicidad y no
--     reutilización incluso para registros anulados/eliminados lógicamente).
--
-- RECOMENDACIÓN:
--   1. Realice un respaldo (backup) de Supabase antes de aplicar en producción.
--   2. Pruebe primero en un entorno de prueba/staging.
--   3. Luego ejecute el script de simulación (dry-run):
--        supabase/migrations/scripts/202612010007_backfill_dry_run.sql
--      y solo tras verificar los resultados aplique el rellenado:
--        supabase/migrations/scripts/202612010007_backfill_apply.sql
-- ============================================================================

-- 1. Tabla de secuencias atómicas por organización y entidad (concurrencia segura)
CREATE TABLE IF NOT EXISTS org_entity_sequences (
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  entity_type VARCHAR(32) NOT NULL,
  prefix VARCHAR(16) NOT NULL,
  last_sequence BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, entity_type),
  CONSTRAINT org_entity_sequences_type_check CHECK (
    entity_type IN ('PATIENT', 'TREATMENT', 'APPOINTMENT', 'CLINICAL_RECORD', 'QUOTE')
  ),
  CONSTRAINT org_entity_sequences_non_negative CHECK (last_sequence >= 0)
);

-- Blindaje Supabase: la tabla de contadores solo es accesible por el backend (service/postgres)
ALTER TABLE org_entity_sequences ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_direct_org_entity_sequences ON org_entity_sequences;
CREATE POLICY deny_direct_org_entity_sequences ON org_entity_sequences USING (FALSE);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE org_entity_sequences FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE org_entity_sequences FROM authenticated;
  END IF;
END $$;

-- 2. Columnas aditivas para códigos cortos legibles (sin alterar UUIDs ni datos previos)
ALTER TABLE patients
  ADD COLUMN IF NOT EXISTS patient_code VARCHAR(30);

ALTER TABLE treatments
  ADD COLUMN IF NOT EXISTS treatment_code VARCHAR(30);

ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS appointment_code VARCHAR(30);

ALTER TABLE clinical_records
  ADD COLUMN IF NOT EXISTS record_code VARCHAR(30);

-- 3. Índices únicos parciales por organización (incluyen registros inactivos/anulados/borrados lógicamente)
CREATE UNIQUE INDEX IF NOT EXISTS uq_patients_org_patient_code
  ON patients (organization_id, patient_code)
  WHERE patient_code IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_treatments_org_treatment_code
  ON treatments (organization_id, treatment_code)
  WHERE treatment_code IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_appointments_org_appointment_code
  ON appointments (organization_id, appointment_code)
  WHERE appointment_code IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_clinical_records_org_record_code
  ON clinical_records (organization_id, record_code)
  WHERE record_code IS NOT NULL;
