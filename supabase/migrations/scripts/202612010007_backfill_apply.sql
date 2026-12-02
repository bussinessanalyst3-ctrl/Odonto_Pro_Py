-- ============================================================================
-- APLICACIÓN TRANSACCIONAL E IDEMPOTENTE DEL RELLENADO DE CÓDIGOS CORTOS
-- Archivo: supabase/migrations/scripts/202612010007_backfill_apply.sql
--
-- PRE-REQUISITOS:
--   1. Haber realizado respaldo (backup) previo de Supabase.
--   2. Haber ejecutado 202612010007_short_entity_codes.sql.
--   3. Haber revisado la salida de 202612010007_backfill_dry_run.sql.
--
-- GARANTÍAS:
--   - Solo rellena filas donde el código nuevo es NULL (nunca sobreescribe
--     códigos ya asignados ni altera montos, fechas, saldos ni UUIDs).
--   - Asigna los códigos en orden cronológico (created_at ASC, id ASC) por clínica.
--   - Actualiza org_entity_sequences al último correlativo asignado (incluyendo QUOTE).
-- ============================================================================

BEGIN;

-- 1. Rellenar patients.patient_code (PAC-0001...)
WITH max_existing AS (
  SELECT
    p.organization_id,
    GREATEST(
      COALESCE(MAX(CASE WHEN p.patient_code ~ '^PAC-[0-9]+$' THEN SUBSTRING(p.patient_code FROM 5)::bigint END), 0),
      COALESCE(MAX(s.last_sequence), 0)
    ) AS base_seq
  FROM patients p
  LEFT JOIN org_entity_sequences s
    ON s.organization_id = p.organization_id AND s.entity_type = 'PATIENT'
  GROUP BY p.organization_id
),
ranked AS (
  SELECT
    p.id,
    'PAC-' || LPAD(
      (COALESCE(m.base_seq, 0) + ROW_NUMBER() OVER (PARTITION BY p.organization_id ORDER BY p.created_at ASC, p.id ASC))::text,
      4,
      '0'
    ) AS new_code
  FROM patients p
  LEFT JOIN max_existing m ON m.organization_id = p.organization_id
  WHERE p.patient_code IS NULL
)
UPDATE patients target
SET patient_code = ranked.new_code
FROM ranked
WHERE target.id = ranked.id
  AND target.patient_code IS NULL;

-- 2. Rellenar treatments.treatment_code (TRA-0001...)
WITH max_existing AS (
  SELECT
    t.organization_id,
    GREATEST(
      COALESCE(MAX(CASE WHEN t.treatment_code ~ '^TRA-[0-9]+$' THEN SUBSTRING(t.treatment_code FROM 5)::bigint END), 0),
      COALESCE(MAX(s.last_sequence), 0)
    ) AS base_seq
  FROM treatments t
  LEFT JOIN org_entity_sequences s
    ON s.organization_id = t.organization_id AND s.entity_type = 'TREATMENT'
  GROUP BY t.organization_id
),
ranked AS (
  SELECT
    t.id,
    'TRA-' || LPAD(
      (COALESCE(m.base_seq, 0) + ROW_NUMBER() OVER (PARTITION BY t.organization_id ORDER BY t.created_at ASC, t.id ASC))::text,
      4,
      '0'
    ) AS new_code
  FROM treatments t
  LEFT JOIN max_existing m ON m.organization_id = t.organization_id
  WHERE t.treatment_code IS NULL
)
UPDATE treatments target
SET treatment_code = ranked.new_code
FROM ranked
WHERE target.id = ranked.id
  AND target.treatment_code IS NULL;

-- 3. Rellenar appointments.appointment_code (CIT-0001...)
WITH max_existing AS (
  SELECT
    a.organization_id,
    GREATEST(
      COALESCE(MAX(CASE WHEN a.appointment_code ~ '^CIT-[0-9]+$' THEN SUBSTRING(a.appointment_code FROM 5)::bigint END), 0),
      COALESCE(MAX(s.last_sequence), 0)
    ) AS base_seq
  FROM appointments a
  LEFT JOIN org_entity_sequences s
    ON s.organization_id = a.organization_id AND s.entity_type = 'APPOINTMENT'
  GROUP BY a.organization_id
),
ranked AS (
  SELECT
    a.id,
    'CIT-' || LPAD(
      (COALESCE(m.base_seq, 0) + ROW_NUMBER() OVER (PARTITION BY a.organization_id ORDER BY a.created_at ASC, a.id ASC))::text,
      4,
      '0'
    ) AS new_code
  FROM appointments a
  LEFT JOIN max_existing m ON m.organization_id = a.organization_id
  WHERE a.appointment_code IS NULL
)
UPDATE appointments target
SET appointment_code = ranked.new_code
FROM ranked
WHERE target.id = ranked.id
  AND target.appointment_code IS NULL;

-- 4. Rellenar clinical_records.record_code (EVO-0001...)
WITH max_existing AS (
  SELECT
    c.organization_id,
    GREATEST(
      COALESCE(MAX(CASE WHEN c.record_code ~ '^EVO-[0-9]+$' THEN SUBSTRING(c.record_code FROM 5)::bigint END), 0),
      COALESCE(MAX(s.last_sequence), 0)
    ) AS base_seq
  FROM clinical_records c
  LEFT JOIN org_entity_sequences s
    ON s.organization_id = c.organization_id AND s.entity_type = 'CLINICAL_RECORD'
  GROUP BY c.organization_id
),
ranked AS (
  SELECT
    c.id,
    'EVO-' || LPAD(
      (COALESCE(m.base_seq, 0) + ROW_NUMBER() OVER (PARTITION BY c.organization_id ORDER BY c.created_at ASC, c.id ASC))::text,
      4,
      '0'
    ) AS new_code
  FROM clinical_records c
  LEFT JOIN max_existing m ON m.organization_id = c.organization_id
  WHERE c.record_code IS NULL
)
UPDATE clinical_records target
SET record_code = ranked.new_code
FROM ranked
WHERE target.id = ranked.id
  AND target.record_code IS NULL;

-- 5. Sincronizar org_entity_sequences con el máximo correlativo real de cada clínica
INSERT INTO org_entity_sequences (organization_id, entity_type, prefix, last_sequence, updated_at)
SELECT organization_id, 'PATIENT', 'PAC',
       COALESCE(MAX(CASE WHEN patient_code ~ '^PAC-[0-9]+$' THEN SUBSTRING(patient_code FROM 5)::bigint END), 0),
       NOW()
FROM patients
GROUP BY organization_id
ON CONFLICT (organization_id, entity_type) DO UPDATE SET
  last_sequence = GREATEST(org_entity_sequences.last_sequence, EXCLUDED.last_sequence),
  updated_at = NOW();

INSERT INTO org_entity_sequences (organization_id, entity_type, prefix, last_sequence, updated_at)
SELECT organization_id, 'TREATMENT', 'TRA',
       COALESCE(MAX(CASE WHEN treatment_code ~ '^TRA-[0-9]+$' THEN SUBSTRING(treatment_code FROM 5)::bigint END), 0),
       NOW()
FROM treatments
GROUP BY organization_id
ON CONFLICT (organization_id, entity_type) DO UPDATE SET
  last_sequence = GREATEST(org_entity_sequences.last_sequence, EXCLUDED.last_sequence),
  updated_at = NOW();

INSERT INTO org_entity_sequences (organization_id, entity_type, prefix, last_sequence, updated_at)
SELECT organization_id, 'APPOINTMENT', 'CIT',
       COALESCE(MAX(CASE WHEN appointment_code ~ '^CIT-[0-9]+$' THEN SUBSTRING(appointment_code FROM 5)::bigint END), 0),
       NOW()
FROM appointments
GROUP BY organization_id
ON CONFLICT (organization_id, entity_type) DO UPDATE SET
  last_sequence = GREATEST(org_entity_sequences.last_sequence, EXCLUDED.last_sequence),
  updated_at = NOW();

INSERT INTO org_entity_sequences (organization_id, entity_type, prefix, last_sequence, updated_at)
SELECT organization_id, 'CLINICAL_RECORD', 'EVO',
       COALESCE(MAX(CASE WHEN record_code ~ '^EVO-[0-9]+$' THEN SUBSTRING(record_code FROM 5)::bigint END), 0),
       NOW()
FROM clinical_records
GROUP BY organization_id
ON CONFLICT (organization_id, entity_type) DO UPDATE SET
  last_sequence = GREATEST(org_entity_sequences.last_sequence, EXCLUDED.last_sequence),
  updated_at = NOW();

-- Sincronizar QUOTE respetando todos los quote_number existentes sin modificarlos
INSERT INTO org_entity_sequences (organization_id, entity_type, prefix, last_sequence, updated_at)
SELECT organization_id, 'QUOTE', 'PRE',
       COALESCE(MAX(CASE WHEN quote_number ~ '^PRE-([0-9]{4}-)?[0-9]+$' THEN (REGEXP_MATCH(quote_number, '([0-9]+)$'))[1]::bigint END), 0),
       NOW()
FROM quotes
GROUP BY organization_id
ON CONFLICT (organization_id, entity_type) DO UPDATE SET
  last_sequence = GREATEST(org_entity_sequences.last_sequence, EXCLUDED.last_sequence),
  updated_at = NOW();

COMMIT;

-- 6. VERIFICACIÓN POST-RELLENADO (comparar fila a fila contra el baseline del dry-run)
SELECT 'patients' AS tabla, COUNT(*) AS filas, COUNT(patient_code) AS con_codigo, 0::bigint AS monto_total_pyg, 0::bigint AS saldo_pyg
FROM patients
UNION ALL
SELECT 'appointments', COUNT(*), COUNT(appointment_code), 0::bigint, 0::bigint
FROM appointments
UNION ALL
SELECT 'clinical_records', COUNT(*), COUNT(record_code), 0::bigint, 0::bigint
FROM clinical_records
UNION ALL
SELECT 'treatments', COUNT(*), COUNT(treatment_code), COALESCE(SUM(total_amount), 0)::bigint, COALESCE(SUM(balance_due), 0)::bigint
FROM treatments
UNION ALL
SELECT 'quotes', COUNT(*), COUNT(quote_number), COALESCE(SUM(final_amount), 0)::bigint, 0::bigint
FROM quotes
UNION ALL
SELECT 'payments_activos', COUNT(*), COUNT(receipt_number), COALESCE(SUM(amount), 0)::bigint, 0::bigint
FROM payments
WHERE status <> 'ANULADO';
