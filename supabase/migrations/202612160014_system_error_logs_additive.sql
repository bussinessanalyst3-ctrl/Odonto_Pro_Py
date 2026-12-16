-- ============================================================================
-- MIGRACIÓN ADITIVA: TABLA PERSISTENTE DE MONITOREO DE ERRORES DEL SISTEMA
-- ============================================================================
-- Reglas aplicadas:
-- 1. Estrictamente ADITIVA: no modifica ni elimina tablas ni datos existentes.
-- 2. Idempotente (IF NOT EXISTS) para ejecutar con seguridad en Supabase SQL Editor.
-- 3. Almacena errores sanitizados (UI, chunks dinámicos, API >= 500, BD y conflictos)
--    para persistencia ante reinicios o redespliegues en Render.
-- ============================================================================

CREATE TABLE IF NOT EXISTS system_error_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source VARCHAR(24) NOT NULL DEFAULT 'backend',
  module VARCHAR(50) NOT NULL DEFAULT 'other',
  route VARCHAR(160) NOT NULL DEFAULT '/',
  method VARCHAR(12) NOT NULL DEFAULT 'GET',
  status_code INTEGER NOT NULL DEFAULT 500,
  error_code VARCHAR(64),
  message TEXT NOT NULL,
  stack_trace TEXT,
  organization_id VARCHAR(64),
  user_id VARCHAR(64),
  user_name VARCHAR(160),
  metadata_json JSONB
);

CREATE INDEX IF NOT EXISTS idx_system_error_logs_occurred_at
  ON system_error_logs (occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_system_error_logs_module_occurred
  ON system_error_logs (module, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_system_error_logs_source_occurred
  ON system_error_logs (source, occurred_at DESC);
