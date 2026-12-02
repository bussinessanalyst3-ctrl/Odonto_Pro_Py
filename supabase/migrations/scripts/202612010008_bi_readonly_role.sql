-- ============================================================================
-- PLANTILLA OPCIONAL (ETAPA 3): Rol PostgreSQL de solo lectura para Power BI / Excel
-- Archivo: supabase/migrations/scripts/202612010008_bi_readonly_role.sql
--
-- IMPORTANTE — NO EJECUTAR SIN EDITAR LA CONTRASEÑA:
--   1. Reemplace 'REEMPLAZAR_CON_CONTRASENA_SEGURA_32_CHARS' por una clave
--      aleatoria robusta generada en su gestor de contraseñas.
--   2. Ejecute este script como usuario administrador (postgres) en Supabase
--      SQL Editor solo después de aplicar 202612010008_reporting_views_rep.sql.
--   3. Este rol:
--        - Tiene CERO permisos de escritura (ni INSERT, UPDATE, DELETE, TRUNCATE, DDL).
--        - NO puede leer password_hash, password_salt, user_sessions, audit_logs
--          ni system_state.
--        - Accede únicamente a las vistas rep_* (y solo a las columnas mínimas
--          requeridas para resolver security_invoker=true).
--   4. Conecte Power BI / Excel usando SSL obligatorio (sslmode=require) contra
--      el Connection Pooler (Session mode, puerto 5432) o conexión directa de
--      Supabase y rote la contraseña cada 90 días.
-- ============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'odontopro_bi_readonly') THEN
    CREATE ROLE odontopro_bi_readonly
      LOGIN
      PASSWORD 'REEMPLAZAR_CON_CONTRASENA_SEGURA_32_CHARS'
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      CONNECTION LIMIT 5;
  END IF;
END $$;

-- Tiempo máximo por consulta BI para no afectar la operación diaria de la clínica
ALTER ROLE odontopro_bi_readonly SET statement_timeout = '30s';
ALTER ROLE odontopro_bi_readonly SET default_transaction_read_only = on;

-- 1. Acceso básico al esquema public (sin permisos de creación)
REVOKE ALL ON SCHEMA public FROM odontopro_bi_readonly;
GRANT USAGE ON SCHEMA public TO odontopro_bi_readonly;

-- 2. Permiso SELECT sobre las 6 vistas limpias de reporte
GRANT SELECT ON
  public.rep_pacientes,
  public.rep_citas,
  public.rep_presupuestos,
  public.rep_tratamientos,
  public.rep_pagos,
  public.rep_evoluciones_clinicas
TO odontopro_bi_readonly;

-- 3. Permisos mínimos requeridos por security_invoker=true
--    (nunca sobre tablas sensibles de auth/auditoría/sesiones)
GRANT SELECT ON
  public.organizations,
  public.branches,
  public.patients,
  public.appointments,
  public.quotes,
  public.treatments,
  public.payments,
  public.clinical_records,
  public.dental_chairs,
  public.services,
  public.insurance_plans
TO odontopro_bi_readonly;

-- Column-level SELECT en employees y users (excluye estrictamente password_hash,
-- password_salt, custom_permissions, session_revoked_at, etc.)
GRANT SELECT (id, organization_id, employee_code, first_name, last_name, status)
  ON public.employees TO odontopro_bi_readonly;

GRANT SELECT (id, organization_id, first_name, last_name, professional_license, specialty, status)
  ON public.users TO odontopro_bi_readonly;

-- 4. Políticas RLS de solo lectura para odontopro_bi_readonly en tablas con RLS activo
--    (Ej.: employees tiene RLS habilitado; sin política SELECT para el rol BI,
--    security_invoker=true devolvería NULL en asesor_designado.)
--    Para restringir el usuario BI a UNA sola clínica, reemplace USING (TRUE) por:
--      USING (organization_id = (SELECT id FROM public.organizations WHERE code = 'CLN-001'))
DO $$
DECLARE
  t_name TEXT;
BEGIN
  FOREACH t_name IN ARRAY ARRAY[
    'organizations',
    'branches',
    'patients',
    'appointments',
    'quotes',
    'treatments',
    'payments',
    'clinical_records',
    'dental_chairs',
    'services',
    'insurance_plans',
    'employees',
    'users'
  ] LOOP
    IF EXISTS (
      SELECT 1
      FROM pg_class c
      INNER JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = t_name AND c.relrowsecurity = TRUE
    ) THEN
      EXECUTE format('DROP POLICY IF EXISTS bi_readonly_select_%I ON public.%I', t_name, t_name);
      EXECUTE format(
        'CREATE POLICY bi_readonly_select_%I ON public.%I FOR SELECT TO odontopro_bi_readonly USING (TRUE)',
        t_name,
        t_name
      );
    END IF;
  END LOOP;
END $$;

-- 5. Blindaje explícito: garantizar cero acceso a credenciales, sesiones y auditoría
REVOKE ALL ON TABLE public.audit_logs FROM odontopro_bi_readonly;
DO $$
BEGIN
  IF to_regclass('public.user_sessions') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.user_sessions FROM odontopro_bi_readonly;
  END IF;
  IF to_regclass('public.system_state') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.system_state FROM odontopro_bi_readonly;
  END IF;
  IF to_regclass('public.org_entity_sequences') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.org_entity_sequences FROM odontopro_bi_readonly;
  END IF;
END $$;

-- ============================================================================
-- EJEMPLO DE CONSULTA EN POWER BI / EXCEL (filtrada por clínica):
--
--   SELECT *
--   FROM public.rep_pagos
--   WHERE codigo_clinica = 'CLN-001'
--     AND es_anulado = FALSE
--     AND periodo_pago >= '2026-01'
--   ORDER BY fecha_hora_pago_py DESC;
-- ============================================================================
