import express from 'express';
import crypto from 'crypto';
import { generateInitialSeedData } from '../../src/db/seeds/initial-seed.ts';
import {
  canManageRole,
  isSuperAdminRole,
  validateBackendAuthorization,
} from '../../src/security/rbacHierarchy.ts';
import { normalizeModuleList } from '../../src/security/moduleCatalog.ts';
import { ensurePayrollIntegrity, UNKNOWN_CREATOR_LABEL } from '../../src/db/payrollEngine.ts';
import {
  COLLECTION_PARENT_TO_CHILD_ORDER,
  DbDeltaPayload,
  getRecordKey,
} from '../../src/db/pgRepository.ts';
import { createPbkdf2Hash, sanitizeUsersForClient } from '../crypto.ts';
import {
  actorHasDynamicPermission,
  allocateNextEntityCodeForOrg,
  CLINICAL_ACCESS_ROLES,
  filterStateForTenant,
  getRecordVersion,
  getServerDbState,
  getServerStateVersion,
  saveDatabaseState,
  saveDatabaseStateStrict,
  setServerDbState,
  TenantActorContext,
  withOrgTransactionLock,
} from '../stateStore.ts';
import { ENTITY_CODE_SPECS, OrgEntitySequenceType } from '../../src/utils/entityCodes.ts';
import {
  allowPublicDbHealthRequest,
  getDeployedVersion,
  getPublicDbHealthResponse,
  HealthModuleId,
  recordSystemError,
} from '../healthMonitor.ts';
import {
  activeServerSessions,
  authenticateServerRequest,
  deleteSessionFromDb,
  denyIfModuleNotAllowed,
  getRequiredModulesForDeltaCollection,
  saveServerSessions,
  updateUserSessionsPermissionsVersion,
} from '../security.ts';
import {
  buildCollectionKeyMap,
  buildMissingReferenceMessage,
  buildOrgScopedStatePayload,
  buildServerOwnershipIndex,
  CHILD_ORG_COLLECTIONS,
  DIRECT_ORG_COLLECTIONS,
  resolveRecordOwnerOrgId,
  validateCrossTenantReferences,
} from '../tenantIsolation.ts';
import {
  CASH_CLOSED_ERROR_CODE,
  CLOSED_SHIFT_IMMUTABLE_CODE,
  isCashRegisterClosed,
  isCashRequireOpenShiftEnabled,
  isHistoricalBackdatedDate,
  isPaymentInClosedShift,
  resolveOrRequireOpenCashShift,
} from '../cashShiftGuard.ts';

function collectionToHealthModule(col: string): HealthModuleId {
  switch (col) {
    case 'patients':
    case 'patientBranches':
      return 'patients';
    case 'appointments':
      return 'agenda';
    case 'clinicalRecords':
      return 'clinical';
    case 'odontograms':
    case 'odontogramItems':
      return 'odontogram';
    case 'treatments':
    case 'treatmentInstallments':
      return 'treatments';
    case 'quotes':
    case 'quoteItems':
      return 'quotes';
    case 'payments':
    case 'cashRegisters':
    case 'cashMovements':
      return 'cash';
    case 'employees':
    case 'employeeSalaries':
    case 'commissionRules':
    case 'generatedCommissions':
    case 'payrollSettlements':
    case 'payrollSettlementItems':
    case 'staffPayments':
      return 'staff-payroll';
    case 'users':
    case 'userBranches':
    case 'roles':
      return 'users';
    case 'branches':
    case 'branchSettings':
    case 'dentalChairs':
      return 'branches';
    case 'organizationsList':
      return 'organization';
    case 'auditLogs':
      return 'audit';
    default:
      return 'other';
  }
}

function mapPgReferenceError(err: any): {
  collection: string;
  field: string;
  module: HealthModuleId;
  message: string;
} {
  const constraint = String(err?.constraint || '').toLowerCase();
  const table = String(err?.table || '').toLowerCase();
  const rawMsg = String(err?.message || '').toLowerCase();

  let collection = 'other';
  if (table === 'treatment_installments' || constraint.startsWith('treatment_installments_') || rawMsg.includes('table "treatment_installments"')) {
    collection = 'treatmentInstallments';
  } else if (table === 'treatments' || constraint.startsWith('treatments_') || rawMsg.includes('table "treatments"')) {
    collection = 'treatments';
  } else if (table === 'appointments' || constraint.startsWith('appointments_')) {
    collection = 'appointments';
  } else if (table === 'quotes' || constraint.startsWith('quotes_')) {
    collection = 'quotes';
  } else if (table === 'quote_items' || constraint.startsWith('quote_items_')) {
    collection = 'quoteItems';
  } else if (table === 'payments' || constraint.startsWith('payments_')) {
    collection = 'payments';
  } else if (table === 'clinical_records' || constraint.startsWith('clinical_records_')) {
    collection = 'clinicalRecords';
  } else if (table === 'odontograms' || constraint.startsWith('odontograms_')) {
    collection = 'odontograms';
  } else if (table === 'odontogram_items' || constraint.startsWith('odontogram_items_')) {
    collection = 'odontogramItems';
  } else if (table === 'insurance_claims' || constraint.startsWith('insurance_claims_')) {
    collection = 'insuranceClaims';
  } else if (table === 'cash_movements' || constraint.startsWith('cash_movements_')) {
    collection = 'cashMovements';
  } else if (table === 'cash_registers' || constraint.startsWith('cash_registers_')) {
    collection = 'cashRegisters';
  } else if (table === 'patient_branches' || constraint.startsWith('patient_branches_')) {
    collection = 'patientBranches';
  }

  let field = 'referenceId';
  if (constraint.includes('patient_id') || rawMsg.includes('patient_id')) {
    field = 'patientId';
  } else if (constraint.includes('branch_id') || rawMsg.includes('branch_id')) {
    field = 'branchId';
  } else if (constraint.includes('service_id') || rawMsg.includes('service_id')) {
    field = 'serviceId';
  } else if (constraint.includes('quote_id') || rawMsg.includes('quote_id')) {
    field = 'quoteId';
  } else if (constraint.includes('treatment_id') || rawMsg.includes('treatment_id')) {
    field = 'treatmentId';
  } else if (constraint.includes('odontologist_id') || rawMsg.includes('odontologist_id')) {
    field = 'odontologistId';
  } else if (constraint.includes('cash_register_id') || rawMsg.includes('cash_register_id')) {
    field = 'cashRegisterId';
  } else if (constraint.includes('employee_id') || rawMsg.includes('employee_id')) {
    field = 'employeeId';
  }

  return {
    collection,
    field,
    module: collectionToHealthModule(collection),
    message: buildMissingReferenceMessage(collection, field),
  };
}

function validateCollectionPermissionForActor(
  col: string,
  operation: 'upsert' | 'delete',
  actor: TenantActorContext,
  roles: any[],
  canWriteClinical: boolean
): string | null {
  const can = (perm: string) => actorHasDynamicPermission(actor, perm, roles);

  switch (col) {
    case 'organizationsList':
      return '403 Prohibido: Solo el Super Administrador puede modificar organizaciones.';
    case 'roles':
      return '403 Prohibido: Solo el Super Administrador puede modificar roles del sistema.';
    case 'auditLogs':
      if (operation === 'delete') {
        return '403 Prohibido: Los registros de auditoría son inmutables y no pueden eliminarse.';
      }
      return null;
    case 'branches':
    case 'dentalChairs':
      if (col === 'branches' && operation === 'delete' && !can('branches.delete')) {
        return '403 Prohibido: No posee permiso branches.delete para eliminar sucursales.';
      }
      if (
        !can('branches.create') &&
        !can('branches.update') &&
        !can('branches.update_own') &&
        !can('branches.delete')
      ) {
        return `403 Prohibido: Permiso insuficiente para modificar ${col}.`;
      }
      return null;
    case 'branchSettings':
      if (
        !can('settings.update') &&
        !can('settings.update_own_branch') &&
        !can('branches.update') &&
        !can('branches.update_own')
      ) {
        return '403 Prohibido: Permiso insuficiente para modificar configuración de sucursal.';
      }
      return null;
    case 'users':
    case 'userBranches':
      if (
        col === 'users' &&
        operation === 'delete' &&
        !can('users.deactivate') &&
        !can('users.deactivate_operational') &&
        !can('users.update')
      ) {
        return '403 Prohibido: Permiso insuficiente para eliminar usuarios.';
      }
      if (
        !can('users.create') &&
        !can('users.create_operational') &&
        !can('users.update') &&
        !can('users.update_operational') &&
        !can('users.deactivate') &&
        !can('users.deactivate_operational') &&
        !can('roles.manage')
      ) {
        return `403 Prohibido: Permiso insuficiente para modificar ${col}.`;
      }
      return null;
    case 'services':
    case 'branchServices':
      if (!can('treatments.manage') && !can('settings.update') && !can('branches.update')) {
        return `403 Prohibido: Permiso insuficiente para modificar ${col}.`;
      }
      return null;
    case 'insurancePlans':
    case 'planServicePrices':
      if (!can('plans.manage')) {
        return `403 Prohibido: No posee permiso plans.manage para modificar ${col}.`;
      }
      return null;
    case 'patients':
    case 'patientBranches':
      if (col === 'patients' && operation === 'delete') {
        return '403 Prohibido: Prohibido eliminar físicamente fichas de pacientes; use baja lógica.';
      }
      if (
        !can('patients.manage') &&
        !can('patients.assign_advisor') &&
        !can('appointments.manage') &&
        !can('appointments.manage_own_branch') &&
        !can('clinical.manage') &&
        !can('odontogram.manage')
      ) {
        return `403 Prohibido: Permiso insuficiente para modificar ${col}.`;
      }
      return null;
    case 'appointments':
      if (
        !can('appointments.manage') &&
        !can('appointments.manage_own_branch') &&
        !can('appointments.checkin') &&
        !can('appointments.block') &&
        !can('clinical.manage')
      ) {
        return '403 Prohibido: Permiso insuficiente para modificar turnos y agenda.';
      }
      return null;
    case 'clinicalRecords':
    case 'odontograms':
    case 'odontogramItems':
      if (
        !canWriteClinical ||
        (!can('clinical.manage') && !can('odontogram.manage') && !can('anamnesis.manage'))
      ) {
        return '403 Prohibido: Su rol no tiene permisos para modificar registros clínicos u odontogramas.';
      }
      return null;
    case 'quotes':
    case 'quoteItems':
      if (!can('quotes.create') && !can('quotes.manage') && !can('quotes.approve')) {
        return `403 Prohibido: Permiso insuficiente para modificar ${col}.`;
      }
      return null;
    case 'treatments':
    case 'treatmentInstallments':
      if (
        !can('treatments.manage') &&
        !can('clinical.manage') &&
        !can('odontogram.manage') &&
        !can('quotes.manage') &&
        !can('quotes.approve') &&
        !can('payments.create') &&
        !can('payments.annul')
      ) {
        return '403 Prohibido: Permiso insuficiente para modificar tratamientos.';
      }
      return null;
    case 'insuranceClaims':
      if (
        !can('plans.manage') &&
        !can('treatments.manage') &&
        !can('clinical.manage') &&
        !can('payments.create')
      ) {
        return '403 Prohibido: Permiso insuficiente para modificar reclamos de seguro.';
      }
      return null;
    case 'cashRegisters':
    case 'cashMovements':
    case 'payments':
      if (
        !can('cash.open_close') &&
        !can('cash.movement') &&
        !can('cash.manage_own_branch') &&
        !can('payments.create') &&
        !can('payments.annul') &&
        !can('invoices.issue')
      ) {
        return `403 Prohibido: Permiso insuficiente para modificar ${col}.`;
      }
      return null;
    case 'employees':
      if (!can('staff.manage')) {
        return '403 Prohibido: No posee permiso staff.manage para modificar personal.';
      }
      return null;
    case 'employeeSalaries':
      if (!can('salaries.manage')) {
        return '403 Prohibido: No posee permiso salaries.manage para modificar salarios.';
      }
      return null;
    case 'commissionRules':
      if (!can('commissions.rules_manage')) {
        return '403 Prohibido: No posee permiso commissions.rules_manage.';
      }
      return null;
    case 'generatedCommissions':
      if (operation === 'delete' && !can('payroll.approve') && !can('commissions.rules_manage')) {
        return '403 Prohibido: Permiso insuficiente para eliminar comisiones.';
      }
      if (
        !can('payroll.create') &&
        !can('payroll.approve') &&
        !can('payroll.pay') &&
        !can('commissions.rules_manage') &&
        !can('payments.create') &&
        !can('payments.annul') &&
        !can('treatments.manage') &&
        !can('patients.manage')
      ) {
        return '403 Prohibido: Permiso insuficiente para modificar comisiones generadas.';
      }
      return null;
    case 'payrollSettlements':
    case 'payrollSettlementItems':
      if (!can('payroll.create') && !can('payroll.approve') && !can('payroll.pay')) {
        return `403 Prohibido: Permiso insuficiente para modificar ${col}.`;
      }
      return null;
    case 'staffPayments':
      if (!can('payroll.pay') && !can('payroll.approve')) {
        return '403 Prohibido: No posee permiso payroll.pay para modificar pagos al personal.';
      }
      return null;
    default:
      return `403 Prohibido: Colección no autorizada (${col}).`;
  }
}

export function createDbSyncRouter(): express.Router {
  const router = express.Router();

  // GET /api/health — Liviano para Render Health Check (sin consultar la base de datos)
  router.get('/health', (_req, res) => {
    const version = getDeployedVersion();
    return res.json({
      status: 'ok',
      time: new Date().toISOString(),
      ...(version ? { version } : {}),
    });
  });

  // GET /api/health/db — Chequeo público mínimo para UptimeRobot (caché 30 s, sin detalles técnicos)
  router.get('/health/db', async (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    if (!allowPublicDbHealthRequest(clientIp)) {
      return res.status(429).json({ status: 'degraded' });
    }
    try {
      const result = await getPublicDbHealthResponse();
      return res.status(result.httpStatus).json(result.body);
    } catch {
      return res.status(503).json({ status: 'down' });
    }
  });

  // GET /api/db/state (soporta sinceVersion para polling liviano y auditLimit para clínicas con +1 año de datos)
  router.get('/db/state', (req, res) => {
    const auth = authenticateServerRequest(req);
    if (!auth.authenticated || !auth.actor || !auth.user) {
      return res.status(auth.statusCode || 401).json({
        error: auth.error || '401 No autorizado: Se requiere sesión autenticada.',
      });
    }
    const serverDbState = getServerDbState();
    const stateVersion = getServerStateVersion();
    const userPermissionsVersion = Number(auth.user.permissionsVersion || 1);

    const rawSinceVersion = req.query.sinceVersion !== undefined ? Number(req.query.sinceVersion) : NaN;
    const rawSincePerm = req.query.sincePermVersion !== undefined ? Number(req.query.sincePermVersion) : NaN;
    const permUnchanged = !Number.isFinite(rawSincePerm) || rawSincePerm === userPermissionsVersion;
    const requestedOrgId =
      typeof req.query.organizationId === 'string' ? req.query.organizationId.trim() : '';
    const sinceOrgId =
      typeof req.query.sinceOrgId === 'string' ? req.query.sinceOrgId.trim() : '';
    const orgUnchanged = !requestedOrgId || !sinceOrgId || requestedOrgId === sinceOrgId;

    const cashRequireOpenShift = isCashRequireOpenShiftEnabled();

    if (
      Number.isFinite(rawSinceVersion) &&
      rawSinceVersion === stateVersion &&
      permUnchanged &&
      orgUnchanged
    ) {
      return res.json({
        unchanged: true,
        stateVersion,
        permissionsVersion: userPermissionsVersion,
        cashRequireOpenShift,
      });
    }

    const rawAuditLimit = req.query.auditLimit !== undefined ? Number.parseInt(String(req.query.auditLimit), 10) : NaN;
    const auditLimit =
      Number.isFinite(rawAuditLimit) && rawAuditLimit > 0 ? Math.min(rawAuditLimit, 1000) : null;

    if (isSuperAdminRole(auth.user.roleId)) {
      const effectiveOrgId =
        requestedOrgId ||
        String(serverDbState.data.organization?.id || serverDbState.organizationsList?.[0]?.id || '');

      if (requestedOrgId) {
        const existsOrg = (serverDbState.organizationsList || []).some(
          (o: any) => o.id === requestedOrgId
        );
        if (!existsOrg) {
          return res.status(404).json({ error: 'Organización solicitada no encontrada.' });
        }
      }

      const scoped = buildOrgScopedStatePayload(serverDbState, effectiveOrgId, {
        includeSuperAdminUsers: true,
        auditLimit,
      });

      return res.json({
        stateVersion,
        permissionsVersion: userPermissionsVersion,
        activeOrganizationId: effectiveOrgId,
        cashRequireOpenShift,
        auditLogsTotal: scoped.auditLogsTotal,
        organizationsList: serverDbState.organizationsList,
        data: scoped.data,
      });
    }

    const isolatedState = filterStateForTenant(serverDbState, auth.actor);
    const tenantAuditLogs = isolatedState.data.auditLogs || [];
    return res.json({
      stateVersion,
      permissionsVersion: userPermissionsVersion,
      activeOrganizationId: auth.actor.organizationId,
      cashRequireOpenShift,
      auditLogsTotal: tenantAuditLogs.length,
      ...isolatedState,
      data: {
        ...isolatedState.data,
        auditLogs: auditLimit !== null ? tenantAuditLogs.slice(0, auditLimit) : tenantAuditLogs,
      },
    });
  });

  // POST /api/db/reset-seed - Exclusivo SUPER_ADMIN
  router.post('/db/reset-seed', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.user || !auth.actor) {
        return res.status(auth.statusCode || 401).json({
          error: auth.error || '401 No autorizado: Se requiere autenticación válida.',
        });
      }

      const authz = validateBackendAuthorization({
        actor: auth.actor,
        resource: 'DATABASE',
        action: 'SEED',
        permission: 'database.seed',
      });

      const serverDbState = getServerDbState();
      if (!authz.authorized || !isSuperAdminRole(auth.user.roleId)) {
        const deniedLog = {
          id: crypto.randomUUID(),
          organizationId: auth.user.organizationId || serverDbState.data.organization?.id,
          branchId: null,
          userId: auth.user.id,
          action: 'ACCESS_DENIED_SECURITY',
          entity: 'DATABASE',
          entityId: 'RESET_SEED',
          ipAddress: req.ip || '127.0.0.1',
          userAgent: req.headers['user-agent'] || 'Backend API',
          oldValues: null,
          newValues: { attemptedRole: auth.user.roleId },
          description: `Intento bloqueado de restaurar datos de prueba por rol no autorizado (${auth.user.roleId} - ${auth.user.email})`,
          createdAt: new Date().toISOString(),
        };
        serverDbState.data.auditLogs?.unshift(deniedLog);
        await saveDatabaseState({ upserts: { auditLogs: [deniedLog] } });

        return res.status(403).json({
          error:
            '403 Prohibido: Solo el Super Administrador tiene autorización para restaurar los datos iniciales de prueba de Paraguay.',
        });
      }

      const initial = generateInitialSeedData();
      initial.auditLogs.unshift({
        id: crypto.randomUUID(),
        organizationId: initial.organization.id,
        branchId: null,
        userId: auth.user.id,
        action: 'SYSTEM_RESET_SEED',
        entity: 'DATABASE',
        entityId: 'ALL',
        ipAddress: req.ip || '127.0.0.1',
        userAgent: req.headers['user-agent'] || 'OdontoPro Security Engine',
        oldValues: null,
        newValues: { resetAt: new Date().toISOString(), executedBy: auth.user.email },
        description: 'Restablecimiento de fábrica a catálogo inicial autorizado por Super Administrador',
        createdAt: new Date().toISOString(),
      });

      const nextState = {
        data: initial,
        organizationsList: [initial.organization],
      };
      setServerDbState(nextState);

      const survivingUserIds = new Set((nextState.data.users || []).map((u: any) => u.id));
      for (const [sessToken, sess] of activeServerSessions.entries()) {
        if (!survivingUserIds.has(sess.userId)) {
          activeServerSessions.delete(sessToken);
          deleteSessionFromDb(sessToken);
        }
      }

      await saveDatabaseState();
      saveServerSessions();

      return res.json({
        success: true,
        stateVersion: getServerStateVersion(),
        timestamp: new Date().toISOString(),
        data: {
          ...nextState.data,
          users: sanitizeUsersForClient(nextState.data.users || []),
        },
        organizationsList: nextState.organizationsList,
      });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/db/delta - Sincronización granular transaccional con RBAC y bloqueo optimista por clave
  router.post('/db/delta', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.user || !auth.actor) {
        return res.status(auth.statusCode || 401).json({
          error: auth.error || '401 No autorizado: Se requiere sesión autenticada para sincronizar cambios.',
        });
      }

      const actor = auth.actor;
      const authUser = auth.user;
      const body = (req.body || {}) as DbDeltaPayload;
      const upserts = body.upserts && typeof body.upserts === 'object' ? body.upserts : {};
      const deletes = body.deletes && typeof body.deletes === 'object' ? body.deletes : {};

      const isSuperAdmin = isSuperAdminRole(authUser.roleId);
      const actorOrgId = actor.organizationId;
      const lockOrgId = isSuperAdmin
        ? String(body.activeOrganizationId || getServerDbState().data?.organization?.id || '__global__')
        : String(actorOrgId || '__global__');

      return await withOrgTransactionLock(lockOrgId, async () => {
        const serverDbState = getServerDbState();
        const cur = serverDbState.data || {};
        const curOrgs = serverDbState.organizationsList || [];
        const roles = cur.roles || [];

        const canWriteClinical =
          CLINICAL_ACCESS_ROLES.has(auth.actor!.role) ||
          actorHasDynamicPermission(auth.actor!, 'clinical.manage', roles) ||
          actorHasDynamicPermission(auth.actor!, 'odontogram.manage', roles);

        const allowedCollections = new Set<string>(COLLECTION_PARENT_TO_CHILD_ORDER);

        // Detección de conflicto optimista a nivel de registro (si el cliente envía baseVersion atrasada)
        const currentVersion = getServerStateVersion();
        if (
          typeof body.baseVersion === 'number' &&
          Number.isFinite(body.baseVersion) &&
          body.baseVersion < currentVersion
        ) {
          const conflicts: Array<{ collection: string; key: string; recordVersion: number }> = [];
          for (const [col, items] of Object.entries(upserts)) {
            if (col === 'auditLogs' || !allowedCollections.has(col) || !Array.isArray(items)) continue;
            for (const item of items) {
              const key = getRecordKey(col, item);
              if (!key) continue;
              const recVer = getRecordVersion(col, key);
              if (recVer > body.baseVersion) {
                conflicts.push({ collection: col, key, recordVersion: recVer });
              }
            }
          }
          for (const [col, keys] of Object.entries(deletes)) {
            if (col === 'auditLogs' || !allowedCollections.has(col) || !Array.isArray(keys)) continue;
            for (const key of keys) {
              const strKey = String(key || '');
              if (!strKey) continue;
              const recVer = getRecordVersion(col, strKey);
              if (recVer > body.baseVersion) {
                conflicts.push({ collection: col, key: strKey, recordVersion: recVer });
              }
            }
          }
          if (conflicts.length > 0) {
            return res.status(409).json({
              error:
                'Conflicto de concurrencia optimista: otro usuario modificó este registro recientemente. Sincronice los datos antes de reintentar.',
              code: 'CONFLICT_OPTIMISTIC_LOCK',
              serverStateVersion: currentVersion,
              conflicts,
            });
          }
        }

      // Índices de propiedad construidos SOLO con datos autoritativos existentes en el servidor
      const baseOwnerIndex = buildServerOwnershipIndex(cur);

      const existingUserMap = new Map<string, any>((cur.users || []).map((u: any) => [u.id, u]));
      const existingPatientsMap = new Map<string, any>((cur.patients || []).map((p: any) => [p.id, p]));
      const existingTreatmentsMap = new Map<string, any>((cur.treatments || []).map((t: any) => [t.id, t]));
      const existingAppointmentsMap = new Map<string, any>((cur.appointments || []).map((a: any) => [a.id, a]));
      const existingClinicalRecordsMap = new Map<string, any>((cur.clinicalRecords || []).map((c: any) => [c.id, c]));
      const existingQuotesMap = new Map<string, any>((cur.quotes || []).map((q: any) => [q.id, q]));
      const existingBranchesMap = new Map<string, any>((cur.branches || []).map((b: any) => [b.id, b]));
      const existingServicesMap = new Map<string, any>((cur.services || []).map((s: any) => [s.id, s]));
      const validOrgIdsForBatch = new Set<string>([
        ...curOrgs.map((o: any) => String(o.id)),
        ...(Array.isArray(upserts.organizationsList)
          ? upserts.organizationsList.map((o: any) => String(o?.id || '')).filter(Boolean)
          : []),
      ]);

      const ensureShortEntityCode = async (
        targetItem: any,
        existingItem: any,
        entityType: OrgEntitySequenceType,
        batchAccepted: any[]
      ) => {
        const spec = ENTITY_CODE_SPECS[entityType];
        const field = spec.fieldName;
        if (existingItem && existingItem[field]) {
          targetItem[field] = existingItem[field];
          return;
        }
        const orgId = String(targetItem.organizationId || actorOrgId || cur.organization?.id || '');
        if (!orgId) return;
        const proposed = String(targetItem[field] || '').trim();
        const existingList: any[] = Array.isArray(cur[spec.collectionKey]) ? cur[spec.collectionKey] : [];
        const hasCollision =
          proposed.length > 0 &&
          [...existingList, ...batchAccepted].some(
            (r: any) =>
              r &&
              r.id !== targetItem.id &&
              r.organizationId === orgId &&
              String(r[field] || '').trim().toUpperCase() === proposed.toUpperCase()
          );
        if (!proposed || hasCollision) {
          targetItem[field] = await allocateNextEntityCodeForOrg(cur, orgId, entityType);
        }
      };

      const normalizeUserRecord = (incomingUser: any) => {
        const existing = existingUserMap.get(incomingUser.id);
        if (existing) {
          return {
            ...existing,
            ...incomingUser,
            passwordHash: existing.passwordHash,
            passwordSalt: existing.passwordSalt,
            passwordIterations: existing.passwordIterations || 100000,
          };
        }
        if (
          !incomingUser.passwordHash ||
          !incomingUser.passwordSalt ||
          String(incomingUser.passwordHash).startsWith('$2b$10$e8wDbg')
        ) {
          const defaultRecord = createPbkdf2Hash(crypto.randomBytes(16).toString('hex'));
          return {
            ...incomingUser,
            passwordHash: defaultRecord.hash,
            passwordSalt: defaultRecord.salt,
            passwordIterations: defaultRecord.iterations,
          };
        }
        return incomingUser;
      };

      if (!isSuperAdmin) {
        if (body.regulatoryRestrictions !== undefined || (body.activeOrganizationId && body.activeOrganizationId !== actorOrgId)) {
          return res.status(403).json({
            error: '403 Prohibido: Solo el Super Administrador puede modificar directivas globales o cambiar de organización.',
          });
        }
        if ((upserts.auditLogs || []).some((log: any) => log?.action === 'SYSTEM_RESET_SEED')) {
          return res.status(403).json({ error: '403 Prohibido: Acción reservada para el Super Administrador.' });
        }

        // Validación RBAC estricta y control de módulos por colección en upserts y deletes
        for (const [col, items] of Object.entries(upserts)) {
          if (!allowedCollections.has(col) || !Array.isArray(items) || items.length === 0) continue;
          const requiredMods = getRequiredModulesForDeltaCollection(col);
          if (requiredMods && denyIfModuleNotAllowed(auth, res, requiredMods, `POST /api/db/delta upsert:${col}`)) {
            return;
          }
          const errMsg = validateCollectionPermissionForActor(col, 'upsert', actor, roles, canWriteClinical);
          if (errMsg) {
            return res.status(403).json({ error: errMsg });
          }
        }
        for (const [col, keys] of Object.entries(deletes)) {
          if (!allowedCollections.has(col) || !Array.isArray(keys) || keys.length === 0) continue;
          const requiredMods = getRequiredModulesForDeltaCollection(col);
          if (requiredMods && denyIfModuleNotAllowed(auth, res, requiredMods, `POST /api/db/delta delete:${col}`)) {
            return;
          }
          const errMsg = validateCollectionPermissionForActor(col, 'delete', actor, roles, canWriteClinical);
          if (errMsg) {
            return res.status(403).json({ error: errMsg });
          }
        }
      }

      if ((deletes.payrollSettlements?.length || 0) > 0) {
        const delSettleIds = new Set(deletes.payrollSettlements);
        const blocked = (cur.payrollSettlements || []).some(
          (s: any) => delSettleIds.has(s.id) && s.status !== 'BORRADOR'
        );
        if (blocked) {
          return res.status(403).json({
            error: '403 Prohibido: No se permite eliminar físicamente liquidaciones confirmadas; use anulación lógica.',
          });
        }
      }
      if ((deletes.staffPayments?.length || 0) > 0) {
        return res.status(403).json({
          error: '403 Prohibido: No se permite eliminar físicamente pagos al personal; use anulación lógica.',
        });
      }

      const sanitizedUpserts: Record<string, any[]> = {};
      const sanitizedDeletes: Record<string, string[]> = {};
      const rejectedRecords: Array<{
        collection: string;
        module: HealthModuleId;
        recordId: string;
        field?: string;
        code: 'REFERENCIA_INEXISTENTE';
        message: string;
      }> = [];
      const rejectedRecordIds = new Set<string>();
      const skippedCompanionAuditIds: string[] = [];

      // Procesar estrictamente en orden padre -> hijo para validar pertenencia de padres antes que hijos
      for (const col of COLLECTION_PARENT_TO_CHILD_ORDER) {
        const items = upserts[col];
        if (!allowedCollections.has(col) || !Array.isArray(items) || items.length === 0) continue;
        const accepted: any[] = [];
        const existingKeyMap = buildCollectionKeyMap(cur, curOrgs, col);
        const batchOwnerIndex = buildServerOwnershipIndex(cur, sanitizedUpserts);

        for (const rawItem of items) {
          if (!rawItem || typeof rawItem !== 'object') continue;

          const recordKey = getRecordKey(col, rawItem);
          const existingRecord = recordKey ? existingKeyMap.get(recordKey) : undefined;

          // Omitir auditLogs acompañantes de registros que ya fueron rechazados en este mismo lote
          if (col === 'auditLogs' && rawItem.entityId && rejectedRecordIds.has(String(rawItem.entityId))) {
            if (recordKey) skippedCompanionAuditIds.push(recordKey);
            continue;
          }

          let item = { ...rawItem };

          // 1) Aislamiento estricto por empresa y protección anti-IDOR (404 sin revelar existencia)
          if (!isSuperAdmin && col !== 'organizationsList' && col !== 'roles') {
            if (existingRecord) {
              const existingOwner = resolveRecordOwnerOrgId(col, existingRecord, baseOwnerIndex);
              if (existingOwner !== actorOrgId) {
                return res.status(404).json({ error: 'Registro no encontrado.' });
              }
            }

            if (DIRECT_ORG_COLLECTIONS.has(col)) {
              const incomingOrg =
                item.organizationId !== undefined && item.organizationId !== null
                  ? String(item.organizationId).trim()
                  : '';
              if (incomingOrg && incomingOrg !== actorOrgId) {
                return res.status(404).json({ error: 'Registro no encontrado.' });
              }
              // El servidor SIEMPRE fuerza organizationId con el de la sesión
              item.organizationId = actorOrgId;
            } else if (CHILD_ORG_COLLECTIONS.has(col)) {
              const parentOwner = resolveRecordOwnerOrgId(col, item, batchOwnerIndex);
              if (parentOwner === '__CROSS_TENANT_CONFLICT__' || (parentOwner !== null && parentOwner !== actorOrgId)) {
                return res.status(404).json({ error: 'Recurso referenciado no encontrado.' });
              }
              // Si parentOwner === null, la referencia padre no existe: se manejará abajo como REFERENCIA_INEXISTENTE (422)
            } else {
              return res.status(404).json({ error: 'Registro no encontrado.' });
            }
          }

          // 2) Validación de referencias (existencia + misma empresa) incluso para SUPER_ADMIN
          if (col !== 'organizationsList' && col !== 'roles') {
            const resolvedOwner = isSuperAdmin
              ? resolveRecordOwnerOrgId(col, item, batchOwnerIndex) ||
                String(item.organizationId || '').trim()
              : actorOrgId;

            if (resolvedOwner === '__CROSS_TENANT_CONFLICT__') {
              return res.status(404).json({ error: 'Recurso referenciado no encontrado.' });
            }
            if (DIRECT_ORG_COLLECTIONS.has(col) && resolvedOwner && !validOrgIdsForBatch.has(resolvedOwner)) {
              return res.status(400).json({ error: 'La organización indicada no es válida.' });
            }
            const targetOrgId = resolvedOwner || actorOrgId;
            if (targetOrgId) {
              // Para cobros nuevos vía delta, el turno lo determina autoritativamente el servidor (nunca el navegador).
              // Conservamos el chequeo anti-IDOR si el cliente intenta referenciar una caja de otra empresa.
              if (col === 'payments' && item.cashRegisterId) {
                const isNewPayment = !(cur.payments || []).some((p: any) => p.id === item.id);
                const regOwner = batchOwnerIndex.cashRegisterOrg.get(String(item.cashRegisterId));
                if (isNewPayment && (!regOwner || regOwner === targetOrgId)) {
                  item.cashRegisterId = null;
                }
              }
              const fkCheck = validateCrossTenantReferences(col, item, targetOrgId, batchOwnerIndex);
              if (!fkCheck.valid) {
                if (fkCheck.code === 'REFERENCIA_OTRA_EMPRESA') {
                  // Fail-closed anti-IDOR: no revelar existencia ni datos de otra empresa
                  return res.status(404).json({
                    error: fkCheck.error,
                    code: 'REFERENCIA_OTRA_EMPRESA',
                  });
                }

                // REFERENCIA_INEXISTENTE: rechazar solo este registro (422) sin bloquear otros cambios válidos del lote
                const modId = collectionToHealthModule(col);
                rejectedRecords.push({
                  collection: col,
                  module: modId,
                  recordId: recordKey || String(item.id || ''),
                  field: fkCheck.field,
                  code: 'REFERENCIA_INEXISTENTE',
                  message: fkCheck.error,
                });
                if (recordKey) rejectedRecordIds.add(recordKey);
                recordSystemError({
                  module: modId,
                  route: '/api/db/delta',
                  method: 'POST',
                  statusCode: 422,
                  source: 'conflict',
                  errorCode: 'REFERENCIA_INEXISTENTE',
                  message: `${col}.${fkCheck.field}: ${fkCheck.error}`,
                  organizationId: targetOrgId || actorOrgId,
                  userId: authUser.id,
                });
                continue;
              }
            }
          }

          if (col === 'services') {
            const svcOrgId = String(item.organizationId || '').trim();
            if (!svcOrgId || !validOrgIdsForBatch.has(svcOrgId)) {
              return res.status(400).json({
                error: 'Todo servicio debe pertenecer a una organización válida.',
              });
            }
            const existingSvc = existingServicesMap.get(item.id);
            if (!isSuperAdmin && existingSvc && existingSvc.organizationId !== actorOrgId) {
              return res.status(404).json({ error: 'Servicio no encontrado.' });
            }
          }
          if (col === 'roles' && isSuperAdmin) {
            if (Array.isArray(item.allowedNavTabs) && item.allowedNavTabs.length > 0) {
              const canonicalRoleTabs = normalizeModuleList(item.allowedNavTabs);
              if (canonicalRoleTabs.length > 0) {
                item.allowedNavTabs = canonicalRoleTabs;
              }
            }
          } else if (col === 'users') {
            const existingTarget = existingUserMap.get(item.id);
            if (!isSuperAdmin && (isSuperAdminRole(item.roleId) || (existingTarget && isSuperAdminRole(existingTarget.roleId)))) {
              return res.status(403).json({ error: '403 Prohibido: No puede crear o modificar cuentas de Super Administrador.' });
            }
            if (!isSuperAdmin && item.id !== authUser.id) {
              if (!canManageRole(actor.role, item.roleId)) {
                return res.status(403).json({
                  error: `403 Prohibido: Jerarquía insuficiente para crear o editar un usuario con rol ${item.roleId}.`,
                });
              }
              if (existingTarget && !canManageRole(actor.role, existingTarget.roleId)) {
                return res.status(403).json({
                  error: `403 Prohibido: Jerarquía insuficiente para modificar al usuario actual con rol ${existingTarget.roleId}.`,
                });
              }
              if (actor.role === 'ADMIN_SUCURSAL' && existingTarget && (actor.allowedBranchIds || []).length > 0) {
                const targetBranchIds = (cur.userBranches || [])
                  .filter((ub: any) => ub.userId === existingTarget.id)
                  .map((ub: any) => ub.branchId);
                const sharesBranch =
                  targetBranchIds.length === 0 ||
                  targetBranchIds.some((bid: string) => actor.allowedBranchIds.includes(bid));
                if (!sharesBranch) {
                  return res.status(403).json({
                    error: '403 Prohibido: Como Administrador de Sucursal solo puede modificar usuarios de sus sucursales asignadas.',
                  });
                }
              }
            }
            const sameList = (a: unknown, b: unknown): boolean => {
              const arrA = Array.isArray(a) ? Array.from(new Set(a.map((v) => String(v)))).sort() : [];
              const arrB = Array.isArray(b) ? Array.from(new Set(b.map((v) => String(v)))).sort() : [];
              if (arrA.length !== arrB.length) return false;
              return arrA.every((val, idx) => val === arrB[idx]);
            };

            if (existingTarget) {
              const triesToChangeOverrides =
                (rawItem.customPermissions !== undefined &&
                  !sameList(rawItem.customPermissions, existingTarget.customPermissions)) ||
                (rawItem.revokedPermissions !== undefined &&
                  !sameList(rawItem.revokedPermissions, existingTarget.revokedPermissions)) ||
                (rawItem.assignedRestrictions !== undefined &&
                  !sameList(rawItem.assignedRestrictions, existingTarget.assignedRestrictions)) ||
                (rawItem.allowedNavTabs !== undefined &&
                  !sameList(rawItem.allowedNavTabs, existingTarget.allowedNavTabs));

              if (item.id === authUser.id) {
                // Prevenir auto-escalamiento incluso en allowedNavTabs
                item.roleId = existingTarget.roleId;
                item.customPermissions = Array.isArray(existingTarget.customPermissions)
                  ? [...existingTarget.customPermissions]
                  : [];
                item.revokedPermissions = Array.isArray(existingTarget.revokedPermissions)
                  ? [...existingTarget.revokedPermissions]
                  : [];
                item.assignedRestrictions = Array.isArray(existingTarget.assignedRestrictions)
                  ? [...existingTarget.assignedRestrictions]
                  : [];
                item.allowedNavTabs = Array.isArray(existingTarget.allowedNavTabs)
                  ? [...existingTarget.allowedNavTabs]
                  : [];
                item.permissionsVersion = Number(existingTarget.permissionsVersion) || 1;
              } else if (triesToChangeOverrides) {
                return res.status(403).json({
                  error:
                    '403 Prohibido: Los permisos individuales de usuarios solo pueden modificarse mediante PUT /api/users/:id/permissions.',
                });
              }
            } else {
              // Alta nueva por delta: sin inyección directa de overrides de permisos
              item.customPermissions = [];
              item.revokedPermissions = [];
              item.assignedRestrictions = [];
              item.allowedNavTabs = [];
              item.permissionsVersion = 1;
            }

            item = normalizeUserRecord(item);
          } else if (col === 'branches' && !isSuperAdmin) {
            const exists = existingBranchesMap.has(item.id);
            if (!exists && !actorHasDynamicPermission(actor, 'branches.create', roles)) {
              return res.status(403).json({ error: '403 Prohibido: No posee permiso branches.create para crear sucursales.' });
            }
            if (actor.role === 'ADMIN_SUCURSAL' && !actor.allowedBranchIds.includes(item.id)) {
              return res.status(403).json({ error: '403 Prohibido: No puede modificar una sucursal no asignada.' });
            }
          } else if (col === 'branchSettings' && !isSuperAdmin && actor.role === 'ADMIN_SUCURSAL') {
            if (!actor.allowedBranchIds.includes(item.branchId)) {
              return res.status(403).json({ error: '403 Prohibido: No puede modificar parámetros de una sucursal no asignada.' });
            }
          } else if (col === 'patients') {
            const existingPat = existingPatientsMap.get(item.id);
            const advisorChanged = existingPat
              ? item.assignedAdvisorId !== undefined && item.assignedAdvisorId !== existingPat.assignedAdvisorId
              : Boolean(item.assignedAdvisorId);
            if (!isSuperAdmin && advisorChanged && !actorHasDynamicPermission(auth.actor!, 'patients.assign_advisor', roles)) {
              return res.status(403).json({ error: '403 Prohibido: No posee permiso patients.assign_advisor.' });
            }
            if (existingPat) {
              item.createdByUserId = existingPat.createdByUserId ?? null;
              item.createdByNameSnapshot = existingPat.createdByNameSnapshot || UNKNOWN_CREATOR_LABEL;
            }
            await ensureShortEntityCode(item, existingPat, 'PATIENT', accepted);
          } else if (col === 'treatments') {
            await ensureShortEntityCode(item, existingTreatmentsMap.get(item.id), 'TREATMENT', accepted);
          } else if (col === 'appointments') {
            await ensureShortEntityCode(item, existingAppointmentsMap.get(item.id), 'APPOINTMENT', accepted);
          } else if (col === 'clinicalRecords') {
            await ensureShortEntityCode(item, existingClinicalRecordsMap.get(item.id), 'CLINICAL_RECORD', accepted);
          } else if (col === 'quotes') {
            await ensureShortEntityCode(item, existingQuotesMap.get(item.id), 'QUOTE', accepted);
          } else if (col === 'cashRegisters') {
            if (item.status === 'ABIERTA' && item.branchId) {
              const conflictOpen = [...(cur.cashRegisters || []), ...accepted].some(
                (cr: any) => cr.id !== item.id && cr.branchId === item.branchId && cr.status === 'ABIERTA'
              );
              if (conflictOpen) {
                return res.status(409).json({
                  error: 'Ya existe una caja abierta en esta sucursal. Cierre la caja activa antes de abrir otra.',
                  code: 'CONFLICT_OPEN_CASH_REGISTER',
                });
              }
            }
          } else if (col === 'insuranceClaims') {
            const existingClaim = (cur.insuranceClaims || []).find((c: any) => c.id === item.id);
            const transitionsToSettled =
              item.status === 'LIQUIDADO' && existingClaim?.status !== 'LIQUIDADO';
            if (transitionsToSettled && isCashRequireOpenShiftEnabled()) {
              const effectiveData = {
                ...cur,
                cashRegisters: [
                  ...(sanitizedUpserts.cashRegisters || []),
                  ...(cur.cashRegisters || []).filter(
                    (cr: any) => !(sanitizedUpserts.cashRegisters || []).some((u: any) => u.id === cr.id)
                  ),
                ],
              };
              const claimOrgId = String(item.organizationId || actorOrgId);
              const claimBranchId = item.branchId ? String(item.branchId) : null;
              const shiftCheck = await resolveOrRequireOpenCashShift({
                data: effectiveData,
                organizationId: claimOrgId,
                branchId: claimBranchId,
                userId: authUser.id,
                entity: 'INSURANCE_CLAIM',
                entityId: String(item.id || ''),
                route: 'POST /api/db/delta (insuranceClaims)',
                ipAddress: req.ip || '127.0.0.1',
                userAgent: req.headers['user-agent'] || 'Backend Delta Sync',
                detail: `Intento de liquidación de reclamo de seguro (${item.claimNumber || item.id}) con caja cerrada`,
              });
              if (!shiftCheck.ok) {
                return res.status(shiftCheck.status).json({
                  error: shiftCheck.error,
                  code: shiftCheck.code,
                  branchId: shiftCheck.branchId,
                });
              }
            }
          } else if (col === 'payments') {
            const amt = Number(item.amount);
            if (!Number.isFinite(amt) || amt <= 0) {
              return res.status(400).json({ error: 'El monto del pago debe ser superior a ₲ 0.' });
            }
            const existingPayment = (cur.payments || []).find((p: any) => p.id === item.id);
            if (existingPayment && isPaymentInClosedShift(cur, existingPayment)) {
              const mutated =
                Number(existingPayment.amount) !== Number(item.amount) ||
                String(existingPayment.status || '') !== String(item.status || '') ||
                String(existingPayment.paymentMethod || '') !== String(item.paymentMethod || '') ||
                String(existingPayment.branchId || '') !== String(item.branchId || '') ||
                String(existingPayment.receiptNumber || '') !== String(item.receiptNumber || '') ||
                String(existingPayment.notes || '') !== String(item.notes || '') ||
                String(existingPayment.cashRegisterId || '') !== String(item.cashRegisterId || existingPayment.cashRegisterId || '');
              if (mutated) {
                return res.status(409).json({
                  error:
                    'No se puede modificar un cobro perteneciente a un turno de caja cerrado. Registre una reversión en un turno abierto.',
                  code: CLOSED_SHIFT_IMMUTABLE_CODE,
                });
              }
            }
            if (!existingPayment && item.status !== 'ANULADO' && !isHistoricalBackdatedDate(item.createdAt)) {
              const effectiveData = {
                ...cur,
                cashRegisters: [
                  ...(sanitizedUpserts.cashRegisters || []),
                  ...(cur.cashRegisters || []).filter(
                    (cr: any) => !(sanitizedUpserts.cashRegisters || []).some((u: any) => u.id === cr.id)
                  ),
                ],
              };
              const payOrgId = String(item.organizationId || actorOrgId);
              const payBranchId = item.branchId ? String(item.branchId) : null;
              const shiftCheck = await resolveOrRequireOpenCashShift({
                data: effectiveData,
                organizationId: payOrgId,
                branchId: payBranchId,
                userId: authUser.id,
                entity: 'PAYMENT',
                entityId: String(item.id || ''),
                route: 'POST /api/db/delta (payments)',
                ipAddress: req.ip || '127.0.0.1',
                userAgent: req.headers['user-agent'] || 'Backend Delta Sync',
                detail: `Intento de registrar cobro (${item.receiptNumber || item.id}) de ₲ ${amt.toLocaleString('es-PY')} vía /api/db/delta`,
              });
              if (!shiftCheck.ok) {
                return res.status(shiftCheck.status).json({
                  error: shiftCheck.error,
                  code: shiftCheck.code,
                  branchId: shiftCheck.branchId,
                });
              }
              // El servidor determina autoritativamente el turno y el usuario que cobró
              item.cashRegisterId = shiftCheck.openRegister ? shiftCheck.openRegister.id : null;
              item.receivedBy = authUser.id;
            }
            if (item.status !== 'ANULADO' && item.receiptNumber) {
              const dupReceipt = [...(cur.payments || []), ...accepted].some(
                (p: any) =>
                  p.id !== item.id &&
                  p.organizationId === item.organizationId &&
                  p.status !== 'ANULADO' &&
                  String(p.receiptNumber).trim() === String(item.receiptNumber).trim()
              );
              if (dupReceipt) {
                return res.status(409).json({
                  error: `El número de recibo ${item.receiptNumber} ya fue emitido en esta organización.`,
                  code: 'CONFLICT_DUPLICATE_RECEIPT',
                });
              }
            }
          } else if (col === 'cashMovements') {
            const amt = Number(item.amount);
            if (!Number.isFinite(amt) || amt <= 0) {
              return res.status(400).json({ error: 'El monto del movimiento de caja debe ser superior a ₲ 0.' });
            }
            const existingMov = (cur.cashMovements || []).find((m: any) => m.id === item.id);
            if (existingMov) {
              const mutated =
                Number(existingMov.amount) !== Number(item.amount) ||
                String(existingMov.movementType || '') !== String(item.movementType || '') ||
                String(existingMov.paymentMethod || '') !== String(item.paymentMethod || '') ||
                String(existingMov.concept || '') !== String(item.concept || '') ||
                String(existingMov.referenceNumber || '') !== String(item.referenceNumber || '') ||
                String(existingMov.status || 'ACTIVO') !== String(item.status || 'ACTIVO') ||
                String(existingMov.annulledReason || '') !== String(item.annulledReason || '') ||
                String(existingMov.cashRegisterId || '') !== String(item.cashRegisterId || '');
              if (mutated && isCashRegisterClosed(cur, existingMov.cashRegisterId)) {
                return res.status(409).json({
                  error: 'No se puede modificar un movimiento perteneciente a un turno de caja cerrado.',
                  code: CLOSED_SHIFT_IMMUTABLE_CODE,
                });
              }
              if (mutated && !isSuperAdmin && actor.role !== 'ADMIN_ORGANIZACION') {
                return res.status(403).json({
                  error:
                    '403 Prohibido: Solo el Super Administrador o el Administrador de Organización pueden editar o anular movimientos de caja.',
                });
              }
            }
            if (!existingMov) {
              const mergedRegisters = [
                ...(sanitizedUpserts.cashRegisters || []),
                ...(cur.cashRegisters || []).filter(
                  (cr: any) => !(sanitizedUpserts.cashRegisters || []).some((u: any) => u.id === cr.id)
                ),
              ];
              const effectiveData = { ...cur, cashRegisters: mergedRegisters };
              const targetReg = mergedRegisters.find((cr: any) => cr.id === item.cashRegisterId);
              const movOrgId = String(targetReg?.organizationId || item.organizationId || actorOrgId);
              const movBranchId = targetReg?.branchId
                ? String(targetReg.branchId)
                : item.branchId
                  ? String(item.branchId)
                  : null;

              const shiftCheck = await resolveOrRequireOpenCashShift({
                data: effectiveData,
                organizationId: movOrgId,
                branchId: movBranchId,
                userId: authUser.id,
                entity: 'CASH_MOVEMENT',
                entityId: String(item.id || ''),
                route: 'POST /api/db/delta (cashMovements)',
                ipAddress: req.ip || '127.0.0.1',
                userAgent: req.headers['user-agent'] || 'Backend Delta Sync',
                detail: `Intento de movimiento (${item.movementType || 'INGRESO'}) de ₲ ${amt.toLocaleString('es-PY')} vía /api/db/delta`,
                alwaysRequire: true,
              });
              if (!shiftCheck.ok) {
                return res.status(shiftCheck.status).json({
                  error: shiftCheck.error,
                  code: shiftCheck.code,
                  branchId: shiftCheck.branchId,
                });
              }
              if (targetReg && targetReg.status !== 'ABIERTA') {
                return res.status(409).json({
                  error: 'El turno de caja indicado se encuentra cerrado. Debe operar sobre el turno abierto actual de la sucursal.',
                  code: CASH_CLOSED_ERROR_CODE,
                  branchId: movBranchId,
                });
              }
              // El servidor determina autoritativamente el turno y el usuario
              item.cashRegisterId = shiftCheck.openRegister.id;
              item.performedBy = authUser.id;
            }
          } else if (col === 'services') {
            const price = Number(item.basePrice);
            if (!Number.isFinite(price) || !Number.isInteger(price) || price <= 0) {
              return res.status(400).json({
                error: 'El precio base del servicio en Guaraníes (PYG) debe ser un número entero mayor a ₲ 0.',
              });
            }
            if (!String(item.name || '').trim()) {
              return res.status(400).json({ error: 'El nombre del servicio es obligatorio.' });
            }
          } else if (col === 'branchServices') {
            const customPrice = Number(item.customPrice);
            if (!Number.isFinite(customPrice) || !Number.isInteger(customPrice) || customPrice <= 0) {
              return res.status(400).json({
                error: 'El precio por sucursal en Guaraníes (PYG) debe ser un número entero mayor a ₲ 0.',
              });
            }
          }
          accepted.push(item);
        }

        if (accepted.length > 0) sanitizedUpserts[col] = accepted;
      }

      for (const [col, keys] of Object.entries(deletes)) {
        if (!allowedCollections.has(col) || !Array.isArray(keys) || keys.length === 0) continue;
        const currentList: any[] = col === 'organizationsList' ? curOrgs : cur[col] || [];
        const currentByKey = new Map<string, any>(currentList.map((r: any) => [getRecordKey(col, r), r]));
        const validDeletes: string[] = [];

        for (const key of keys) {
          const strKey = String(key);
          const existing = currentByKey.get(strKey);
          if (!existing) continue;
          if (!isSuperAdmin) {
            const existingOwner = resolveRecordOwnerOrgId(col, existing, baseOwnerIndex);
            if (existingOwner !== actorOrgId) {
              return res.status(404).json({ error: 'Registro no encontrado.' });
            }
          }
          if (!isSuperAdmin && col === 'users') {
            if (isSuperAdminRole(existing.roleId)) {
              return res.status(403).json({ error: '403 Prohibido: No puede eliminar al Super Administrador.' });
            }
            if (!canManageRole(actor.role, existing.roleId)) {
              return res.status(403).json({
                error: `403 Prohibido: Jerarquía insuficiente para eliminar usuario con rol ${existing.roleId}.`,
              });
            }
          }
          if (col === 'payments' && isPaymentInClosedShift(cur, existing)) {
            return res.status(409).json({
              error: 'No se puede eliminar un cobro perteneciente a un turno de caja cerrado.',
              code: CLOSED_SHIFT_IMMUTABLE_CODE,
            });
          }
          if (col === 'cashMovements' && isCashRegisterClosed(cur, existing.cashRegisterId)) {
            return res.status(409).json({
              error: 'No se puede eliminar un movimiento perteneciente a un turno de caja cerrado.',
              code: CLOSED_SHIFT_IMMUTABLE_CODE,
            });
          }
          validDeletes.push(strKey);
        }

        if (validDeletes.length > 0) sanitizedDeletes[col] = validDeletes;
      }

      const hasValidChanges =
        Object.keys(sanitizedUpserts).length > 0 ||
        Object.keys(sanitizedDeletes).length > 0 ||
        (isSuperAdmin && body.regulatoryRestrictions !== undefined && Array.isArray(body.regulatoryRestrictions));

      if (!hasValidChanges && rejectedRecords.length > 0) {
        const primary = rejectedRecords[0];
        return res.status(422).json({
          success: false,
          partialCommit: false,
          error: primary.message,
          code: primary.code,
          module: primary.module,
          collection: primary.collection,
          recordId: primary.recordId,
          field: primary.field,
          saved: skippedCompanionAuditIds.length > 0 ? { auditLogs: skippedCompanionAuditIds } : {},
          deleted: {},
          rejected: rejectedRecords,
        });
      }

      const prevCollectionsSnapshot = new Map<string, any[]>();
      const touchedCols = new Set<string>([
        ...Object.keys(sanitizedUpserts),
        ...Object.keys(sanitizedDeletes),
      ]);
      for (const col of touchedCols) {
        prevCollectionsSnapshot.set(
          col,
          col === 'organizationsList'
            ? [...serverDbState.organizationsList]
            : [...(serverDbState.data[col] || [])]
        );
      }
      const prevOrg = serverDbState.data.organization;
      const prevRestrictions = serverDbState.data.regulatoryRestrictions;

      try {
        for (const [col, items] of Object.entries(sanitizedUpserts)) {
          const targetArray: any[] =
            col === 'organizationsList' ? [...serverDbState.organizationsList] : [...(serverDbState.data[col] || [])];
          const idxByKey = new Map<string, number>();
          targetArray.forEach((row, idx) => idxByKey.set(getRecordKey(col, row), idx));

          for (const item of items) {
            const key = getRecordKey(col, item);
            if (!key) continue;
            const existingIdx = idxByKey.get(key);
            if (existingIdx !== undefined) {
              targetArray[existingIdx] = item;
            } else {
              if (col === 'auditLogs' || col === 'patients' || col === 'employees') {
                targetArray.unshift(item);
                idxByKey.clear();
                targetArray.forEach((row, idx) => idxByKey.set(getRecordKey(col, row), idx));
              } else {
                idxByKey.set(key, targetArray.length);
                targetArray.push(item);
              }
            }
          }

          if (col === 'organizationsList') {
            serverDbState.organizationsList = targetArray;
          } else {
            serverDbState.data[col] = targetArray;
          }
        }

        for (const [col, keys] of Object.entries(sanitizedDeletes)) {
          const delSet = new Set(keys);
          if (col === 'organizationsList') {
            serverDbState.organizationsList = serverDbState.organizationsList.filter(
              (r: any) => !delSet.has(getRecordKey(col, r))
            );
          } else {
            serverDbState.data[col] = (serverDbState.data[col] || []).filter(
              (r: any) => !delSet.has(getRecordKey(col, r))
            );
          }
        }

        if (isSuperAdmin && body.regulatoryRestrictions !== undefined && Array.isArray(body.regulatoryRestrictions)) {
          serverDbState.data.regulatoryRestrictions = [...body.regulatoryRestrictions];
        }

        // Nunca sobreescribir el estado global `data.organization` al conmutar clínica en otra pestaña de SUPER_ADMIN;
        // solo refrescar metadatos de la organización por defecto si fue editada en `organizationsList`.
        if (serverDbState.data.organization?.id) {
          const refreshedOrg = serverDbState.organizationsList.find(
            (o: any) => o.id === serverDbState.data.organization.id
          );
          if (refreshedOrg) {
            serverDbState.data.organization = refreshedOrg;
          }
        }

        // Si se actualizaron roles desde SUPER_ADMIN, incrementar permissionsVersion en usuarios de esos roles para replicación en vivo
        const roleAffectedUsers: any[] = [];
        const updatedRoleIds = new Set<string>(
          isSuperAdmin && Array.isArray(sanitizedUpserts.roles)
            ? sanitizedUpserts.roles.map((r: any) => String(r?.id || '')).filter(Boolean)
            : []
        );
        if (updatedRoleIds.size > 0) {
          if (!prevCollectionsSnapshot.has('users')) {
            prevCollectionsSnapshot.set('users', [...(serverDbState.data.users || [])]);
          }
          const nowIso = new Date().toISOString();
          const upsertedUsersMap = new Map<string, any>(
            (sanitizedUpserts.users || []).map((u: any) => [u.id, u])
          );
          serverDbState.data.users = (serverDbState.data.users || []).map((u: any) => {
            if (!updatedRoleIds.has(String(u.roleId || ''))) return u;
            const bumped = {
              ...u,
              permissionsVersion: (Number(u.permissionsVersion) || 1) + 1,
              updatedAt: nowIso,
            };
            roleAffectedUsers.push(bumped);
            upsertedUsersMap.set(bumped.id, bumped);
            return bumped;
          });
          if (roleAffectedUsers.length > 0) {
            sanitizedUpserts.users = Array.from(upsertedUsersMap.values());
          }
        }

        ensurePayrollIntegrity(serverDbState.data);

        const appliedDelta: DbDeltaPayload = {
          upserts: sanitizedUpserts,
          deletes: sanitizedDeletes,
          activeOrganizationId: serverDbState.data.organization?.id,
          regulatoryRestrictions: serverDbState.data.regulatoryRestrictions,
        };

        const committedVersion = await saveDatabaseStateStrict(appliedDelta);

        for (const affected of roleAffectedUsers) {
          await updateUserSessionsPermissionsVersion(
            affected.id,
            affected.permissionsVersion,
            affected.roleId
          );
        }

        if (rejectedRecords.length > 0) {
          const primary = rejectedRecords[0];
          const savedKeys: Record<string, string[]> = {};
          for (const [col, items] of Object.entries(sanitizedUpserts)) {
            savedKeys[col] = items.map((it) => getRecordKey(col, it)).filter(Boolean);
          }
          if (skippedCompanionAuditIds.length > 0) {
            savedKeys.auditLogs = [...(savedKeys.auditLogs || []), ...skippedCompanionAuditIds];
          }
          return res.status(422).json({
            success: false,
            partialCommit: true,
            stateVersion: committedVersion,
            timestamp: new Date().toISOString(),
            error: primary.message,
            code: primary.code,
            module: primary.module,
            collection: primary.collection,
            recordId: primary.recordId,
            field: primary.field,
            saved: savedKeys,
            deleted: sanitizedDeletes,
            rejected: rejectedRecords,
          });
        }

        return res.json({
          success: true,
          stateVersion: committedVersion,
          timestamp: new Date().toISOString(),
        });
      } catch (persistErr: any) {
        // Rollback en memoria si falla la persistencia relacional
        for (const [col, oldArr] of prevCollectionsSnapshot.entries()) {
          if (col === 'organizationsList') {
            serverDbState.organizationsList = oldArr;
          } else {
            serverDbState.data[col] = oldArr;
          }
        }
        serverDbState.data.organization = prevOrg;
        serverDbState.data.regulatoryRestrictions = prevRestrictions;
        if (persistErr?.code === '23505') {
          recordSystemError({
            module: 'other',
            route: '/api/db/delta',
            method: 'POST',
            statusCode: 409,
            source: 'conflict',
            errorCode: 'CONFLICT_DB_UNIQUE',
            message: 'Conflicto de unicidad en base de datos al sincronizar cambios.',
            organizationId: actorOrgId,
            userId: authUser.id,
          });
          return res.status(409).json({
            error: 'Conflicto de unicidad en base de datos al sincronizar cambios.',
            code: 'CONFLICT_DB_UNIQUE',
          });
        }
        if (persistErr?.code === '23503' || persistErr?.code === '22P02') {
          const mapped = mapPgReferenceError(persistErr);
          recordSystemError({
            module: mapped.module,
            route: '/api/db/delta',
            method: 'POST',
            statusCode: 422,
            source: 'conflict',
            errorCode: 'REFERENCIA_INEXISTENTE',
            message: `${mapped.collection}.${mapped.field}: ${mapped.message}`,
            organizationId: actorOrgId,
            userId: authUser.id,
          });
          return res.status(422).json({
            success: false,
            partialCommit: false,
            error: mapped.message,
            code: 'REFERENCIA_INEXISTENTE',
            module: mapped.module,
            collection: mapped.collection,
            field: mapped.field,
            saved: {},
            deleted: {},
            rejected: [
              {
                collection: mapped.collection,
                module: mapped.module,
                recordId: '',
                field: mapped.field,
                code: 'REFERENCIA_INEXISTENTE',
                message: mapped.message,
              },
            ],
          });
        }
        throw persistErr;
      }
      });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/db/sync (Deprecado)
  router.post('/db/sync', async (req, res, next) => {
    try {
      const auth = authenticateServerRequest(req);
      if (!auth.authenticated || !auth.user || !auth.actor) {
        return res.status(auth.statusCode || 401).json({
          error: auth.error || '401 No autorizado.',
        });
      }
      res.setHeader('Deprecation', 'true');
      if (!isSuperAdminRole(auth.user.roleId)) {
        return res.status(410).json({
          error: '410 Endpoint deprecado: Use POST /api/db/delta para sincronización incremental segura.',
        });
      }

      const { data, organizationsList } = req.body || {};
      if (!data || !organizationsList || !Array.isArray(organizationsList)) {
        return res.status(400).json({ error: 'Payload inválido.' });
      }

      const serverDbState = getServerDbState();
      const existingUserMap = new Map<string, any>((serverDbState.data.users || []).map((u: any) => [u.id, u]));
      const mergedUsers = (data.users || []).map((incomingUser: any) => {
        const existing = existingUserMap.get(incomingUser.id);
        if (existing) {
          return {
            ...incomingUser,
            passwordHash: existing.passwordHash,
            passwordSalt: existing.passwordSalt,
            passwordIterations: existing.passwordIterations || 100000,
          };
        }
        if (
          !incomingUser.passwordHash ||
          !incomingUser.passwordSalt ||
          String(incomingUser.passwordHash).startsWith('$2b$10$e8wDbg')
        ) {
          const defaultRecord = createPbkdf2Hash(crypto.randomBytes(16).toString('hex'));
          return {
            ...incomingUser,
            passwordHash: defaultRecord.hash,
            passwordSalt: defaultRecord.salt,
            passwordIterations: defaultRecord.iterations,
          };
        }
        return incomingUser;
      });

      const nextState = {
        data: {
          ...data,
          users: mergedUsers,
        },
        organizationsList,
      };
      ensurePayrollIntegrity(nextState.data);
      setServerDbState(nextState);
      await saveDatabaseState();
      return res.json({
        success: true,
        stateVersion: getServerStateVersion(),
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
