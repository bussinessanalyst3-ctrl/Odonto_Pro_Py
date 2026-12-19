import express from 'express';
import crypto from 'crypto';
import {
  ensurePayrollIntegrity,
  evaluateCommissionsForEvent,
  getUserDisplayName,
  reverseCommissionsForAnnulledPayment,
} from '../../src/db/payrollEngine.ts';
import {
  actorHasDynamicPermission,
  allocateNextEntityCodeForOrg,
  CLINICAL_ACCESS_ROLES,
  getPgPool,
  getServerDbState,
  saveDatabaseStateStrict,
  TenantActorContext,
  withOrgTransactionLock,
} from '../stateStore.ts';
import { authenticateServerRequest, denyIfModuleNotAllowed } from '../security.ts';
import { getTodayAsuncionISO } from '../../src/config/appBrand.ts';
import {
  formatProfessionalName,
  getActiveHealthProfessionalsForScope,
} from '../../src/utils/healthProfessional.ts';
import {
  allocatePaymentToInstallments,
  buildOrthodonticsPaymentConcept,
  computeInstallmentStatus,
  generateInstallmentSchedule,
  hasTreatmentAgreedTotal,
  isInstallmentEditable,
  isOrthodonticsPlan,
  normalizeOrthodonticsPaymentMode,
  revertInstallmentAllocations,
} from '../../src/utils/orthodonticsPlan.ts';
import {
  computeNextBranchReceipt,
  formatInternalReceiptNumber,
  getMaxBranchReceiptSequence,
  resolveBranchReceiptCode,
} from '../../src/utils/receiptNumbering.ts';
import { allocateNextBranchReceiptSequencePg } from '../../src/db/pgRepository.ts';
import {
  APPOINTMENT_TYPE_META,
  AppointmentType,
  VALID_APPOINTMENT_TYPES,
} from '../../src/utils/longTreatmentsAndAppointments.ts';
import {
  autoCloseStaleCashRegistersInMemory,
  CASH_CLOSED_ERROR_CODE,
  CLOSED_SHIFT_IMMUTABLE_CODE,
  ensureNoStaleOpenCashRegistersForOrg,
  findReversalMovementForPayment,
  isCashRequireOpenShiftEnabled,
  isPaymentInClosedShift,
  PAYMENT_ALREADY_REVERSED_CODE,
  recordCashClosedAuditAttempt,
  resolveOrRequireOpenCashShift,
  resolvePaymentCashRegisterId,
} from '../cashShiftGuard.ts';
import {
  ALLOWED_CASH_PAYMENT_METHODS,
  computeCashCarryoverAmount,
  computeCashRegisterArqueo,
  findPreviousBranchCarryover,
  isCashMovementAnnulled,
  mergeManualCashRegisterObservations,
} from '../../src/utils/cashClosureArqueo.ts';

function isCashMovementAdminRole(role?: string | null): boolean {
  const normalized = String(role || '').trim().toUpperCase();
  return normalized === 'SUPER_ADMIN' || normalized === 'ADMIN_ORGANIZACION';
}

function normalizeTimeStr(val: string): string {
  const s = String(val || '').trim();
  if (/^\d{2}:\d{2}:\d{2}/.test(s)) return s.slice(0, 8);
  if (/^\d{2}:\d{2}$/.test(s)) return `${s}:00`;
  return '';
}

function timeToMinutes(timeStr: string): number {
  const [h, m] = timeStr.split(':').map(Number);
  return h * 60 + m;
}

function addMinutesToTime(startTime: string, durationMin: number): string {
  const totalMin = timeToMinutes(startTime) + durationMin;
  if (totalMin >= 24 * 60) {
    return '23:59:00';
  }
  const hh = Math.floor(totalMin / 60);
  const mm = totalMin % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`;
}

function updatePatientBranchVisitDates(
  patientBranches: any[],
  patientId: string,
  branchId: string,
  visitDate: string
) {
  const existing = patientBranches.find(
    (pb: any) => pb.patientId === patientId && pb.branchId === branchId
  );
  if (existing) {
    if (!existing.firstVisitDate || visitDate < existing.firstVisitDate) {
      existing.firstVisitDate = visitDate;
    }
    if (!existing.lastVisitDate || visitDate > existing.lastVisitDate) {
      existing.lastVisitDate = visitDate;
    }
    return existing;
  }
  const created = {
    patientId,
    branchId,
    firstVisitDate: visitDate,
    lastVisitDate: visitDate,
  };
  patientBranches.push(created);
  return created;
}

function sanitizeExternalInvoiceNumber(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim().slice(0, 60);
  return trimmed.length > 0 ? trimmed : null;
}

async function allocateNextReceiptNumberForBranch(
  data: any,
  orgId: string,
  branchId: string
): Promise<string> {
  if (!data.branchReceiptSequences || typeof data.branchReceiptSequences !== 'object') {
    data.branchReceiptSequences = {};
  }
  const seqKey = `${orgId}::${branchId}`;
  const persistedInMem = Number(data.branchReceiptSequences[seqKey] || 0);
  const branches = data.branches || [];
  const payments = data.payments || [];
  const branchCode4 = resolveBranchReceiptCode(branches, branchId, orgId);
  const maxExisting = getMaxBranchReceiptSequence({
    payments,
    organizationId: orgId,
    branchId,
    branchCode4,
    persistedSequence: persistedInMem,
  });

  const pool = getPgPool();
  if (pool) {
    const allocatedSeq = await allocateNextBranchReceiptSequencePg(pool, {
      organizationId: orgId,
      branchId,
      branchCode4,
      minExistingSequence: maxExisting,
    });
    data.branchReceiptSequences[seqKey] = allocatedSeq;
    return formatInternalReceiptNumber(branchCode4, allocatedSeq);
  }

  const next = computeNextBranchReceipt({
    payments,
    branches,
    organizationId: orgId,
    branchId,
    persistedSequence: persistedInMem,
  });
  data.branchReceiptSequences[seqKey] = next.nextSequence;
  return next.receiptNumber;
}

function canActorAccessBranch(
  actor: TenantActorContext,
  branchId: string,
  orgWidePermissions: string[],
  roles: any[]
): boolean {
  if (actor.role === 'SUPER_ADMIN' || actor.role === 'ADMIN_ORGANIZACION') return true;
  if (actor.role === 'ADMIN_SUCURSAL') {
    return actor.allowedBranchIds.length === 0 || actor.allowedBranchIds.includes(branchId);
  }
  const hasOrgWidePerm = orgWidePermissions.some((p) => actorHasDynamicPermission(actor, p, roles));
  if (hasOrgWidePerm && actor.allowedBranchIds.length === 0) return true;
  if (actor.allowedBranchIds.length > 0) {
    return actor.allowedBranchIds.includes(branchId);
  }
  return true;
}

function captureCollectionsSnapshot(data: any, collections: string[]): Map<string, any[]> {
  const snap = new Map<string, any[]>();
  for (const col of collections) {
    const arr = Array.isArray(data[col]) ? data[col] : [];
    snap.set(
      col,
      arr.map((row: any) => (row && typeof row === 'object' ? structuredClone(row) : row))
    );
  }
  return snap;
}

function restoreCollectionsSnapshot(data: any, snap: Map<string, any[]>): void {
  for (const [col, arr] of snap.entries()) {
    data[col] = arr;
  }
}

export function createClinicalBillingRouter(): express.Router {
  const router = express.Router();

  // =========================================================================
  // 1. AGENDA Y CITAS (TRANSACCIONAL + ANTI-DOUBLE BOOKING EN SERVIDOR)
  // =========================================================================

  router.post('/appointments', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'agenda', 'POST /api/appointments')) return;

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const hasAppointmentPerm =
        actorHasDynamicPermission(auth.actor, 'appointments.manage', roles) ||
        actorHasDynamicPermission(auth.actor, 'appointments.manage_own_branch', roles) ||
        actorHasDynamicPermission(auth.actor, 'appointments.checkin', roles) ||
        actorHasDynamicPermission(auth.actor, 'clinical.manage', roles);

      if (!hasAppointmentPerm) {
        return res.status(403).json({
          error: '403 Prohibido: No posee permisos para agendar turnos clínicos.',
        });
      }

      const body = req.body || {};
      const branchId = String(body.branchId || '').trim();
      const patientId = String(body.patientId || '').trim();
      const odontologistId = String(body.odontologistId || '').trim();
      const rawServiceId = body.serviceId ? String(body.serviceId).trim() : null;
      const rawAppointmentType = body.appointmentType !== undefined && body.appointmentType !== null && String(body.appointmentType).trim() !== ''
        ? String(body.appointmentType).trim().toUpperCase()
        : null;
      if (rawAppointmentType && !VALID_APPOINTMENT_TYPES.includes(rawAppointmentType as AppointmentType)) {
        return res.status(400).json({
          error: 'Tipo de turno inválido. Valores permitidos: PRIMERA_CONSULTA, CONTROL, URGENCIA o SERVICIO.',
        });
      }
      const appointmentType: AppointmentType = rawAppointmentType
        ? (rawAppointmentType as AppointmentType)
        : (rawServiceId ? 'SERVICIO' : 'PRIMERA_CONSULTA');
      if (rawAppointmentType === 'SERVICIO' && !rawServiceId) {
        return res.status(400).json({
          error: 'Debe seleccionar un servicio del catálogo para un turno de tipo Servicio.',
        });
      }
      const serviceId = appointmentType === 'SERVICIO' ? rawServiceId : null;
      const dentalChairIdInput = body.dentalChairId ? String(body.dentalChairId).trim() : null;
      const appointmentDate = String(body.appointmentDate || '').trim();
      const startTime = normalizeTimeStr(String(body.startTime || ''));
      const durationMin = Math.max(5, Number(body.durationMin) || APPOINTMENT_TYPE_META[appointmentType].defaultDurationMin);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(appointmentDate)) {
        return res.status(400).json({
          error: 'La fecha de la cita debe tener formato válido (AAAA-MM-DD).',
        });
      }
      if (!body.endTime && startTime && timeToMinutes(startTime) + durationMin > 23 * 60 + 59) {
        return res.status(400).json({
          error: 'El horario de la cita supera el cierre del día (23:59). Ajuste la hora de inicio o la duración.',
        });
      }
      const endTime = body.endTime ? normalizeTimeStr(String(body.endTime)) : addMinutesToTime(startTime, durationMin);

      if (!branchId || !patientId || !odontologistId || !appointmentDate || !startTime || !endTime) {
        return res.status(400).json({
          error: 'Sucursal, paciente, odontólogo, fecha y horario de inicio/fin son obligatorios.',
        });
      }
      if (timeToMinutes(startTime) >= timeToMinutes(endTime)) {
        return res.status(400).json({
          error: 'La hora de finalización debe ser posterior a la hora de inicio.',
        });
      }

      const preBranch = (initialData.branches || []).find((b: any) => b.id === branchId);
      if (!preBranch) {
        return res.status(404).json({ error: 'Sucursal no encontrada.' });
      }
      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preBranch.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preBranch.organizationId !== orgId) {
        return res.status(404).json({ error: 'Sucursal no encontrada.' });
      }
      if (!canActorAccessBranch(auth.actor, branchId, ['appointments.manage'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No tiene autorización para agendar turnos en esta sucursal.',
        });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        if (!Array.isArray(data.appointments)) data.appointments = [];
        if (!Array.isArray(data.patientBranches)) data.patientBranches = [];
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const patient = (data.patients || []).find((p: any) => p.id === patientId && p.organizationId === orgId);
        if (!patient) return res.status(404).json({ error: 'Paciente no encontrado.' });

        const doctor = (data.users || []).find((u: any) => u.id === odontologistId && u.organizationId === orgId);
        if (!doctor) return res.status(404).json({ error: 'Odontólogo no encontrado.' });

        if (serviceId) {
          const service = (data.services || []).find(
            (s: any) => s.id === serviceId && !s.deletedAt && s.organizationId === orgId
          );
          if (!service) {
            return res.status(404).json({ error: 'Servicio no encontrado.' });
          }
        }

        let dentalChairId = dentalChairIdInput;
        const branchChairs = (data.dentalChairs || []).filter(
          (c: any) => c.organizationId === orgId && c.branchId === branchId && c.status !== 'INACTIVE'
        );

        if (dentalChairId) {
          const chair = (data.dentalChairs || []).find((c: any) => c.id === dentalChairId);
          if (!chair || chair.organizationId !== orgId || chair.branchId !== branchId) {
            return res.status(400).json({ error: 'El sillón dental no pertenece a la sucursal indicada.' });
          }
        }

        const settings = (data.branchSettings || []).find((bs: any) => bs.branchId === branchId);
        const newStart = timeToMinutes(startTime);
        const newEnd = timeToMinutes(endTime);

        if (!dentalChairId && branchChairs.length > 0) {
          const occupiedChairIds = new Set<string>();
          for (const existing of data.appointments) {
            if (existing.branchId !== branchId) continue;
            if (existing.appointmentDate !== appointmentDate) continue;
            if (existing.status === 'CANCELADA' || existing.status === 'NO_ASISTIO') continue;
            if (!existing.dentalChairId) continue;
            const exStart = timeToMinutes(normalizeTimeStr(existing.startTime));
            const exEnd = timeToMinutes(normalizeTimeStr(existing.endTime));
            if (newStart < exEnd && newEnd > exStart) {
              occupiedChairIds.add(existing.dentalChairId);
            }
          }
          const freeChair = branchChairs.find((c: any) => !occupiedChairIds.has(c.id));
          dentalChairId = freeChair ? freeChair.id : branchChairs[0].id;
        }

        if (!settings?.allowDoubleBooking) {
          for (const existing of data.appointments) {
            if (existing.branchId !== branchId) continue;
            if (existing.appointmentDate !== appointmentDate) continue;
            if (existing.status === 'CANCELADA' || existing.status === 'NO_ASISTIO') continue;

            const exStart = timeToMinutes(normalizeTimeStr(existing.startTime));
            const exEnd = timeToMinutes(normalizeTimeStr(existing.endTime));
            if (newStart < exEnd && newEnd > exStart) {
              if (existing.odontologistId === odontologistId) {
                return res.status(409).json({
                  error: `Conflicto de agenda: ${formatProfessionalName(doctor, { fallback: 'El profesional' })} ya tiene una cita de ${String(existing.startTime).slice(0, 5)} a ${String(existing.endTime).slice(0, 5)}.`,
                  code: 'CONFLICT_DOUBLE_BOOKING_DOCTOR',
                });
              }
              if (dentalChairId && existing.dentalChairId && existing.dentalChairId === dentalChairId) {
                const chair = (data.dentalChairs || []).find((c: any) => c.id === dentalChairId);
                return res.status(409).json({
                  error: `Conflicto de sillón: El ${chair?.name || 'Sillón seleccionado'} ya está ocupado de ${String(existing.startTime).slice(0, 5)} a ${String(existing.endTime).slice(0, 5)}.`,
                  code: 'CONFLICT_DOUBLE_BOOKING_CHAIR',
                });
              }
            }
          }
        }

        const rollbackSnap = captureCollectionsSnapshot(data, ['appointments', 'patientBranches', 'auditLogs']);
        try {
          const nowIso = new Date().toISOString();
          const appointmentId = crypto.randomUUID();
          const appointmentCode = await allocateNextEntityCodeForOrg(data, orgId, 'APPOINTMENT');
          const record = {
            id: appointmentId,
            organizationId: orgId,
            branchId,
            appointmentCode,
            dentalChairId,
            patientId,
            odontologistId,
            serviceId,
            appointmentType,
            appointmentDate,
            startTime,
            endTime,
            durationMin,
            status: 'PENDIENTE',
            reason: String(body.reason || APPOINTMENT_TYPE_META[appointmentType].defaultReason).trim(),
            notes: String(body.notes || 'Turno registrado vía servidor transaccional.').trim(),
            createdBy: auth.user!.id,
            createdAt: nowIso,
            updatedAt: nowIso,
          };

          data.appointments.unshift(record);

          const visitDateStr = appointmentDate || getTodayAsuncionISO();
          const patientBranch = updatePatientBranchVisitDates(
            data.patientBranches,
            patientId,
            branchId,
            visitDateStr
          );

          const auditLog = {
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId,
            userId: auth.user!.id,
            action: 'CREATE',
            entity: 'APPOINTMENT',
            entityId: appointmentId,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend API',
            oldValues: null,
            newValues: record,
            description: `Agendamiento de turno odontológico para fecha ${appointmentDate} a las ${startTime.slice(0, 5)} hs (Zona America/Asuncion)`,
            createdAt: nowIso,
          };
          data.auditLogs.unshift(auditLog);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              appointments: [record],
              patientBranches: [patientBranch],
              auditLogs: [auditLog],
            },
          });

          return res.status(201).json({
            appointment: record,
            patientBranch,
            auditLogs: [auditLog],
            stateVersion,
          });
        } catch (err: any) {
          restoreCollectionsSnapshot(data, rollbackSnap);
          throw err;
        }
      });
    } catch (err) {
      return next(err);
    }
  });

  // =========================================================================
  // 2. COBROS SOBRE TRATAMIENTO (ATÓMICO: PAGO + SALDO + CAJA + COMISIONES)
  // =========================================================================

  router.post('/treatments/:id/payments', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, ['cash', 'treatments'], 'POST /api/treatments/:id/payments')) return;

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const canCreatePayment =
        actorHasDynamicPermission(auth.actor, 'payments.create', roles) ||
        actorHasDynamicPermission(auth.actor, 'cash.movement', roles) ||
        actorHasDynamicPermission(auth.actor, 'cash.manage_own_branch', roles);

      if (!canCreatePayment) {
        return res.status(403).json({
          error: '403 Prohibido: Su rol no tiene autorización para registrar cobros.',
        });
      }

      const treatmentId = String(req.params.id || '').trim();
      const amount = Number(req.body?.amount);
      const paymentMethod = String(req.body?.paymentMethod || '').trim();
      const requestedReceipt = req.body?.receiptNumber ? String(req.body.receiptNumber).trim() : '';
      const externalInvoiceNumber = sanitizeExternalInvoiceNumber(req.body?.externalInvoiceNumber);
      const rawPaymentDate = req.body?.paymentDate ? String(req.body.paymentDate).trim() : '';
      const autoProgressIfPaid = Boolean(req.body?.autoProgressIfPaid);
      const incrementSession = Boolean(req.body?.incrementSession);
      const hasNextControlDateField = req.body?.nextControlDate !== undefined;
      const rawNextControlDate =
        req.body?.nextControlDate !== undefined && req.body?.nextControlDate !== null
          ? String(req.body.nextControlDate).trim()
          : '';
      const requestedInstallmentId = req.body?.treatmentInstallmentId
        ? String(req.body.treatmentInstallmentId).trim()
        : null;

      if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0) {
        return res.status(400).json({ error: 'El monto a abonar en Guaraníes (PYG) debe ser un número entero mayor a ₲ 0.' });
      }
      if (!paymentMethod) {
        return res.status(400).json({ error: 'Debe especificar el medio de cobro.' });
      }
      if (rawPaymentDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawPaymentDate)) {
        return res.status(400).json({ error: 'La fecha del cobro debe tener formato válido (AAAA-MM-DD).' });
      }
      if (rawNextControlDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawNextControlDate)) {
        return res.status(400).json({ error: 'La fecha de próximo control debe tener formato válido (AAAA-MM-DD).' });
      }

      const preTreat = (initialData.treatments || []).find((t: any) => t.id === treatmentId);
      if (!preTreat) {
        return res.status(404).json({ error: 'El tratamiento especificado no existe.' });
      }

      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preTreat.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preTreat.organizationId !== orgId) {
        return res.status(404).json({ error: 'El tratamiento especificado no existe.' });
      }
      if (!canActorAccessBranch(auth.actor, preTreat.branchId, ['payments.create', 'cash.movement'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No posee acceso para cobrar en esta sucursal.',
        });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        ensurePayrollIntegrity(data);
        if (!Array.isArray(data.payments)) data.payments = [];
        if (!Array.isArray(data.cashMovements)) data.cashMovements = [];
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const treat = (data.treatments || []).find((t: any) => t.id === treatmentId && t.organizationId === orgId);
        if (!treat) {
          return res.status(404).json({ error: 'El tratamiento especificado no existe.' });
        }

        if (treat.status === 'CANCELADO') {
          return res.status(409).json({
            error: 'No se pueden registrar nuevos cobros en un tratamiento cancelado.',
            code: 'CONFLICT_TREATMENT_CANCELLED',
          });
        }

        const isOrthoPlan = isOrthodonticsPlan(treat);
        const hasAgreedTotal = hasTreatmentAgreedTotal(treat);
        const currentBalance = hasAgreedTotal
          ? Number(treat.balanceDue ?? Math.max(0, Number(treat.totalAmount || 0) - Number(treat.paidAmount || 0)))
          : 0;

        if (hasAgreedTotal) {
          if (currentBalance <= 0) {
            return res.status(409).json({
              error: 'Este tratamiento ya se encuentra cancelado en su totalidad (saldo pendiente ₲ 0).',
              code: 'CONFLICT_TREATMENT_ALREADY_PAID',
            });
          }
          if (amount > currentBalance) {
            return res.status(409).json({
              error: `El monto (₲ ${amount.toLocaleString('es-PY')}) excede el saldo pendiente actual (₲ ${currentBalance.toLocaleString('es-PY')}).`,
              code: 'CONFLICT_OVERPAYMENT',
              currentBalance,
            });
          }
        }

        const todayAsuncion = getTodayAsuncionISO();
        const isHistoricalPayment = Boolean(rawPaymentDate && rawPaymentDate < todayAsuncion);

        // Validación centralizada transaccional de turno abierto para cobros operativos actuales (sin excepciones de rol)
        let authoritativeOpenRegister: any = null;
        if (!isHistoricalPayment) {
          const shiftCheck = await resolveOrRequireOpenCashShift({
            data,
            organizationId: orgId,
            branchId: treat.branchId,
            userId: auth.user!.id,
            entity: 'TREATMENT_PAYMENT',
            entityId: treatmentId,
            route: 'POST /api/treatments/:id/payments',
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Financial Engine',
            detail: `Intento de cobro de ₲ ${amount.toLocaleString('es-PY')} para tratamiento "${treat.title}"`,
          });
          if (!shiftCheck.ok) {
            return res.status(shiftCheck.status).json({
              error: shiftCheck.error,
              code: shiftCheck.code,
              branchId: shiftCheck.branchId,
            });
          }
          authoritativeOpenRegister = shiftCheck.openRegister;
        }

        const finalReceiptNumber =
          requestedReceipt || (await allocateNextReceiptNumberForBranch(data, orgId, treat.branchId));
        const dupReceipt = data.payments.some(
          (p: any) =>
            p.organizationId === orgId &&
            String(p.receiptNumber || '').trim() === finalReceiptNumber
        );
        if (dupReceipt) {
          return res.status(409).json({
            error: `El número de recibo ${finalReceiptNumber} ya fue emitido. Utilice el siguiente correlativo.`,
            code: 'CONFLICT_DUPLICATE_RECEIPT',
          });
        }

        if (!Array.isArray(data.treatmentInstallments)) data.treatmentInstallments = [];

        const rollbackSnap = captureCollectionsSnapshot(data, [
          'treatments',
          'treatmentInstallments',
          'payments',
          'cashMovements',
          'generatedCommissions',
          'auditLogs',
        ]);

        try {
          const nowIso = new Date().toISOString();
          const paymentCreatedAtIso = isHistoricalPayment
            ? `${rawPaymentDate}T16:00:00.000Z`
            : nowIso;
          const auditCountBefore = data.auditLogs.length;

          let paymentAllocations: Array<{ installmentId: string; installmentNumber: number; appliedAmount: number }> | null = null;
          let updatedInstallments: any[] = [];
          let totalInstallmentsCount = 0;

          if (isOrthoPlan && treat.orthodonticsPaymentMode === 'CUOTAS') {
            const planInstallments = (data.treatmentInstallments || []).filter(
              (inst: any) => inst.treatmentId === treat.id && inst.organizationId === orgId
            );
            totalInstallmentsCount = planInstallments.length;

            if (requestedInstallmentId && !planInstallments.some((i: any) => i.id === requestedInstallmentId)) {
              return res.status(404).json({
                error: 'La cuota seleccionada no pertenece a este plan de ortodoncia.',
              });
            }

            if (planInstallments.length > 0) {
              const allocResult = allocatePaymentToInstallments({
                installments: planInstallments,
                amount,
                targetInstallmentId: requestedInstallmentId,
                todayAsuncionIso: todayAsuncion,
              });
              paymentAllocations = allocResult.allocations;
              const updatedById = new Map(allocResult.updatedInstallments.map((u) => [u.id, u]));
              updatedInstallments = planInstallments
                .filter((orig: any) => updatedById.has(orig.id))
                .map((orig: any) => {
                  const u = updatedById.get(orig.id)!;
                  orig.paidAmount = u.paidAmount;
                  orig.status = u.status;
                  orig.updatedAt = nowIso;
                  return orig;
                });
            }
          }

          treat.paidAmount = Number(treat.paidAmount || 0) + amount;
          treat.balanceDue = hasAgreedTotal
            ? Math.max(0, Number(treat.totalAmount || 0) - treat.paidAmount)
            : 0;
          if (autoProgressIfPaid && hasAgreedTotal && treat.balanceDue === 0 && treat.status === 'PLANIFICADO') {
            treat.status = 'EN_PROGRESO';
          }
          if (isOrthoPlan && treat.status === 'PLANIFICADO') {
            treat.status = 'EN_PROGRESO';
          }
          if (isOrthoPlan && treat.orthodonticsPaymentMode === 'CUOTAS' && totalInstallmentsCount > 0) {
            const paidInstallmentsCount = (data.treatmentInstallments || []).filter(
              (inst: any) =>
                inst.treatmentId === treat.id &&
                inst.organizationId === orgId &&
                inst.status === 'PAGADA'
            ).length;
            treat.completedSessions = Math.max(Number(treat.completedSessions || 0), paidInstallmentsCount);
          } else if (incrementSession) {
            const nextSession = Number(treat.completedSessions || 0) + 1;
            treat.completedSessions = treat.totalSessions
              ? Math.min(Number(treat.totalSessions), nextSession)
              : nextSession;
            if (treat.status === 'PLANIFICADO') {
              treat.status = 'EN_PROGRESO';
            }
          }
          if (hasNextControlDateField) {
            treat.nextControlDate = rawNextControlDate || null;
          }
          treat.updatedAt = nowIso;

          const defaultPaymentNotes = isOrthoPlan
            ? buildOrthodonticsPaymentConcept({
                treatment: treat,
                totalInstallmentsCount,
                allocations: paymentAllocations || [],
                updatedInstallments,
                isHistorical: isHistoricalPayment,
                historicalDate: rawPaymentDate,
              })
            : isHistoricalPayment
              ? `Pago histórico (${rawPaymentDate}) abonado a cuenta del tratamiento ${treat.title}`
              : `Pago abonado a cuenta del tratamiento ${treat.title}`;
          const customConcept =
            typeof req.body?.concept === 'string'
              ? req.body.concept.trim().slice(0, 255)
              : '';
          const paymentNotes = customConcept || defaultPaymentNotes;
          const paymentObservations =
            typeof req.body?.observations === 'string' && req.body.observations.trim()
              ? req.body.observations.trim().slice(0, 500)
              : null;

          const paymentId = crypto.randomUUID();
          const paymentRecord: any = {
            id: paymentId,
            organizationId: orgId,
            branchId: treat.branchId,
            patientId: treat.patientId,
            treatmentId: treat.id,
            appointmentId: null,
            cashRegisterId: authoritativeOpenRegister ? authoritativeOpenRegister.id : null,
            treatmentInstallmentId:
              paymentAllocations && paymentAllocations.length > 0
                ? paymentAllocations[0].installmentId
                : null,
            installmentAllocations: paymentAllocations,
            cashMovementId: null as string | null,
            receiptNumber: finalReceiptNumber,
            invoiceNumber: null,
            externalInvoiceNumber,
            amount,
            paymentMethod,
            status: 'COMPLETADO',
            notes: paymentNotes,
            observations: paymentObservations,
            receivedBy: auth.user!.id,
            historicalReceivedByName: getUserDisplayName(auth.user!),
            createdAt: paymentCreatedAtIso,
          };

          data.payments.unshift(paymentRecord);

          let createdMovement: any = null;
          // Los cobros históricos (fecha pasada) actualizan saldo sin distorsionar el cajón de la caja abierta hoy
          if (!isHistoricalPayment && authoritativeOpenRegister) {
            const movementId = crypto.randomUUID();
            createdMovement = {
              id: movementId,
              cashRegisterId: authoritativeOpenRegister.id,
              movementType: 'INGRESO',
              amount,
              paymentMethod,
              concept: customConcept
                ? `${customConcept} (Recibo ${paymentRecord.receiptNumber})`
                : `Cobro tratamiento ${treat.title} (Recibo ${paymentRecord.receiptNumber})`,
              referenceNumber: paymentRecord.receiptNumber,
              performedBy: auth.user!.id,
              historicalPerformedByName: getUserDisplayName(auth.user!),
              createdAt: nowIso,
            };
            data.cashMovements.unshift(createdMovement);
            paymentRecord.cashMovementId = movementId;
          }

          data.auditLogs.unshift({
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId: treat.branchId,
            userId: auth.user!.id,
            action: 'PAYMENT',
            entity: 'TREATMENT',
            entityId: treatmentId,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Financial Engine',
            oldValues: { balanceDue: currentBalance },
            newValues: {
              amount,
              balanceDue: treat.balanceDue,
              receiptNumber: paymentRecord.receiptNumber,
              cashRegisterId: paymentRecord.cashRegisterId,
            },
            description: `Cobro de ₲ ${amount.toLocaleString('es-PY')} registrado para tratamiento "${treat.title}" (Recibo: ${paymentRecord.receiptNumber})`,
            createdAt: nowIso,
          });

          const linkedQuote = treat.quoteId ? (data.quotes || []).find((q: any) => q.id === treat.quoteId) : null;
          const generatedCommissions = evaluateCommissionsForEvent(data, {
            eventType: 'PAYMENT_COLLECTED',
            organizationId: orgId,
            branchId: treat.branchId,
            patientId: treat.patientId,
            quoteId: treat.quoteId || null,
            treatmentId: treat.id,
            paymentId: paymentRecord.id,
            odontologistUserId: linkedQuote?.odontologistId || treat.odontologistId || null,
            amount,
            eventDate: rawPaymentDate || todayAsuncion,
            actorUserId: auth.user!.id,
          });

          const newAuditLogs = data.auditLogs.slice(0, data.auditLogs.length - auditCountBefore);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              treatments: [treat],
              ...(updatedInstallments.length > 0 ? { treatmentInstallments: updatedInstallments } : {}),
              payments: [paymentRecord],
              ...(createdMovement ? { cashMovements: [createdMovement] } : {}),
              ...(generatedCommissions.length > 0 ? { generatedCommissions } : {}),
              ...(newAuditLogs.length > 0 ? { auditLogs: newAuditLogs } : {}),
            },
          });

          return res.status(201).json({
            payment: paymentRecord,
            treatment: treat,
            installments: updatedInstallments,
            cashMovement: createdMovement,
            generatedCommissions,
            auditLogs: newAuditLogs,
            stateVersion,
          });
        } catch (err: any) {
          restoreCollectionsSnapshot(data, rollbackSnap);
          if (err?.code === '23505') {
            return res.status(409).json({
              error: 'Conflicto por número de recibo duplicado en base de datos.',
              code: 'CONFLICT_DUPLICATE_RECEIPT',
            });
          }
          throw err;
        }
      });
    } catch (err) {
      return next(err);
    }
  });

  // =========================================================================
  // 3. ANULACIÓN ATÓMICA DE RECIBO / PAGO
  // =========================================================================

  router.post('/payments/:id/annul', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'cash', 'POST /api/payments/:id/annul')) return;

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const canAnnul =
        actorHasDynamicPermission(auth.actor, 'payments.annul', roles) ||
        actorHasDynamicPermission(auth.actor, 'cash.manage_own_branch', roles);

      if (!canAnnul) {
        return res.status(403).json({
          error: '403 Prohibido: No posee permiso para anular recibos de pago.',
        });
      }

      const paymentId = String(req.params.id || '').trim();
      const reason = String(req.body?.reason || '').trim();
      if (reason.length < 5) {
        return res.status(400).json({
          error: 'Debe proporcionar un motivo válido de anulación (mínimo 5 caracteres).',
        });
      }

      const prePayment = (initialData.payments || []).find((p: any) => p.id === paymentId);
      if (!prePayment) {
        return res.status(404).json({ error: 'El recibo / pago no fue encontrado.' });
      }

      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(prePayment.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && prePayment.organizationId !== orgId) {
        return res.status(404).json({ error: 'El recibo / pago no fue encontrado.' });
      }
      if (!canActorAccessBranch(auth.actor, prePayment.branchId, ['payments.annul'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No tiene autorización para anular recibos de esta sucursal.',
        });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        ensurePayrollIntegrity(data);
        if (!Array.isArray(data.cashMovements)) data.cashMovements = [];
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const payment = (data.payments || []).find((p: any) => p.id === paymentId && p.organizationId === orgId);
        if (!payment) {
          return res.status(404).json({ error: 'El recibo / pago no fue encontrado.' });
        }
        if (payment.status === 'ANULADO') {
          return res.status(409).json({
            error: 'Este recibo ya se encuentra anulado.',
            code: 'CONFLICT_PAYMENT_ALREADY_ANNULLED',
          });
        }
        const existingReversal = findReversalMovementForPayment(data, payment.id);
        if (existingReversal) {
          return res.status(409).json({
            error: 'Este recibo ya cuenta con un movimiento de reversión registrado.',
            code: PAYMENT_ALREADY_REVERSED_CODE,
          });
        }

        const enforceOpenShift = isCashRequireOpenShiftEnabled();
        const originalRegisterId = resolvePaymentCashRegisterId(data, payment);
        const belongsToClosedShift = isPaymentInClosedShift(data, payment);

        // Con CASH_REQUIRE_OPEN_SHIFT activo, toda anulación o reversión exige un turno abierto (sin excepciones de rol)
        const shiftCheck = await resolveOrRequireOpenCashShift({
          data,
          organizationId: orgId,
          branchId: payment.branchId,
          userId: auth.user!.id,
          entity: 'PAYMENT',
          entityId: payment.id,
          route: 'POST /api/payments/:id/annul',
          ipAddress: req.ip || '127.0.0.1',
          userAgent: req.headers['user-agent'] || 'Backend Financial Engine',
          detail: `Intento de anulación/reversión del recibo ${payment.receiptNumber}`,
          customErrorMessage: belongsToClosedShift
            ? 'Caja cerrada en esta sucursal. Para revertir un cobro de un turno cerrado debe abrir un turno de caja.'
            : undefined,
        });
        if (!shiftCheck.ok) {
          return res.status(shiftCheck.status).json({
            error: shiftCheck.error,
            code: shiftCheck.code,
            branchId: shiftCheck.branchId,
          });
        }

        if (!Array.isArray(data.treatmentInstallments)) data.treatmentInstallments = [];

        const openRegister = shiftCheck.openRegister;
        const rollbackSnap = captureCollectionsSnapshot(data, [
          'payments',
          'treatments',
          'treatmentInstallments',
          'cashMovements',
          'generatedCommissions',
          'auditLogs',
        ]);

        try {
          const nowIso = new Date().toISOString();
          const todayAsuncion = getTodayAsuncionISO();
          const auditCountBefore = data.auditLogs.length;

          // REGLA DE INMUTABILIDAD DE TURNO CERRADO (cuando CASH_REQUIRE_OPEN_SHIFT está activo):
          // El cobro original del turno cerrado NO se modifica ni se borra;
          // se registra un movimiento de reversión en el turno abierto referenciando al cobro original y motivo.
          if (enforceOpenShift && belongsToClosedShift && openRegister) {
            let restoredTreatment: any = null;
            let restoredInstallments: any[] = [];
            if (payment.treatmentId) {
              const treat = (data.treatments || []).find((t: any) => t.id === payment.treatmentId);
              if (treat) {
                treat.paidAmount = Math.max(0, Number(treat.paidAmount || 0) - Number(payment.amount || 0));
                treat.balanceDue = hasTreatmentAgreedTotal(treat)
                  ? Math.max(0, Number(treat.totalAmount || 0) - treat.paidAmount)
                  : 0;
                const planInstallments = (data.treatmentInstallments || []).filter(
                  (inst: any) => inst.treatmentId === treat.id && inst.organizationId === orgId
                );
                if (planInstallments.length > 0 && (payment.installmentAllocations?.length || payment.treatmentInstallmentId)) {
                  restoredInstallments = revertInstallmentAllocations({
                    installments: planInstallments,
                    allocations: payment.installmentAllocations,
                    fallbackInstallmentId: payment.treatmentInstallmentId,
                    fallbackAmount: Number(payment.amount || 0),
                    todayAsuncionIso: todayAsuncion,
                  });
                  restoredInstallments.forEach((inst: any) => {
                    inst.updatedAt = nowIso;
                  });
                }
                treat.updatedAt = nowIso;
                restoredTreatment = treat;
              }
            }

            const reversalMovement = {
              id: crypto.randomUUID(),
              cashRegisterId: openRegister.id,
              movementType: 'EGRESO',
              amount: Number(payment.amount),
              paymentMethod: payment.paymentMethod,
              concept: `[REVERSIÓN] Recibo ${payment.receiptNumber}: ${reason}`,
              referenceNumber: `REV-${payment.receiptNumber}`,
              reversedPaymentId: payment.id,
              reversalReason: reason,
              performedBy: auth.user!.id,
              historicalPerformedByName: getUserDisplayName(auth.user!),
              createdAt: nowIso,
            };
            data.cashMovements.unshift(reversalMovement);

            reverseCommissionsForAnnulledPayment(data, paymentId, reason, auth.user!.id);
            const updatedCommissions = (data.generatedCommissions || []).filter(
              (c: any) => c.paymentId === paymentId
            );

            data.auditLogs.unshift({
              id: crypto.randomUUID(),
              organizationId: orgId,
              branchId: payment.branchId,
              userId: auth.user!.id,
              action: 'REVERSE_CLOSED_SHIFT_PAYMENT',
              entity: 'PAYMENT',
              entityId: payment.id,
              ipAddress: req.ip || '127.0.0.1',
              userAgent: req.headers['user-agent'] || 'Backend Financial Engine',
              oldValues: {
                status: payment.status,
                amount: payment.amount,
                receiptNumber: payment.receiptNumber,
                originalCashRegisterId: originalRegisterId,
              },
              newValues: {
                reversalMovementId: reversalMovement.id,
                reversalCashRegisterId: openRegister.id,
                reason,
                treatmentBalanceRestored: restoredTreatment?.balanceDue ?? null,
              },
              description: `Reversión en turno abierto del Recibo ${payment.receiptNumber} (turno cerrado preservado intacto) por ₲ ${Number(payment.amount || 0).toLocaleString('es-PY')}. Motivo: "${reason}"`,
              createdAt: nowIso,
            });

            const newAuditLogs = data.auditLogs.slice(0, data.auditLogs.length - auditCountBefore);

            const stateVersion = await saveDatabaseStateStrict({
              upserts: {
                cashMovements: [reversalMovement],
                ...(restoredTreatment ? { treatments: [restoredTreatment] } : {}),
                ...(restoredInstallments.length > 0 ? { treatmentInstallments: restoredInstallments } : {}),
                ...(updatedCommissions.length > 0 ? { generatedCommissions: updatedCommissions } : {}),
                ...(newAuditLogs.length > 0 ? { auditLogs: newAuditLogs } : {}),
              },
            });

            return res.json({
              payment,
              reversed: true,
              reversalMovement,
              counterMovement: reversalMovement,
              restoredTreatment,
              restoredInstallments,
              reversedCommissions: updatedCommissions,
              auditLogs: newAuditLogs,
              stateVersion,
            });
          }

          const previousStatus = payment.status;
          payment.status = 'ANULADO';
          payment.annulledAt = nowIso;
          payment.annulledReason = reason;
          payment.annulledBy = auth.user!.id;

          let restoredTreatment: any = null;
          let restoredInstallments: any[] = [];
          if (payment.treatmentId) {
            const treat = (data.treatments || []).find((t: any) => t.id === payment.treatmentId);
            if (treat) {
              treat.paidAmount = Math.max(0, Number(treat.paidAmount || 0) - Number(payment.amount || 0));
              treat.balanceDue = hasTreatmentAgreedTotal(treat)
                ? Math.max(0, Number(treat.totalAmount || 0) - treat.paidAmount)
                : 0;
              const planInstallments = (data.treatmentInstallments || []).filter(
                (inst: any) => inst.treatmentId === treat.id && inst.organizationId === orgId
              );
              if (planInstallments.length > 0 && (payment.installmentAllocations?.length || payment.treatmentInstallmentId)) {
                restoredInstallments = revertInstallmentAllocations({
                  installments: planInstallments,
                  allocations: payment.installmentAllocations,
                  fallbackInstallmentId: payment.treatmentInstallmentId,
                  fallbackAmount: Number(payment.amount || 0),
                  todayAsuncionIso: todayAsuncion,
                });
                restoredInstallments.forEach((inst: any) => {
                  inst.updatedAt = nowIso;
                });
              }
              treat.updatedAt = nowIso;
              restoredTreatment = treat;
            }
          }

          let counterMovement: any = null;
          if (openRegister) {
            const origMovement = payment.cashMovementId
              ? (data.cashMovements || []).find((m: any) => m.id === payment.cashMovementId)
              : null;
            let paymentDateAsuncion = '';
            try {
              paymentDateAsuncion = new Date(payment.createdAt).toLocaleDateString('en-CA', {
                timeZone: 'America/Asuncion',
              });
            } catch {
              paymentDateAsuncion = '';
            }
            const belongsToOpenRegister = origMovement
              ? origMovement.cashRegisterId === openRegister.id
              : originalRegisterId
                ? originalRegisterId === openRegister.id
                : paymentDateAsuncion === getTodayAsuncionISO();

            if (belongsToOpenRegister) {
              counterMovement = {
                id: crypto.randomUUID(),
                cashRegisterId: openRegister.id,
                movementType: 'EGRESO',
                amount: Number(payment.amount),
                paymentMethod: payment.paymentMethod,
                concept: `[ANULACIÓN] Recibo ${payment.receiptNumber}: ${reason}`,
                referenceNumber: `ANUL-${payment.receiptNumber}`,
                reversedPaymentId: payment.id,
                reversalReason: reason,
                performedBy: auth.user!.id,
                historicalPerformedByName: getUserDisplayName(auth.user!),
                createdAt: nowIso,
              };
              data.cashMovements.unshift(counterMovement);
            }
          }

          reverseCommissionsForAnnulledPayment(data, paymentId, reason, auth.user!.id);
          const updatedCommissions = (data.generatedCommissions || []).filter(
            (c: any) => c.paymentId === paymentId
          );

          data.auditLogs.unshift({
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId: payment.branchId,
            userId: auth.user!.id,
            action: 'ANNUL_PAYMENT',
            entity: 'PAYMENT',
            entityId: payment.id,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Financial Engine',
            oldValues: {
              status: previousStatus,
              amount: payment.amount,
              receiptNumber: payment.receiptNumber,
            },
            newValues: {
              status: 'ANULADO',
              reason,
              cashRegisterId: openRegister?.id ?? null,
              treatmentBalanceRestored: restoredTreatment?.balanceDue ?? null,
            },
            description: `Anulación de Recibo ${payment.receiptNumber} por ₲ ${Number(payment.amount || 0).toLocaleString('es-PY')}. Motivo: "${reason}"`,
            createdAt: nowIso,
          });

          const newAuditLogs = data.auditLogs.slice(0, data.auditLogs.length - auditCountBefore);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              payments: [payment],
              ...(restoredTreatment ? { treatments: [restoredTreatment] } : {}),
              ...(restoredInstallments.length > 0 ? { treatmentInstallments: restoredInstallments } : {}),
              ...(counterMovement ? { cashMovements: [counterMovement] } : {}),
              ...(updatedCommissions.length > 0 ? { generatedCommissions: updatedCommissions } : {}),
              ...(newAuditLogs.length > 0 ? { auditLogs: newAuditLogs } : {}),
            },
          });

          return res.json({
            payment,
            reversed: false,
            restoredTreatment,
            restoredInstallments,
            counterMovement,
            reversedCommissions: updatedCommissions,
            auditLogs: newAuditLogs,
            stateVersion,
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

  // =========================================================================
  // 4. CAJA DIARIA: SINCRONIZACIÓN LAZY, APERTURA, MOVIMIENTOS Y CIERRE ATÓMICOS
  // =========================================================================

  router.post('/cash-registers/sync-stale', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'cash', 'POST /api/cash-registers/sync-stale')) return;

      const branchId = req.body?.branchId ? String(req.body.branchId).trim() : undefined;
      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];

      let orgId = auth.actor.organizationId;
      if (branchId) {
        const preBranch = (initialData.branches || []).find((b: any) => b.id === branchId);
        if (!preBranch) {
          return res.status(404).json({ error: 'Sucursal no encontrada.' });
        }
        orgId =
          auth.actor.role === 'SUPER_ADMIN'
            ? String(preBranch.organizationId || auth.actor.organizationId)
            : auth.actor.organizationId;
        if (auth.actor.role !== 'SUPER_ADMIN' && preBranch.organizationId !== orgId) {
          return res.status(404).json({ error: 'Sucursal no encontrada.' });
        }
        if (!canActorAccessBranch(auth.actor, branchId, ['cash.view', 'cash.open_close', 'cash.movement'], roles)) {
          return res.status(403).json({
            error: '403 Prohibido: No posee autorización sobre la caja de esta sucursal.',
          });
        }
      }

      const result = await ensureNoStaleOpenCashRegistersForOrg({
        organizationId: orgId,
        branchId,
        trigger: 'LAZY_OPEN_OR_OPERATION',
        triggeredByUserId: auth.user.id,
      });

      const currentData = getServerDbState().data || {};
      const latestCarryover = branchId
        ? findPreviousBranchCarryover(currentData.cashRegisters || [], branchId)
        : null;

      return res.json({
        closedRegisters: result.closedRegisters,
        auditLogs: result.auditLogs,
        stateVersion: result.stateVersion,
        latestCarryover,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/cash-registers/open', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'cash', 'POST /api/cash-registers/open')) return;

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const canOpenClose =
        actorHasDynamicPermission(auth.actor, 'cash.open_close', roles) ||
        actorHasDynamicPermission(auth.actor, 'cash.manage_own_branch', roles);

      if (!canOpenClose) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para abrir turnos de caja.',
        });
      }

      const branchId = String(req.body?.branchId || '').trim();
      const openingAmount = Number(req.body?.openingAmount ?? 0);
      const observations =
        typeof req.body?.observations === 'string' ? req.body.observations.trim() : '';
      const openingAdjusted = Boolean(req.body?.openingAdjusted);
      const openingAdjustmentReason = req.body?.openingAdjustmentReason
        ? String(req.body.openingAdjustmentReason).trim()
        : '';

      if (!branchId) {
        return res.status(400).json({ error: 'Debe seleccionar una sucursal.' });
      }
      if (!Number.isFinite(openingAmount) || !Number.isInteger(openingAmount) || openingAmount < 0) {
        return res.status(400).json({ error: 'El fondo inicial de caja en Guaraníes (PYG) debe ser un número entero mayor o igual a ₲ 0.' });
      }
      if (openingAdjusted && openingAdjustmentReason.length < 5) {
        return res.status(400).json({
          error: 'Debe ingresar un motivo de al menos 5 caracteres para ajustar el saldo inicial arrastrado.',
        });
      }

      const preBranch = (initialData.branches || []).find((b: any) => b.id === branchId);
      if (!preBranch) {
        return res.status(404).json({ error: 'Sucursal no encontrada.' });
      }

      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preBranch.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preBranch.organizationId !== orgId) {
        return res.status(404).json({ error: 'Sucursal no encontrada.' });
      }
      if (!canActorAccessBranch(auth.actor, branchId, ['cash.open_close'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para abrir caja en esta sucursal.',
        });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        if (!Array.isArray(data.cashRegisters)) data.cashRegisters = [];
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const rollbackSnap = captureCollectionsSnapshot(data, ['cashRegisters', 'auditLogs']);
        try {
          // Respaldo lazy obligatorio: si existe una caja ABIERTA de un día anterior en esta sucursal,
          // ejecutar su cierre automático de forma atómica antes de abrir el turno del día actual.
          const autoClosed = autoCloseStaleCashRegistersInMemory({
            data,
            organizationId: orgId,
            branchId,
            trigger: 'LAZY_OPEN_OR_OPERATION',
            triggeredByUserId: auth.user!.id,
          });

          const existingOpen = data.cashRegisters.find(
            (cr: any) => cr.branchId === branchId && cr.status === 'ABIERTA'
          );
          if (existingOpen) {
            restoreCollectionsSnapshot(data, rollbackSnap);
            return res.status(409).json({
              error: 'Ya existe una caja abierta en esta sucursal. Debe cerrar la caja activa antes de abrir un nuevo turno.',
              code: 'CONFLICT_OPEN_CASH_REGISTER',
            });
          }

          const carryoverSuggestion = findPreviousBranchCarryover(data.cashRegisters, branchId);
          const nowIso = new Date().toISOString();
          const newRegister = {
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId,
            openedBy: auth.user!.id,
            historicalOpenedByName: getUserDisplayName(auth.user!),
            closedBy: null,
            openingAmount,
            closingAmountExpected: null,
            closingAmountReal: null,
            differenceAmount: null,
            status: 'ABIERTA',
            closureType: 'MANUAL',
            withdrawalAmount: 0,
            carryoverAmount: null,
            carryoverSourceRegisterId: carryoverSuggestion.sourceRegisterId,
            openingAdjusted,
            openingAdjustmentReason: openingAdjusted ? openingAdjustmentReason : null,
            autoClosedAt: null,
            autoClosedResponsibleUserId: null,
            skipAutoClose: false,
            openedAt: nowIso,
            closedAt: null,
            observations: observations || null,
          };

          data.cashRegisters.unshift(newRegister);

          const adjustmentSummary = openingAdjusted
            ? ` [Saldo inicial ajustado manualmente desde ₲ ${carryoverSuggestion.amount.toLocaleString('es-PY')}; Motivo: ${openingAdjustmentReason}]`
            : carryoverSuggestion.hasPreviousClosure
              ? ` [Saldo arrastrado del cierre del ${carryoverSuggestion.closedDateLabel || 'turno anterior'}]`
              : '';

          const auditLog = {
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId,
            userId: auth.user!.id,
            action: 'OPEN_CASH_REGISTER',
            entity: 'CASH_REGISTER',
            entityId: newRegister.id,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Cash Engine',
            oldValues: openingAdjusted
              ? {
                  suggestedCarryoverAmount: carryoverSuggestion.amount,
                  carryoverSourceRegisterId: carryoverSuggestion.sourceRegisterId,
                }
              : null,
            newValues: {
              openingAmount,
              carryoverSourceRegisterId: carryoverSuggestion.sourceRegisterId,
              openingAdjusted,
              openingAdjustmentReason: openingAdjusted ? openingAdjustmentReason : null,
            },
            description: `Apertura de caja en ${preBranch.name} con fondo de ₲ ${openingAmount.toLocaleString('es-PY')} por ${getUserDisplayName(auth.user!)}${adjustmentSummary}`,
            createdAt: nowIso,
          };
          data.auditLogs.unshift(auditLog);

          const registersToPersist = [newRegister, ...autoClosed.closedRegisters];
          const auditsToPersist = [auditLog, ...autoClosed.auditLogs];

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              cashRegisters: registersToPersist,
              auditLogs: auditsToPersist,
            },
          });

          return res.status(201).json({
            cashRegister: newRegister,
            autoClosedRegisters: autoClosed.closedRegisters,
            auditLogs: auditsToPersist,
            stateVersion,
          });
        } catch (err: any) {
          restoreCollectionsSnapshot(data, rollbackSnap);
          if (err?.code === '23505') {
            return res.status(409).json({
              error: 'Ya existe una caja abierta en esta sucursal.',
              code: 'CONFLICT_OPEN_CASH_REGISTER',
            });
          }
          throw err;
        }
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/cash-registers/:id/movements', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'cash', 'POST /api/cash-registers/:id/movements')) return;

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const canMove =
        actorHasDynamicPermission(auth.actor, 'cash.movement', roles) ||
        actorHasDynamicPermission(auth.actor, 'cash.open_close', roles) ||
        actorHasDynamicPermission(auth.actor, 'cash.manage_own_branch', roles);

      if (!canMove) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para registrar movimientos de caja.',
        });
      }

      const cashRegisterId = String(req.params.id || '').trim();
      const movementType = String(req.body?.movementType || '').trim().toUpperCase();
      const amount = Number(req.body?.amount);
      const paymentMethod = String(req.body?.paymentMethod || '').trim();
      const concept = String(req.body?.concept || '').trim();
      const referenceNumber = req.body?.referenceNumber ? String(req.body.referenceNumber).trim() : null;
      const requestedReceipt = req.body?.receiptNumber ? String(req.body.receiptNumber).trim() : '';
      const externalInvoiceNumber = sanitizeExternalInvoiceNumber(req.body?.externalInvoiceNumber);
      const paymentObservations =
        typeof req.body?.observations === 'string' && req.body.observations.trim()
          ? req.body.observations.trim().slice(0, 500)
          : null;
      const patientId = req.body?.patientId ? String(req.body.patientId).trim() : '';
      const treatmentId = req.body?.treatmentId ? String(req.body.treatmentId).trim() : '';
      const appointmentId = req.body?.appointmentId ? String(req.body.appointmentId).trim() : '';

      if (!['INGRESO', 'EGRESO', 'AJUSTE'].includes(movementType)) {
        return res.status(400).json({ error: 'Tipo de movimiento inválido (use INGRESO, EGRESO o AJUSTE).' });
      }
      if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0) {
        return res.status(400).json({ error: 'El monto del movimiento en Guaraníes (PYG) debe ser un número entero mayor a ₲ 0.' });
      }
      if (!paymentMethod || !concept) {
        return res.status(400).json({ error: 'Medio de pago y concepto son obligatorios.' });
      }

      const preReg = (initialData.cashRegisters || []).find((cr: any) => cr.id === cashRegisterId);
      if (!preReg) {
        return res.status(404).json({ error: 'La caja especificada no existe.' });
      }

      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preReg.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preReg.organizationId !== orgId) {
        return res.status(404).json({ error: 'La caja especificada no existe.' });
      }
      if (!canActorAccessBranch(auth.actor, preReg.branchId, ['cash.movement', 'cash.open_close'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para operar la caja de esta sucursal.',
        });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        ensurePayrollIntegrity(data);
        if (!Array.isArray(data.cashMovements)) data.cashMovements = [];
        if (!Array.isArray(data.payments)) data.payments = [];
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const register = (data.cashRegisters || []).find(
          (cr: any) => cr.id === cashRegisterId && cr.organizationId === orgId
        );
        if (!register) {
          return res.status(404).json({ error: 'La caja especificada no existe.' });
        }

        // El turno lo determina el servidor dentro de la transacción para (orgId, branchId)
        const shiftCheck = await resolveOrRequireOpenCashShift({
          data,
          organizationId: orgId,
          branchId: register.branchId,
          userId: auth.user!.id,
          entity: 'CASH_MOVEMENT',
          entityId: cashRegisterId,
          route: 'POST /api/cash-registers/:id/movements',
          ipAddress: req.ip || '127.0.0.1',
          userAgent: req.headers['user-agent'] || 'Backend Cash Engine',
          detail: `Intento de movimiento (${movementType}) de ₲ ${amount.toLocaleString('es-PY')} — ${concept}`,
          alwaysRequire: true,
        });
        if (!shiftCheck.ok) {
          return res.status(shiftCheck.status).json({
            error: shiftCheck.error,
            code: isCashRequireOpenShiftEnabled() ? shiftCheck.code : 'CONFLICT_CASH_REGISTER_CLOSED',
            branchId: shiftCheck.branchId,
          });
        }
        const authoritativeRegister = shiftCheck.openRegister;
        if (register.status !== 'ABIERTA' || authoritativeRegister.id !== register.id) {
          await recordCashClosedAuditAttempt(data, {
            organizationId: orgId,
            branchId: register.branchId,
            userId: auth.user!.id,
            entity: 'CASH_MOVEMENT',
            entityId: cashRegisterId,
            route: 'POST /api/cash-registers/:id/movements',
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Cash Engine',
            detail: `Intento de movimiento contra turno cerrado (${cashRegisterId})`,
          });
          return res.status(409).json({
            error: 'La caja indicada se encuentra cerrada. Debe operar sobre el turno abierto actual de la sucursal.',
            code: isCashRequireOpenShiftEnabled() ? CASH_CLOSED_ERROR_CODE : 'CONFLICT_CASH_REGISTER_CLOSED',
            branchId: register.branchId,
          });
        }

        if (patientId) {
          const pat = (data.patients || []).find((p: any) => p.id === patientId && p.organizationId === orgId);
          if (!pat) return res.status(404).json({ error: 'Paciente vinculado no encontrado.' });
        }

        const linkedTreatment = treatmentId
          ? (data.treatments || []).find((t: any) => t.id === treatmentId && t.organizationId === orgId)
          : null;
        if (treatmentId && !linkedTreatment) {
          return res.status(404).json({ error: 'Tratamiento vinculado no encontrado.' });
        }
        if (appointmentId) {
          const linkedAppt = (data.appointments || []).find(
            (a: any) => a.id === appointmentId && a.organizationId === orgId
          );
          if (!linkedAppt) {
            return res.status(404).json({ error: 'Cita vinculada no encontrada.' });
          }
        }
        const explicitPatientId = patientId || linkedTreatment?.patientId || '';
        const shouldEmitPayment = Boolean(explicitPatientId && movementType === 'INGRESO');
        const resolvedReceipt = shouldEmitPayment
          ? requestedReceipt || (await allocateNextReceiptNumberForBranch(data, orgId, authoritativeRegister.branchId))
          : '';

        if (resolvedReceipt) {
          const dupReceipt = data.payments.some(
            (p: any) =>
              p.organizationId === orgId &&
              String(p.receiptNumber || '').trim() === resolvedReceipt
          );
          if (dupReceipt) {
            return res.status(409).json({
              error: `El número de recibo ${resolvedReceipt} ya fue emitido.`,
              code: 'CONFLICT_DUPLICATE_RECEIPT',
            });
          }
        }

        const rollbackSnap = captureCollectionsSnapshot(data, [
          'cashMovements',
          'payments',
          'generatedCommissions',
          'auditLogs',
        ]);

        try {
          const nowIso = new Date().toISOString();
          const auditCountBefore = data.auditLogs.length;

          const movementId = crypto.randomUUID();
          const newMovement = {
            id: movementId,
            cashRegisterId: authoritativeRegister.id,
            movementType,
            amount,
            paymentMethod,
            concept,
            referenceNumber,
            status: 'ACTIVO',
            performedBy: auth.user!.id,
            historicalPerformedByName: getUserDisplayName(auth.user!),
            createdAt: nowIso,
          };
          data.cashMovements.unshift(newMovement);

          let createdPayment: any = null;
          let generatedCommissions: any[] = [];
          if (shouldEmitPayment && explicitPatientId) {
            const patientIdResolved = explicitPatientId;
            if (patientIdResolved) {
              const payId = crypto.randomUUID();
              createdPayment = {
                id: payId,
                organizationId: orgId,
                branchId: authoritativeRegister.branchId,
                patientId: patientIdResolved,
                treatmentId: treatmentId || null,
                appointmentId: appointmentId || null,
                cashRegisterId: authoritativeRegister.id,
                cashMovementId: movementId,
                receiptNumber: resolvedReceipt,
                invoiceNumber: null,
                externalInvoiceNumber,
                amount,
                paymentMethod,
                status: 'COMPLETADO',
                notes: concept,
                observations: paymentObservations,
                receivedBy: auth.user!.id,
                historicalReceivedByName: getUserDisplayName(auth.user!),
                createdAt: nowIso,
              };
              data.payments.unshift(createdPayment);

              if (movementType === 'INGRESO') {
                const treat = treatmentId ? (data.treatments || []).find((t: any) => t.id === treatmentId) : null;
                const linkedQuote = treat?.quoteId
                  ? (data.quotes || []).find((q: any) => q.id === treat.quoteId)
                  : null;
                generatedCommissions = evaluateCommissionsForEvent(data, {
                  eventType: 'PAYMENT_COLLECTED',
                  organizationId: orgId,
                  branchId: authoritativeRegister.branchId,
                  patientId: patientIdResolved,
                  quoteId: treat?.quoteId || null,
                  treatmentId: treatmentId || null,
                  paymentId: payId,
                  odontologistUserId: linkedQuote?.odontologistId || null,
                  amount,
                  actorUserId: auth.user!.id,
                });
              }
            }
          }

          data.auditLogs.unshift({
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId: authoritativeRegister.branchId,
            userId: auth.user!.id,
            action: 'CASH_MOVEMENT',
            entity: 'CASH_MOVEMENT',
            entityId: movementId,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Cash Engine',
            oldValues: null,
            newValues: {
              movementType,
              amount,
              paymentMethod,
              concept,
              cashRegisterId: authoritativeRegister.id,
            },
            description: `Movimiento de caja (${movementType}): ${concept} - ₲ ${amount.toLocaleString('es-PY')} (${paymentMethod})`,
            createdAt: nowIso,
          });

          const newAuditLogs = data.auditLogs.slice(0, data.auditLogs.length - auditCountBefore);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              cashMovements: [newMovement],
              ...(createdPayment ? { payments: [createdPayment] } : {}),
              ...(generatedCommissions.length > 0 ? { generatedCommissions } : {}),
              ...(newAuditLogs.length > 0 ? { auditLogs: newAuditLogs } : {}),
            },
          });

          return res.status(201).json({
            cashMovement: newMovement,
            payment: createdPayment,
            generatedCommissions,
            auditLogs: newAuditLogs,
            stateVersion,
          });
        } catch (err: any) {
          restoreCollectionsSnapshot(data, rollbackSnap);
          if (err?.code === '23505') {
            return res.status(409).json({
              error: 'Conflicto por recibo duplicado en base de datos.',
              code: 'CONFLICT_DUPLICATE_RECEIPT',
            });
          }
          throw err;
        }
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/cash-registers/:id/close', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'cash', 'POST /api/cash-registers/:id/close')) return;

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const canOpenClose =
        actorHasDynamicPermission(auth.actor, 'cash.open_close', roles) ||
        actorHasDynamicPermission(auth.actor, 'cash.manage_own_branch', roles);

      if (!canOpenClose) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para cerrar turnos de caja.',
        });
      }

      const cashRegisterId = String(req.params.id || '').trim();
      const closingAmountReal = Number(req.body?.closingAmountReal);
      const withdrawalAmount = Number(req.body?.withdrawalAmount ?? 0);
      const observations = req.body?.observations ? String(req.body.observations).trim() : '';

      if (!Number.isFinite(closingAmountReal) || !Number.isInteger(closingAmountReal) || closingAmountReal < 0) {
        return res.status(400).json({ error: 'El monto físico contado en Guaraníes (PYG) debe ser un número entero mayor o igual a ₲ 0.' });
      }
      if (!Number.isFinite(withdrawalAmount) || !Number.isInteger(withdrawalAmount) || withdrawalAmount < 0) {
        return res.status(400).json({ error: 'El retiro / depósito al cierre en Guaraníes (PYG) debe ser un número entero mayor o igual a ₲ 0.' });
      }
      if (withdrawalAmount > closingAmountReal) {
        return res.status(400).json({ error: 'El retiro / depósito al cierre no puede superar el efectivo físico contado en cajón.' });
      }

      const preReg = (initialData.cashRegisters || []).find((cr: any) => cr.id === cashRegisterId);
      if (!preReg) {
        return res.status(404).json({ error: 'Caja no encontrada.' });
      }

      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preReg.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preReg.organizationId !== orgId) {
        return res.status(404).json({ error: 'Caja no encontrada.' });
      }
      if (!canActorAccessBranch(auth.actor, preReg.branchId, ['cash.open_close'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para cerrar la caja de esta sucursal.',
        });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const register = (data.cashRegisters || []).find(
          (cr: any) => cr.id === cashRegisterId && cr.organizationId === orgId
        );
        if (!register) {
          return res.status(404).json({ error: 'Caja no encontrada.' });
        }
        if (register.status === 'CERRADA') {
          return res.status(409).json({
            error: 'Esta caja ya ha sido cerrada.',
            code: 'CONFLICT_CASH_REGISTER_ALREADY_CLOSED',
          });
        }

        const rollbackSnap = captureCollectionsSnapshot(data, ['cashRegisters', 'auditLogs']);
        try {
          const movements = (data.cashMovements || []).filter((m: any) => m.cashRegisterId === cashRegisterId);
          const arqueo = computeCashRegisterArqueo({
            openingAmount: Number(register.openingAmount || 0),
            movements,
            countedCash: closingAmountReal,
          });

          const expectedCash = arqueo.expectedCashInDrawer;
          const difference = arqueo.difference ?? closingAmountReal - expectedCash;
          const carryoverAmount = computeCashCarryoverAmount({
            closingAmountReal,
            closingAmountExpected: expectedCash,
            withdrawalAmount,
            closureType: 'MANUAL',
          });
          const nowIso = new Date().toISOString();

          register.status = 'CERRADA';
          register.closureType = 'MANUAL';
          register.skipAutoClose = false;
          register.closedBy = auth.user!.id;
          register.historicalClosedByName = getUserDisplayName(auth.user!);
          register.closedAt = nowIso;
          register.closingAmountExpected = expectedCash;
          register.closingAmountReal = closingAmountReal;
          register.differenceAmount = difference;
          register.withdrawalAmount = withdrawalAmount;
          register.carryoverAmount = carryoverAmount;
          // Conservar notas manuales de apertura y cierre separadas por línea, sin inyectar textos automáticos
          register.observations = mergeManualCashRegisterObservations(
            register.observations,
            observations
          );

          const branch = (data.branches || []).find((b: any) => b.id === register.branchId);
          const withdrawalSummary =
            withdrawalAmount > 0
              ? ` | Retiro: ₲ ${withdrawalAmount.toLocaleString('es-PY')}`
              : '';
          const auditLog = {
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId: register.branchId,
            userId: auth.user!.id,
            action: 'CLOSE_CASH_REGISTER',
            entity: 'CASH_REGISTER',
            entityId: register.id,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Cash Engine',
            oldValues: { status: 'ABIERTA', openingAmount: register.openingAmount },
            newValues: {
              closureType: 'MANUAL',
              expectedCash,
              closingAmountReal,
              difference,
              withdrawalAmount,
              carryoverAmount,
              totalNetoRecaudado: arqueo.totalNetoRecaudado,
              totalGeneralConsolidado: arqueo.totalGeneralConsolidado,
              annulledMovementsCount: arqueo.annulledCount,
            },
            description: `Cierre de caja en ${branch?.name || register.branchId}. Efectivo esperado: ₲ ${expectedCash.toLocaleString('es-PY')} | Real: ₲ ${closingAmountReal.toLocaleString('es-PY')} (Dif: ₲ ${difference.toLocaleString('es-PY')})${withdrawalSummary} | Arrastre siguiente turno: ₲ ${carryoverAmount.toLocaleString('es-PY')} | Consolidado total: ₲ ${arqueo.totalGeneralConsolidado.toLocaleString('es-PY')}`,
            createdAt: nowIso,
          };
          data.auditLogs.unshift(auditLog);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              cashRegisters: [register],
              auditLogs: [auditLog],
            },
          });

          return res.json({
            cashRegister: register,
            arqueo,
            auditLogs: [auditLog],
            stateVersion,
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

  // =========================================================================
  // 4B. EDICIÓN Y ANULACIÓN AUDITADA DE MOVIMIENTOS (SOLO SUPER_ADMIN / ADMIN_ORGANIZACION, TURNO ABIERTO)
  // =========================================================================

  router.patch('/cash-registers/:id/movements/:movementId', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'cash', 'PATCH /api/cash-registers/:id/movements/:movementId')) return;

      if (!isCashMovementAdminRole(auth.actor.role)) {
        return res.status(403).json({
          error:
            '403 Prohibido: Solo el Super Administrador o el Administrador de Organización pueden editar movimientos de caja.',
        });
      }

      const cashRegisterId = String(req.params.id || '').trim();
      const movementId = String(req.params.movementId || '').trim();
      const reason = String(req.body?.reason || '').trim();
      const amount = Number(req.body?.amount);
      const paymentMethod = String(req.body?.paymentMethod || '').trim().toUpperCase();
      const concept = String(req.body?.concept || '').trim().slice(0, 255);
      const rawMovementType = req.body?.movementType
        ? String(req.body.movementType).trim().toUpperCase()
        : '';
      const referenceNumber =
        req.body?.referenceNumber !== undefined && req.body?.referenceNumber !== null && String(req.body.referenceNumber).trim()
          ? String(req.body.referenceNumber).trim().slice(0, 100)
          : null;

      if (reason.length < 5) {
        return res.status(400).json({
          error: 'Debe indicar un motivo válido para editar el movimiento (mínimo 5 caracteres).',
        });
      }
      if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0) {
        return res.status(400).json({
          error: 'El monto en Guaraníes (PYG) debe ser un número entero mayor a ₲ 0.',
        });
      }
      if (!paymentMethod || !ALLOWED_CASH_PAYMENT_METHODS.has(paymentMethod)) {
        return res.status(400).json({
          error: 'Medio de pago inválido. Seleccione un medio de pago válido.',
        });
      }
      if (!concept) {
        return res.status(400).json({ error: 'El concepto del movimiento es obligatorio.' });
      }
      if (rawMovementType && !['INGRESO', 'EGRESO', 'AJUSTE'].includes(rawMovementType)) {
        return res.status(400).json({ error: 'Tipo de movimiento inválido (INGRESO, EGRESO o AJUSTE).' });
      }

      const initialData = getServerDbState().data || {};
      const preReg = (initialData.cashRegisters || []).find((cr: any) => cr.id === cashRegisterId);
      if (!preReg) {
        return res.status(404).json({ error: 'La caja especificada no existe.' });
      }

      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preReg.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preReg.organizationId !== orgId) {
        return res.status(404).json({ error: 'La caja especificada no existe.' });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        ensurePayrollIntegrity(data);
        if (!Array.isArray(data.cashMovements)) data.cashMovements = [];
        if (!Array.isArray(data.payments)) data.payments = [];
        if (!Array.isArray(data.treatments)) data.treatments = [];
        if (!Array.isArray(data.treatmentInstallments)) data.treatmentInstallments = [];
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const register = (data.cashRegisters || []).find(
          (cr: any) => cr.id === cashRegisterId && cr.organizationId === orgId
        );
        if (!register) {
          return res.status(404).json({ error: 'La caja especificada no existe.' });
        }
        if (register.status !== 'ABIERTA') {
          return res.status(409).json({
            error: 'No se pueden editar movimientos de un turno de caja cerrado.',
            code: CLOSED_SHIFT_IMMUTABLE_CODE,
          });
        }

        const movement = data.cashMovements.find(
          (m: any) => m.id === movementId && m.cashRegisterId === register.id
        );
        if (!movement) {
          return res.status(404).json({ error: 'Movimiento de caja no encontrado en este turno.' });
        }
        if (isCashMovementAnnulled(movement)) {
          return res.status(409).json({
            error: 'Este movimiento ya fue anulado y no puede editarse.',
            code: 'MOVEMENT_ALREADY_ANNULLED',
          });
        }
        if (movement.reversedPaymentId) {
          return res.status(409).json({
            error: 'Los movimientos de reversión de recibos no pueden editarse directamente para preservar la auditoría.',
            code: 'REVERSAL_MOVEMENT_IMMUTABLE',
          });
        }

        const linkedPayment = data.payments.find(
          (p: any) => p.organizationId === orgId && p.cashMovementId === movement.id && p.status !== 'ANULADO'
        );
        const nextMovementType = rawMovementType || movement.movementType || 'INGRESO';
        if (linkedPayment && nextMovementType !== movement.movementType) {
          return res.status(400).json({
            error: 'No se puede cambiar el tipo de un movimiento vinculado a un recibo; utilice la anulación si corresponde.',
          });
        }

        const rollbackSnap = captureCollectionsSnapshot(data, [
          'cashMovements',
          'payments',
          'treatments',
          'treatmentInstallments',
          'generatedCommissions',
          'auditLogs',
        ]);

        try {
          const nowIso = new Date().toISOString();
          const todayAsuncion = getTodayAsuncionISO();
          const auditCountBefore = data.auditLogs.length;

          const oldValues = {
            movementType: movement.movementType,
            amount: Number(movement.amount || 0),
            paymentMethod: movement.paymentMethod,
            concept: movement.concept,
            referenceNumber: movement.referenceNumber ?? null,
          };

          let updatedTreatment: any = null;
          let updatedInstallments: any[] = [];
          let updatedCommissions: any[] = [];

          if (linkedPayment) {
            const oldPaymentAmount = Number(linkedPayment.amount || 0);
            const amountChanged = amount !== oldPaymentAmount;

            if (amountChanged && linkedPayment.treatmentId) {
              const treat = data.treatments.find(
                (t: any) => t.id === linkedPayment.treatmentId && t.organizationId === orgId
              );
              if (treat) {
                const basePaidWithoutThisPayment = Math.max(0, Number(treat.paidAmount || 0) - oldPaymentAmount);
                const candidatePaid = basePaidWithoutThisPayment + amount;
                if (hasTreatmentAgreedTotal(treat) && candidatePaid > Number(treat.totalAmount || 0)) {
                  restoreCollectionsSnapshot(data, rollbackSnap);
                  return res.status(400).json({
                    error: `El nuevo monto (₲ ${amount.toLocaleString('es-PY')}) excede el valor total acordado del tratamiento vinculado.`,
                  });
                }

                const planInstallments = data.treatmentInstallments.filter(
                  (inst: any) => inst.treatmentId === treat.id && inst.organizationId === orgId
                );
                if (
                  planInstallments.length > 0 &&
                  (linkedPayment.installmentAllocations?.length || linkedPayment.treatmentInstallmentId)
                ) {
                  const reverted = revertInstallmentAllocations({
                    installments: planInstallments,
                    allocations: linkedPayment.installmentAllocations,
                    fallbackInstallmentId: linkedPayment.treatmentInstallmentId,
                    fallbackAmount: oldPaymentAmount,
                    todayAsuncionIso: todayAsuncion,
                  });
                  const startInstId =
                    linkedPayment.treatmentInstallmentId ||
                    linkedPayment.installmentAllocations?.[0]?.installmentId ||
                    null;
                  const reallocated = allocatePaymentToInstallments({
                    installments: planInstallments,
                    amount,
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
                    }
                  }
                  linkedPayment.installmentAllocations = reallocated.allocations;
                  linkedPayment.treatmentInstallmentId =
                    reallocated.allocations[0]?.installmentId || startInstId || null;

                  const touchedIds = new Set<string>([
                    ...reverted.map((i: any) => i.id),
                    ...reallocated.updatedInstallments.map((i: any) => i.id),
                  ]);
                  updatedInstallments = planInstallments.filter((inst: any) => touchedIds.has(inst.id));
                  updatedInstallments.forEach((inst: any) => {
                    inst.updatedAt = nowIso;
                  });
                }

                treat.paidAmount = candidatePaid;
                treat.balanceDue = hasTreatmentAgreedTotal(treat)
                  ? Math.max(0, Number(treat.totalAmount || 0) - treat.paidAmount)
                  : 0;
                treat.updatedAt = nowIso;
                updatedTreatment = treat;
              }
            }

            linkedPayment.amount = amount;
            linkedPayment.paymentMethod = paymentMethod;
            linkedPayment.notes = concept;

            if (amountChanged) {
              const existingComms = (data.generatedCommissions || []).filter(
                (c: any) => c.paymentId === linkedPayment.id
              );
              const hasLockedCommission = existingComms.some(
                (c: any) => c.status === 'LIQUIDADA' || c.status === 'PAGADA'
              );
              if (!hasLockedCommission && existingComms.length > 0) {
                reverseCommissionsForAnnulledPayment(data, linkedPayment.id, `Reajuste por edición de movimiento: ${reason}`, auth.user!.id);
                const treat = updatedTreatment || (linkedPayment.treatmentId
                  ? data.treatments.find((t: any) => t.id === linkedPayment.treatmentId)
                  : null);
                const linkedQuote = treat?.quoteId
                  ? (data.quotes || []).find((q: any) => q.id === treat.quoteId)
                  : null;
                evaluateCommissionsForEvent(data, {
                  eventType: 'PAYMENT_COLLECTED',
                  organizationId: orgId,
                  branchId: linkedPayment.branchId,
                  patientId: linkedPayment.patientId,
                  quoteId: treat?.quoteId || null,
                  treatmentId: linkedPayment.treatmentId || null,
                  paymentId: linkedPayment.id,
                  odontologistUserId: linkedQuote?.odontologistId || treat?.odontologistId || null,
                  amount,
                  actorUserId: auth.user!.id,
                });
                updatedCommissions = (data.generatedCommissions || []).filter(
                  (c: any) => c.paymentId === linkedPayment.id
                );
              }
            }
          }

          movement.movementType = nextMovementType;
          movement.amount = amount;
          movement.paymentMethod = paymentMethod;
          movement.concept = concept;
          movement.referenceNumber = referenceNumber;
          movement.status = movement.status || 'ACTIVO';
          movement.updatedAt = nowIso;
          movement.updatedBy = auth.user!.id;

          data.auditLogs.unshift({
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId: register.branchId,
            userId: auth.user!.id,
            action: 'EDIT_CASH_MOVEMENT',
            entity: 'CASH_MOVEMENT',
            entityId: movement.id,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Cash Engine',
            oldValues,
            newValues: {
              movementType: movement.movementType,
              amount: movement.amount,
              paymentMethod: movement.paymentMethod,
              concept: movement.concept,
              referenceNumber: movement.referenceNumber,
              reason,
              linkedPaymentId: linkedPayment?.id ?? null,
              linkedReceiptNumber: linkedPayment?.receiptNumber ?? null,
            },
            description: `Edición de movimiento de caja (${movement.concept}) de ₲ ${oldValues.amount.toLocaleString('es-PY')} (${oldValues.paymentMethod}) a ₲ ${amount.toLocaleString('es-PY')} (${paymentMethod})${linkedPayment ? ` [Recibo ${linkedPayment.receiptNumber} sincronizado]` : ''}. Motivo: "${reason}"`,
            createdAt: nowIso,
          });

          const newAuditLogs = data.auditLogs.slice(0, data.auditLogs.length - auditCountBefore);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              cashMovements: [movement],
              ...(linkedPayment ? { payments: [linkedPayment] } : {}),
              ...(updatedTreatment ? { treatments: [updatedTreatment] } : {}),
              ...(updatedInstallments.length > 0 ? { treatmentInstallments: updatedInstallments } : {}),
              ...(updatedCommissions.length > 0 ? { generatedCommissions: updatedCommissions } : {}),
              ...(newAuditLogs.length > 0 ? { auditLogs: newAuditLogs } : {}),
            },
          });

          return res.json({
            cashMovement: movement,
            payment: linkedPayment || null,
            treatment: updatedTreatment,
            installments: updatedInstallments,
            generatedCommissions: updatedCommissions,
            auditLogs: newAuditLogs,
            stateVersion,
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

  router.post('/cash-registers/:id/movements/:movementId/annul', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'cash', 'POST /api/cash-registers/:id/movements/:movementId/annul')) return;

      if (!isCashMovementAdminRole(auth.actor.role)) {
        return res.status(403).json({
          error:
            '403 Prohibido: Solo el Super Administrador o el Administrador de Organización pueden anular movimientos de caja.',
        });
      }

      const cashRegisterId = String(req.params.id || '').trim();
      const movementId = String(req.params.movementId || '').trim();
      const reason = String(req.body?.reason || '').trim();

      if (reason.length < 5) {
        return res.status(400).json({
          error: 'Debe indicar un motivo válido de anulación (mínimo 5 caracteres).',
        });
      }

      const initialData = getServerDbState().data || {};
      const preReg = (initialData.cashRegisters || []).find((cr: any) => cr.id === cashRegisterId);
      if (!preReg) {
        return res.status(404).json({ error: 'La caja especificada no existe.' });
      }

      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preReg.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preReg.organizationId !== orgId) {
        return res.status(404).json({ error: 'La caja especificada no existe.' });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        ensurePayrollIntegrity(data);
        if (!Array.isArray(data.cashMovements)) data.cashMovements = [];
        if (!Array.isArray(data.payments)) data.payments = [];
        if (!Array.isArray(data.treatments)) data.treatments = [];
        if (!Array.isArray(data.treatmentInstallments)) data.treatmentInstallments = [];
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const register = (data.cashRegisters || []).find(
          (cr: any) => cr.id === cashRegisterId && cr.organizationId === orgId
        );
        if (!register) {
          return res.status(404).json({ error: 'La caja especificada no existe.' });
        }
        if (register.status !== 'ABIERTA') {
          return res.status(409).json({
            error: 'No se pueden anular movimientos de un turno de caja cerrado.',
            code: CLOSED_SHIFT_IMMUTABLE_CODE,
          });
        }

        const movement = data.cashMovements.find(
          (m: any) => m.id === movementId && m.cashRegisterId === register.id
        );
        if (!movement) {
          return res.status(404).json({ error: 'Movimiento de caja no encontrado en este turno.' });
        }
        if (isCashMovementAnnulled(movement)) {
          return res.status(409).json({
            error: 'Este movimiento ya se encuentra anulado.',
            code: 'MOVEMENT_ALREADY_ANNULLED',
          });
        }

        const rollbackSnap = captureCollectionsSnapshot(data, [
          'cashMovements',
          'payments',
          'treatments',
          'treatmentInstallments',
          'generatedCommissions',
          'auditLogs',
        ]);

        try {
          const nowIso = new Date().toISOString();
          const todayAsuncion = getTodayAsuncionISO();
          const auditCountBefore = data.auditLogs.length;

          const oldValues = {
            status: movement.status || 'ACTIVO',
            movementType: movement.movementType,
            amount: Number(movement.amount || 0),
            paymentMethod: movement.paymentMethod,
            concept: movement.concept,
          };

          movement.status = 'ANULADO';
          movement.annulledAt = nowIso;
          movement.annulledBy = auth.user!.id;
          movement.annulledReason = reason;
          movement.updatedAt = nowIso;
          movement.updatedBy = auth.user!.id;

          const linkedPayment = data.payments.find(
            (p: any) => p.organizationId === orgId && p.cashMovementId === movement.id && p.status !== 'ANULADO'
          );

          let restoredTreatment: any = null;
          let restoredInstallments: any[] = [];
          let reversedCommissions: any[] = [];

          if (linkedPayment) {
            linkedPayment.status = 'ANULADO';
            linkedPayment.annulledAt = nowIso;
            linkedPayment.annulledBy = auth.user!.id;
            linkedPayment.annulledReason = reason;

            if (linkedPayment.treatmentId) {
              const treat = data.treatments.find(
                (t: any) => t.id === linkedPayment.treatmentId && t.organizationId === orgId
              );
              if (treat) {
                treat.paidAmount = Math.max(0, Number(treat.paidAmount || 0) - Number(linkedPayment.amount || 0));
                treat.balanceDue = hasTreatmentAgreedTotal(treat)
                  ? Math.max(0, Number(treat.totalAmount || 0) - treat.paidAmount)
                  : 0;
                const planInstallments = data.treatmentInstallments.filter(
                  (inst: any) => inst.treatmentId === treat.id && inst.organizationId === orgId
                );
                if (
                  planInstallments.length > 0 &&
                  (linkedPayment.installmentAllocations?.length || linkedPayment.treatmentInstallmentId)
                ) {
                  restoredInstallments = revertInstallmentAllocations({
                    installments: planInstallments,
                    allocations: linkedPayment.installmentAllocations,
                    fallbackInstallmentId: linkedPayment.treatmentInstallmentId,
                    fallbackAmount: Number(linkedPayment.amount || 0),
                    todayAsuncionIso: todayAsuncion,
                  });
                  restoredInstallments.forEach((inst: any) => {
                    inst.updatedAt = nowIso;
                  });
                }
                treat.updatedAt = nowIso;
                restoredTreatment = treat;
              }
            }

            reverseCommissionsForAnnulledPayment(data, linkedPayment.id, reason, auth.user!.id);
            reversedCommissions = (data.generatedCommissions || []).filter(
              (c: any) => c.paymentId === linkedPayment.id
            );
          }

          data.auditLogs.unshift({
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId: register.branchId,
            userId: auth.user!.id,
            action: 'ANNUL_CASH_MOVEMENT',
            entity: 'CASH_MOVEMENT',
            entityId: movement.id,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Cash Engine',
            oldValues,
            newValues: {
              status: 'ANULADO',
              reason,
              linkedPaymentId: linkedPayment?.id ?? null,
              linkedReceiptNumber: linkedPayment?.receiptNumber ?? null,
              treatmentBalanceRestored: restoredTreatment?.balanceDue ?? null,
            },
            description: `Anulación de movimiento de caja (${movement.concept}) por ₲ ${Number(movement.amount || 0).toLocaleString('es-PY')} (${movement.paymentMethod})${linkedPayment ? ` [Recibo ${linkedPayment.receiptNumber} anulado]` : ''}. Motivo: "${reason}"`,
            createdAt: nowIso,
          });

          const newAuditLogs = data.auditLogs.slice(0, data.auditLogs.length - auditCountBefore);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              cashMovements: [movement],
              ...(linkedPayment ? { payments: [linkedPayment] } : {}),
              ...(restoredTreatment ? { treatments: [restoredTreatment] } : {}),
              ...(restoredInstallments.length > 0 ? { treatmentInstallments: restoredInstallments } : {}),
              ...(reversedCommissions.length > 0 ? { generatedCommissions: reversedCommissions } : {}),
              ...(newAuditLogs.length > 0 ? { auditLogs: newAuditLogs } : {}),
            },
          });

          return res.json({
            cashMovement: movement,
            payment: linkedPayment || null,
            restoredTreatment,
            restoredInstallments,
            reversedCommissions,
            auditLogs: newAuditLogs,
            stateVersion,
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

  // =========================================================================
  // 5. PRESUPUESTOS: APROBACIÓN / RECHAZO TRANSACCIONAL (GENERA TRATAMIENTO + SEGURO)
  // =========================================================================

  router.post('/quotes/:id/approve', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'quotes', 'POST /api/quotes/:id/approve')) return;

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const canApprove =
        actorHasDynamicPermission(auth.actor, 'quotes.approve', roles) ||
        actorHasDynamicPermission(auth.actor, 'quotes.manage', roles);

      if (!canApprove) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para aprobar presupuestos.',
        });
      }

      const quoteId = String(req.params.id || '').trim();
      const autoCreateTreatment = req.body?.autoCreateTreatment !== false;
      const preQuote = (initialData.quotes || []).find((q: any) => q.id === quoteId);
      if (!preQuote) {
        return res.status(404).json({ error: 'El presupuesto especificado no existe.' });
      }

      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preQuote.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preQuote.organizationId !== orgId) {
        return res.status(404).json({ error: 'El presupuesto especificado no existe.' });
      }
      if (!canActorAccessBranch(auth.actor, preQuote.branchId, ['quotes.approve', 'quotes.manage'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para aprobar presupuestos en esta sucursal.',
        });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        if (!Array.isArray(data.treatments)) data.treatments = [];
        if (!Array.isArray(data.insuranceClaims)) data.insuranceClaims = [];
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const quote = (data.quotes || []).find((q: any) => q.id === quoteId && q.organizationId === orgId);
        if (!quote) {
          return res.status(404).json({ error: 'El presupuesto especificado no existe.' });
        }
        if (quote.status === 'APROBADO' || quote.status === 'RECHAZADO') {
          return res.status(409).json({
            error: `Este presupuesto ya se encuentra en estado ${quote.status}.`,
            code: 'CONFLICT_QUOTE_ALREADY_FINALIZED',
          });
        }

        const rollbackSnap = captureCollectionsSnapshot(data, [
          'quotes',
          'treatments',
          'insuranceClaims',
          'auditLogs',
        ]);

        try {
          const nowIso = new Date().toISOString();
          const oldStatus = quote.status;
          quote.status = 'APROBADO';
          quote.updatedAt = nowIso;

          let createdTreatment: any = null;
          let createdClaim: any = null;

          if (autoCreateTreatment) {
            const existingTreatment = data.treatments.find((t: any) => t.quoteId === quoteId);
            if (existingTreatment) {
              createdTreatment = existingTreatment;
            } else {
              const items = (data.quoteItems || []).filter((it: any) => it.quoteId === quoteId);
              const toothNumbers = items
                .map((it: any) => it.toothNumber)
                .filter((tn: any) => tn !== null && tn !== undefined);

              const patient = (data.patients || []).find((p: any) => p.id === quote.patientId);
              // Respetar estrictamente el plan congelado en el presupuesto (null = Particular; undefined = compatibilidad legado)
              const resolvedPlanId =
                quote.planId !== undefined
                  ? quote.planId || null
                  : patient?.modality === 'PLAN_SEGURO'
                    ? patient?.insurancePlanId || null
                    : null;
              const plan = resolvedPlanId
                ? (data.insurancePlans || []).find((p: any) => p.id === resolvedPlanId)
                : null;

              const modality: 'PARTICULAR' | 'PLAN_SEGURO' = resolvedPlanId ? 'PLAN_SEGURO' : 'PARTICULAR';
              const planId = resolvedPlanId;
              const planName = quote.planName || plan?.name || null;
              const totalAmt = Number(quote.finalAmount ?? quote.totalAmount ?? 0);
              const itemsOrigSum = items.reduce(
                (sum: number, it: any) =>
                  sum + Number(it.originalListPrice ?? it.unitPrice ?? 0) * Math.max(1, Number(it.quantity || 1)),
                0
              );
              const origListPrice = Math.max(itemsOrigSum, Number(quote.totalAmount ?? totalAmt));

              const treatmentId = crypto.randomUUID();
              const docId = quote.odontologistId || null;
              const docObj = docId ? (data.users || []).find((u: any) => u.id === docId) : null;

              const treatmentCode = await allocateNextEntityCodeForOrg(data, orgId, 'TREATMENT');
              createdTreatment = {
                id: treatmentId,
                organizationId: orgId,
                branchId: quote.branchId,
                patientId: quote.patientId,
                quoteId: quote.id,
                treatmentCode,
                serviceId: items[0]?.serviceId || null,
                appliedModality: modality,
                appliedPlanId: planId,
                appliedPlanName: planName,
                originalListPrice: origListPrice,
                finalAppliedPrice: totalAmt,
                title: `Plan Presupuesto ${quote.quoteNumber} (${items[0]?.description || 'Odontología Integral'})`,
                totalAmount: totalAmt,
                paidAmount: 0,
                balanceDue: totalAmt,
                status: 'EN_PROGRESO',
                startDate: getTodayAsuncionISO(),
                completedDate: null,
                toothNumbers,
                odontologistId: docId,
                historicalDoctorName: docObj ? getUserDisplayName(docObj) : undefined,
                notes: `Generado automáticamente por aprobación del presupuesto ${quote.quoteNumber}`,
                createdAt: nowIso,
                updatedAt: nowIso,
              };
              data.treatments.unshift(createdTreatment);

              if (modality === 'PLAN_SEGURO' && planId) {
                const covered = Math.max(0, origListPrice - totalAmt);
                const claimCode = plan?.code ? String(plan.code).replace(/[^A-Z0-9]/gi, '').slice(0, 4).toUpperCase() : 'SEG';
                const orgClaimsCount = (data.insuranceClaims || []).filter((c: any) => c.organizationId === orgId).length;
                const seq = (orgClaimsCount + 1).toString().padStart(4, '0');
                const claimYear = getTodayAsuncionISO().slice(0, 4) || '2026';
                createdClaim = {
                  id: crypto.randomUUID(),
                  organizationId: orgId,
                  branchId: quote.branchId,
                  planId,
                  claimNumber: `LIQ-${claimCode}-${claimYear}-${seq}`,
                  patientId: quote.patientId,
                  treatmentId,
                  serviceId: items[0]?.serviceId || null,
                  patientMemberNumber: patient?.insuranceMemberNumber || null,
                  serviceName: createdTreatment.title,
                  toothNumber: toothNumbers[0] || null,
                  originalListPrice: origListPrice,
                  copayAmount: totalAmt,
                  coveredAmount: covered > 0 ? covered : origListPrice,
                  status: 'PENDIENTE_ENVIO',
                  submissionDate: null,
                  settledDate: null,
                  settlementReference: null,
                  notes: `Generado automáticamente por aprobación del presupuesto ${quote.quoteNumber}`,
                  createdAt: nowIso,
                  updatedAt: nowIso,
                };
                data.insuranceClaims.unshift(createdClaim);
              }
            }
          }

          const auditLog = {
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId: quote.branchId,
            userId: auth.user!.id,
            action: 'STATUS_CHANGE',
            entity: 'QUOTE',
            entityId: quote.id,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Quotes Engine',
            oldValues: { status: oldStatus },
            newValues: { status: 'APROBADO', generatedTreatmentId: createdTreatment?.id || null },
            description: `Presupuesto ${quote.quoteNumber} aprobado por ${getUserDisplayName(auth.user!)}`,
            createdAt: nowIso,
          };
          data.auditLogs.unshift(auditLog);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              quotes: [quote],
              ...(createdTreatment ? { treatments: [createdTreatment] } : {}),
              ...(createdClaim ? { insuranceClaims: [createdClaim] } : {}),
              auditLogs: [auditLog],
            },
          });

          return res.json({
            quote,
            treatment: createdTreatment,
            insuranceClaim: createdClaim,
            auditLogs: [auditLog],
            stateVersion,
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

  router.post('/quotes/:id/reject', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'quotes', 'POST /api/quotes/:id/reject')) return;

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const canReject =
        actorHasDynamicPermission(auth.actor, 'quotes.approve', roles) ||
        actorHasDynamicPermission(auth.actor, 'quotes.manage', roles);

      if (!canReject) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para rechazar presupuestos.',
        });
      }

      const quoteId = String(req.params.id || '').trim();
      const reason = req.body?.reason ? String(req.body.reason).trim() : '';
      const preQuote = (initialData.quotes || []).find((q: any) => q.id === quoteId);
      if (!preQuote) {
        return res.status(404).json({ error: 'El presupuesto especificado no existe.' });
      }

      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preQuote.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preQuote.organizationId !== orgId) {
        return res.status(404).json({ error: 'El presupuesto especificado no existe.' });
      }
      if (!canActorAccessBranch(auth.actor, preQuote.branchId, ['quotes.approve', 'quotes.manage'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para rechazar presupuestos en esta sucursal.',
        });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const quote = (data.quotes || []).find((q: any) => q.id === quoteId && q.organizationId === orgId);
        if (!quote) {
          return res.status(404).json({ error: 'El presupuesto especificado no existe.' });
        }
        if (quote.status === 'APROBADO' || quote.status === 'RECHAZADO') {
          return res.status(409).json({
            error: `Este presupuesto ya se encuentra en estado ${quote.status}.`,
            code: 'CONFLICT_QUOTE_ALREADY_FINALIZED',
          });
        }

        const rollbackSnap = captureCollectionsSnapshot(data, ['quotes', 'auditLogs']);
        try {
          const nowIso = new Date().toISOString();
          const oldStatus = quote.status;
          quote.status = 'RECHAZADO';
          if (reason) {
            quote.notes = quote.notes ? `${quote.notes} | Rechazo: ${reason}` : `Rechazo: ${reason}`;
          }
          quote.updatedAt = nowIso;

          const auditLog = {
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId: quote.branchId,
            userId: auth.user!.id,
            action: 'STATUS_CHANGE',
            entity: 'QUOTE',
            entityId: quote.id,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Quotes Engine',
            oldValues: { status: oldStatus },
            newValues: { status: 'RECHAZADO', reason: reason || null },
            description: `Presupuesto ${quote.quoteNumber} rechazado${reason ? `: ${reason}` : ''}`,
            createdAt: nowIso,
          };
          data.auditLogs.unshift(auditLog);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              quotes: [quote],
              auditLogs: [auditLog],
            },
          });

          return res.json({
            quote,
            auditLogs: [auditLog],
            stateVersion,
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

  // =========================================================================
  // 6. TRANSICIÓN TRANSACCIONAL DE TRATAMIENTOS (Y COMISIONES POR FINALIZACIÓN)
  // =========================================================================

  router.patch('/treatments/:id/status', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'treatments', 'PATCH /api/treatments/:id/status')) return;

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const canManageTreatment =
        actorHasDynamicPermission(auth.actor, 'treatments.manage', roles) ||
        actorHasDynamicPermission(auth.actor, 'clinical.manage', roles) ||
        actorHasDynamicPermission(auth.actor, 'odontogram.manage', roles) ||
        actorHasDynamicPermission(auth.actor, 'quotes.approve', roles);

      if (!canManageTreatment) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para actualizar el estado de tratamientos.',
        });
      }

      const treatmentId = String(req.params.id || '').trim();
      const nextStatus = String(req.body?.status || '').trim().toUpperCase();
      const completedDate = req.body?.completedDate ? String(req.body.completedDate).trim() : '';

      if (!['PLANIFICADO', 'EN_PROGRESO', 'COMPLETADO', 'SUSPENDIDO', 'CANCELADO'].includes(nextStatus)) {
        return res.status(400).json({ error: 'Estado de tratamiento inválido.' });
      }

      const preTreat = (initialData.treatments || []).find((t: any) => t.id === treatmentId);
      if (!preTreat) {
        return res.status(404).json({ error: 'El tratamiento especificado no existe.' });
      }

      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preTreat.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preTreat.organizationId !== orgId) {
        return res.status(404).json({ error: 'El tratamiento especificado no existe.' });
      }
      if (!canActorAccessBranch(auth.actor, preTreat.branchId, ['treatments.manage', 'clinical.manage'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No posee acceso para operar tratamientos en esta sucursal.',
        });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        ensurePayrollIntegrity(data);
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const treat = (data.treatments || []).find((t: any) => t.id === treatmentId && t.organizationId === orgId);
        if (!treat) {
          return res.status(404).json({ error: 'El tratamiento especificado no existe.' });
        }

        const rollbackSnap = captureCollectionsSnapshot(data, [
          'treatments',
          'generatedCommissions',
          'auditLogs',
        ]);

        try {
          const nowIso = new Date().toISOString();
          const auditCountBefore = data.auditLogs.length;
          const oldStatus = treat.status;

          treat.status = nextStatus;
          if (nextStatus === 'COMPLETADO') {
            treat.completedDate = completedDate || getTodayAsuncionISO();
          }
          treat.updatedAt = nowIso;

          data.auditLogs.unshift({
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId: treat.branchId,
            userId: auth.user!.id,
            action: 'STATUS_CHANGE',
            entity: 'TREATMENT',
            entityId: treatmentId,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Treatments Engine',
            oldValues: { status: oldStatus },
            newValues: { status: nextStatus, completedDate: treat.completedDate || null },
            description: `Actualización de estado de tratamiento "${treat.title}" a "${nextStatus}"`,
            createdAt: nowIso,
          });

          let generatedCommissions: any[] = [];
          if (nextStatus === 'COMPLETADO') {
            const linkedQuote = treat.quoteId ? (data.quotes || []).find((q: any) => q.id === treat.quoteId) : null;
            generatedCommissions = evaluateCommissionsForEvent(data, {
              eventType: 'TREATMENT_COMPLETED',
              organizationId: orgId,
              branchId: treat.branchId,
              patientId: treat.patientId,
              quoteId: treat.quoteId || null,
              treatmentId: treat.id,
              odontologistUserId: linkedQuote?.odontologistId || treat.odontologistId || auth.user!.id,
              amount: Number(treat.totalAmount || 0),
              eventDate: treat.completedDate || getTodayAsuncionISO(),
              actorUserId: auth.user!.id,
            });
          }

          const newAuditLogs = data.auditLogs.slice(0, data.auditLogs.length - auditCountBefore);
          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              treatments: [treat],
              ...(generatedCommissions.length > 0 ? { generatedCommissions } : {}),
              ...(newAuditLogs.length > 0 ? { auditLogs: newAuditLogs } : {}),
            },
          });

          return res.json({
            treatment: treat,
            generatedCommissions,
            auditLogs: newAuditLogs,
            stateVersion,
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

  router.patch('/treatments/:id/progress', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'treatments', 'PATCH /api/treatments/:id/progress')) return;

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const canManageTreatment =
        actorHasDynamicPermission(auth.actor, 'treatments.manage', roles) ||
        actorHasDynamicPermission(auth.actor, 'clinical.manage', roles) ||
        actorHasDynamicPermission(auth.actor, 'odontogram.manage', roles) ||
        actorHasDynamicPermission(auth.actor, 'quotes.approve', roles);

      if (!canManageTreatment) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para actualizar el seguimiento de tratamientos.',
        });
      }

      const treatmentId = String(req.params.id || '').trim();
      const body = req.body || {};
      const incrementSession = Boolean(body.incrementSession);
      const hasCompletedSessions = body.completedSessions !== undefined && body.completedSessions !== null && body.completedSessions !== '';
      const completedSessionsInput = hasCompletedSessions ? Number(body.completedSessions) : undefined;
      const hasTotalSessions = body.totalSessions !== undefined;
      const totalSessionsInput =
        body.totalSessions === null || body.totalSessions === '' ? null : Number(body.totalSessions);
      const hasInstallmentAmount = body.installmentAmount !== undefined;
      const installmentAmountInput =
        body.installmentAmount === null || body.installmentAmount === '' ? null : Number(body.installmentAmount);
      const hasNextControlDate = body.nextControlDate !== undefined;
      const rawNextControlDate =
        body.nextControlDate !== undefined && body.nextControlDate !== null
          ? String(body.nextControlDate).trim()
          : '';
      const controlNote = body.controlNote ? String(body.controlNote).trim().slice(0, 500) : '';

      if (hasCompletedSessions && (!Number.isInteger(completedSessionsInput) || Number(completedSessionsInput) < 0 || Number(completedSessionsInput) > 120)) {
        return res.status(400).json({ error: 'Las sesiones completadas deben ser un entero entre 0 y 120.' });
      }
      if (hasTotalSessions && totalSessionsInput !== null && (!Number.isInteger(totalSessionsInput) || totalSessionsInput < 1 || totalSessionsInput > 120)) {
        return res.status(400).json({ error: 'La cantidad total de sesiones/cuotas debe ser un entero entre 1 y 120.' });
      }
      if (hasInstallmentAmount && installmentAmountInput !== null && (!Number.isInteger(installmentAmountInput) || installmentAmountInput < 0)) {
        return res.status(400).json({ error: 'El valor de la cuota mensual en Guaraníes debe ser un entero mayor o igual a ₲ 0.' });
      }
      if (rawNextControlDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawNextControlDate)) {
        return res.status(400).json({ error: 'La fecha de próximo control debe tener formato válido (AAAA-MM-DD).' });
      }

      const preTreat = (initialData.treatments || []).find((t: any) => t.id === treatmentId);
      if (!preTreat) {
        return res.status(404).json({ error: 'El tratamiento especificado no existe.' });
      }

      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preTreat.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preTreat.organizationId !== orgId) {
        return res.status(404).json({ error: 'El tratamiento especificado no existe.' });
      }
      if (!canActorAccessBranch(auth.actor, preTreat.branchId, ['treatments.manage', 'clinical.manage'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No posee acceso para operar tratamientos en esta sucursal.',
        });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const treat = (data.treatments || []).find((t: any) => t.id === treatmentId && t.organizationId === orgId);
        if (!treat) {
          return res.status(404).json({ error: 'El tratamiento especificado no existe.' });
        }

        const rollbackSnap = captureCollectionsSnapshot(data, ['treatments', 'auditLogs']);
        try {
          const nowIso = new Date().toISOString();
          const oldValues = {
            completedSessions: Number(treat.completedSessions || 0),
            totalSessions: treat.totalSessions ?? null,
            nextControlDate: treat.nextControlDate ?? null,
            installmentAmount: treat.installmentAmount ?? null,
          };

          if (hasTotalSessions) {
            treat.totalSessions = totalSessionsInput;
          }
          if (hasInstallmentAmount) {
            treat.installmentAmount = installmentAmountInput && installmentAmountInput > 0 ? installmentAmountInput : null;
          }
          const maxCap = treat.totalSessions ? Number(treat.totalSessions) : 120;
          if (hasCompletedSessions && completedSessionsInput !== undefined) {
            treat.completedSessions = Math.max(0, Math.min(maxCap, completedSessionsInput));
          } else if (incrementSession) {
            const nextVal = Number(treat.completedSessions || 0) + 1;
            treat.completedSessions = treat.totalSessions ? Math.min(Number(treat.totalSessions), nextVal) : nextVal;
          }
          if (hasNextControlDate) {
            treat.nextControlDate = rawNextControlDate || null;
          }
          if (controlNote) {
            const stamp = getTodayAsuncionISO();
            const entry = `[Control ${stamp}] ${controlNote}`;
            treat.notes = treat.notes ? `${treat.notes}\n${entry}` : entry;
          }
          if (treat.status === 'PLANIFICADO' && Number(treat.completedSessions || 0) > 0) {
            treat.status = 'EN_PROGRESO';
          }
          treat.updatedAt = nowIso;

          const auditLog = {
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId: treat.branchId,
            userId: auth.user!.id,
            action: 'UPDATE_PROGRESS',
            entity: 'TREATMENT',
            entityId: treatmentId,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Treatments Engine',
            oldValues,
            newValues: {
              completedSessions: treat.completedSessions,
              totalSessions: treat.totalSessions ?? null,
              nextControlDate: treat.nextControlDate ?? null,
              installmentAmount: treat.installmentAmount ?? null,
            },
            description: `Control clínico registrado en "${treat.title}" (Sesiones: ${treat.completedSessions}${treat.totalSessions ? `/${treat.totalSessions}` : ''}${treat.nextControlDate ? `, Próximo control: ${treat.nextControlDate}` : ''})`,
            createdAt: nowIso,
          };
          data.auditLogs.unshift(auditLog);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              treatments: [treat],
              auditLogs: [auditLog],
            },
          });

          return res.json({
            treatment: treat,
            auditLogs: [auditLog],
            stateVersion,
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

  // =========================================================================
  // 6B. PLAN DE ORTODONCIA (CREACIÓN AUTORITATIVA Y EDICIÓN DE CUOTAS PENDIENTES)
  // =========================================================================

  router.post('/treatments/orthodontics', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'treatments', 'POST /api/treatments/orthodontics')) return;

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const canManageTreatment =
        actorHasDynamicPermission(auth.actor, 'treatments.manage', roles) ||
        actorHasDynamicPermission(auth.actor, 'clinical.manage', roles) ||
        actorHasDynamicPermission(auth.actor, 'odontogram.manage', roles);

      if (!canManageTreatment) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para crear planes de ortodoncia.',
        });
      }

      const body = req.body || {};
      const patientId = String(body.patientId || '').trim();
      const branchId = String(body.branchId || '').trim();
      const odontologistId = String(body.odontologistId || '').trim();
      const paymentMode = normalizeOrthodonticsPaymentMode(body.orthodonticsPaymentMode);
      const appliance = String(body.orthodonticsAppliance || '').trim().slice(0, 150);
      const rawTitle = String(body.title || '').trim();
      const startDate = String(body.startDate || getTodayAsuncionISO()).trim();
      const notes = String(body.notes || '').trim().slice(0, 1500);
      const initialStatus = String(body.status || 'EN_PROGRESO').trim().toUpperCase();

      if (!patientId) {
        return res.status(400).json({ error: 'Debe seleccionar un paciente.' });
      }
      if (!branchId) {
        return res.status(400).json({ error: 'Debe seleccionar una sucursal.' });
      }
      if (!odontologistId) {
        return res.status(400).json({ error: 'Debe seleccionar un profesional tratante.' });
      }
      if (!paymentMode) {
        return res.status(400).json({ error: 'Modalidad de pago inválida. Use CUOTAS o PAGOS_LIBRES.' });
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
        return res.status(400).json({ error: 'La fecha de inicio debe tener formato válido (AAAA-MM-DD).' });
      }
      if (!['PLANIFICADO', 'EN_PROGRESO'].includes(initialStatus)) {
        return res.status(400).json({ error: 'Estado inicial inválido para el plan de ortodoncia.' });
      }

      const patient = (initialData.patients || []).find((p: any) => p.id === patientId);
      if (!patient) {
        return res.status(404).json({ error: 'El paciente seleccionado no existe.' });
      }
      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(patient.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && patient.organizationId !== orgId) {
        return res.status(404).json({ error: 'El paciente seleccionado no existe.' });
      }

      const branch = (initialData.branches || []).find(
        (b: any) => b.id === branchId && b.organizationId === orgId
      );
      if (!branch) {
        return res.status(404).json({ error: 'La sucursal seleccionada no existe en esta empresa.' });
      }
      if (!canActorAccessBranch(auth.actor, branchId, ['treatments.manage', 'clinical.manage'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No posee acceso para crear planes en esta sucursal.',
        });
      }

      // Validar que el profesional seleccionado sea un profesional de salud activo de la empresa/sucursal
      const validProfessionals = getActiveHealthProfessionalsForScope(initialData.users || [], {
        organizationId: orgId,
        branchId,
        userBranches: initialData.userBranches || [],
      });
      if (!validProfessionals.some((u: any) => u.id === odontologistId)) {
        return res.status(400).json({
          error: 'El profesional seleccionado no corresponde a un profesional de la salud activo en esta sucursal.',
        });
      }

      const todayAsuncion = getTodayAsuncionISO();
      let scheduleDrafts: ReturnType<typeof generateInstallmentSchedule> | null = null;
      let totalAmount = 0;
      let hasAgreedTotal = true;
      let dueDay: number | null = null;
      let installmentCount: number | null = null;
      let baseInstallmentAmount: number | null = null;
      let nextControlDate: string | null = null;

      if (paymentMode === 'CUOTAS') {
        const count = Number(body.installmentCount);
        const parsedDueDay = Number(body.orthodonticsDueDay);
        const agreedTotalRaw =
          body.agreedTotal !== undefined && body.agreedTotal !== null && body.agreedTotal !== ''
            ? Number(body.agreedTotal)
            : null;
        const unitAmountRaw =
          body.installmentAmount !== undefined && body.installmentAmount !== null && body.installmentAmount !== ''
            ? Number(body.installmentAmount)
            : null;

        try {
          scheduleDrafts = generateInstallmentSchedule({
            count,
            startDate,
            dueDay: parsedDueDay,
            agreedTotal: agreedTotalRaw,
            installmentAmount: unitAmountRaw,
            todayAsuncionIso: todayAsuncion,
          });
        } catch (scheduleErr: any) {
          return res.status(400).json({ error: scheduleErr.message || 'Parámetros de cuotas inválidos.' });
        }

        totalAmount = scheduleDrafts.totalAmount;
        hasAgreedTotal = true;
        dueDay = Math.round(parsedDueDay);
        installmentCount = scheduleDrafts.installments.length;
        baseInstallmentAmount = scheduleDrafts.baseInstallmentAmount;
        nextControlDate = scheduleDrafts.installments[0]?.dueDate || null;
      } else {
        const agreedTotalRaw =
          body.agreedTotal !== undefined && body.agreedTotal !== null && body.agreedTotal !== ''
            ? Number(body.agreedTotal)
            : null;
        if (agreedTotalRaw !== null) {
          if (!Number.isFinite(agreedTotalRaw) || !Number.isInteger(agreedTotalRaw) || agreedTotalRaw <= 0) {
            return res.status(400).json({
              error: 'El total acordado opcional debe ser un número entero en Guaraníes mayor a ₲ 0.',
            });
          }
          totalAmount = agreedTotalRaw;
          hasAgreedTotal = true;
        } else {
          totalAmount = 0;
          hasAgreedTotal = false;
        }
        if (body.nextControlDate && /^\d{4}-\d{2}-\d{2}$/.test(String(body.nextControlDate).trim())) {
          nextControlDate = String(body.nextControlDate).trim();
        }
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        if (!Array.isArray(data.treatments)) data.treatments = [];
        if (!Array.isArray(data.treatmentInstallments)) data.treatmentInstallments = [];
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const rollbackSnap = captureCollectionsSnapshot(data, [
          'treatments',
          'treatmentInstallments',
          'auditLogs',
        ]);

        try {
          const nowIso = new Date().toISOString();
          const treatmentId = crypto.randomUUID();
          const treatmentCode = await allocateNextEntityCodeForOrg(data, orgId, 'TREATMENT');
          const finalTitle =
            rawTitle ||
            (appliance ? `Plan de ortodoncia - ${appliance}` : 'Plan de ortodoncia');

          const newTreatment: any = {
            id: treatmentId,
            organizationId: orgId,
            branchId,
            patientId,
            quoteId: null,
            serviceId: null, // Sin exigir servicio del catálogo
            treatmentCode,
            appliedModality: 'PARTICULAR',
            appliedPlanId: null,
            appliedPlanName: null,
            originalListPrice: totalAmount,
            finalAppliedPrice: totalAmount,
            title: finalTitle,
            totalAmount,
            paidAmount: 0,
            balanceDue: hasAgreedTotal ? totalAmount : 0,
            status: initialStatus,
            startDate,
            completedDate: null,
            toothNumbers: [],
            odontologistId,
            notes,
            treatmentPlanType: paymentMode === 'CUOTAS' ? 'CUOTAS' : 'SESIONES',
            totalSessions: installmentCount,
            completedSessions: 0,
            downPaymentAmount: null,
            installmentAmount: baseInstallmentAmount,
            nextControlDate,
            planCategory: 'ORTODONCIA',
            orthodonticsPaymentMode: paymentMode,
            orthodonticsAppliance: appliance || null,
            orthodonticsDueDay: dueDay,
            hasAgreedTotal,
            createdAt: nowIso,
            updatedAt: nowIso,
          };

          const createdInstallments = (scheduleDrafts?.installments || []).map((draft) => ({
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId,
            treatmentId,
            patientId,
            installmentNumber: draft.installmentNumber,
            dueDate: draft.dueDate,
            expectedAmount: draft.expectedAmount,
            paidAmount: 0,
            status: draft.status,
            notes: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          }));

          data.treatments.unshift(newTreatment);
          if (createdInstallments.length > 0) {
            data.treatmentInstallments.push(...createdInstallments);
          }

          const auditLog = {
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId,
            userId: auth.user!.id,
            action: 'CREATE_ORTHODONTICS_PLAN',
            entity: 'TREATMENT',
            entityId: treatmentId,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Orthodontics Engine',
            oldValues: null,
            newValues: {
              treatmentCode,
              title: finalTitle,
              orthodonticsPaymentMode: paymentMode,
              orthodonticsAppliance: appliance || null,
              hasAgreedTotal,
              totalAmount,
              installmentCount: createdInstallments.length,
              orthodonticsDueDay: dueDay,
            },
            description: `Alta de Plan de Ortodoncia "${finalTitle}" (${paymentMode === 'CUOTAS' ? `${createdInstallments.length} cuotas` : hasAgreedTotal ? 'Pagos libres con total acordado' : 'Pagos libres sin total fijo'})`,
            createdAt: nowIso,
          };
          data.auditLogs.unshift(auditLog);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              treatments: [newTreatment],
              ...(createdInstallments.length > 0 ? { treatmentInstallments: createdInstallments } : {}),
              auditLogs: [auditLog],
            },
          });

          return res.status(201).json({
            treatment: newTreatment,
            installments: createdInstallments,
            auditLogs: [auditLog],
            stateVersion,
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

  router.patch('/treatments/:id/installments/:installmentId', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'treatments', 'PATCH /api/treatments/:id/installments/:installmentId')) {
        return;
      }

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const canManageTreatment =
        actorHasDynamicPermission(auth.actor, 'treatments.manage', roles) ||
        actorHasDynamicPermission(auth.actor, 'clinical.manage', roles);

      if (!canManageTreatment) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para editar cuotas de tratamientos.',
        });
      }

      const treatmentId = String(req.params.id || '').trim();
      const installmentId = String(req.params.installmentId || '').trim();
      const body = req.body || {};

      const hasExpectedAmount = body.expectedAmount !== undefined;
      const expectedAmountInput = hasExpectedAmount ? Number(body.expectedAmount) : undefined;
      const hasDueDate = body.dueDate !== undefined;
      const dueDateInput = hasDueDate ? String(body.dueDate || '').trim() : undefined;
      const hasNotes = body.notes !== undefined;
      const notesInput = hasNotes ? String(body.notes ?? '').trim().slice(0, 500) : undefined;

      if (hasExpectedAmount && (!Number.isFinite(expectedAmountInput) || !Number.isInteger(expectedAmountInput) || Number(expectedAmountInput) <= 0)) {
        return res.status(400).json({
          error: 'El monto de la cuota debe ser un número entero en Guaraníes mayor a ₲ 0.',
        });
      }
      if (hasDueDate && !/^\d{4}-\d{2}-\d{2}$/.test(String(dueDateInput || ''))) {
        return res.status(400).json({ error: 'La fecha de vencimiento debe tener formato válido (AAAA-MM-DD).' });
      }

      const preTreat = (initialData.treatments || []).find((t: any) => t.id === treatmentId);
      if (!preTreat) {
        return res.status(404).json({ error: 'El plan de tratamiento no existe.' });
      }
      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preTreat.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preTreat.organizationId !== orgId) {
        return res.status(404).json({ error: 'El plan de tratamiento no existe.' });
      }
      if (!canActorAccessBranch(auth.actor, preTreat.branchId, ['treatments.manage', 'clinical.manage'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No posee acceso para editar cuotas en esta sucursal.',
        });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        if (!Array.isArray(data.treatmentInstallments)) data.treatmentInstallments = [];
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const treat = (data.treatments || []).find(
          (t: any) => t.id === treatmentId && t.organizationId === orgId
        );
        if (!treat) {
          return res.status(404).json({ error: 'El plan de tratamiento no existe.' });
        }
        if (treat.status === 'CANCELADO') {
          return res.status(409).json({
            error: 'No se pueden editar cuotas de un plan cancelado.',
            code: 'CONFLICT_TREATMENT_CANCELLED',
          });
        }

        const inst = (data.treatmentInstallments || []).find(
          (i: any) =>
            i.id === installmentId &&
            i.treatmentId === treatmentId &&
            i.organizationId === orgId
        );
        if (!inst) {
          return res.status(404).json({ error: 'La cuota especificada no existe.' });
        }

        if (!isInstallmentEditable(inst, treat.status)) {
          return res.status(409).json({
            error: 'No se puede editar una cuota que ya tiene pagos registrados.',
            code: 'INSTALLMENT_ALREADY_PAID',
          });
        }

        const rollbackSnap = captureCollectionsSnapshot(data, [
          'treatments',
          'treatmentInstallments',
          'auditLogs',
        ]);

        try {
          const nowIso = new Date().toISOString();
          const todayAsuncion = getTodayAsuncionISO();
          const oldValues = {
            expectedAmount: Number(inst.expectedAmount || 0),
            dueDate: inst.dueDate,
            notes: inst.notes ?? null,
            treatmentTotalAmount: Number(treat.totalAmount || 0),
          };

          const deltaAmount =
            hasExpectedAmount && expectedAmountInput !== undefined
              ? expectedAmountInput - Number(inst.expectedAmount || 0)
              : 0;

          if (hasExpectedAmount && expectedAmountInput !== undefined) {
            inst.expectedAmount = expectedAmountInput;
          }
          if (hasDueDate && dueDateInput) {
            inst.dueDate = dueDateInput;
          }
          if (hasNotes) {
            inst.notes = notesInput || null;
          }
          inst.status = computeInstallmentStatus(inst, todayAsuncion);
          inst.updatedAt = nowIso;

          if (deltaAmount !== 0) {
            treat.totalAmount = Math.max(0, Number(treat.totalAmount || 0) + deltaAmount);
            treat.finalAppliedPrice = treat.totalAmount;
            treat.balanceDue = Math.max(0, treat.totalAmount - Number(treat.paidAmount || 0));
            treat.updatedAt = nowIso;
          }

          const auditLog = {
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId: treat.branchId,
            userId: auth.user!.id,
            action: 'EDIT_TREATMENT_INSTALLMENT',
            entity: 'TREATMENT_INSTALLMENT',
            entityId: inst.id,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Orthodontics Engine',
            oldValues,
            newValues: {
              expectedAmount: inst.expectedAmount,
              dueDate: inst.dueDate,
              notes: inst.notes ?? null,
              treatmentTotalAmount: treat.totalAmount,
            },
            description: `Edición de Cuota ${inst.installmentNumber} del plan "${treat.title}" (Monto: ₲ ${Number(inst.expectedAmount).toLocaleString('es-PY')}, Venc.: ${inst.dueDate})`,
            createdAt: nowIso,
          };
          data.auditLogs.unshift(auditLog);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              treatments: [treat],
              treatmentInstallments: [inst],
              auditLogs: [auditLog],
            },
          });

          return res.json({
            installment: inst,
            treatment: treat,
            auditLogs: [auditLog],
            stateVersion,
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

  // =========================================================================
  // 7. TRANSICIÓN DE ESTADO DE CITAS EN AGENDA
  // =========================================================================

  router.patch('/appointments/:id/status', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'agenda', 'PATCH /api/appointments/:id/status')) return;

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const canManageAppt =
        actorHasDynamicPermission(auth.actor, 'appointments.manage', roles) ||
        actorHasDynamicPermission(auth.actor, 'appointments.manage_own_branch', roles) ||
        actorHasDynamicPermission(auth.actor, 'appointments.checkin', roles) ||
        actorHasDynamicPermission(auth.actor, 'clinical.manage', roles);

      if (!canManageAppt) {
        return res.status(403).json({
          error: '403 Prohibido: No posee permisos para cambiar el estado de citas clínicas.',
        });
      }

      const appointmentId = String(req.params.id || '').trim();
      const nextStatus = String(req.body?.status || '').trim().toUpperCase();
      const cancellationReason = req.body?.cancellationReason ? String(req.body.cancellationReason).trim() : '';

      const validStatuses = [
        'PENDIENTE',
        'CONFIRMADA',
        'EN_SALA',
        'EN_ATENCION',
        'FINALIZADA',
        'CANCELADA',
        'NO_ASISTIO',
      ];
      if (!validStatuses.includes(nextStatus)) {
        return res.status(400).json({ error: 'Estado de turno inválido.' });
      }
      if (nextStatus === 'CANCELADA' && cancellationReason.length < 3) {
        return res.status(400).json({
          error: 'Debe indicar un motivo válido para cancelar la cita (mínimo 3 caracteres).',
        });
      }

      const preAppt = (initialData.appointments || []).find((a: any) => a.id === appointmentId);
      if (!preAppt) {
        return res.status(404).json({ error: 'La cita especificada no existe.' });
      }

      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preAppt.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preAppt.organizationId !== orgId) {
        return res.status(404).json({ error: 'La cita especificada no existe.' });
      }
      if (!canActorAccessBranch(auth.actor, preAppt.branchId, ['appointments.manage'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No posee permisos para operar turnos de esta sucursal.',
        });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const appt = (data.appointments || []).find((a: any) => a.id === appointmentId && a.organizationId === orgId);
        if (!appt) {
          return res.status(404).json({ error: 'La cita especificada no existe.' });
        }

        const rollbackSnap = captureCollectionsSnapshot(data, ['appointments', 'auditLogs']);
        try {
          const nowIso = new Date().toISOString();
          const oldStatus = appt.status;
          appt.status = nextStatus;
          if (cancellationReason) {
            appt.cancellationReason = cancellationReason;
          }
          appt.updatedAt = nowIso;

          const auditLog = {
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId: appt.branchId,
            userId: auth.user!.id,
            action: 'STATUS_CHANGE',
            entity: 'APPOINTMENT',
            entityId: appt.id,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Appointments Engine',
            oldValues: { status: oldStatus },
            newValues: { status: nextStatus, cancellationReason: cancellationReason || null },
            description: `Cambio de estado de turno a "${nextStatus}"${cancellationReason ? ` (Motivo: ${cancellationReason})` : ''}`,
            createdAt: nowIso,
          };
          data.auditLogs.unshift(auditLog);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              appointments: [appt],
              auditLogs: [auditLog],
            },
          });

          return res.json({
            appointment: appt,
            auditLogs: [auditLog],
            stateVersion,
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

  // =========================================================================
  // 8. HISTORIA CLÍNICA AUTORITATIVA (LEY N° 1682/01 Y FIRMA PROFESIONAL)
  // =========================================================================

  router.post('/clinical-records', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.actor || !auth.user) {
        return res.status(auth.statusCode || 401).json({ error: auth.error || '401 No autorizado.' });
      }
      if (denyIfModuleNotAllowed(auth, res, 'clinical', 'POST /api/clinical-records')) return;

      const initialData = getServerDbState().data || {};
      const roles = initialData.roles || [];
      const hasClinicalRole = CLINICAL_ACCESS_ROLES.has(auth.actor.role);
      const canWriteClinical =
        hasClinicalRole &&
        (actorHasDynamicPermission(auth.actor, 'clinical.manage', roles) ||
          actorHasDynamicPermission(auth.actor, 'anamnesis.manage', roles));

      if (!canWriteClinical) {
        return res.status(403).json({
          error: '403 Prohibido: Confidencialidad médica (Ley 1682/01). Solo personal clínico autorizado puede registrar evoluciones.',
        });
      }

      const body = req.body || {};
      const branchId = String(body.branchId || '').trim();
      const patientId = String(body.patientId || '').trim();
      const odontologistId = String(body.odontologistId || auth.user.id).trim();
      const diagnosis = String(body.diagnosis || '').trim();
      const treatmentPerformed = String(body.treatmentPerformed || '').trim();

      if (!branchId || !patientId || !odontologistId || !diagnosis || !treatmentPerformed) {
        return res.status(400).json({
          error: 'Sucursal, paciente, odontólogo, diagnóstico y procedimiento realizado son obligatorios.',
        });
      }

      const preBranch = (initialData.branches || []).find((b: any) => b.id === branchId);
      if (!preBranch) {
        return res.status(404).json({ error: 'Sucursal no encontrada.' });
      }

      const orgId =
        auth.actor.role === 'SUPER_ADMIN'
          ? String(preBranch.organizationId || auth.actor.organizationId)
          : auth.actor.organizationId;

      if (auth.actor.role !== 'SUPER_ADMIN' && preBranch.organizationId !== orgId) {
        return res.status(404).json({ error: 'Sucursal no encontrada.' });
      }
      if (!canActorAccessBranch(auth.actor, branchId, ['clinical.manage'], roles)) {
        return res.status(403).json({
          error: '403 Prohibido: No posee autorización para registrar evoluciones clínicas en esta sucursal.',
        });
      }

      return await withOrgTransactionLock(orgId, async () => {
        const data = getServerDbState().data;
        if (!Array.isArray(data.clinicalRecords)) data.clinicalRecords = [];
        if (!Array.isArray(data.patientBranches)) data.patientBranches = [];
        if (!Array.isArray(data.auditLogs)) data.auditLogs = [];

        const patient = (data.patients || []).find((p: any) => p.id === patientId && p.organizationId === orgId);
        if (!patient) return res.status(404).json({ error: 'Paciente no encontrado.' });

        const doctor = (data.users || []).find((u: any) => u.id === odontologistId && u.organizationId === orgId);
        if (!doctor) return res.status(404).json({ error: 'Odontólogo firmante no encontrado.' });

        const appointmentId = body.appointmentId ? String(body.appointmentId).trim() : null;
        if (appointmentId) {
          const linkedAppt = (data.appointments || []).find(
            (a: any) => a.id === appointmentId && a.organizationId === orgId
          );
          if (!linkedAppt) {
            return res.status(404).json({ error: 'Cita vinculada no encontrada.' });
          }
        }

        const rawRecordDate = body.recordDate ? String(body.recordDate).trim() : '';
        if (rawRecordDate && !/^\d{4}-\d{2}-\d{2}$/.test(rawRecordDate)) {
          return res.status(400).json({ error: 'La fecha de atención clínica debe tener formato válido (AAAA-MM-DD).' });
        }

        const rollbackSnap = captureCollectionsSnapshot(data, [
          'clinicalRecords',
          'appointments',
          'patientBranches',
          'auditLogs',
        ]);

        try {
          const nowIso = new Date().toISOString();
          const todayPy = getTodayAsuncionISO();
          const effectiveRecordDate = rawRecordDate || todayPy;
          const recordCreatedAtIso =
            rawRecordDate && rawRecordDate !== todayPy
              ? new Date(`${rawRecordDate}T16:00:00.000Z`).toISOString()
              : nowIso;
          const recordId = crypto.randomUUID();
          const recordCode = await allocateNextEntityCodeForOrg(data, orgId, 'CLINICAL_RECORD');
          const newRecord = {
            id: recordId,
            organizationId: orgId,
            branchId,
            recordCode,
            patientId,
            odontologistId,
            historicalDoctorName: getUserDisplayName(doctor),
            odontologistLicenseSnapshot: doctor.medicalLicenseNumber || doctor.professionalLicense || null,
            appointmentId,
            reasonForConsultation: String(body.reasonForConsultation || 'Consulta odontológica programada').trim(),
            diagnosis,
            treatmentPerformed,
            prescriptions: String(body.prescriptions || '').trim(),
            recommendations: String(body.recommendations || '').trim(),
            internalNotes: String(body.internalNotes || '').trim(),
            attachments: [],
            createdAt: recordCreatedAtIso,
            updatedAt: nowIso,
          };

          data.clinicalRecords.unshift(newRecord);

          let finalizedAppointment: any = null;
          if (appointmentId && Array.isArray(data.appointments)) {
            const linkedApp = data.appointments.find(
              (a: any) => a.id === appointmentId && a.organizationId === orgId && a.patientId === patientId
            );
            if (linkedApp && linkedApp.status !== 'FINALIZADA' && linkedApp.status !== 'CANCELADA') {
              linkedApp.status = 'FINALIZADA';
              linkedApp.updatedAt = nowIso;
              finalizedAppointment = linkedApp;
            }
          }

          const patientBranch = updatePatientBranchVisitDates(
            data.patientBranches,
            patientId,
            branchId,
            effectiveRecordDate
          );

          const auditLog = {
            id: crypto.randomUUID(),
            organizationId: orgId,
            branchId,
            userId: auth.user!.id,
            action: 'CREATE',
            entity: 'CLINICAL_RECORD',
            entityId: recordId,
            ipAddress: req.ip || '127.0.0.1',
            userAgent: req.headers['user-agent'] || 'Backend Clinical Engine',
            oldValues: null,
            newValues: { diagnosis, odontologistId, patientId, recordDate: effectiveRecordDate },
            description: `Evolución clínica (${effectiveRecordDate}) firmada por ${formatProfessionalName(doctor, { fallback: getUserDisplayName(doctor) })} para ${patient.firstName} ${patient.lastName}`,
            createdAt: nowIso,
          };
          data.auditLogs.unshift(auditLog);

          const stateVersion = await saveDatabaseStateStrict({
            upserts: {
              clinicalRecords: [newRecord],
              ...(finalizedAppointment ? { appointments: [finalizedAppointment] } : {}),
              patientBranches: [patientBranch],
              auditLogs: [auditLog],
            },
          });

          return res.status(201).json({
            clinicalRecord: newRecord,
            ...(finalizedAppointment ? { appointment: finalizedAppointment } : {}),
            patientBranch,
            auditLogs: [auditLog],
            stateVersion,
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
