-- ============================================================================
-- MIGRACIÓN SQL ADITIVA (ETAPA 3): Vistas limpias de reporte (rep_*)
-- Versión: 202612010008_reporting_views_rep.sql
--
-- OBJETIVO:
--   Crear vistas de solo lectura en español para análisis, exportación y BI
--   (Power BI / Excel), mostrando únicamente códigos cortos legibles y nombres
--   resueltos (cero columnas UUID expuestas), con fechas/horas en zona horaria
--   de Paraguay (America/Asuncion) y filtrado directo por clínica.
--
-- REGLAS CUMPLIDAS:
--   - 100% ADITIVA: NO altera ninguna tabla base, columna, PK/FK ni dato.
--   - LEFT JOIN en todas las relaciones opcionales para conservar conteos y
--     totales exactos 1:1 respecto a las tablas base.
--   - WITH (security_invoker = true) en todas las vistas (PostgreSQL 15+ / Supabase).
--   - Acceso revocado explícitamente a PUBLIC, anon y authenticated para que
--     ninguna vista rep_* quede expuesta en la API pública de Supabase.
--
-- REQUISITOS PREVIOS:
--   - Haber ejecutado la migración de Etapa 1:
--       supabase/migrations/202612010007_short_entity_codes.sql
--   - Recomendado: realizar respaldo (backup) de Supabase y probar primero en
--     un entorno de prueba/staging antes de aplicar en producción.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. rep_pacientes — Padrón limpio de pacientes por clínica y sucursal
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.rep_pacientes
WITH (security_invoker = true) AS
SELECT
  o.code AS codigo_clinica,
  o.name AS clinica,
  b.code AS codigo_sucursal,
  b.name AS sucursal,
  p.patient_code AS codigo_paciente,
  p.document_type AS tipo_documento,
  p.document_number AS documento,
  p.first_name AS nombre,
  p.last_name AS apellido,
  TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) AS paciente_completo,
  p.birth_date AS fecha_nacimiento,
  p.gender AS sexo,
  p.phone AS telefono,
  p.whatsapp AS whatsapp,
  p.email AS correo,
  p.department AS departamento,
  p.city AS ciudad,
  p.neighborhood AS barrio,
  p.blood_type AS grupo_sanguineo,
  COALESCE(p.modality, 'PARTICULAR') AS modalidad,
  ip.name AS plan_seguro,
  p.insurance_member_number AS numero_afiliado,
  adv.employee_code AS codigo_asesor,
  NULLIF(TRIM(CONCAT_WS(' ', adv.first_name, adv.last_name)), '') AS asesor_designado,
  COALESCE(
    NULLIF(TRIM(CONCAT_WS(' ', creator.first_name, creator.last_name)), ''),
    p.created_by_name_snapshot
  ) AS creado_por,
  p.status AS estado,
  (p.deleted_at IS NOT NULL) AS eliminado,
  (p.created_at AT TIME ZONE 'America/Asuncion')::date AS fecha_alta_py,
  (p.created_at AT TIME ZONE 'America/Asuncion') AS fecha_hora_alta_py,
  TO_CHAR(p.created_at AT TIME ZONE 'America/Asuncion', 'YYYY-MM') AS periodo_alta
FROM public.patients p
INNER JOIN public.organizations o ON o.id = p.organization_id
LEFT JOIN public.branches b ON b.id = p.primary_branch_id
LEFT JOIN public.insurance_plans ip ON ip.id = p.insurance_plan_id
LEFT JOIN public.employees adv ON adv.id = p.assigned_advisor_id
LEFT JOIN public.users creator ON creator.id = p.created_by_user_id;

COMMENT ON VIEW public.rep_pacientes IS
  'Vista de reporte de solo lectura de pacientes con códigos cortos (PAC-XXXX), nombres resueltos y hora America/Asuncion. Sin UUIDs expuestos.';

-- ----------------------------------------------------------------------------
-- 2. rep_citas — Agenda de turnos y asistencias
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.rep_citas
WITH (security_invoker = true) AS
SELECT
  o.code AS codigo_clinica,
  o.name AS clinica,
  b.code AS codigo_sucursal,
  b.name AS sucursal,
  a.appointment_code AS codigo_cita,
  a.appointment_date AS fecha_cita,
  TO_CHAR(a.start_time, 'HH24:MI') AS hora_inicio,
  TO_CHAR(a.end_time, 'HH24:MI') AS hora_fin,
  a.duration_min AS duracion_min,
  a.status AS estado,
  p.patient_code AS codigo_paciente,
  TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) AS paciente,
  p.document_number AS documento_paciente,
  NULLIF(TRIM(CONCAT_WS(' ', doc.first_name, doc.last_name)), '') AS profesional,
  doc.professional_license AS registro_profesional,
  dc.name AS sillon,
  srv.name AS servicio,
  a.reason AS motivo,
  a.cancellation_reason AS motivo_cancelacion,
  a.notes AS notas,
  NULLIF(TRIM(CONCAT_WS(' ', creator.first_name, creator.last_name)), '') AS creado_por,
  (a.created_at AT TIME ZONE 'America/Asuncion')::date AS fecha_creacion_py,
  (a.created_at AT TIME ZONE 'America/Asuncion') AS fecha_hora_creacion_py,
  TO_CHAR(a.appointment_date, 'YYYY-MM') AS periodo_cita
FROM public.appointments a
INNER JOIN public.organizations o ON o.id = a.organization_id
LEFT JOIN public.branches b ON b.id = a.branch_id
LEFT JOIN public.patients p ON p.id = a.patient_id
LEFT JOIN public.users doc ON doc.id = a.odontologist_id
LEFT JOIN public.dental_chairs dc ON dc.id = a.dental_chair_id
LEFT JOIN public.services srv ON srv.id = a.service_id
LEFT JOIN public.users creator ON creator.id = a.created_by;

COMMENT ON VIEW public.rep_citas IS
  'Vista de reporte de solo lectura de citas (CIT-XXXX) con paciente, profesional, sillón y servicio resueltos en hora America/Asuncion.';

-- ----------------------------------------------------------------------------
-- 3. rep_presupuestos — Presupuestos odontológicos en Guaraníes (PYG)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.rep_presupuestos
WITH (security_invoker = true) AS
SELECT
  o.code AS codigo_clinica,
  o.name AS clinica,
  b.code AS codigo_sucursal,
  b.name AS sucursal,
  q.quote_number AS numero_presupuesto,
  p.patient_code AS codigo_paciente,
  TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) AS paciente,
  p.document_number AS documento_paciente,
  NULLIF(TRIM(CONCAT_WS(' ', doc.first_name, doc.last_name)), '') AS profesional,
  doc.professional_license AS registro_profesional,
  CASE
    WHEN q.plan_id IS NOT NULL OR NULLIF(TRIM(COALESCE(q.plan_name, '')), '') IS NOT NULL
      THEN 'PLAN_SEGURO'
    ELSE 'PARTICULAR'
  END AS modalidad,
  COALESCE(q.plan_name, ip.name) AS plan_seguro,
  q.total_amount AS subtotal_pyg,
  q.discount_amount AS descuento_pyg,
  q.final_amount AS total_final_pyg,
  q.status AS estado,
  q.valid_until AS valido_hasta,
  q.notes AS notas,
  (q.created_at AT TIME ZONE 'America/Asuncion')::date AS fecha_emision_py,
  (q.created_at AT TIME ZONE 'America/Asuncion') AS fecha_hora_emision_py,
  TO_CHAR(q.created_at AT TIME ZONE 'America/Asuncion', 'YYYY-MM') AS periodo_emision
FROM public.quotes q
INNER JOIN public.organizations o ON o.id = q.organization_id
LEFT JOIN public.branches b ON b.id = q.branch_id
LEFT JOIN public.patients p ON p.id = q.patient_id
LEFT JOIN public.users doc ON doc.id = q.odontologist_id
LEFT JOIN public.insurance_plans ip ON ip.id = q.plan_id;

COMMENT ON VIEW public.rep_presupuestos IS
  'Vista de reporte de solo lectura de presupuestos (PRE-...) en PYG con paciente, profesional y plan resueltos en hora America/Asuncion.';

-- ----------------------------------------------------------------------------
-- 4. rep_tratamientos — Planes y tratamientos odontológicos en ejecución
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.rep_tratamientos
WITH (security_invoker = true) AS
SELECT
  o.code AS codigo_clinica,
  o.name AS clinica,
  b.code AS codigo_sucursal,
  b.name AS sucursal,
  t.treatment_code AS codigo_tratamiento,
  q.quote_number AS numero_presupuesto,
  p.patient_code AS codigo_paciente,
  TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) AS paciente,
  p.document_number AS documento_paciente,
  NULLIF(TRIM(CONCAT_WS(' ', doc.first_name, doc.last_name)), '') AS profesional,
  srv.name AS servicio,
  t.title AS tratamiento,
  COALESCE(t.applied_modality, 'PARTICULAR') AS modalidad,
  COALESCE(t.applied_plan_name, ip.name) AS plan_seguro,
  t.original_list_price AS arancel_lista_pyg,
  t.total_amount AS monto_total_pyg,
  t.paid_amount AS monto_pagado_pyg,
  t.balance_due AS saldo_pendiente_pyg,
  t.status AS estado,
  t.start_date AS fecha_inicio,
  t.completed_date AS fecha_finalizacion,
  (t.created_at AT TIME ZONE 'America/Asuncion')::date AS fecha_creacion_py,
  (t.created_at AT TIME ZONE 'America/Asuncion') AS fecha_hora_creacion_py,
  TO_CHAR(t.created_at AT TIME ZONE 'America/Asuncion', 'YYYY-MM') AS periodo_creacion
FROM public.treatments t
INNER JOIN public.organizations o ON o.id = t.organization_id
LEFT JOIN public.branches b ON b.id = t.branch_id
LEFT JOIN public.patients p ON p.id = t.patient_id
LEFT JOIN public.quotes q ON q.id = t.quote_id
LEFT JOIN public.users doc ON doc.id = q.odontologist_id
LEFT JOIN public.services srv ON srv.id = t.service_id
LEFT JOIN public.insurance_plans ip ON ip.id = t.applied_plan_id;

COMMENT ON VIEW public.rep_tratamientos IS
  'Vista de reporte de solo lectura de tratamientos (TRA-XXXX) con presupuesto origen, saldos en PYG y hora America/Asuncion.';

-- ----------------------------------------------------------------------------
-- 5. rep_pagos — Recibos de pago internos y recaudación en Guaraníes (PYG)
--    Nota: Omite el campo legacy invoice_number; expone numero_recibo y la
--    referencia opcional factura_externa_ref. Incluye monto_efectivo_pyg (0
--    para anulados) para evitar doble suma o inflación en tablas dinámicas.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.rep_pagos
WITH (security_invoker = true) AS
SELECT
  o.code AS codigo_clinica,
  o.name AS clinica,
  b.code AS codigo_sucursal,
  b.name AS sucursal,
  pay.receipt_number AS numero_recibo,
  pay.external_invoice_number AS factura_externa_ref,
  p.patient_code AS codigo_paciente,
  TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) AS paciente,
  p.document_number AS documento_paciente,
  t.treatment_code AS codigo_tratamiento,
  t.title AS tratamiento,
  q.quote_number AS numero_presupuesto,
  a.appointment_code AS codigo_cita,
  pay.amount AS monto_pyg,
  CASE
    WHEN UPPER(COALESCE(pay.status, '')) = 'ANULADO' THEN 0::BIGINT
    ELSE pay.amount
  END AS monto_efectivo_pyg,
  pay.payment_method AS medio_pago,
  pay.status AS estado,
  (UPPER(COALESCE(pay.status, '')) = 'ANULADO') AS es_anulado,
  NULLIF(TRIM(CONCAT_WS(' ', cajero.first_name, cajero.last_name)), '') AS recibido_por,
  pay.notes AS notas,
  (pay.created_at AT TIME ZONE 'America/Asuncion')::date AS fecha_pago_py,
  (pay.created_at AT TIME ZONE 'America/Asuncion') AS fecha_hora_pago_py,
  TO_CHAR(pay.created_at AT TIME ZONE 'America/Asuncion', 'YYYY-MM') AS periodo_pago
FROM public.payments pay
INNER JOIN public.organizations o ON o.id = pay.organization_id
LEFT JOIN public.branches b ON b.id = pay.branch_id
LEFT JOIN public.patients p ON p.id = pay.patient_id
LEFT JOIN public.treatments t ON t.id = pay.treatment_id
LEFT JOIN public.quotes q ON q.id = t.quote_id
LEFT JOIN public.appointments a ON a.id = pay.appointment_id
LEFT JOIN public.users cajero ON cajero.id = pay.received_by;

COMMENT ON VIEW public.rep_pagos IS
  'Vista de reporte de solo lectura de recibos de pago internos (REC-...) en PYG con monto efectivo, estado de anulación y hora America/Asuncion.';

-- ----------------------------------------------------------------------------
-- 6. rep_evoluciones_clinicas — Historia clínica / evoluciones odontológicas
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.rep_evoluciones_clinicas
WITH (security_invoker = true) AS
SELECT
  o.code AS codigo_clinica,
  o.name AS clinica,
  b.code AS codigo_sucursal,
  b.name AS sucursal,
  cr.record_code AS codigo_evolucion,
  p.patient_code AS codigo_paciente,
  TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) AS paciente,
  p.document_number AS documento_paciente,
  a.appointment_code AS codigo_cita,
  NULLIF(TRIM(CONCAT_WS(' ', doc.first_name, doc.last_name)), '') AS profesional,
  doc.professional_license AS registro_profesional,
  cr.reason_for_consultation AS motivo_consulta,
  cr.diagnosis AS diagnostico,
  cr.treatment_performed AS tratamiento_realizado,
  cr.prescriptions AS receta,
  cr.recommendations AS recomendaciones,
  (cr.created_at AT TIME ZONE 'America/Asuncion')::date AS fecha_atencion_py,
  (cr.created_at AT TIME ZONE 'America/Asuncion') AS fecha_hora_atencion_py,
  TO_CHAR(cr.created_at AT TIME ZONE 'America/Asuncion', 'YYYY-MM') AS periodo_atencion
FROM public.clinical_records cr
INNER JOIN public.organizations o ON o.id = cr.organization_id
LEFT JOIN public.branches b ON b.id = cr.branch_id
LEFT JOIN public.patients p ON p.id = cr.patient_id
LEFT JOIN public.appointments a ON a.id = cr.appointment_id
LEFT JOIN public.users doc ON doc.id = cr.odontologist_id;

COMMENT ON VIEW public.rep_evoluciones_clinicas IS
  'Vista de reporte de solo lectura de evoluciones clínicas (EVO-XXXX) con paciente, cita y profesional MSPBS resueltos en hora America/Asuncion.';

-- ============================================================================
-- BLINDAJE DE SEGURIDAD SUPABASE:
-- Ninguna vista rep_* queda accesible desde la API pública (anon / authenticated)
-- ============================================================================
DO $$
DECLARE
  v_name TEXT;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'rep_pacientes',
    'rep_citas',
    'rep_presupuestos',
    'rep_tratamientos',
    'rep_pagos',
    'rep_evoluciones_clinicas'
  ] LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', v_name);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', v_name);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', v_name);
    END IF;
  END LOOP;
END $$;
