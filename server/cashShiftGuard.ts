import crypto from 'crypto';
import { getTodayAsuncionISO } from '../src/config/appBrand.ts';
import { saveDatabaseState } from './stateStore.ts';

export const CASH_CLOSED_ERROR_CODE = 'CAJA_CERRADA';
export const CLOSED_SHIFT_IMMUTABLE_CODE = 'TURNO_CERRADO_INMUTABLE';
export const PAYMENT_ALREADY_REVERSED_CODE = 'CONFLICT_PAYMENT_ALREADY_REVERSED';

/**
 * Interruptor controlado por variable de entorno del servidor.
 * Apagado por defecto ("false") para desplegar sin bloquear hasta activación explícita.
 */
export function isCashRequireOpenShiftEnabled(): boolean {
  const raw = String(process.env.CASH_REQUIRE_OPEN_SHIFT ?? 'false')
    .trim()
    .toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
}

export function getAsuncionIsoDate(value?: string | Date | null): string {
  if (!value) return '';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  try {
    const parsed = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(parsed.getTime())) return '';
    return parsed.toLocaleDateString('en-CA', { timeZone: 'America/Asuncion' });
  } catch {
    return '';
  }
}

/**
 * Determina si una fecha corresponde a un cobro histórico retroactivo (anterior a hoy en America/Asuncion).
 */
export function isHistoricalBackdatedDate(value?: string | Date | null): boolean {
  const iso = getAsuncionIsoDate(value);
  if (!iso) return false;
  return iso < getTodayAsuncionISO();
}

/**
 * Resuelve en el servidor el único turno ABIERTA para (organizationId, branchId).
 * Nunca confía en el ID de turno enviado por el navegador.
 */
export function findOpenCashRegisterForBranch(
  data: any,
  organizationId: string,
  branchId: string
): any | null {
  if (!organizationId || !branchId) return null;
  const registers = Array.isArray(data?.cashRegisters) ? data.cashRegisters : [];
  return (
    registers.find(
      (cr: any) =>
        cr &&
        cr.organizationId === organizationId &&
        cr.branchId === branchId &&
        cr.status === 'ABIERTA'
    ) || null
  );
}

/**
 * Resuelve el cashRegisterId efectivo de un cobro (columna directa o movimiento de caja vinculado).
 */
export function resolvePaymentCashRegisterId(data: any, payment: any): string | null {
  if (!payment) return null;
  if (payment.cashRegisterId) return String(payment.cashRegisterId);
  if (payment.cashMovementId) {
    const mov = (data?.cashMovements || []).find((m: any) => m.id === payment.cashMovementId);
    if (mov?.cashRegisterId) return String(mov.cashRegisterId);
  }
  return null;
}

export function isCashRegisterClosed(data: any, cashRegisterId?: string | null): boolean {
  if (!cashRegisterId) return false;
  const reg = (data?.cashRegisters || []).find((cr: any) => cr.id === cashRegisterId);
  if (!reg) return false;
  return reg.status !== 'ABIERTA';
}

export function isPaymentInClosedShift(data: any, payment: any): boolean {
  const regId = resolvePaymentCashRegisterId(data, payment);
  return isCashRegisterClosed(data, regId);
}

export function findReversalMovementForPayment(data: any, paymentId: string): any | null {
  if (!paymentId) return null;
  return (
    (data?.cashMovements || []).find(
      (m: any) => m && m.reversedPaymentId && String(m.reversedPaymentId) === String(paymentId)
    ) || null
  );
}

export interface CashShiftAuditContext {
  organizationId: string;
  branchId: string | null;
  userId: string;
  entity: string;
  entityId: string;
  route: string;
  ipAddress?: string;
  userAgent?: string;
  detail: string;
}

/**
 * Registra y persiste en auditoría un intento rechazado por caja cerrada.
 */
export async function recordCashClosedAuditAttempt(
  data: any,
  ctx: CashShiftAuditContext
): Promise<any> {
  if (!Array.isArray(data.auditLogs)) data.auditLogs = [];
  const branch = ctx.branchId
    ? (data.branches || []).find((b: any) => b.id === ctx.branchId)
    : null;
  const auditLog = {
    id: crypto.randomUUID(),
    organizationId: ctx.organizationId,
    branchId: ctx.branchId || null,
    userId: ctx.userId,
    action: 'CASH_SHIFT_REQUIRED_DENIED',
    entity: ctx.entity,
    entityId: ctx.entityId,
    ipAddress: ctx.ipAddress || '127.0.0.1',
    userAgent: ctx.userAgent || 'Backend Cash Guard',
    oldValues: null,
    newValues: {
      code: CASH_CLOSED_ERROR_CODE,
      route: ctx.route,
      branchId: ctx.branchId,
      branchName: branch?.name || null,
    },
    description: `Operación rechazada por caja cerrada (${ctx.route}): ${ctx.detail}${
      branch?.name ? ` [Sucursal: ${branch.name}]` : ''
    }`,
    createdAt: new Date().toISOString(),
  };

  data.auditLogs.unshift(auditLog);
  try {
    await saveDatabaseState({ upserts: { auditLogs: [auditLog] } });
  } catch {
    // No convertir un fallo secundario de auditoría en 500; el rechazo 409 sigue siendo autoritativo
  }
  return auditLog;
}

export type CashShiftCheckResult =
  | { ok: true; openRegister: any | null }
  | {
      ok: false;
      status: 409;
      code: typeof CASH_CLOSED_ERROR_CODE;
      error: string;
      branchId: string | null;
    };

/**
 * Punto único de validación de turno de caja abierto en el servidor.
 * Aplica a todos los roles (incluido SUPER_ADMIN), rutas REST y /api/db/delta.
 */
export async function resolveOrRequireOpenCashShift(params: {
  data: any;
  organizationId: string;
  branchId: string | null;
  userId: string;
  entity: string;
  entityId: string;
  route: string;
  ipAddress?: string;
  userAgent?: string;
  detail: string;
  /** Cuando es true, exige turno abierto siempre (p.ej. asientos directos en cash_movements) */
  alwaysRequire?: boolean;
  /** Mensaje personalizado cuando la caja está cerrada */
  customErrorMessage?: string;
}): Promise<CashShiftCheckResult> {
  const {
    data,
    organizationId,
    branchId,
    userId,
    entity,
    entityId,
    route,
    ipAddress,
    userAgent,
    detail,
    alwaysRequire = false,
    customErrorMessage,
  } = params;

  const openRegister = branchId
    ? findOpenCashRegisterForBranch(data, organizationId, branchId)
    : null;

  if (openRegister) {
    return { ok: true, openRegister };
  }

  const mustEnforce = alwaysRequire || isCashRequireOpenShiftEnabled();
  if (!mustEnforce) {
    return { ok: true, openRegister: null };
  }

  await recordCashClosedAuditAttempt(data, {
    organizationId,
    branchId,
    userId,
    entity,
    entityId,
    route,
    ipAddress,
    userAgent,
    detail,
  });

  const branch = branchId ? (data.branches || []).find((b: any) => b.id === branchId) : null;
  const branchLabel = branch?.name ? ` en ${branch.name}` : ' en esta sucursal';

  return {
    ok: false,
    status: 409,
    code: CASH_CLOSED_ERROR_CODE,
    branchId,
    error:
      customErrorMessage ||
      `Caja cerrada${branchLabel}. Debe abrir un turno de caja antes de registrar cobros o movimientos de dinero.`,
  };
}
