-- ============================================================================
-- SIMULACIÓN (DRY-RUN, 100% SOLO LECTURA) DE RELLENADO DE CÓDIGOS CORTOS
-- Archivo: supabase/migrations/scripts/202612010007_backfill_dry_run.sql
--
-- IMPORTANTE:
--   - Este script NO ejecuta ningún UPDATE, INSERT ni DELETE.
--   - Ejecutar DESPUÉS de aplicar 202612010007_short_entity_codes.sql (solo DDL).
--   - Muestra:
--       (A) Totales base actuales para comparación antes vs. después.
--       (B) Resumen por clínica y tabla de cuántos registros recibirán código.
--       (C) Muestra de los primeros códigos que se asignarían en orden (created_at, id).
-- ============================================================================

-- (A) SNAPSHOT BASELINE DE CONTEOS Y TOTALES FINANCIEROS (ANTES DEL RELLENADO)
SELECT 'patients' AS tabla, COUNT(*) AS filas, 0::bigint AS monto_total_pyg, 0::bigint AS saldo_pyg
FROM patients
UNION ALL
SELECT 'appointments', COUNT(*), 0::bigint, 0::bigint
FROM appointments
UNION ALL
SELECT 'clinical_records', COUNT(*), 0::bigint, 0::bigint
FROM clinical_records
UNION ALL
SELECT 'treatments', COUNT(*), COALESCE(SUM(total_amount), 0)::bigint, COALESCE(SUM(balance_due), 0)::bigint
FROM treatments
UNION ALL
SELECT 'quotes', COUNT(*), COALESCE(SUM(final_amount), 0)::bigint, 0::bigint
FROM quotes
UNION ALL
SELECT 'payments_activos', COUNT(*), COALESCE(SUM(amount), 0)::bigint, 0::bigint
FROM payments
WHERE status <> 'ANULADO';

-- (B) RESUMEN POR CLÍNICA DE REGISTROS CON Y SIN CÓDIGO CORTO
WITH summary AS (
  SELECT
    o.code AS clinica,
    'patients (PAC-)' AS entidad,
    COUNT(p.id) AS total_registros,
    COUNT(p.patient_code) AS ya_con_codigo,
    COUNT(p.id) - COUNT(p.patient_code) AS pendientes_rellenar
  FROM organizations o
  LEFT JOIN patients p ON p.organization_id = o.id
  GROUP BY o.code

  UNION ALL

  SELECT
    o.code,
    'treatments (TRA-)',
    COUNT(t.id),
    COUNT(t.treatment_code),
    COUNT(t.id) - COUNT(t.treatment_code)
  FROM organizations o
  LEFT JOIN treatments t ON t.organization_id = o.id
  GROUP BY o.code

  UNION ALL

  SELECT
    o.code,
    'appointments (CIT-)',
    COUNT(a.id),
    COUNT(a.appointment_code),
    COUNT(a.id) - COUNT(a.appointment_code)
  FROM organizations o
  LEFT JOIN appointments a ON a.organization_id = o.id
  GROUP BY o.code

  UNION ALL

  SELECT
    o.code,
    'clinical_records (EVO-)',
    COUNT(c.id),
    COUNT(c.record_code),
    COUNT(c.id) - COUNT(c.record_code)
  FROM organizations o
  LEFT JOIN clinical_records c ON c.organization_id = o.id
  GROUP BY o.code
)
SELECT * FROM summary
ORDER BY clinica, entidad;

-- (C) PREVISUALIZACIÓN DE ASIGNACIÓN EN ORDEN CRONOLÓGICO (PRIMEROS 25 POR ENTIDAD)
WITH max_pac AS (
  SELECT
    organization_id,
    COALESCE(MAX(CASE WHEN patient_code ~ '^PAC-[0-9]+$' THEN SUBSTRING(patient_code FROM 5)::bigint END), 0) AS base_seq
  FROM patients
  GROUP BY organization_id
),
preview_pac AS (
  SELECT
    'PATIENT' AS entidad,
    p.organization_id,
    p.id,
    'PAC-' || LPAD((COALESCE(m.base_seq, 0) + ROW_NUMBER() OVER (PARTITION BY p.organization_id ORDER BY p.created_at ASC, p.id ASC))::text, 4, '0') AS codigo_simulado,
    p.created_at,
    ROW_NUMBER() OVER (PARTITION BY p.organization_id ORDER BY p.created_at ASC, p.id ASC) AS rn
  FROM patients p
  LEFT JOIN max_pac m ON m.organization_id = p.organization_id
  WHERE p.patient_code IS NULL
),
max_tra AS (
  SELECT
    organization_id,
    COALESCE(MAX(CASE WHEN treatment_code ~ '^TRA-[0-9]+$' THEN SUBSTRING(treatment_code FROM 5)::bigint END), 0) AS base_seq
  FROM treatments
  GROUP BY organization_id
),
preview_tra AS (
  SELECT
    'TREATMENT' AS entidad,
    t.organization_id,
    t.id,
    'TRA-' || LPAD((COALESCE(m.base_seq, 0) + ROW_NUMBER() OVER (PARTITION BY t.organization_id ORDER BY t.created_at ASC, t.id ASC))::text, 4, '0') AS codigo_simulado,
    t.created_at,
    ROW_NUMBER() OVER (PARTITION BY t.organization_id ORDER BY t.created_at ASC, t.id ASC) AS rn
  FROM treatments t
  LEFT JOIN max_tra m ON m.organization_id = t.organization_id
  WHERE t.treatment_code IS NULL
),
max_cit AS (
  SELECT
    organization_id,
    COALESCE(MAX(CASE WHEN appointment_code ~ '^CIT-[0-9]+$' THEN SUBSTRING(appointment_code FROM 5)::bigint END), 0) AS base_seq
  FROM appointments
  GROUP BY organization_id
),
preview_cit AS (
  SELECT
    'APPOINTMENT' AS entidad,
    a.organization_id,
    a.id,
    'CIT-' || LPAD((COALESCE(m.base_seq, 0) + ROW_NUMBER() OVER (PARTITION BY a.organization_id ORDER BY a.created_at ASC, a.id ASC))::text, 4, '0') AS codigo_simulado,
    a.created_at,
    ROW_NUMBER() OVER (PARTITION BY a.organization_id ORDER BY a.created_at ASC, a.id ASC) AS rn
  FROM appointments a
  LEFT JOIN max_cit m ON m.organization_id = a.organization_id
  WHERE a.appointment_code IS NULL
),
max_evo AS (
  SELECT
    organization_id,
    COALESCE(MAX(CASE WHEN record_code ~ '^EVO-[0-9]+$' THEN SUBSTRING(record_code FROM 5)::bigint END), 0) AS base_seq
  FROM clinical_records
  GROUP BY organization_id
),
preview_evo AS (
  SELECT
    'CLINICAL_RECORD' AS entidad,
    c.organization_id,
    c.id,
    'EVO-' || LPAD((COALESCE(m.base_seq, 0) + ROW_NUMBER() OVER (PARTITION BY c.organization_id ORDER BY c.created_at ASC, c.id ASC))::text, 4, '0') AS codigo_simulado,
    c.created_at,
    ROW_NUMBER() OVER (PARTITION BY c.organization_id ORDER BY c.created_at ASC, c.id ASC) AS rn
  FROM clinical_records c
  LEFT JOIN max_evo m ON m.organization_id = c.organization_id
  WHERE c.record_code IS NULL
)
SELECT entidad, organization_id, id, codigo_simulado, created_at
FROM (
  SELECT * FROM preview_pac WHERE rn <= 25
  UNION ALL
  SELECT * FROM preview_tra WHERE rn <= 25
  UNION ALL
  SELECT * FROM preview_cit WHERE rn <= 25
  UNION ALL
  SELECT * FROM preview_evo WHERE rn <= 25
) t
ORDER BY entidad, organization_id, codigo_simulado;
