-- ============================================================================
-- SCRIPT DE VERIFICACIÓN SOLO LECTURA (ETAPA 3): Vistas rep_*
-- Archivo: supabase/migrations/scripts/202612010008_rep_views_verify.sql
--
-- PROPÓSITO:
--   1. Verificar paridad exacta 1:1 en cantidad de registros y totales PYG
--      entre las tablas base y las vistas rep_*.
--   2. Confirmar que las 6 vistas tienen security_invoker=true y están
--      bloqueadas para los roles anon y authenticated de Supabase.
-- ============================================================================

-- 1. Comparación de conteos y totales (diferencia esperada: 0 en todas las filas)
SELECT
  entidad,
  total_tabla_base,
  total_vista_rep,
  (total_vista_rep - total_tabla_base) AS diferencia_registros,
  monto_tabla_base_pyg,
  monto_vista_rep_pyg,
  (monto_vista_rep_pyg - monto_tabla_base_pyg) AS diferencia_monto_pyg
FROM (
  SELECT
    'pacientes' AS entidad,
    (SELECT COUNT(*) FROM public.patients) AS total_tabla_base,
    (SELECT COUNT(*) FROM public.rep_pacientes) AS total_vista_rep,
    0::BIGINT AS monto_tabla_base_pyg,
    0::BIGINT AS monto_vista_rep_pyg
  UNION ALL
  SELECT
    'citas',
    (SELECT COUNT(*) FROM public.appointments),
    (SELECT COUNT(*) FROM public.rep_citas),
    0::BIGINT,
    0::BIGINT
  UNION ALL
  SELECT
    'presupuestos',
    (SELECT COUNT(*) FROM public.quotes),
    (SELECT COUNT(*) FROM public.rep_presupuestos),
    COALESCE((SELECT SUM(final_amount) FROM public.quotes), 0)::BIGINT,
    COALESCE((SELECT SUM(total_final_pyg) FROM public.rep_presupuestos), 0)::BIGINT
  UNION ALL
  SELECT
    'tratamientos',
    (SELECT COUNT(*) FROM public.treatments),
    (SELECT COUNT(*) FROM public.rep_tratamientos),
    COALESCE((SELECT SUM(balance_due) FROM public.treatments), 0)::BIGINT,
    COALESCE((SELECT SUM(saldo_pendiente_pyg) FROM public.rep_tratamientos), 0)::BIGINT
  UNION ALL
  SELECT
    'pagos_efectivos',
    (SELECT COUNT(*) FROM public.payments),
    (SELECT COUNT(*) FROM public.rep_pagos),
    COALESCE((SELECT SUM(CASE WHEN UPPER(COALESCE(status, '')) = 'ANULADO' THEN 0 ELSE amount END) FROM public.payments), 0)::BIGINT,
    COALESCE((SELECT SUM(monto_efectivo_pyg) FROM public.rep_pagos), 0)::BIGINT
  UNION ALL
  SELECT
    'evoluciones_clinicas',
    (SELECT COUNT(*) FROM public.clinical_records),
    (SELECT COUNT(*) FROM public.rep_evoluciones_clinicas),
    0::BIGINT,
    0::BIGINT
) comparacion;

-- 2. Auditoría de seguridad: security_invoker=true y bloqueo para anon/authenticated
SELECT
  c.relname AS vista,
  COALESCE(array_to_string(c.reloptions, ', '), '') AS opciones_vista,
  CASE
    WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')
      THEN has_table_privilege('anon', c.oid, 'SELECT')
    ELSE FALSE
  END AS anon_puede_leer,
  CASE
    WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated')
      THEN has_table_privilege('authenticated', c.oid, 'SELECT')
    ELSE FALSE
  END AS authenticated_puede_leer
FROM pg_class c
INNER JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'v'
  AND c.relname IN (
    'rep_pacientes',
    'rep_citas',
    'rep_presupuestos',
    'rep_tratamientos',
    'rep_pagos',
    'rep_evoluciones_clinicas'
  )
ORDER BY c.relname;
