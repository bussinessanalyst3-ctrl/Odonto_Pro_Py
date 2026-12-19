import express from 'express';
import crypto from 'crypto';
import { authenticateServerRequest } from '../security.ts';
import {
  getServerDbState,
  saveDatabaseStateStrict,
  withOrgTransactionLock,
} from '../stateStore.ts';
import {
  getOwnerSystemHealth,
  queryPersistedSystemErrors,
} from '../healthMonitor.ts';
import { isSuperAdminRole } from '../../src/security/rbacHierarchy.ts';
import {
  ALLOWED_CASH_PAYMENT_METHODS,
  computeCashRegisterArqueo,
  formatPaymentMethodLabel,
} from '../../src/utils/cashClosureArqueo.ts';
import {
  allocatePaymentToInstallments,
  hasTreatmentAgreedTotal,
  revertInstallmentAllocations,
} from '../../src/utils/orthodonticsPlan.ts';
import {
  ensurePayrollIntegrity,
  getUserDisplayName,
  reverseCommissionsForAnnulledPayment,
} from '../../src/db/payrollEngine.ts';
import { getTodayAsuncionISO } from '../../src/config/appBrand.ts';
import type { DbDeltaPayload } from '../../src/db/pgRepository.ts';

export type SuperAdminOverrideEntityType = 'cash_register' | 'payment' | 'quote' | 'treatment';

export interface OverrideFieldDiff {
  field: string;
  label: string;
  before: any;
  after: any;
  format?: 'currency' | 'status' | 'date' | 'text' | 'number';
}

export interface OverrideAffectedModule {
  module: string;
  entity: string;
  entityId: string;
  label: string;
  summary: string;
  before: Record<string, any>;
  after: Record<string, any>;
}

export interface OverrideSimulationResult {
  canCommit: boolean;
  blockingErrors: string[];
  warnings: string[];
  entityType: SuperAdminOverrideEntityType;
  entityId: string;
  organizationId: string;
  branchId: string | null;
  recordLabel: string;
  fieldDiffs: OverrideFieldDiff[];
  affectedModules: OverrideAffectedModule[];
  oldSnapshot: Record<string, any>;
  newSnapshot: Record<string, any>;
  delta: DbDeltaPayload;
  updatedCollections: Record<string, any[]>;
}

const VALID_QUOTE_STATUSES = new Set(['BORRADOR', 'ENVIADO', 'APROBADO', 'RECHAZADO', 'VENCIDO']);
const VALID_TREATMENT_STATUSES = new Set(['PLANIFICADO', 'EN_PROGRESO', 'COMPLETADO', 'CANCELADO']);
const VALID_CASH_STATUSES = new Set(['ABIERTA', 'CERRADA']);
const VALID_PAYMENT_STATUSES = new Set(['ACTIVO', 'ANULADO']);

function getConfiguredOwnerEmail(): string {
  return String(process.env.OWNER_EMAIL || '').trim().toLowerCase();
}

export function isSuperAdminOrOwnerUser(auth: { actor?: { role?: string }; user?: { email?: string; roleId?: string } }): boolean {
  const role = String(auth.actor?.role || auth.user?.roleId || '').trim().toUpperCase();
  if (isSuperAdminRole(role)) return true;
  const ownerEmail = getConfiguredOwnerEmail();
  const userEmail = String(auth.user?.email || '').trim().toLowerCase();
  return Boolean(ownerEmail && userEmail && userEmail === ownerEmail);
}

/**
 * Middleware estricto para /api/superadmin/*:
 * - Exige sesión válida (401 si no hay sesión).
 * - Permite acceso exclusivamente a rol SUPER_ADMIN o al correo OWNER_EMAIL (403 al resto).
 */
export function requireSuperAdminOrOwner(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const auth = authenticateServerRequest(req);
  if (!auth.authenticated || !auth.actor || !auth.user) {
    res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
    return;
  }

  if (!isSuperAdminOrOwnerUser(auth)) {
    res.status(403).json({
      error: '403 Prohibido: Acceso exclusivo para Super Administrador o Propietario de la plataforma.',
      code: 'SUPERADMIN_ONLY',
    });
    return;
  }

  (req as any).superAdminAuth = auth;
  next();
}

function captureCollectionsSnapshot(data: any, keys: string[]): Record<string, any> {
  const snap: Record<string, any> = {};
  for (const key of keys) {
    snap[key] = data[key] !== undefined ? structuredClone(data[key]) : undefined;
  }
  return snap;
}

function restoreCollectionsSnapshot(data: any, snap: Record<string, any>): void {
  for (const [key, val] of Object.entries(snap)) {
    data[key] = val;
  }
}

function normalizeIntPyg(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null;
  return n;
}

function pushDiffIfChanged(
  diffs: OverrideFieldDiff[],
  field: string,
  label: string,
  before: any,
  after: any,
  format: OverrideFieldDiff['format'] = 'text'
): void {
  const normBefore = before === undefined ? null : before;
  const normAfter = after === undefined ? null : after;
  if (JSON.stringify(normBefore) !== JSON.stringify(normAfter)) {
    diffs.push({ field, label, before: normBefore, after: normAfter, format });
  }
}

function buildOrgLookup(state: { data?: any; organizationsList?: any[] }) {
  const orgs = Array.isArray(state.organizationsList) ? state.organizationsList : [];
  const orgMap = new Map<string, any>();
  orgs.forEach((o: any) => orgMap.set(o.id, o));
  if (state.data?.organization?.id && !orgMap.has(state.data.organization.id)) {
    orgMap.set(state.data.organization.id, state.data.organization);
  }
  return orgMap;
}

/**
 * Motor puro y determinista de Override Controlado.
 * Opera sobre el objeto `data` recibido (clonado en preview, real bajo lock en commit)
 * garantizando idéntica validación y recálculo en cascada entre simulación y ejecución.
 */
function executeOverrideOnData(params: {
  data: any;
  entityType: SuperAdminOverrideEntityType;
  entityId: string;
  changes: Record<string, any>;
  actorUser: any;
  reason?: string;
}): OverrideSimulationResult | { errorStatus: number; error: string } {
  const { data, entityType, entityId, changes, actorUser, reason } = params;
  ensurePayrollIntegrity(data);
  if (!Array.isArray(data.cashRegisters)) data.cashRegisters = [];
  if (!Array.isArray(data.cashMovements)) data.cashMovements = [];
  if (!Array.isArray(data.payments)) data.payments = [];
  if (!Array.isArray(data.quotes)) data.quotes = [];
  if (!Array.isArray(data.quoteItems)) data.quoteItems = [];
  if (!Array.isArray(data.treatments)) data.treatments = [];
  if (!Array.isArray(data.treatmentInstallments)) data.treatmentInstallments = [];
  if (!Array.isArray(data.insuranceClaims)) data.insuranceClaims = [];
  if (!Array.isArray(data.generatedCommissions)) data.generatedCommissions = [];

  const nowIso = new Date().toISOString();
  const todayAsuncion = getTodayAsuncionISO();
  const blockingErrors: string[] = [];
  const warnings: string[] = [];
  const fieldDiffs: OverrideFieldDiff[] = [];
  const affectedModules: OverrideAffectedModule[] = [];
  const upserts: Record<string, any[]> = {};
  const deletes: Record<string, string[]> = {};

  const addUpsert = (col: string, item: any) => {
    if (!item) return;
    if (!upserts[col]) upserts[col] = [];
    const idx = upserts[col].findIndex((x: any) => x.id === item.id);
    if (idx >= 0) upserts[col][idx] = item;
    else upserts[col].push(item);
  };

  // ==========================================================================
  // 1. OVERRIDE DE CIERRE / TURNO DE CAJA (ABIERTA O CERRADA)
  // ==========================================================================
  if (entityType === 'cash_register') {
    const reg = data.cashRegisters.find((cr: any) => cr.id === entityId);
    if (!reg) {
      return { errorStatus: 404, error: 'El turno/cierre de caja especificado no existe.' };
    }

    const oldSnapshot = structuredClone(reg);
    const shiftMovements = data.cashMovements.filter((m: any) => m.cashRegisterId === reg.id);
    const oldArqueo = computeCashRegisterArqueo({
      openingAmount: Number(oldSnapshot.openingAmount ?? 0),
      movements: shiftMovements,
      countedCash: oldSnapshot.closingAmountReal ?? null,
    });

    const nextStatus =
      changes.status !== undefined
        ? String(changes.status).trim().toUpperCase()
        : String(reg.status || 'ABIERTA').toUpperCase();
    if (!VALID_CASH_STATUSES.has(nextStatus)) {
      blockingErrors.push('Estado de caja inválido. Use ABIERTA o CERRADA.');
    }

    const isReopening = nextStatus === 'ABIERTA' && oldSnapshot.status === 'CERRADA';
    const formatShiftDate = (iso?: string | null) => {
      if (!iso) return 'fecha desconocida';
      try {
        return new Date(iso).toLocaleDateString('es-PY', {
          timeZone: 'America/Asuncion',
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
        });
      } catch {
        return String(iso).slice(0, 10);
      }
    };

    if (isReopening) {
      const otherOpen = data.cashRegisters.find(
        (cr: any) =>
          cr.id !== reg.id &&
          cr.organizationId === reg.organizationId &&
          cr.branchId === reg.branchId &&
          cr.status === 'ABIERTA'
      );
      if (otherOpen) {
        blockingErrors.push(
          `No se puede reabrir este turno porque ya existe otra caja abierta en la misma sucursal (Turno ${otherOpen.id.slice(0, 8)}, apertura ${formatShiftDate(otherOpen.openedAt)}). Ciérrela primero para evitar dos cajas abiertas simultáneamente.`
        );
      } else {
        warnings.push(
          'Se reabrirá un turno previamente cerrado. Se limpiarán los datos de cierre/arqueo y se activará la protección contra auto-cierre hasta el próximo cierre manual definitivo.'
        );
      }

      const closedAtMs = oldSnapshot.closedAt ? new Date(oldSnapshot.closedAt).getTime() : NaN;
      const subsequentShifts = data.cashRegisters.filter((cr: any) => {
        if (!cr || cr.id === reg.id) return false;
        if (cr.organizationId !== reg.organizationId || cr.branchId !== reg.branchId) return false;
        if (cr.carryoverSourceRegisterId && cr.carryoverSourceRegisterId === reg.id) return true;
        if (Number.isFinite(closedAtMs) && cr.openedAt) {
          const openedMs = new Date(cr.openedAt).getTime();
          return Number.isFinite(openedMs) && openedMs > closedAtMs;
        }
        return false;
      });
      if (subsequentShifts.length > 0) {
        const listLabel = subsequentShifts
          .slice(0, 4)
          .map((s: any) => `Turno ${s.id.slice(0, 8)} (${formatShiftDate(s.openedAt)})`)
          .join(', ');
        const extra = subsequentShifts.length > 4 ? ` y ${subsequentShifts.length - 4} más` : '';
        warnings.push(
          `Existen ${subsequentShifts.length} turno(s) posterior(es) en esta sucursal que arrastraron saldo o se abrieron tras este cierre: ${listLabel}${extra}. Al volver a cerrar este turno reabierto deberá revisar la continuidad de saldos.`
        );
      }
    }

    const rawOpening = changes.openingAmount !== undefined ? changes.openingAmount : changes.openingBalance;
    const nextOpening =
      rawOpening !== undefined
        ? normalizeIntPyg(rawOpening)
        : Number(reg.openingAmount || 0);
    if (nextOpening === null || nextOpening < 0) {
      blockingErrors.push('El fondo inicial debe ser un monto entero en guaraníes mayor o igual a 0.');
    }

    const nextOpenedAt =
      changes.openedAt !== undefined && String(changes.openedAt).trim()
        ? new Date(String(changes.openedAt)).toISOString()
        : reg.openedAt;
    if (changes.openedAt !== undefined && Number.isNaN(new Date(String(changes.openedAt)).getTime())) {
      blockingErrors.push('La fecha de apertura no tiene un formato válido.');
    }

    let nextClosedAt = reg.closedAt ?? null;
    if (nextStatus === 'ABIERTA') {
      nextClosedAt = null;
    } else if (changes.closedAt !== undefined) {
      if (!String(changes.closedAt || '').trim()) {
        nextClosedAt = reg.closedAt || nowIso;
      } else if (Number.isNaN(new Date(String(changes.closedAt)).getTime())) {
        blockingErrors.push('La fecha de cierre no tiene un formato válido.');
      } else {
        nextClosedAt = new Date(String(changes.closedAt)).toISOString();
      }
    } else if (!nextClosedAt) {
      nextClosedAt = nowIso;
    }

    const rawObs = changes.observations !== undefined ? changes.observations : changes.notes;
    const nextObservations =
      rawObs !== undefined
        ? String(rawObs || '').trim().slice(0, 1000) || null
        : reg.observations ?? null;

    // Aplicar apertura antes de recalcular el arqueo
    if (nextOpening !== null && nextOpening >= 0) {
      reg.openingAmount = nextOpening;
    }
    reg.status = nextStatus;
    reg.openedAt = nextOpenedAt;
    reg.closedAt = nextClosedAt;
    reg.observations = nextObservations;

    const rawReal =
      changes.closingAmountReal !== undefined ? changes.closingAmountReal : changes.actualCashBalance;

    let resolvedReal: number | null = null;
    if (nextStatus === 'CERRADA') {
      if (rawReal !== undefined && rawReal !== '' && rawReal !== null) {
        resolvedReal = normalizeIntPyg(rawReal);
        if (resolvedReal === null || resolvedReal < 0) {
          blockingErrors.push('El monto contado físico en cajón debe ser un número entero mayor o igual a 0.');
        }
      } else if (reg.closingAmountReal !== null && reg.closingAmountReal !== undefined) {
        resolvedReal = Number(reg.closingAmountReal);
      }
    }

    const newArqueo = computeCashRegisterArqueo({
      openingAmount: Number(reg.openingAmount || 0),
      movements: shiftMovements,
      countedCash: nextStatus === 'CERRADA' ? resolvedReal : null,
    });
    reg.closingAmountExpected = nextStatus === 'CERRADA' ? newArqueo.expectedCashInDrawer : null;

    if (nextStatus === 'CERRADA') {
      const effectiveReal =
        resolvedReal !== null && resolvedReal >= 0 ? resolvedReal : newArqueo.expectedCashInDrawer;
      reg.closingAmountReal = effectiveReal;
      reg.differenceAmount = effectiveReal - newArqueo.expectedCashInDrawer;
      reg.skipAutoClose = false;
      if (!reg.closedBy) reg.closedBy = actorUser.id;
    } else {
      reg.closingAmountReal = null;
      reg.differenceAmount = null;
      reg.closedBy = null;
      reg.historicalClosedByName = null;
      reg.withdrawalAmount = 0;
      reg.carryoverAmount = null;
      reg.closureType = 'MANUAL';
      reg.autoClosedAt = null;
      reg.autoClosedResponsibleUserId = null;
      if (isReopening) {
        reg.skipAutoClose = true;
      }
    }

    pushDiffIfChanged(fieldDiffs, 'status', 'Estado del turno', oldSnapshot.status, reg.status, 'status');
    pushDiffIfChanged(
      fieldDiffs,
      'skipAutoClose',
      'Protección contra auto-cierre',
      oldSnapshot.skipAutoClose ? 'Activa' : 'Inactiva',
      reg.skipAutoClose ? 'Activa' : 'Inactiva',
      'text'
    );
    pushDiffIfChanged(
      fieldDiffs,
      'closureType',
      'Tipo de cierre',
      oldSnapshot.closureType || 'MANUAL',
      reg.closureType || 'MANUAL',
      'status'
    );
    pushDiffIfChanged(fieldDiffs, 'openingAmount', 'Fondo inicial', oldSnapshot.openingAmount, reg.openingAmount, 'currency');
    pushDiffIfChanged(fieldDiffs, 'closingAmountExpected', 'Efectivo esperado (recalculado)', oldSnapshot.closingAmountExpected, reg.closingAmountExpected, 'currency');
    pushDiffIfChanged(fieldDiffs, 'closingAmountReal', 'Efectivo contado físico', oldSnapshot.closingAmountReal, reg.closingAmountReal, 'currency');
    pushDiffIfChanged(fieldDiffs, 'differenceAmount', 'Diferencia de arqueo', oldSnapshot.differenceAmount, reg.differenceAmount, 'currency');
    pushDiffIfChanged(fieldDiffs, 'withdrawalAmount', 'Retiro en cierre', oldSnapshot.withdrawalAmount ?? 0, reg.withdrawalAmount ?? 0, 'currency');
    pushDiffIfChanged(fieldDiffs, 'carryoverAmount', 'Arrastre siguiente turno', oldSnapshot.carryoverAmount ?? null, reg.carryoverAmount ?? null, 'currency');
    pushDiffIfChanged(fieldDiffs, 'historicalClosedByName', 'Cerrado por', oldSnapshot.historicalClosedByName ?? null, reg.historicalClosedByName ?? null, 'text');
    pushDiffIfChanged(fieldDiffs, 'autoClosedAt', 'Fecha cierre automático', oldSnapshot.autoClosedAt ?? null, reg.autoClosedAt ?? null, 'date');
    pushDiffIfChanged(fieldDiffs, 'openedAt', 'Fecha de apertura', oldSnapshot.openedAt, reg.openedAt, 'date');
    pushDiffIfChanged(fieldDiffs, 'closedAt', 'Fecha de cierre', oldSnapshot.closedAt, reg.closedAt, 'date');
    pushDiffIfChanged(fieldDiffs, 'observations', 'Observaciones', oldSnapshot.observations ?? null, reg.observations ?? null, 'text');

    if (oldSnapshot.status === 'CERRADA' && !isReopening && fieldDiffs.length > 0) {
      warnings.push('Modificación directa sobre un turno de caja CERRADO. El arqueo consolidado y la diferencia se recalculan automáticamente.');
    }

    if (oldArqueo.totalGeneralConsolidado !== newArqueo.totalGeneralConsolidado) {
      affectedModules.push({
        module: 'Caja y Arqueo Consolidado',
        entity: 'CASH_REGISTER_ARQUEO',
        entityId: reg.id,
        label: `Arqueo consolidado del turno`,
        summary: `Total consolidado actualizado de ₲ ${oldArqueo.totalGeneralConsolidado.toLocaleString('es-PY')} a ₲ ${newArqueo.totalGeneralConsolidado.toLocaleString('es-PY')}.`,
        before: {
          expectedCashInDrawer: oldArqueo.expectedCashInDrawer,
          totalGeneralConsolidado: oldArqueo.totalGeneralConsolidado,
        },
        after: {
          expectedCashInDrawer: newArqueo.expectedCashInDrawer,
          totalGeneralConsolidado: newArqueo.totalGeneralConsolidado,
        },
      });
    }

    addUpsert('cashRegisters', reg);
    return {
      canCommit: blockingErrors.length === 0 && fieldDiffs.length > 0,
      blockingErrors:
        blockingErrors.length === 0 && fieldDiffs.length === 0
          ? ['No se detectaron cambios respecto a los valores actuales del turno de caja.']
          : blockingErrors,
      warnings,
      entityType,
      entityId: reg.id,
      organizationId: reg.organizationId,
      branchId: reg.branchId || null,
      recordLabel: isReopening
        ? `Turno Caja ${reg.id.slice(0, 8)} (ABIERTA — sin auto-cierre)`
        : `Turno Caja ${reg.id.slice(0, 8)} (${reg.status})`,
      fieldDiffs,
      affectedModules,
      oldSnapshot,
      newSnapshot: structuredClone(reg),
      delta: { upserts, deletes },
      updatedCollections: upserts,
    };
  }

  // ==========================================================================
  // 2. OVERRIDE DE RECIBO (PAYMENT) + CASCADA A CAJA, TRATAMIENTO, CUOTAS Y COMISIONES
  // ==========================================================================
  if (entityType === 'payment') {
    const payment = data.payments.find((p: any) => p.id === entityId);
    if (!payment) {
      return { errorStatus: 404, error: 'El recibo especificado no existe.' };
    }

    const oldSnapshot = structuredClone(payment);
    const oldStatus = String(payment.status || 'ACTIVO').toUpperCase();
    const oldAmount = Number(payment.amount || 0);

    const nextAmount =
      changes.amount !== undefined ? normalizeIntPyg(changes.amount) : oldAmount;
    if (nextAmount === null || nextAmount <= 0) {
      blockingErrors.push('El importe del recibo debe ser un número entero mayor a 0 en guaraníes.');
    }

    const nextMethod =
      changes.paymentMethod !== undefined
        ? String(changes.paymentMethod).trim().toUpperCase()
        : String(payment.paymentMethod || 'EFECTIVO').toUpperCase();
    if (!ALLOWED_CASH_PAYMENT_METHODS.has(nextMethod)) {
      blockingErrors.push(
        `Método de pago inválido (${nextMethod}). Permitidos: ${Array.from(ALLOWED_CASH_PAYMENT_METHODS).join(', ')}.`
      );
    }

    const nextStatus =
      changes.status !== undefined
        ? String(changes.status).trim().toUpperCase()
        : oldStatus;
    if (!VALID_PAYMENT_STATUSES.has(nextStatus)) {
      blockingErrors.push('Estado de recibo inválido. Use ACTIVO o ANULADO.');
    }

    const nextNotes =
      changes.notes !== undefined
        ? String(changes.notes || '').trim().slice(0, 500)
        : payment.notes || '';

    let nextPaymentDate = payment.paymentDate;
    if (changes.paymentDate !== undefined && String(changes.paymentDate || '').trim()) {
      const parsed = new Date(String(changes.paymentDate));
      if (Number.isNaN(parsed.getTime())) {
        blockingErrors.push('La fecha del recibo no es válida.');
      } else {
        nextPaymentDate = parsed.toISOString();
      }
    }

    const effectiveAmount = nextAmount !== null && nextAmount > 0 ? nextAmount : oldAmount;

    payment.amount = effectiveAmount;
    payment.paymentMethod = nextMethod;
    payment.notes = nextNotes;
    payment.paymentDate = nextPaymentDate;
    payment.status = nextStatus;

    if (nextStatus === 'ANULADO' && oldStatus !== 'ANULADO') {
      payment.annulledAt = nowIso;
      payment.annulledBy = actorUser.id;
      payment.annulledReason = reason || 'Anulación administrativa SuperAdmin';
    } else if (nextStatus === 'ACTIVO' && oldStatus === 'ANULADO') {
      payment.annulledAt = null;
      payment.annulledBy = null;
      payment.annulledReason = null;
    }

    pushDiffIfChanged(fieldDiffs, 'amount', 'Importe del recibo', oldSnapshot.amount, payment.amount, 'currency');
    pushDiffIfChanged(
      fieldDiffs,
      'paymentMethod',
      'Medio de pago',
      formatPaymentMethodLabel(oldSnapshot.paymentMethod),
      formatPaymentMethodLabel(payment.paymentMethod),
      'text'
    );
    pushDiffIfChanged(fieldDiffs, 'status', 'Estado del recibo', oldStatus, nextStatus, 'status');
    pushDiffIfChanged(fieldDiffs, 'paymentDate', 'Fecha de pago', oldSnapshot.paymentDate, payment.paymentDate, 'date');
    pushDiffIfChanged(fieldDiffs, 'notes', 'Concepto / notas', oldSnapshot.notes || '', payment.notes || '', 'text');

    addUpsert('payments', payment);

    // 2a. Cascada -> Movimiento de Caja vinculado
    const linkedMovement = payment.cashMovementId
      ? data.cashMovements.find((m: any) => m.id === payment.cashMovementId)
      : null;

    if (linkedMovement) {
      const movBefore = {
        amount: linkedMovement.amount,
        paymentMethod: linkedMovement.paymentMethod,
        status: linkedMovement.status || 'ACTIVO',
        concept: linkedMovement.concept,
      };
      linkedMovement.amount = effectiveAmount;
      linkedMovement.paymentMethod = nextMethod;
      if (changes.notes !== undefined && nextNotes) {
        linkedMovement.concept = nextNotes;
      }
      linkedMovement.status = nextStatus === 'ANULADO' ? 'ANULADO' : 'ACTIVO';
      linkedMovement.updatedAt = nowIso;
      linkedMovement.updatedBy = actorUser.id;
      if (nextStatus === 'ANULADO') {
        linkedMovement.annulledAt = linkedMovement.annulledAt || nowIso;
        linkedMovement.annulledBy = linkedMovement.annulledBy || actorUser.id;
        linkedMovement.annulledReason = reason || 'Sincronizado por anulación de recibo (SuperAdmin)';
      } else {
        linkedMovement.annulledAt = null;
        linkedMovement.annulledBy = null;
        linkedMovement.annulledReason = null;
      }
      addUpsert('cashMovements', linkedMovement);

      affectedModules.push({
        module: 'Movimientos de Caja',
        entity: 'CASH_MOVEMENT',
        entityId: linkedMovement.id,
        label: `Movimiento vinculado ${linkedMovement.referenceNumber || linkedMovement.id.slice(0, 8)}`,
        summary: `Monto ₲ ${effectiveAmount.toLocaleString('es-PY')} · ${formatPaymentMethodLabel(nextMethod)} · Estado ${linkedMovement.status}.`,
        before: movBefore,
        after: {
          amount: linkedMovement.amount,
          paymentMethod: linkedMovement.paymentMethod,
          status: linkedMovement.status,
          concept: linkedMovement.concept,
        },
      });
    }

    // 2b. Cascada -> Turno / Cierre de Caja vinculado (incluso si está CERRADA)
    const targetRegisterId = payment.cashRegisterId || linkedMovement?.cashRegisterId || null;
    if (targetRegisterId) {
      const reg = data.cashRegisters.find((cr: any) => cr.id === targetRegisterId);
      if (reg) {
        const regBefore = {
          status: reg.status,
          closingAmountExpected: reg.closingAmountExpected,
          closingAmountReal: reg.closingAmountReal,
          differenceAmount: reg.differenceAmount,
        };
        const shiftMovements = data.cashMovements.filter((m: any) => m.cashRegisterId === reg.id);
        const newArqueo = computeCashRegisterArqueo({
          openingAmount: Number(reg.openingAmount || 0),
          movements: shiftMovements,
          countedCash: reg.closingAmountReal ?? null,
        });
        if (reg.status === 'CERRADA') {
          reg.closingAmountExpected = newArqueo.expectedCashInDrawer;
          if (reg.closingAmountReal !== null && reg.closingAmountReal !== undefined) {
            reg.differenceAmount = Number(reg.closingAmountReal) - newArqueo.expectedCashInDrawer;
          }
          warnings.push(
            `Este recibo pertenece a un turno de caja CERRADO (${reg.id.slice(0, 8)}). Se recalculará en sitio el esperado en cajón y la diferencia de cierre.`
          );
        }
        addUpsert('cashRegisters', reg);
        affectedModules.push({
          module: 'Cierre / Turno de Caja',
          entity: 'CASH_REGISTER',
          entityId: reg.id,
          label: `Turno ${reg.id.slice(0, 8)} (${reg.status})`,
          summary: `Esperado cajón: ₲ ${newArqueo.expectedCashInDrawer.toLocaleString('es-PY')} · Total consolidado: ₲ ${newArqueo.totalGeneralConsolidado.toLocaleString('es-PY')}.`,
          before: regBefore,
          after: {
            status: reg.status,
            closingAmountExpected: reg.closingAmountExpected,
            closingAmountReal: reg.closingAmountReal,
            differenceAmount: reg.differenceAmount,
          },
        });
      }
    }

    // 2c. Cascada -> Tratamiento y Cuotas de Ortodoncia
    if (payment.treatmentId) {
      const treat = data.treatments.find(
        (t: any) => t.id === payment.treatmentId && t.organizationId === payment.organizationId
      );
      if (treat) {
        const treatBefore = {
          totalAmount: treat.totalAmount,
          paidAmount: treat.paidAmount,
          balanceDue: treat.balanceDue,
        };
        const activeTreatPayments = data.payments.filter(
          (p: any) =>
            p.treatmentId === treat.id &&
            p.organizationId === treat.organizationId &&
            String(p.status || 'ACTIVO').toUpperCase() !== 'ANULADO'
        );
        const recomputedPaid = activeTreatPayments.reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
        if (hasTreatmentAgreedTotal(treat) && recomputedPaid > Number(treat.totalAmount || 0)) {
          blockingErrors.push(
            `El nuevo total pagado del tratamiento (₲ ${recomputedPaid.toLocaleString('es-PY')}) excede el valor acordado (₲ ${Number(treat.totalAmount || 0).toLocaleString('es-PY')}).`
          );
        }

        const planInstallments = data.treatmentInstallments.filter(
          (inst: any) => inst.treatmentId === treat.id && inst.organizationId === treat.organizationId
        );
        const amountOrStatusChanged = effectiveAmount !== oldAmount || nextStatus !== oldStatus;
        if (
          amountOrStatusChanged &&
          planInstallments.length > 0 &&
          (payment.installmentAllocations?.length || payment.treatmentInstallmentId)
        ) {
          const touchedIds = new Set<string>();
          if (oldStatus !== 'ANULADO') {
            const reverted = revertInstallmentAllocations({
              installments: planInstallments,
              allocations: payment.installmentAllocations,
              fallbackInstallmentId: payment.treatmentInstallmentId,
              fallbackAmount: oldAmount,
              todayAsuncionIso: todayAsuncion,
            });
            reverted.forEach((i: any) => touchedIds.add(i.id));
          }
          if (nextStatus === 'ACTIVO') {
            const startInstId =
              payment.treatmentInstallmentId ||
              payment.installmentAllocations?.[0]?.installmentId ||
              null;
            const reallocated = allocatePaymentToInstallments({
              installments: planInstallments,
              amount: effectiveAmount,
              targetInstallmentId: startInstId,
              todayAsuncionIso: todayAsuncion,
            });
            const liveById = new Map<string, any>(planInstallments.map((inst: any) => [inst.id, inst]));
            for (const reInst of reallocated.updatedInstallments) {
              const liveInst = liveById.get(reInst.id);
              if (liveInst) {
                liveInst.paidAmount = reInst.paidAmount;
                liveInst.status = reInst.status;
                liveInst.updatedAt = nowIso;
                touchedIds.add(liveInst.id);
              }
            }
            payment.installmentAllocations = reallocated.allocations;
            payment.treatmentInstallmentId = reallocated.allocations[0]?.installmentId || startInstId || null;
          }
          planInstallments
            .filter((inst: any) => touchedIds.has(inst.id))
            .forEach((inst: any) => {
              inst.updatedAt = nowIso;
              addUpsert('treatmentInstallments', inst);
            });
        }

        treat.paidAmount = recomputedPaid;
        treat.balanceDue = hasTreatmentAgreedTotal(treat)
          ? Math.max(0, Number(treat.totalAmount || 0) - recomputedPaid)
          : 0;
        treat.updatedAt = nowIso;
        addUpsert('treatments', treat);

        affectedModules.push({
          module: 'Planes y Tratamientos',
          entity: 'TREATMENT',
          entityId: treat.id,
          label: treat.title || treat.serviceName || `Tratamiento ${treat.id.slice(0, 8)}`,
          summary: `Pagado: ₲ ${treat.paidAmount.toLocaleString('es-PY')} · Saldo pendiente: ₲ ${treat.balanceDue.toLocaleString('es-PY')}.`,
          before: treatBefore,
          after: {
            totalAmount: treat.totalAmount,
            paidAmount: treat.paidAmount,
            balanceDue: treat.balanceDue,
          },
        });
      }
    }

    // 2d. Cascada -> Comisiones generadas vinculadas
    const linkedComms = data.generatedCommissions.filter((c: any) => c.paymentId === payment.id);
    if (linkedComms.length > 0 && (effectiveAmount !== oldAmount || nextStatus !== oldStatus)) {
      for (const comm of linkedComms) {
        const commStatus = String(comm.status || 'PENDIENTE').toUpperCase();
        if (commStatus === 'PAGADA' || commStatus === 'LIQUIDADA') {
          warnings.push(
            `La comisión ${comm.id.slice(0, 8)} asociada a este recibo ya está en estado ${commStatus} en nómina y no fue sobrescrita automáticamente.`
          );
          continue;
        }
        const commBefore = { status: comm.status, baseAmount: comm.baseAmount, commissionAmount: comm.commissionAmount };
        if (nextStatus === 'ANULADO') {
          reverseCommissionsForAnnulledPayment(
            data,
            payment.id,
            reason || 'Recibo anulado por SuperAdmin',
            actorUser.id
          );
        } else if (effectiveAmount !== oldAmount && commStatus === 'PENDIENTE') {
          const pct = Number(comm.percentageRate || comm.ratePercentage || 0);
          comm.baseAmount = effectiveAmount;
          if (pct > 0) {
            comm.commissionAmount = Math.round((effectiveAmount * pct) / 100);
          }
          comm.updatedAt = nowIso;
        }
        addUpsert('generatedCommissions', comm);
        affectedModules.push({
          module: 'Comisiones / Nómina',
          entity: 'GENERATED_COMMISSION',
          entityId: comm.id,
          label: `Comisión ${comm.id.slice(0, 8)}`,
          summary: `Estado ${comm.status} · Monto comisión ₲ ${Number(comm.commissionAmount || 0).toLocaleString('es-PY')}.`,
          before: commBefore,
          after: { status: comm.status, baseAmount: comm.baseAmount, commissionAmount: comm.commissionAmount },
        });
      }
    }

    return {
      canCommit: blockingErrors.length === 0 && fieldDiffs.length > 0,
      blockingErrors:
        blockingErrors.length === 0 && fieldDiffs.length === 0
          ? ['No se detectaron cambios respecto a los valores actuales del recibo.']
          : blockingErrors,
      warnings,
      entityType,
      entityId: payment.id,
      organizationId: payment.organizationId,
      branchId: payment.branchId || null,
      recordLabel: `Recibo ${payment.receiptNumber || payment.id.slice(0, 8)}`,
      fieldDiffs,
      affectedModules,
      oldSnapshot,
      newSnapshot: structuredClone(payment),
      delta: { upserts, deletes },
      updatedCollections: upserts,
    };
  }

  // ==========================================================================
  // 3. OVERRIDE DE PRESUPUESTO (QUOTE + QUOTE ITEMS + TRATAMIENTO VINCULADO)
  // ==========================================================================
  if (entityType === 'quote') {
    const quote = data.quotes.find((q: any) => q.id === entityId);
    if (!quote) {
      return { errorStatus: 404, error: 'El presupuesto especificado no existe.' };
    }

    const existingItems = data.quoteItems.filter((it: any) => it.quoteId === quote.id);
    const oldSnapshot = {
      ...structuredClone(quote),
      items: structuredClone(existingItems),
    };

    const nextStatus =
      changes.status !== undefined
        ? String(changes.status).trim().toUpperCase()
        : String(quote.status || 'BORRADOR').toUpperCase();
    if (!VALID_QUOTE_STATUSES.has(nextStatus)) {
      blockingErrors.push('Estado de presupuesto inválido.');
    }

    const nextValidUntil =
      changes.validUntil !== undefined
        ? String(changes.validUntil || '').trim().slice(0, 10)
        : quote.validUntil;
    if (nextValidUntil && !/^\d{4}-\d{2}-\d{2}$/.test(nextValidUntil)) {
      blockingErrors.push('La fecha de vigencia debe tener formato AAAA-MM-DD.');
    }

    const nextNotes =
      changes.notes !== undefined
        ? String(changes.notes || '').trim().slice(0, 1500)
        : quote.notes || '';

    const nextGlobalDiscount =
      changes.discountAmount !== undefined
        ? normalizeIntPyg(changes.discountAmount)
        : Number(quote.discountAmount || 0);
    if (nextGlobalDiscount === null || nextGlobalDiscount < 0) {
      blockingErrors.push('El descuento general debe ser un monto entero en guaraníes mayor o igual a 0.');
    }

    // Procesar ítems si se enviaron
    let resultingItems = existingItems;
    if (Array.isArray(changes.items)) {
      if (changes.items.length === 0) {
        blockingErrors.push('Un presupuesto debe conservar al menos un ítem.');
      } else {
        const incomingIds = new Set<string>();
        const builtItems: any[] = [];
        for (const rawItem of changes.items) {
          const qty = Number(rawItem.quantity);
          const unitPrice = normalizeIntPyg(rawItem.unitPrice);
          const itemDiscount =
            rawItem.discount !== undefined ? normalizeIntPyg(rawItem.discount) : 0;

          if (!Number.isInteger(qty) || qty <= 0) {
            blockingErrors.push(`Cantidad inválida en ítem "${rawItem.serviceName || rawItem.description || 'sin nombre'}".`);
            continue;
          }
          if (unitPrice === null || unitPrice < 0) {
            blockingErrors.push(`Precio unitario inválido en ítem "${rawItem.serviceName || rawItem.description || 'sin nombre'}".`);
            continue;
          }
          if (itemDiscount === null || itemDiscount < 0) {
            blockingErrors.push(`Descuento de ítem inválido en "${rawItem.serviceName || rawItem.description || 'sin nombre'}".`);
            continue;
          }

          const existing = rawItem.id
            ? existingItems.find((x: any) => x.id === rawItem.id)
            : null;
          const itemId = existing ? existing.id : crypto.randomUUID();
          incomingIds.add(itemId);
          const gross = qty * unitPrice;
          const subtotal = Math.max(0, gross - itemDiscount);

          const nextItem = {
            ...(existing || {}),
            id: itemId,
            quoteId: quote.id,
            serviceId: rawItem.serviceId ?? existing?.serviceId ?? null,
            serviceName: String(rawItem.serviceName || existing?.serviceName || rawItem.description || 'Servicio').trim().slice(0, 200),
            description: String(rawItem.description || rawItem.serviceName || existing?.description || 'Servicio').trim().slice(0, 300),
            toothNumber: rawItem.toothNumber !== undefined ? rawItem.toothNumber : (existing?.toothNumber ?? null),
            quantity: qty,
            unitPrice,
            originalListPrice: existing?.originalListPrice ?? unitPrice,
            discount: itemDiscount,
            subtotal,
          };
          builtItems.push(nextItem);
        }

        // Eliminar ítems removidos
        const removedIds = existingItems
          .filter((it: any) => !incomingIds.has(it.id))
          .map((it: any) => it.id);
        if (removedIds.length > 0) {
          deletes.quoteItems = removedIds;
          const removedSet = new Set(removedIds);
          data.quoteItems = data.quoteItems.filter((it: any) => !removedSet.has(it.id));
        }

        // Actualizar / insertar ítems en data.quoteItems
        for (const item of builtItems) {
          const idx = data.quoteItems.findIndex((x: any) => x.id === item.id);
          if (idx >= 0) data.quoteItems[idx] = item;
          else data.quoteItems.push(item);
          addUpsert('quoteItems', item);
        }
        resultingItems = builtItems;
      }
    }

    const subtotalItems = resultingItems.reduce((s: number, it: any) => s + Number(it.subtotal || 0), 0);
    const effectiveDiscount = nextGlobalDiscount !== null && nextGlobalDiscount >= 0 ? nextGlobalDiscount : 0;
    const computedFinal = Math.max(0, subtotalItems - effectiveDiscount);

    quote.totalAmount = subtotalItems;
    quote.discountAmount = effectiveDiscount;
    quote.finalAmount = computedFinal;
    quote.status = nextStatus;
    quote.validUntil = nextValidUntil;
    quote.notes = nextNotes;
    quote.updatedAt = nowIso;
    addUpsert('quotes', quote);

    pushDiffIfChanged(fieldDiffs, 'status', 'Estado del presupuesto', oldSnapshot.status, quote.status, 'status');
    pushDiffIfChanged(fieldDiffs, 'totalAmount', 'Subtotal ítems', oldSnapshot.totalAmount, quote.totalAmount, 'currency');
    pushDiffIfChanged(fieldDiffs, 'discountAmount', 'Descuento general', oldSnapshot.discountAmount, quote.discountAmount, 'currency');
    pushDiffIfChanged(fieldDiffs, 'finalAmount', 'Total final del presupuesto', oldSnapshot.finalAmount, quote.finalAmount, 'currency');
    pushDiffIfChanged(fieldDiffs, 'validUntil', 'Fecha de vigencia', oldSnapshot.validUntil, quote.validUntil, 'date');
    pushDiffIfChanged(fieldDiffs, 'notes', 'Notas', oldSnapshot.notes || '', quote.notes || '', 'text');
    if (JSON.stringify(oldSnapshot.items) !== JSON.stringify(resultingItems)) {
      fieldDiffs.push({
        field: 'items',
        label: 'Ítems del presupuesto',
        before: `${oldSnapshot.items.length} ítem(s) · ₲ ${Number(oldSnapshot.totalAmount || 0).toLocaleString('es-PY')}`,
        after: `${resultingItems.length} ítem(s) · ₲ ${subtotalItems.toLocaleString('es-PY')}`,
        format: 'text',
      });
    }

    // Cascada -> Tratamiento vinculado (si el presupuesto fue aprobado y generó tratamiento)
    const linkedTreatment = data.treatments.find(
      (t: any) => t.quoteId === quote.id && t.organizationId === quote.organizationId
    );
    if (linkedTreatment) {
      const alreadyPaid = Number(linkedTreatment.paidAmount || 0);
      if (computedFinal < alreadyPaid) {
        blockingErrors.push(
          `El nuevo total final (₲ ${computedFinal.toLocaleString('es-PY')}) es menor a lo ya cobrado en el tratamiento vinculado (₲ ${alreadyPaid.toLocaleString('es-PY')}). Ajuste o anule los recibos primero.`
        );
      }
      if (nextStatus === 'RECHAZADO' && alreadyPaid > 0) {
        blockingErrors.push(
          `No puede cambiar el presupuesto a RECHAZADO porque su tratamiento vinculado ya tiene ₲ ${alreadyPaid.toLocaleString('es-PY')} cobrados.`
        );
      }

      const treatBefore = {
        totalAmount: linkedTreatment.totalAmount,
        paidAmount: linkedTreatment.paidAmount,
        balanceDue: linkedTreatment.balanceDue,
      };
      linkedTreatment.totalAmount = computedFinal;
      linkedTreatment.balanceDue = Math.max(0, computedFinal - alreadyPaid);
      linkedTreatment.updatedAt = nowIso;
      addUpsert('treatments', linkedTreatment);

      affectedModules.push({
        module: 'Planes y Tratamientos',
        entity: 'TREATMENT',
        entityId: linkedTreatment.id,
        label: linkedTreatment.title || `Tratamiento ${linkedTreatment.id.slice(0, 8)}`,
        summary: `Total actualizado a ₲ ${computedFinal.toLocaleString('es-PY')} · Saldo pendiente recalculado a ₲ ${linkedTreatment.balanceDue.toLocaleString('es-PY')}.`,
        before: treatBefore,
        after: {
          totalAmount: linkedTreatment.totalAmount,
          paidAmount: linkedTreatment.paidAmount,
          balanceDue: linkedTreatment.balanceDue,
        },
      });
    }

    return {
      canCommit: blockingErrors.length === 0 && fieldDiffs.length > 0,
      blockingErrors:
        blockingErrors.length === 0 && fieldDiffs.length === 0
          ? ['No se detectaron cambios respecto a los valores actuales del presupuesto.']
          : blockingErrors,
      warnings,
      entityType,
      entityId: quote.id,
      organizationId: quote.organizationId,
      branchId: quote.branchId || null,
      recordLabel: `Presupuesto ${quote.quoteNumber || quote.id.slice(0, 8)}`,
      fieldDiffs,
      affectedModules,
      oldSnapshot,
      newSnapshot: { ...structuredClone(quote), items: structuredClone(resultingItems) },
      delta: { upserts, deletes },
      updatedCollections: upserts,
    };
  }

  // ==========================================================================
  // 4. OVERRIDE DE TRATAMIENTO / PLAN OPERATIVO-FINANCIERO
  // ==========================================================================
  if (entityType === 'treatment') {
    const treat = data.treatments.find((t: any) => t.id === entityId);
    if (!treat) {
      return { errorStatus: 404, error: 'El plan o tratamiento especificado no existe.' };
    }

    const oldSnapshot = structuredClone(treat);
    const alreadyPaid = Number(treat.paidAmount || 0);

    const nextTotal =
      changes.totalAmount !== undefined
        ? normalizeIntPyg(changes.totalAmount)
        : Number(treat.totalAmount || 0);
    if (nextTotal === null || nextTotal < 0) {
      blockingErrors.push('El monto total debe ser un entero en guaraníes mayor o igual a 0.');
    } else if (hasTreatmentAgreedTotal(treat) && nextTotal < alreadyPaid) {
      blockingErrors.push(
        `El total acordado (₲ ${nextTotal.toLocaleString('es-PY')}) no puede ser menor a lo ya cobrado (₲ ${alreadyPaid.toLocaleString('es-PY')}).`
      );
    }

    const nextStatus =
      changes.status !== undefined
        ? String(changes.status).trim().toUpperCase()
        : String(treat.status || 'EN_PROGRESO').toUpperCase();
    if (!VALID_TREATMENT_STATUSES.has(nextStatus)) {
      blockingErrors.push('Estado de tratamiento inválido.');
    }

    const nextNotes =
      changes.notes !== undefined ? String(changes.notes || '').trim().slice(0, 1500) : treat.notes || '';

    const effectiveTotal = nextTotal !== null && nextTotal >= 0 ? nextTotal : Number(treat.totalAmount || 0);
    treat.totalAmount = effectiveTotal;
    treat.balanceDue = hasTreatmentAgreedTotal(treat) ? Math.max(0, effectiveTotal - alreadyPaid) : 0;
    treat.status = nextStatus;
    treat.notes = nextNotes;
    treat.updatedAt = nowIso;
    addUpsert('treatments', treat);

    pushDiffIfChanged(fieldDiffs, 'totalAmount', 'Monto total acordado', oldSnapshot.totalAmount, treat.totalAmount, 'currency');
    pushDiffIfChanged(fieldDiffs, 'balanceDue', 'Saldo pendiente (recalculado)', oldSnapshot.balanceDue, treat.balanceDue, 'currency');
    pushDiffIfChanged(fieldDiffs, 'status', 'Estado del tratamiento', oldSnapshot.status, treat.status, 'status');
    pushDiffIfChanged(fieldDiffs, 'notes', 'Notas', oldSnapshot.notes || '', treat.notes || '', 'text');

    if (treat.quoteId && effectiveTotal !== oldSnapshot.totalAmount) {
      const linkedQuote = data.quotes.find((q: any) => q.id === treat.quoteId);
      if (linkedQuote) {
        warnings.push(
          `Este tratamiento proviene del presupuesto ${linkedQuote.quoteNumber || linkedQuote.id.slice(0, 8)} (total original ₲ ${Number(linkedQuote.finalAmount || 0).toLocaleString('es-PY')}). Si desea alinear ambos montos, edite el presupuesto directamente.`
        );
      }
    }

    return {
      canCommit: blockingErrors.length === 0 && fieldDiffs.length > 0,
      blockingErrors:
        blockingErrors.length === 0 && fieldDiffs.length === 0
          ? ['No se detectaron cambios respecto a los valores actuales del tratamiento.']
          : blockingErrors,
      warnings,
      entityType,
      entityId: treat.id,
      organizationId: treat.organizationId,
      branchId: treat.branchId || null,
      recordLabel: treat.title || treat.serviceName || `Tratamiento ${treat.id.slice(0, 8)}`,
      fieldDiffs,
      affectedModules,
      oldSnapshot,
      newSnapshot: structuredClone(treat),
      delta: { upserts, deletes },
      updatedCollections: upserts,
    };
  }

  return { errorStatus: 400, error: 'Tipo de entidad no soportado para edición administrativa.' };
}

export function createSuperAdminRouter(): express.Router {
  const router = express.Router();

  router.use(requireSuperAdminOrOwner);

  // GET /api/superadmin/access — Verifica acceso autorizado al Centro de Control SuperAdmin
  router.get('/access', (req, res) => {
    const auth = (req as any).superAdminAuth;
    const ownerEmail = getConfiguredOwnerEmail();
    const userEmail = String(auth.user?.email || '').trim().toLowerCase();
    return res.json({
      allowed: true,
      role: auth.actor.role,
      isOwner: Boolean(ownerEmail && userEmail === ownerEmail),
      user: {
        id: auth.user.id,
        email: auth.user.email,
        name: getUserDisplayName(auth.user),
      },
    });
  });

  // GET /api/superadmin/monitoring — Salud en tiempo real + errores persistidos + actividad crítica
  router.get('/monitoring', async (req, res, next) => {
    try {
      const fresh = String(req.query?.fresh || '') === '1';
      const source = String(req.query?.source || 'all');
      const moduleFilter = String(req.query?.module || 'all');
      const search = String(req.query?.search || '');
      const limit = Math.min(200, Math.max(20, Number(req.query?.limit) || 100));

      const [health, persisted] = await Promise.all([
        getOwnerSystemHealth({ fresh }),
        queryPersistedSystemErrors({ source, module: moduleFilter, search, limit }),
      ]);

      const state = getServerDbState();
      const data = state.data || {};
      const orgMap = buildOrgLookup(state);
      const userMap = new Map<string, any>((data.users || []).map((u: any) => [u.id, u]));

      const allAuditLogs = Array.isArray(data.auditLogs) ? data.auditLogs : [];
      const criticalActions = new Set([
        'SUPERADMIN_OVERRIDE_CASH_REGISTER',
        'SUPERADMIN_OVERRIDE_PAYMENT',
        'SUPERADMIN_OVERRIDE_QUOTE',
        'SUPERADMIN_OVERRIDE_TREATMENT',
        'EDIT_CASH_MOVEMENT',
        'ANNUL_CASH_MOVEMENT',
        'ANNUL_PAYMENT',
        'CLOSE_CASH_REGISTER',
        'OPEN_CASH_REGISTER',
        'OWNER_ORG_SUSPEND',
        'OWNER_ORG_REACTIVATE',
        'CASH_CLOSED_BLOCKED',
      ]);

      const recentCriticalActivity = [...allAuditLogs]
        .filter((log: any) => criticalActions.has(String(log.action || '').toUpperCase()))
        .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
        .slice(0, 60)
        .map((log: any) => {
          const u = userMap.get(log.userId);
          const org = orgMap.get(log.organizationId);
          return {
            id: log.id,
            action: log.action,
            entity: log.entity,
            entityId: log.entityId,
            organizationId: log.organizationId,
            organizationName: org?.name || 'Clínica',
            branchId: log.branchId || null,
            userId: log.userId,
            userName: u ? getUserDisplayName(u) : log.newValues?.performedByName || 'Usuario del sistema',
            reason: log.newValues?.reason || log.newValues?.annulledReason || log.description || '',
            oldValues: log.oldValues ?? null,
            newValues: log.newValues ?? null,
            createdAt: log.createdAt,
          };
        });

      const overridesCount = allAuditLogs.filter((l: any) =>
        String(l.action || '').startsWith('SUPERADMIN_OVERRIDE_')
      ).length;

      return res.json({
        health,
        errors: persisted.events,
        storageMode: persisted.storageMode,
        recentCriticalActivity,
        stats: {
          totalPersistedErrors: persisted.events.length,
          totalChunkErrors: persisted.events.filter((e) => e.source === 'chunk').length,
          totalOverrides: overridesCount,
          organizationsCount: orgMap.size,
        },
      });
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/superadmin/audit — Historial global de auditoría e overrides inmutables
  router.get('/audit', (req, res) => {
    const state = getServerDbState();
    const data = state.data || {};
    const orgMap = buildOrgLookup(state);
    const userMap = new Map<string, any>((data.users || []).map((u: any) => [u.id, u]));

    const onlyOverrides = String(req.query?.onlyOverrides || '') === '1';
    const orgFilter = String(req.query?.organizationId || 'ALL').trim();
    const search = String(req.query?.search || '').trim().toLowerCase();
    const limit = Math.min(200, Math.max(20, Number(req.query?.limit) || 100));

    let list = Array.isArray(data.auditLogs) ? [...data.auditLogs] : [];
    if (onlyOverrides) {
      list = list.filter((l: any) => String(l.action || '').startsWith('SUPERADMIN_OVERRIDE_'));
    }
    if (orgFilter && orgFilter !== 'ALL') {
      list = list.filter((l: any) => l.organizationId === orgFilter);
    }

    const enriched = list
      .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
      .map((log: any) => {
        const u = userMap.get(log.userId);
        const org = orgMap.get(log.organizationId);
        return {
          id: log.id,
          action: log.action,
          entity: log.entity,
          entityId: log.entityId,
          organizationId: log.organizationId,
          organizationName: org?.name || 'Clínica',
          branchId: log.branchId || null,
          userId: log.userId,
          userName: u ? getUserDisplayName(u) : log.newValues?.performedByName || 'Sistema',
          reason: log.newValues?.reason || log.newValues?.annulledReason || log.description || '',
          oldValues: log.oldValues ?? null,
          newValues: log.newValues ?? null,
          createdAt: log.createdAt,
        };
      })
      .filter((item: any) => {
        if (!search) return true;
        return (
          String(item.action || '').toLowerCase().includes(search) ||
          String(item.entity || '').toLowerCase().includes(search) ||
          String(item.entityId || '').toLowerCase().includes(search) ||
          String(item.userName || '').toLowerCase().includes(search) ||
          String(item.reason || '').toLowerCase().includes(search) ||
          String(item.organizationName || '').toLowerCase().includes(search)
        );
      })
      .slice(0, limit);

    return res.json({
      auditLogs: enriched,
      organizations: Array.from(orgMap.values()).map((o: any) => ({ id: o.id, name: o.name, code: o.code })),
    });
  });

  // GET /api/superadmin/records — Buscador global de registros críticos editables con metadatos de dependencias
  router.get('/records', (req, res) => {
    const entity = String(req.query?.entity || 'cash_register').trim() as SuperAdminOverrideEntityType;
    const orgFilter = String(req.query?.organizationId || 'ALL').trim();
    const search = String(req.query?.search || '').trim().toLowerCase();
    const limit = Math.min(150, Math.max(10, Number(req.query?.limit) || 60));

    const state = getServerDbState();
    const data = state.data || {};
    const orgMap = buildOrgLookup(state);
    const branchMap = new Map<string, any>((data.branches || []).map((b: any) => [b.id, b]));
    const patientMap = new Map<string, any>((data.patients || []).map((p: any) => [p.id, p]));
    const userMap = new Map<string, any>((data.users || []).map((u: any) => [u.id, u]));

    const organizations = Array.from(orgMap.values()).map((o: any) => ({
      id: o.id,
      name: o.name,
      code: o.code || '',
    }));

    const matchesOrg = (orgId: string) => orgFilter === 'ALL' || !orgFilter || orgId === orgFilter;

    if (entity === 'cash_register') {
      const records = (data.cashRegisters || [])
        .filter((cr: any) => matchesOrg(cr.organizationId))
        .map((cr: any) => {
          const movs = (data.cashMovements || []).filter((m: any) => m.cashRegisterId === cr.id);
          const arqueo = computeCashRegisterArqueo({
            openingAmount: Number(cr.openingAmount || 0),
            movements: movs,
            countedCash: cr.closingAmountReal ?? null,
          });
          const branch = branchMap.get(cr.branchId);
          const org = orgMap.get(cr.organizationId);
          const openedByUser = userMap.get(cr.openedBy);
          return {
            ...cr,
            closureType: cr.closureType || 'MANUAL',
            skipAutoClose: Boolean(cr.skipAutoClose),
            autoClosedAt: cr.autoClosedAt || null,
            organizationName: org?.name || 'Clínica',
            branchName: branch?.name || 'Sucursal',
            openedByName: openedByUser ? getUserDisplayName(openedByUser) : 'Cajero',
            movementsCount: movs.length,
            activeMovementsCount: arqueo.activeCount,
            grandConsolidatedClosureTotal: arqueo.totalGeneralConsolidado,
            expectedCashInDrawer: arqueo.expectedCashInDrawer,
          };
        })
        .filter((cr: any) => {
          if (!search) return true;
          return (
            cr.id.toLowerCase().includes(search) ||
            cr.branchName.toLowerCase().includes(search) ||
            cr.organizationName.toLowerCase().includes(search) ||
            String(cr.status || '').toLowerCase().includes(search) ||
            String(cr.observations || '').toLowerCase().includes(search)
          );
        })
        .sort((a: any, b: any) => new Date(b.openedAt || 0).getTime() - new Date(a.openedAt || 0).getTime())
        .slice(0, limit);

      return res.json({ entity, organizations, records });
    }

    if (entity === 'payment') {
      const records = (data.payments || [])
        .filter((p: any) => matchesOrg(p.organizationId))
        .map((p: any) => {
          const patient = patientMap.get(p.patientId);
          const branch = branchMap.get(p.branchId);
          const org = orgMap.get(p.organizationId);
          const reg = p.cashRegisterId
            ? (data.cashRegisters || []).find((cr: any) => cr.id === p.cashRegisterId)
            : null;
          const treat = p.treatmentId
            ? (data.treatments || []).find((t: any) => t.id === p.treatmentId)
            : null;
          const commCount = (data.generatedCommissions || []).filter((c: any) => c.paymentId === p.id).length;
          return {
            ...p,
            status: String(p.status || 'ACTIVO').toUpperCase(),
            organizationName: org?.name || 'Clínica',
            branchName: branch?.name || 'Sucursal',
            patientName: patient ? `${patient.firstName || ''} ${patient.lastName || ''}`.trim() : 'Paciente',
            cashRegisterStatus: reg?.status || null,
            treatmentTitle: treat?.title || treat?.serviceName || null,
            commissionsCount: commCount,
          };
        })
        .filter((p: any) => {
          if (!search) return true;
          return (
            String(p.receiptNumber || '').toLowerCase().includes(search) ||
            p.patientName.toLowerCase().includes(search) ||
            p.branchName.toLowerCase().includes(search) ||
            String(p.notes || '').toLowerCase().includes(search) ||
            String(p.paymentMethod || '').toLowerCase().includes(search) ||
            p.id.toLowerCase().includes(search)
          );
        })
        .sort((a: any, b: any) => new Date(b.paymentDate || b.createdAt || 0).getTime() - new Date(a.paymentDate || a.createdAt || 0).getTime())
        .slice(0, limit);

      return res.json({ entity, organizations, records });
    }

    if (entity === 'quote') {
      const records = (data.quotes || [])
        .filter((q: any) => matchesOrg(q.organizationId))
        .map((q: any) => {
          const patient = patientMap.get(q.patientId);
          const branch = branchMap.get(q.branchId);
          const org = orgMap.get(q.organizationId);
          const items = (data.quoteItems || []).filter((it: any) => it.quoteId === q.id);
          const linkedTreat = (data.treatments || []).find((t: any) => t.quoteId === q.id);
          return {
            ...q,
            organizationName: org?.name || 'Clínica',
            branchName: branch?.name || 'Sucursal',
            patientName: patient ? `${patient.firstName || ''} ${patient.lastName || ''}`.trim() : 'Paciente',
            items,
            linkedTreatmentId: linkedTreat?.id || null,
            linkedTreatmentPaidAmount: linkedTreat ? Number(linkedTreat.paidAmount || 0) : 0,
          };
        })
        .filter((q: any) => {
          if (!search) return true;
          return (
            String(q.quoteNumber || '').toLowerCase().includes(search) ||
            q.patientName.toLowerCase().includes(search) ||
            q.branchName.toLowerCase().includes(search) ||
            String(q.status || '').toLowerCase().includes(search) ||
            q.id.toLowerCase().includes(search)
          );
        })
        .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
        .slice(0, limit);

      return res.json({ entity, organizations, records });
    }

    if (entity === 'treatment') {
      const records = (data.treatments || [])
        .filter((t: any) => matchesOrg(t.organizationId))
        .map((t: any) => {
          const patient = patientMap.get(t.patientId);
          const branch = branchMap.get(t.branchId);
          const org = orgMap.get(t.organizationId);
          const paymentsCount = (data.payments || []).filter(
            (p: any) => p.treatmentId === t.id && String(p.status || 'ACTIVO').toUpperCase() !== 'ANULADO'
          ).length;
          return {
            ...t,
            organizationName: org?.name || 'Clínica',
            branchName: branch?.name || 'Sucursal',
            patientName: patient ? `${patient.firstName || ''} ${patient.lastName || ''}`.trim() : 'Paciente',
            activePaymentsCount: paymentsCount,
          };
        })
        .filter((t: any) => {
          if (!search) return true;
          return (
            String(t.title || t.serviceName || '').toLowerCase().includes(search) ||
            String(t.code || '').toLowerCase().includes(search) ||
            t.patientName.toLowerCase().includes(search) ||
            t.branchName.toLowerCase().includes(search) ||
            t.id.toLowerCase().includes(search)
          );
        })
        .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
        .slice(0, limit);

      return res.json({ entity, organizations, records });
    }

    return res.status(400).json({ error: 'Entidad no soportada. Use cash_register, payment, quote o treatment.' });
  });

  // POST /api/superadmin/override/preview — Simulación sin escritura (muestra diff y cascada real)
  router.post('/override/preview', (req, res) => {
    const auth = (req as any).superAdminAuth;
    const entityType = String(req.body?.entityType || '').trim() as SuperAdminOverrideEntityType;
    const entityId = String(req.body?.entityId || '').trim();
    const changes = req.body?.changes && typeof req.body.changes === 'object' ? req.body.changes : {};

    if (!entityId) {
      return res.status(400).json({ error: 'Debe indicar el ID del registro a analizar.' });
    }

    const clonedData = structuredClone(getServerDbState().data || {});
    const result = executeOverrideOnData({
      data: clonedData,
      entityType,
      entityId,
      changes,
      actorUser: auth.user,
    });

    if ('errorStatus' in result) {
      return res.status(result.errorStatus).json({ error: result.error });
    }

    return res.json({
      canCommit: result.canCommit,
      blockingErrors: result.blockingErrors,
      warnings: result.warnings,
      entityType: result.entityType,
      entityId: result.entityId,
      organizationId: result.organizationId,
      branchId: result.branchId,
      recordLabel: result.recordLabel,
      fieldDiffs: result.fieldDiffs,
      affectedModules: result.affectedModules,
    });
  });

  // POST /api/superadmin/override/commit — Ejecución atómica con motivo obligatorio y auditoría inmutable
  router.post('/override/commit', async (req, res, next) => {
    try {
      const auth = (req as any).superAdminAuth;
      const entityType = String(req.body?.entityType || '').trim() as SuperAdminOverrideEntityType;
      const entityId = String(req.body?.entityId || '').trim();
      const changes = req.body?.changes && typeof req.body.changes === 'object' ? req.body.changes : {};
      const reason = String(req.body?.reason || '').trim();

      if (!entityId) {
        return res.status(400).json({ error: 'Debe indicar el ID del registro.' });
      }
      if (reason.length < 10) {
        return res.status(400).json({
          error: 'Debe ingresar un motivo de auditoría detallado (mínimo 10 caracteres).',
        });
      }

      // Determinar organización dueña del registro para serializar con lock transaccional
      const preData = getServerDbState().data || {};
      const preTarget =
        entityType === 'cash_register'
          ? (preData.cashRegisters || []).find((x: any) => x.id === entityId)
          : entityType === 'payment'
            ? (preData.payments || []).find((x: any) => x.id === entityId)
            : entityType === 'quote'
              ? (preData.quotes || []).find((x: any) => x.id === entityId)
              : entityType === 'treatment'
                ? (preData.treatments || []).find((x: any) => x.id === entityId)
                : null;

      if (!preTarget) {
        return res.status(404).json({ error: 'El registro especificado no existe.' });
      }

      const orgId = String(preTarget.organizationId || auth.actor.organizationId);

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const trackedCollections = [
          'cashRegisters',
          'cashMovements',
          'payments',
          'quotes',
          'quoteItems',
          'treatments',
          'treatmentInstallments',
          'insuranceClaims',
          'generatedCommissions',
          'auditLogs',
        ];
        const rollbackSnap = captureCollectionsSnapshot(data, trackedCollections);

        try {
          const result = executeOverrideOnData({
            data,
            entityType,
            entityId,
            changes,
            actorUser: auth.user,
            reason,
          });

          if ('errorStatus' in result) {
            restoreCollectionsSnapshot(data, rollbackSnap);
            return res.status(result.errorStatus).json({ error: result.error });
          }

          if (!result.canCommit || result.blockingErrors.length > 0) {
            restoreCollectionsSnapshot(data, rollbackSnap);
            return res.status(409).json({
              error: result.blockingErrors[0] || 'La edición no pasó las validaciones de integridad.',
              blockingErrors: result.blockingErrors,
              warnings: result.warnings,
            });
          }

          const actionMap: Record<SuperAdminOverrideEntityType, string> = {
            cash_register: 'SUPERADMIN_OVERRIDE_CASH_REGISTER',
            payment: 'SUPERADMIN_OVERRIDE_PAYMENT',
            quote: 'SUPERADMIN_OVERRIDE_QUOTE',
            treatment: 'SUPERADMIN_OVERRIDE_TREATMENT',
          };
          const entityMap: Record<SuperAdminOverrideEntityType, string> = {
            cash_register: 'CASH_REGISTER',
            payment: 'PAYMENT',
            quote: 'QUOTE',
            treatment: 'TREATMENT',
          };

          const isReopenAction =
            result.entityType === 'cash_register' &&
            result.oldSnapshot.status === 'CERRADA' &&
            result.newSnapshot.status === 'ABIERTA';

          const nowIso = new Date().toISOString();
          const auditEntry = {
            id: crypto.randomUUID(),
            organizationId: result.organizationId,
            branchId: result.branchId,
            userId: auth.user.id,
            action: actionMap[entityType],
            entity: entityMap[entityType],
            entityId: result.entityId,
            ipAddress: req.ip || req.socket?.remoteAddress || '127.0.0.1',
            userAgent: String(req.headers['user-agent'] || 'SuperAdminOverrideConsole').slice(0, 200),
            oldValues: result.oldSnapshot,
            newValues: {
              reason,
              isReopen: isReopenAction || undefined,
              performedByName: getUserDisplayName(auth.user),
              recordLabel: result.recordLabel,
              fieldDiffs: result.fieldDiffs,
              affectedModules: result.affectedModules,
              warnings: result.warnings,
              after: result.newSnapshot,
            },
            description: isReopenAction
              ? `[Reapertura de Caja SuperAdmin] ${result.recordLabel}: ${reason}`
              : `[Override SuperAdmin] ${result.recordLabel}: ${reason}`,
            createdAt: nowIso,
          };

          data.auditLogs.unshift(auditEntry);
          const finalUpserts: Record<string, any[]> = {
            ...(result.delta.upserts || {}),
            auditLogs: [auditEntry],
          };

          const stateVersion = await saveDatabaseStateStrict({
            upserts: finalUpserts,
            deletes: result.delta.deletes,
          });

          return res.json({
            success: true,
            stateVersion,
            auditLog: auditEntry,
            preview: {
              entityType: result.entityType,
              entityId: result.entityId,
              recordLabel: result.recordLabel,
              fieldDiffs: result.fieldDiffs,
              affectedModules: result.affectedModules,
              warnings: result.warnings,
            },
            updatedCollections: finalUpserts,
            deletedCollections: result.delta.deletes || {},
          });
        } catch (err) {
          restoreCollectionsSnapshot(data, rollbackSnap);
          throw err;
        }
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
