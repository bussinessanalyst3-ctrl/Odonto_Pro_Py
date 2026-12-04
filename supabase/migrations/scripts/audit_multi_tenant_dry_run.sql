-- =============================================================================
-- ODONTOPRO — AUDITORÍA MULTIEMPRESA EN MODO SIMULACIÓN (DRY-RUN / SOLO LECTURA)
-- NO MODIFICA NI BORRA NINGÚN DATO.
-- Ejecute este script en Supabase SQL Editor ANTES de aplicar la migración
-- 202612030010_multi_tenant_indexes_and_uniqueness.sql.
-- =============================================================================

-- 1) Resumen de conteos actuales por empresa (línea base antes/después)
SELECT
  o.id AS organization_id,
  o.code AS clinica_code,
  o.name AS clinica_name,
  (SELECT COUNT(*) FROM branches b WHERE b.organization_id = o.id) AS sucursales,
  (SELECT COUNT(*) FROM users u WHERE u.organization_id = o.id) AS usuarios,
  (SELECT COUNT(*) FROM patients p WHERE p.organization_id = o.id) AS pacientes,
  (SELECT COUNT(*) FROM services s WHERE s.organization_id = o.id AND s.deleted_at IS NULL) AS servicios_activos,
  (SELECT COUNT(*) FROM quotes q WHERE q.organization_id = o.id) AS presupuestos,
  (SELECT COUNT(*) FROM treatments t WHERE t.organization_id = o.id) AS tratamientos,
  (SELECT COUNT(*) FROM appointments a WHERE a.organization_id = o.id) AS citas,
  (SELECT COUNT(*) FROM payments pay WHERE pay.organization_id = o.id AND pay.status <> 'ANULADO') AS cobros_validos,
  COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.organization_id = o.id AND pay.status <> 'ANULADO'), 0) AS total_cobrado_pyg,
  COALESCE((SELECT SUM(t.balance_due) FROM treatments t WHERE t.organization_id = o.id), 0) AS saldo_pendiente_pyg
FROM organizations o
ORDER BY o.created_at;

-- 2) Registros huérfanos sin organization_id (audit_logs es la única tabla nullable)
SELECT 'audit_logs_sin_org' AS verificacion, COUNT(*) AS cantidad
FROM audit_logs
WHERE organization_id IS NULL;

-- 3) Relaciones cruzadas entre empresas (debe devolver 0 en todos los casos)
SELECT 'appointments_vs_patient' AS relacion_cruzada, COUNT(*) AS cantidad
FROM appointments a
JOIN patients p ON p.id = a.patient_id
WHERE a.organization_id <> p.organization_id
UNION ALL
SELECT 'appointments_vs_branch', COUNT(*)
FROM appointments a
JOIN branches b ON b.id = a.branch_id
WHERE a.organization_id <> b.organization_id
UNION ALL
SELECT 'appointments_vs_doctor', COUNT(*)
FROM appointments a
JOIN users u ON u.id = a.odontologist_id
WHERE a.organization_id <> u.organization_id
UNION ALL
SELECT 'quotes_vs_patient', COUNT(*)
FROM quotes q
JOIN patients p ON p.id = q.patient_id
WHERE q.organization_id <> p.organization_id
UNION ALL
SELECT 'quotes_vs_branch', COUNT(*)
FROM quotes q
JOIN branches b ON b.id = q.branch_id
WHERE q.organization_id <> b.organization_id
UNION ALL
SELECT 'treatments_vs_patient', COUNT(*)
FROM treatments t
JOIN patients p ON p.id = t.patient_id
WHERE t.organization_id <> p.organization_id
UNION ALL
SELECT 'treatments_vs_branch', COUNT(*)
FROM treatments t
JOIN branches b ON b.id = t.branch_id
WHERE t.organization_id <> b.organization_id
UNION ALL
SELECT 'payments_vs_patient', COUNT(*)
FROM payments pay
JOIN patients p ON p.id = pay.patient_id
WHERE pay.organization_id <> p.organization_id
UNION ALL
SELECT 'payments_vs_treatment', COUNT(*)
FROM payments pay
JOIN treatments t ON t.id = pay.treatment_id
WHERE pay.treatment_id IS NOT NULL AND pay.organization_id <> t.organization_id
UNION ALL
SELECT 'clinical_records_vs_patient', COUNT(*)
FROM clinical_records cr
JOIN patients p ON p.id = cr.patient_id
WHERE cr.organization_id <> p.organization_id
UNION ALL
SELECT 'patients_vs_primary_branch', COUNT(*)
FROM patients p
JOIN branches b ON b.id = p.primary_branch_id
WHERE p.primary_branch_id IS NOT NULL AND p.organization_id <> b.organization_id
UNION ALL
SELECT 'user_branches_vs_user', COUNT(*)
FROM user_branches ub
JOIN users u ON u.id = ub.user_id
JOIN branches b ON b.id = ub.branch_id
WHERE u.organization_id <> b.organization_id;

-- 4) Verificar duplicados potenciales ANTES de crear índices únicos por empresa
SELECT 'dup_services_code' AS tipo, organization_id, code AS valor, COUNT(*) AS repeticiones
FROM services
WHERE code IS NOT NULL AND deleted_at IS NULL
GROUP BY organization_id, code
HAVING COUNT(*) > 1
UNION ALL
SELECT 'dup_quotes_number', organization_id, quote_number, COUNT(*)
FROM quotes
GROUP BY organization_id, quote_number
HAVING COUNT(*) > 1
UNION ALL
SELECT 'dup_insurance_claims_number', organization_id, claim_number, COUNT(*)
FROM insurance_claims
GROUP BY organization_id, claim_number
HAVING COUNT(*) > 1;
