import crypto from 'crypto';
import { getTodayAsuncionISO } from '../src/config/appBrand.ts';
import {
  computeCashCarryoverAmount,
  computeCashRegisterArqueo,
} from '../src/utils/cashClosureArqueo.ts';
import {
  getServerDbState,
  getServerStateVersion,
  saveDatabaseState,
  saveDatabaseStateStrict,
  withOrgTransactionLock,
} from './stateStore.ts';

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

export function getAsuncionTimeParts(referenceDate: Date = new Date()): {
  isoDate: string;
  hour: number;
  minute: number;
} {
  const isoDate = getAsuncionIsoDate(referenceDate) || getTodayAsuncionISO();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/Asuncion',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(referenceDate);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
    return {
      isoDate,
      hour: Number.isFinite(hour) ? hour : 0,
      minute: Number.isFinite(minute) ? minute : 0,
    };
  } catch {
    return { isoDate, hour: 0, minute: 0 };
  }
}

/**
 * Determina si una caja en estado ABIERTA pertenece a un día anterior en hora de Paraguay (America/Asuncion).
 */
export function isCashRegisterFromPreviousAsuncionDay(
  register: any | null | undefined,
  referenceDate: Date = new Date()
): boolean {
  if (!register || register.status !== 'ABIERTA') return false;
  if (Boolean(register.skipAutoClose)) return false;
  const openedIso = getAsuncionIsoDate(register.openedAt);
  const todayIso = getAsuncionIsoDate(referenceDate) || getTodayAsuncionISO();
  if (!openedIso || !todayIso) return false;
  return openedIso < todayIso;
}

/**
 * Determina si una fecha corresponde a un cobro histórico retroactivo (anterior a hoy en America/Asuncion).
 */
export function isHistoricalBackdatedDate(value?: string | Date | null): boolean {
  const iso = getAsuncionIsoDate(value);
  if (!iso) return false;
  return iso < getTodayAsuncionISO();
}

export type AutoCloseTriggerSource =
  | 'SCHEDULED_EOD'
  | 'LAZY_OPEN_OR_OPERATION'
  | 'STARTUP';

/**
 * Cierra automáticamente en memoria los turnos ABIERTOS vencidos (de un día anterior en America/Asuncion,
 * o del mismo día si se dispara explícitamente a las 23:59 hora Paraguay).
 *
 * Idempotencia: solo procesa registros con `status === 'ABIERTA'`. Al ejecutarse dentro de
 * `withOrgTransactionLock`, dos solicitudes simultáneas jamás cerrarán dos veces el mismo turno.
 */
export function autoCloseStaleCashRegistersInMemory(params: {
  data: any;
  organizationId?: string;
  branchId?: string;
  referenceDate?: Date;
  closeEvenIfTodayAtEndOfDay?: boolean;
  trigger: AutoCloseTriggerSource;
  triggeredByUserId?: string | null;
}): { closedRegisters: any[]; auditLogs: any[] } {
  const {
    data,
    organizationId,
    branchId,
    referenceDate = new Date(),
    closeEvenIfTodayAtEndOfDay = false,
    trigger,
    triggeredByUserId = null,
  } = params;

  if (!data || !Array.isArray(data.cashRegisters) || data.cashRegisters.length === 0) {
    return { closedRegisters: [], auditLogs: [] };
  }
  if (!Array.isArray(data.auditLogs)) {
    data.auditLogs = [];
  }

  const todayIso = getAsuncionIsoDate(referenceDate) || getTodayAsuncionISO();
  const nowIso = referenceDate.toISOString();
  const closedRegisters: any[] = [];
  const auditLogs: any[] = [];

  for (const register of data.cashRegisters) {
    if (!register || register.status !== 'ABIERTA') continue;
    // Cajas reabiertas manualmente por SuperAdmin quedan exentas del auto-cierre hasta cierre manual definitivo
    if (Boolean(register.skipAutoClose)) continue;
    if (organizationId && register.organizationId !== organizationId) continue;
    if (branchId && register.branchId !== branchId) continue;

    const openedIso = getAsuncionIsoDate(register.openedAt);
    if (!openedIso) continue;

    const shouldClose = closeEvenIfTodayAtEndOfDay
      ? openedIso <= todayIso
      : openedIso < todayIso;
    if (!shouldClose) continue;

    const movements = (data.cashMovements || []).filter(
      (m: any) => m && m.cashRegisterId === register.id
    );
    const arqueo = computeCashRegisterArqueo({
      openingAmount: Number(register.openingAmount || 0),
      movements,
    });

    const expectedCash = arqueo.expectedCashInDrawer;
    const carryoverAmount = computeCashCarryoverAmount({
      closingAmountExpected: expectedCash,
      closingAmountReal: expectedCash,
      withdrawalAmount: 0,
      closureType: 'AUTOMATICO_SIN_ARQUEO',
    });

    const responsibleUser = (data.users || []).find((u: any) => u.id === register.openedBy);
    const responsibleName = responsibleUser
      ? `${responsibleUser.firstName || ''} ${responsibleUser.lastName || ''}`.trim() ||
        responsibleUser.email ||
        'Cajero responsable'
      : register.historicalOpenedByName || 'Cajero responsable';
    const branch = (data.branches || []).find((b: any) => b.id === register.branchId);
    const openedDateLabel = new Date(register.openedAt).toLocaleDateString('es-PY', {
      timeZone: 'America/Asuncion',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });

    register.status = 'CERRADA';
    register.closureType = 'AUTOMATICO_SIN_ARQUEO';
    register.closedBy = null;
    register.historicalClosedByName = 'Cierre Automático del Sistema';
    register.closedAt = nowIso;
    register.autoClosedAt = nowIso;
    register.autoClosedResponsibleUserId = register.openedBy || null;
    register.closingAmountExpected = expectedCash;
    register.closingAmountReal = expectedCash;
    register.differenceAmount = 0;
    register.withdrawalAmount = 0;
    register.carryoverAmount = carryoverAmount;
    // Jamás inyectar eventos del sistema dentro de `observations` (reservado solo para notas manuales del cajero).

    const auditLog = {
      id: crypto.randomUUID(),
      organizationId: register.organizationId,
      branchId: register.branchId,
      userId: register.openedBy || triggeredByUserId || null,
      action: 'AUTO_CLOSE_CASH_REGISTER',
      entity: 'CASH_REGISTER',
      entityId: register.id,
      ipAddress: '127.0.0.1',
      userAgent: `OdontoPro Auto-Close (${trigger})`,
      oldValues: {
        status: 'ABIERTA',
        openedAt: register.openedAt,
        openingAmount: register.openingAmount,
      },
      newValues: {
        status: 'CERRADA',
        closureType: 'AUTOMATICO_SIN_ARQUEO',
        closingAmountExpected: expectedCash,
        closingAmountReal: expectedCash,
        differenceAmount: 0,
        withdrawalAmount: 0,
        carryoverAmount,
        responsibleUserId: register.openedBy || null,
        responsibleUserName: responsibleName,
        trigger,
        openedDateAsuncion: openedIso,
      },
      description: `Cierre Automático (Sin arqueo físico) en ${branch?.name || register.branchId} del turno del ${openedDateLabel}. Cajero responsable: ${responsibleName}. Efectivo teórico provisional: ₲ ${expectedCash.toLocaleString('es-PY')}.`,
      createdAt: nowIso,
    };

    data.auditLogs.unshift(auditLog);
    closedRegisters.push(register);
    auditLogs.push(auditLog);
  }

  return { closedRegisters, auditLogs };
}

/**
 * Ejecuta y persiste el cierre automático de cajas vencidas para una organización
 * dentro de un bloqueo atómico (totalmente idempotente ante concurrencia).
 */
export async function ensureNoStaleOpenCashRegistersForOrg(params: {
  organizationId: string;
  branchId?: string;
  referenceDate?: Date;
  closeEvenIfTodayAtEndOfDay?: boolean;
  trigger: AutoCloseTriggerSource;
  triggeredByUserId?: string | null;
}): Promise<{ closedRegisters: any[]; auditLogs: any[]; stateVersion: number }> {
  const { organizationId } = params;
  return await withOrgTransactionLock(organizationId, async () => {
    const state = getServerDbState();
    const data = state.data;
    const { closedRegisters, auditLogs } = autoCloseStaleCashRegistersInMemory({
      data,
      organizationId,
      branchId: params.branchId,
      referenceDate: params.referenceDate,
      closeEvenIfTodayAtEndOfDay: params.closeEvenIfTodayAtEndOfDay,
      trigger: params.trigger,
      triggeredByUserId: params.triggeredByUserId,
    });

    if (closedRegisters.length === 0) {
      return { closedRegisters: [], auditLogs: [], stateVersion: getServerStateVersion() };
    }

    const stateVersion = await saveDatabaseStateStrict({
      upserts: {
        cashRegisters: closedRegisters,
        auditLogs,
      },
    });
    return { closedRegisters, auditLogs, stateVersion };
  });
}

/**
 * Recorre todas las organizaciones con turnos ABIERTOS vencidos y los cierra atómicamente por organización.
 * Se invoca al arranque del servidor y por el planificador diario (23:59 hora Paraguay).
 */
export async function autoCloseAllStaleCashRegisters(params?: {
  referenceDate?: Date;
  closeEvenIfTodayAtEndOfDay?: boolean;
  trigger?: AutoCloseTriggerSource;
}): Promise<{ closedRegisters: any[]; auditLogs: any[] }> {
  const referenceDate = params?.referenceDate || new Date();
  const closeEvenIfTodayAtEndOfDay = Boolean(params?.closeEvenIfTodayAtEndOfDay);
  const trigger = params?.trigger || 'SCHEDULED_EOD';
  const data = getServerDbState().data || {};
  const todayIso = getAsuncionIsoDate(referenceDate) || getTodayAsuncionISO();

  const candidateOrgIds = new Set<string>();
  for (const cr of Array.isArray(data.cashRegisters) ? data.cashRegisters : []) {
    if (!cr || cr.status !== 'ABIERTA' || !cr.organizationId) continue;
    if (Boolean(cr.skipAutoClose)) continue;
    const openedIso = getAsuncionIsoDate(cr.openedAt);
    if (!openedIso) continue;
    const matches = closeEvenIfTodayAtEndOfDay ? openedIso <= todayIso : openedIso < todayIso;
    if (matches) {
      candidateOrgIds.add(String(cr.organizationId));
    }
  }

  const allClosed: any[] = [];
  const allAudits: any[] = [];
  for (const orgId of candidateOrgIds) {
    const res = await ensureNoStaleOpenCashRegistersForOrg({
      organizationId: orgId,
      referenceDate,
      closeEvenIfTodayAtEndOfDay,
      trigger,
    });
    allClosed.push(...res.closedRegisters);
    allAudits.push(...res.auditLogs);
  }
  return { closedRegisters: allClosed, auditLogs: allAudits };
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
  | { ok: true; openRegister: any | null; autoClosedRegisters?: any[] }
  | {
      ok: false;
      status: 409;
      code: typeof CASH_CLOSED_ERROR_CODE;
      error: string;
      branchId: string | null;
      autoClosedRegisters?: any[];
    };

/**
 * Punto único de validación de turno de caja abierto en el servidor.
 * Aplica a todos los roles (incluido SUPER_ADMIN), rutas REST y /api/db/delta.
 * Incluye respaldo lazy obligatorio: si existe una caja ABIERTA de un día anterior,
 * la cierra automáticamente antes de evaluar si hoy hay caja abierta.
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

  let autoClosedRegisters: any[] = [];
  if (branchId) {
    const staleResult = autoCloseStaleCashRegistersInMemory({
      data,
      organizationId,
      branchId,
      trigger: 'LAZY_OPEN_OR_OPERATION',
      triggeredByUserId: userId,
    });
    if (staleResult.closedRegisters.length > 0) {
      autoClosedRegisters = staleResult.closedRegisters;
      try {
        await saveDatabaseStateStrict({
          upserts: {
            cashRegisters: staleResult.closedRegisters,
            auditLogs: staleResult.auditLogs,
          },
        });
      } catch {
        // Persistir de forma segura; el cierre ya se aplicó en memoria dentro del lock de la organización
      }
    }
  }

  const openRegister = branchId
    ? findOpenCashRegisterForBranch(data, organizationId, branchId)
    : null;

  if (openRegister) {
    return { ok: true, openRegister, autoClosedRegisters };
  }

  const mustEnforce = alwaysRequire || isCashRequireOpenShiftEnabled();
  if (!mustEnforce) {
    return { ok: true, openRegister: null, autoClosedRegisters };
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
  const staleNotice =
    autoClosedRegisters.length > 0
      ? ' El turno abierto de un día anterior fue cerrado automáticamente. Abra la caja del día actual para continuar.'
      : '';

  return {
    ok: false,
    status: 409,
    code: CASH_CLOSED_ERROR_CODE,
    branchId,
    autoClosedRegisters,
    error:
      (customErrorMessage ||
        `Caja cerrada${branchLabel}. Debe abrir un turno de caja antes de registrar cobros o movimientos de dinero.`) +
      staleNotice,
  };
}

