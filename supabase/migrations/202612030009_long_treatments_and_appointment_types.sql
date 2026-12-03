-- Migración estrictamente aditiva:
-- 1) Seguimiento de planes largos / ortodoncia (cuotas, sesiones, próximo control) en treatments
-- 2) Tipos rápidos de turno sin arancel obligatorio en appointments (service_id ya permite NULL)

ALTER TABLE public.treatments
  ADD COLUMN IF NOT EXISTS treatment_plan_type VARCHAR(20) NOT NULL DEFAULT 'ESTANDAR',
  ADD COLUMN IF NOT EXISTS total_sessions INTEGER,
  ADD COLUMN IF NOT EXISTS completed_sessions INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS down_payment_amount BIGINT,
  ADD COLUMN IF NOT EXISTS installment_amount BIGINT,
  ADD COLUMN IF NOT EXISTS next_control_date DATE;

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS appointment_type VARCHAR(30) NOT NULL DEFAULT 'SERVICIO';

CREATE INDEX IF NOT EXISTS idx_treatments_next_control_date
  ON public.treatments(organization_id, next_control_date)
  WHERE next_control_date IS NOT NULL;
