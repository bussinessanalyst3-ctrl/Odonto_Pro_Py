export type TreatmentPlanType = 'ESTANDAR' | 'CUOTAS' | 'SESIONES';

export type AppointmentType = 'SERVICIO' | 'PRIMERA_CONSULTA' | 'CONTROL' | 'URGENCIA';

export const VALID_TREATMENT_PLAN_TYPES: readonly TreatmentPlanType[] = [
  'ESTANDAR',
  'CUOTAS',
  'SESIONES',
] as const;

export const VALID_APPOINTMENT_TYPES: readonly AppointmentType[] = [
  'PRIMERA_CONSULTA',
  'CONTROL',
  'URGENCIA',
  'SERVICIO',
] as const;

export interface AppointmentTypeMeta {
  value: AppointmentType;
  label: string;
  shortLabel: string;
  defaultDurationMin: number;
  defaultReason: string;
  requiresService: boolean;
  helperText: string;
}

export const APPOINTMENT_TYPE_META: Record<AppointmentType, AppointmentTypeMeta> = {
  PRIMERA_CONSULTA: {
    value: 'PRIMERA_CONSULTA',
    label: 'Primera consulta',
    shortLabel: 'Primera consulta',
    defaultDurationMin: 30,
    defaultReason: 'Primera consulta / Evaluación diagnóstica inicial',
    requiresService: false,
    helperText: 'Sin arancel del catálogo ni monto automático. Ideal para diagnóstico inicial.',
  },
  CONTROL: {
    value: 'CONTROL',
    label: 'Control / Revisión',
    shortLabel: 'Control',
    defaultDurationMin: 20,
    defaultReason: 'Control periódico / Ajuste clínico',
    requiresService: false,
    helperText: 'Sin cargo automático. Ideal para controles de ortodoncia, post-operatorios o revisiones.',
  },
  URGENCIA: {
    value: 'URGENCIA',
    label: 'Urgencia odontológica',
    shortLabel: 'Urgencia',
    defaultDurationMin: 30,
    defaultReason: 'Atención de urgencia odontológica a evaluar',
    requiresService: false,
    helperText: 'Evaluación prioritaria sin arancel previo; el procedimiento se define en consultorio.',
  },
  SERVICIO: {
    value: 'SERVICIO',
    label: 'Servicio del catálogo',
    shortLabel: 'Servicio',
    defaultDurationMin: 30,
    defaultReason: 'Consulta clínica dental programada',
    requiresService: true,
    helperText: 'Vincula un procedimiento del catálogo activo de la clínica.',
  },
};

export function normalizeTreatmentPlanType(raw: unknown): TreatmentPlanType {
  const upper = String(raw || 'ESTANDAR').trim().toUpperCase();
  if (upper === 'CUOTAS') return 'CUOTAS';
  if (upper === 'SESIONES') return 'SESIONES';
  return 'ESTANDAR';
}

export function normalizeAppointmentType(raw: unknown, hasServiceId?: boolean): AppointmentType {
  const upper = String(raw || '').trim().toUpperCase();
  if (upper === 'PRIMERA_CONSULTA') return 'PRIMERA_CONSULTA';
  if (upper === 'CONTROL') return 'CONTROL';
  if (upper === 'URGENCIA') return 'URGENCIA';
  if (upper === 'SERVICIO') return 'SERVICIO';
  return hasServiceId === false ? 'PRIMERA_CONSULTA' : 'SERVICIO';
}

export function getAppointmentDisplayTitle(
  appointment: { appointmentType?: string | null; serviceId?: string | null } | null | undefined,
  service?: { name?: string | null } | null
): string {
  if (service?.name) return service.name;
  const type = normalizeAppointmentType(appointment?.appointmentType, Boolean(appointment?.serviceId));
  if (type === 'PRIMERA_CONSULTA') return 'Primera consulta';
  if (type === 'CONTROL') return 'Control / Revisión';
  if (type === 'URGENCIA') return 'Urgencia odontológica';
  return 'Consulta general odontológica';
}

export function addDaysToIsoDateSafe(isoDate: string, days: number): string {
  const parts = String(isoDate || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    const now = new Date();
    const utc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days));
    return utc.toISOString().split('T')[0];
  }
  const [y, m, d] = parts;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().split('T')[0];
}

export function isLongTreatmentPlan(treatment: any): boolean {
  if (!treatment) return false;
  if (String(treatment.planCategory || '').toUpperCase() === 'ORTODONCIA') return true;
  const type = normalizeTreatmentPlanType(treatment.treatmentPlanType);
  if (type === 'CUOTAS' || type === 'SESIONES') return true;
  if (Number(treatment.totalSessions || 0) > 0) return true;
  if (Number(treatment.installmentAmount || 0) > 0) return true;
  return false;
}

export function computeSuggestedPaymentAmount(treatment: any): number {
  if (!treatment) return 0;
  const balance = Math.max(0, Math.round(Number(treatment.balanceDue) || 0));
  if (balance <= 0) return 0;
  const planType = normalizeTreatmentPlanType(treatment.treatmentPlanType);
  const installment = Math.round(Number(treatment.installmentAmount) || 0);
  if (planType === 'CUOTAS' && installment > 0) {
    return Math.min(installment, balance);
  }
  return balance;
}

export function getNextControlDateStatus(
  nextControlDate: string | null | undefined,
  todayIso: string
): 'overdue' | 'today' | 'upcoming' | null {
  const clean = String(nextControlDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null;
  if (clean < todayIso) return 'overdue';
  if (clean === todayIso) return 'today';
  return 'upcoming';
}

export function formatIsoDateShort(isoDate: string | null | undefined): string {
  const clean = String(isoDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
  const [y, m, d] = clean.split('-');
  return `${d}/${m}/${y}`;
}
