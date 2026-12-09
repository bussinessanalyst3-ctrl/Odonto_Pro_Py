import { getTodayAsuncionISO } from '../config/appBrand.ts';

export type TreatmentPlanCategory = 'GENERAL' | 'ORTODONCIA';
export type OrthodonticsPaymentMode = 'CUOTAS' | 'PAGOS_LIBRES';
export type InstallmentStatus = 'PENDIENTE' | 'PARCIAL' | 'PAGADA' | 'VENCIDA';

export interface TreatmentInstallmentRecord {
  id: string;
  organizationId: string;
  branchId: string;
  treatmentId: string;
  patientId: string;
  installmentNumber: number;
  dueDate: string; // YYYY-MM-DD
  expectedAmount: number; // PYG integer > 0
  paidAmount: number; // PYG integer >= 0
  status: InstallmentStatus;
  notes?: string | null;
  createdAt?: string | Date;
  updatedAt?: string | Date;
}

export interface InstallmentAllocation {
  installmentId: string;
  installmentNumber: number;
  appliedAmount: number;
}

export const ORTHODONTICS_APPLIANCE_PRESETS = [
  'Brackets metálicos',
  'Brackets estéticos (zafiro / cerámica)',
  'Brackets autoligables',
  'Alineadores transparentes',
  'Ortopedia funcional',
  'Contención / Retenedores',
] as const;

export function normalizePlanCategory(raw: unknown): TreatmentPlanCategory {
  return String(raw || 'GENERAL').trim().toUpperCase() === 'ORTODONCIA'
    ? 'ORTODONCIA'
    : 'GENERAL';
}

export function normalizeOrthodonticsPaymentMode(raw: unknown): OrthodonticsPaymentMode | null {
  const upper = String(raw || '').trim().toUpperCase();
  if (upper === 'CUOTAS') return 'CUOTAS';
  if (upper === 'PAGOS_LIBRES') return 'PAGOS_LIBRES';
  return null;
}

export function isOrthodonticsPlan(treatment: any): boolean {
  if (!treatment) return false;
  return normalizePlanCategory(treatment.planCategory) === 'ORTODONCIA';
}

export function hasTreatmentAgreedTotal(treatment: any): boolean {
  if (!treatment) return true;
  if (!isOrthodonticsPlan(treatment)) return true;
  if (treatment.orthodonticsPaymentMode === 'CUOTAS') return true;
  if (treatment.hasAgreedTotal === false) return false;
  return Number(treatment.totalAmount || 0) > 0;
}

/**
 * Devuelve el último día calendario válido del mes (1..12) para el año dado (soporta bisiestos).
 */
export function getLastDayOfMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

/**
 * Calcula una fecha YYYY-MM-DD sumando `monthOffset` meses desde `(baseYear, baseMonth1Based)`
 * y ajustando `dueDay` (1..31) al último día válido en meses cortos (febrero 28/29, abr/jun/sep/nov 30).
 */
export function computeClampedDueDate(
  baseYear: number,
  baseMonth1Based: number,
  monthOffset: number,
  dueDay: number
): string {
  const safeDueDay = Math.max(1, Math.min(31, Math.round(Number(dueDay) || 1)));
  const zeroBasedMonth = baseMonth1Based - 1 + monthOffset;
  const targetYear = baseYear + Math.floor(zeroBasedMonth / 12);
  const targetMonth1Based = ((zeroBasedMonth % 12) + 12) % 12 + 1;
  const maxDay = getLastDayOfMonth(targetYear, targetMonth1Based);
  const clampedDay = Math.min(safeDueDay, maxDay);
  const mm = String(targetMonth1Based).padStart(2, '0');
  const dd = String(clampedDay).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
}

export function parseIsoDateParts(isoDate: string): { year: number; month: number; day: number } {
  const clean = String(isoDate || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (!match) {
    const fallback = getTodayAsuncionISO().split('-').map(Number);
    return { year: fallback[0], month: fallback[1], day: fallback[2] };
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

/**
 * Evalúa el estado de una cuota en base a su monto pagado y la fecha actual en America/Asuncion.
 */
export function computeInstallmentStatus(
  installment: { expectedAmount: number; paidAmount: number; dueDate: string },
  todayAsuncionIso: string = getTodayAsuncionISO()
): InstallmentStatus {
  const expected = Math.max(0, Math.round(Number(installment.expectedAmount) || 0));
  const paid = Math.max(0, Math.round(Number(installment.paidAmount) || 0));
  if (expected > 0 && paid >= expected) return 'PAGADA';
  if (paid > 0) return 'PARCIAL';
  if (installment.dueDate && installment.dueDate < todayAsuncionIso) return 'VENCIDA';
  return 'PENDIENTE';
}

export function isInstallmentOverdue(
  installment: { expectedAmount: number; paidAmount: number; dueDate: string },
  todayAsuncionIso: string = getTodayAsuncionISO()
): boolean {
  const expected = Math.max(0, Math.round(Number(installment.expectedAmount) || 0));
  const paid = Math.max(0, Math.round(Number(installment.paidAmount) || 0));
  return paid < expected && Boolean(installment.dueDate && installment.dueDate < todayAsuncionIso);
}

export function isInstallmentEditable(
  installment: { paidAmount: number; status?: string },
  treatmentStatus?: string
): boolean {
  if (String(treatmentStatus || '').toUpperCase() === 'CANCELADO') return false;
  const paid = Math.max(0, Math.round(Number(installment.paidAmount) || 0));
  if (paid > 0) return false;
  const st = String(installment.status || '').toUpperCase();
  return st !== 'PAGADA' && st !== 'PARCIAL';
}

export interface GeneratedInstallmentDraft {
  installmentNumber: number;
  dueDate: string;
  expectedAmount: number;
  paidAmount: number;
  status: InstallmentStatus;
}

/**
 * Genera el calendario de cuotas en Guaraníes enteros (PYG).
 * - Si se pasa `agreedTotal`, divide `agreedTotal / count` y acumula la diferencia de redondeo en la ÚLTIMA cuota
 *   para garantizar que SUM(expectedAmount) === agreedTotal sin centavos ni pérdida.
 * - Si se pasa `installmentAmount` (sin `agreedTotal`), cada cuota vale `installmentAmount` y el total es `count * installmentAmount`.
 * - Ajusta automáticamente el día de vencimiento (1..31) en meses cortos (ej. 31 → 28/29 feb, 30 abr).
 */
export function generateInstallmentSchedule(params: {
  count: number;
  startDate: string;
  dueDay: number;
  installmentAmount?: number | null;
  agreedTotal?: number | null;
  todayAsuncionIso?: string;
}): {
  installments: GeneratedInstallmentDraft[];
  totalAmount: number;
  baseInstallmentAmount: number;
  lastInstallmentAmount: number;
} {
  const count = Math.round(Number(params.count));
  if (!Number.isInteger(count) || count < 1 || count > 60) {
    throw new Error('La cantidad de cuotas debe ser un número entero entre 1 y 60.');
  }
  const dueDay = Math.round(Number(params.dueDay));
  if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) {
    throw new Error('El día de vencimiento debe estar entre 1 y 31.');
  }

  let baseAmount = 0;
  let lastAmount = 0;
  let totalAmount = 0;

  if (params.agreedTotal !== undefined && params.agreedTotal !== null && Number(params.agreedTotal) > 0) {
    const cleanTotal = Math.round(Number(params.agreedTotal));
    if (!Number.isInteger(cleanTotal) || cleanTotal < count) {
      throw new Error('El total acordado debe ser un entero en Guaraníes suficiente para cubrir las cuotas.');
    }
    baseAmount = Math.floor(cleanTotal / count);
    const remainder = cleanTotal - baseAmount * count;
    lastAmount = baseAmount + remainder;
    totalAmount = cleanTotal;
  } else {
    const cleanUnit = Math.round(Number(params.installmentAmount || 0));
    if (!Number.isInteger(cleanUnit) || cleanUnit <= 0) {
      throw new Error('El monto de la cuota en Guaraníes debe ser un número entero mayor a ₲ 0.');
    }
    baseAmount = cleanUnit;
    lastAmount = cleanUnit;
    totalAmount = cleanUnit * count;
  }

  const startParts = parseIsoDateParts(params.startDate);
  const startIso = `${startParts.year}-${String(startParts.month).padStart(2, '0')}-${String(startParts.day).padStart(2, '0')}`;
  const firstCandidate = computeClampedDueDate(startParts.year, startParts.month, 0, dueDay);
  // Si el día elegido ya pasó dentro del mes de inicio, la cuota 1 vence el mes siguiente
  const baseMonthOffset = firstCandidate < startIso ? 1 : 0;
  const todayIso = params.todayAsuncionIso || getTodayAsuncionISO();

  const installments: GeneratedInstallmentDraft[] = [];
  for (let idx = 0; idx < count; idx++) {
    const installmentNumber = idx + 1;
    const dueDate = computeClampedDueDate(
      startParts.year,
      startParts.month,
      baseMonthOffset + idx,
      dueDay
    );
    const expectedAmount = installmentNumber === count ? lastAmount : baseAmount;
    const status = computeInstallmentStatus(
      { expectedAmount, paidAmount: 0, dueDate },
      todayIso
    );
    installments.push({
      installmentNumber,
      dueDate,
      expectedAmount,
      paidAmount: 0,
      status,
    });
  }

  return {
    installments,
    totalAmount,
    baseInstallmentAmount: baseAmount,
    lastInstallmentAmount: lastAmount,
  };
}

/**
 * Aplica un cobro a la cuota seleccionada (o a la primera pendiente) y distribuye
 * automáticamente cualquier excedente en cascada a las siguientes cuotas pendientes.
 */
export function allocatePaymentToInstallments(params: {
  installments: TreatmentInstallmentRecord[];
  amount: number;
  targetInstallmentId?: string | null;
  todayAsuncionIso?: string;
}): {
  allocations: InstallmentAllocation[];
  updatedInstallments: TreatmentInstallmentRecord[];
  unallocatedRemainder: number;
} {
  const todayIso = params.todayAsuncionIso || getTodayAsuncionISO();
  const sorted = [...params.installments]
    .sort((a, b) => a.installmentNumber - b.installmentNumber)
    .map((inst) => ({
      ...inst,
      expectedAmount: Math.max(0, Math.round(Number(inst.expectedAmount) || 0)),
      paidAmount: Math.max(0, Math.round(Number(inst.paidAmount) || 0)),
    }));

  const targetIdx = params.targetInstallmentId
    ? sorted.findIndex((i) => i.id === params.targetInstallmentId)
    : -1;

  // Orden de aplicación: cuota elegida → siguientes cuotas en orden → cuotas anteriores pendientes si sobra saldo
  const orderedIndices: number[] = [];
  if (targetIdx >= 0) {
    for (let i = targetIdx; i < sorted.length; i++) orderedIndices.push(i);
    for (let i = 0; i < targetIdx; i++) orderedIndices.push(i);
  } else {
    for (let i = 0; i < sorted.length; i++) orderedIndices.push(i);
  }

  let remainingToAllocate = Math.max(0, Math.round(Number(params.amount) || 0));
  const allocations: InstallmentAllocation[] = [];
  const touchedIds = new Set<string>();

  for (const idx of orderedIndices) {
    if (remainingToAllocate <= 0) break;
    const inst = sorted[idx];
    const owed = Math.max(0, inst.expectedAmount - inst.paidAmount);
    if (owed <= 0) continue;

    const applied = Math.min(remainingToAllocate, owed);
    inst.paidAmount += applied;
    inst.status = computeInstallmentStatus(inst, todayIso);
    remainingToAllocate -= applied;
    touchedIds.add(inst.id);
    allocations.push({
      installmentId: inst.id,
      installmentNumber: inst.installmentNumber,
      appliedAmount: applied,
    });
  }

  return {
    allocations,
    updatedInstallments: sorted.filter((i) => touchedIds.has(i.id)),
    unallocatedRemainder: remainingToAllocate,
  };
}

/**
 * Revierte las imputaciones de un pago anulado/revertido sobre sus cuotas correspondientes.
 */
export function revertInstallmentAllocations(params: {
  installments: TreatmentInstallmentRecord[];
  allocations?: InstallmentAllocation[] | null;
  fallbackInstallmentId?: string | null;
  fallbackAmount?: number;
  todayAsuncionIso?: string;
}): TreatmentInstallmentRecord[] {
  const todayIso = params.todayAsuncionIso || getTodayAsuncionISO();
  const allocList: InstallmentAllocation[] =
    Array.isArray(params.allocations) && params.allocations.length > 0
      ? params.allocations
      : params.fallbackInstallmentId && params.fallbackAmount
      ? [
          {
            installmentId: params.fallbackInstallmentId,
            installmentNumber: 0,
            appliedAmount: Math.round(Number(params.fallbackAmount) || 0),
          },
        ]
      : [];

  if (allocList.length === 0) return [];

  const byId = new Map(params.installments.map((i) => [i.id, i]));
  const updated: TreatmentInstallmentRecord[] = [];

  for (const alloc of allocList) {
    const inst = byId.get(alloc.installmentId);
    if (!inst) continue;
    inst.paidAmount = Math.max(0, Math.round(Number(inst.paidAmount || 0)) - Math.round(Number(alloc.appliedAmount || 0)));
    inst.status = computeInstallmentStatus(inst, todayIso);
    updated.push(inst);
  }

  return updated;
}

/**
 * Genera el concepto legible para recibos REC de ortodoncia (ej. "Ortodoncia - cuota 3 de 12").
 */
export function buildOrthodonticsPaymentConcept(params: {
  treatment: any;
  totalInstallmentsCount?: number;
  allocations?: InstallmentAllocation[];
  updatedInstallments?: TreatmentInstallmentRecord[];
  isHistorical?: boolean;
  historicalDate?: string;
}): string {
  const { treatment, totalInstallmentsCount = 0, allocations = [], updatedInstallments = [], isHistorical, historicalDate } = params;
  const appliance = String(treatment?.orthodonticsAppliance || '').trim();
  const prefix = appliance ? `Ortodoncia (${appliance})` : 'Ortodoncia';
  const histSuffix = isHistorical && historicalDate ? ` [Histórico ${historicalDate}]` : '';

  if (treatment?.orthodonticsPaymentMode === 'CUOTAS' && allocations.length > 0) {
    const totalCount = totalInstallmentsCount || Number(treatment?.totalSessions || 0);
    const totalPart = totalCount > 0 ? ` de ${totalCount}` : '';
    const nums = [...allocations]
      .map((a) => a.installmentNumber)
      .filter((n) => n > 0)
      .sort((a, b) => a - b);

    if (nums.length === 1) {
      const updated = updatedInstallments.find((i) => i.installmentNumber === nums[0]);
      const partialNote = updated && updated.status === 'PARCIAL' ? ' (pago parcial)' : '';
      return `${prefix} - cuota ${nums[0]}${totalPart}${partialNote}${histSuffix}`;
    }
    if (nums.length === 2) {
      return `${prefix} - cuotas ${nums[0]} y ${nums[1]}${totalPart}${histSuffix}`;
    }
    const isContiguous = nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
    if (isContiguous && nums.length > 2) {
      return `${prefix} - cuotas ${nums[0]} a ${nums[nums.length - 1]}${totalPart}${histSuffix}`;
    }
    return `${prefix} - cuotas ${nums.join(', ')}${totalPart}${histSuffix}`;
  }

  return `${prefix} - pago libre${histSuffix}`;
}
