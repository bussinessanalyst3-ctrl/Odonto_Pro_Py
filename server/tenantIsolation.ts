import { isSuperAdminRole } from '../src/security/rbacHierarchy.ts';
import { getRecordKey } from '../src/db/pgRepository.ts';
import { sanitizeUsersForClient } from './crypto.ts';

/**
 * Colecciones cuyo registro raíz posee `organizationId` directo.
 */
export const DIRECT_ORG_COLLECTIONS = new Set<string>([
  'branches',
  'dentalChairs',
  'users',
  'services',
  'insurancePlans',
  'insuranceClaims',
  'patients',
  'appointments',
  'clinicalRecords',
  'odontograms',
  'quotes',
  'treatments',
  'cashRegisters',
  'payments',
  'employees',
  'employeeSalaries',
  'commissionRules',
  'generatedCommissions',
  'payrollSettlements',
  'staffPayments',
  'auditLogs',
]);

/**
 * Colecciones hijas que heredan la pertenencia multiempresa a través de su registro padre.
 */
export const CHILD_ORG_COLLECTIONS = new Set<string>([
  'branchSettings',
  'userBranches',
  'branchServices',
  'planServicePrices',
  'patientBranches',
  'odontogramItems',
  'quoteItems',
  'cashMovements',
  'payrollSettlementItems',
]);

export interface ServerOwnershipIndex {
  branchOrg: Map<string, string>;
  patientOrg: Map<string, string>;
  userOrg: Map<string, string>;
  serviceOrg: Map<string, string>;
  chairOrg: Map<string, string>;
  quoteOrg: Map<string, string>;
  treatmentOrg: Map<string, string>;
  planOrg: Map<string, string>;
  odontogramOrg: Map<string, string>;
  cashRegisterOrg: Map<string, string>;
  employeeOrg: Map<string, string>;
  settlementOrg: Map<string, string>;
  appointmentOrg: Map<string, string>;
}

/**
 * Construye índices de propiedad estrictamente desde el estado autoritativo del servidor
 * (opcionalmente enriquecido SOLO con registros padre ya validados en este lote).
 */
export function buildServerOwnershipIndex(
  cur: Record<string, any>,
  validatedUpserts: Record<string, any[]> = {}
): ServerOwnershipIndex {
  const buildMap = (col: string): Map<string, string> => {
    const map = new Map<string, string>();
    for (const row of cur[col] || []) {
      if (row?.id && row?.organizationId) {
        map.set(String(row.id), String(row.organizationId));
      }
    }
    for (const row of validatedUpserts[col] || []) {
      if (row?.id && row?.organizationId) {
        map.set(String(row.id), String(row.organizationId));
      }
    }
    return map;
  };

  return {
    branchOrg: buildMap('branches'),
    patientOrg: buildMap('patients'),
    userOrg: buildMap('users'),
    serviceOrg: buildMap('services'),
    chairOrg: buildMap('dentalChairs'),
    quoteOrg: buildMap('quotes'),
    treatmentOrg: buildMap('treatments'),
    planOrg: buildMap('insurancePlans'),
    odontogramOrg: buildMap('odontograms'),
    cashRegisterOrg: buildMap('cashRegisters'),
    employeeOrg: buildMap('employees'),
    settlementOrg: buildMap('payrollSettlements'),
    appointmentOrg: buildMap('appointments'),
  };
}

/**
 * Resuelve el `organizationId` propietario de un registro existente o entrante
 * utilizando únicamente los índices de propiedad autoritativos del servidor.
 */
export function resolveRecordOwnerOrgId(
  col: string,
  item: any,
  index: ServerOwnershipIndex
): string | null {
  if (!item || typeof item !== 'object') return null;
  if (DIRECT_ORG_COLLECTIONS.has(col)) {
    const direct = String(item.organizationId || '').trim();
    if (direct) return direct;
    if (col === 'employeeSalaries' && item.employeeId) {
      return index.employeeOrg.get(String(item.employeeId)) || null;
    }
    return null;
  }
  switch (col) {
    case 'branchSettings':
    case 'branchServices':
    case 'userBranches':
      return item.branchId ? index.branchOrg.get(String(item.branchId)) || null : null;
    case 'patientBranches': {
      const pOrg = item.patientId ? index.patientOrg.get(String(item.patientId)) || null : null;
      const bOrg = item.branchId ? index.branchOrg.get(String(item.branchId)) || null : null;
      if (pOrg && bOrg && pOrg !== bOrg) return '__CROSS_TENANT_CONFLICT__';
      return pOrg || bOrg;
    }
    case 'planServicePrices': {
      const planId = item.planId || item.insurancePlanId;
      return planId ? index.planOrg.get(String(planId)) || null : null;
    }
    case 'odontogramItems':
      return item.odontogramId ? index.odontogramOrg.get(String(item.odontogramId)) || null : null;
    case 'quoteItems':
      return item.quoteId ? index.quoteOrg.get(String(item.quoteId)) || null : null;
    case 'cashMovements':
      return item.cashRegisterId ? index.cashRegisterOrg.get(String(item.cashRegisterId)) || null : null;
    case 'payrollSettlementItems':
      return item.settlementId ? index.settlementOrg.get(String(item.settlementId)) || null : null;
    default:
      return null;
  }
}

/**
 * Busca un registro existente en una colección por su clave primaria compuesta o simple.
 */
export function buildCollectionKeyMap(
  cur: Record<string, any>,
  curOrgs: any[],
  col: string
): Map<string, any> {
  const list: any[] = col === 'organizationsList' ? curOrgs || [] : cur[col] || [];
  const map = new Map<string, any>();
  for (const row of list) {
    const key = getRecordKey(col, row);
    if (key) map.set(key, row);
  }
  return map;
}

/**
 * Valida que todas las referencias foráneas (FK) de un registro pertenezcan
 * estrictamente a `targetOrgId`, evitando relaciones cruzadas entre empresas.
 */
export function validateCrossTenantReferences(
  col: string,
  item: any,
  targetOrgId: string,
  index: ServerOwnershipIndex
): { valid: true } | { valid: false; field: string; error: string } {
  if (!item || typeof item !== 'object' || !targetOrgId) {
    return { valid: true };
  }

  const checkFk = (
    field: string,
    rawVal: unknown,
    ownerMap: Map<string, string>,
    requireExists = false
  ): { valid: false; field: string; error: string } | null => {
    const val = rawVal !== undefined && rawVal !== null ? String(rawVal).trim() : '';
    if (!val) return null;
    const owner = ownerMap.get(val);
    if (owner && owner !== targetOrgId) {
      return {
        valid: false,
        field,
        error: 'Recurso referenciado no encontrado en la organización activa.',
      };
    }
    if (requireExists && !owner) {
      return {
        valid: false,
        field,
        error: 'Recurso padre referenciado no encontrado en la organización activa.',
      };
    }
    return null;
  };

  // Validación de pertenencia de FKs comunes
  const checks: Array<{ valid: false; field: string; error: string } | null> = [];

  if (col !== 'branches') {
    checks.push(checkFk('branchId', item.branchId, index.branchOrg, col === 'branchSettings' || col === 'branchServices' || col === 'userBranches'));
    checks.push(checkFk('primaryBranchId', item.primaryBranchId, index.branchOrg));
  }
  if (col !== 'patients') {
    checks.push(checkFk('patientId', item.patientId, index.patientOrg, col === 'patientBranches'));
  }
  if (col !== 'users') {
    checks.push(checkFk('odontologistId', item.odontologistId, index.userOrg));
    if (col === 'userBranches' || col === 'employees') {
      checks.push(checkFk('userId', item.userId, index.userOrg, col === 'userBranches'));
    }
  }
  if (col !== 'services') {
    checks.push(checkFk('serviceId', item.serviceId, index.serviceOrg, col === 'branchServices'));
  }
  if (col !== 'dentalChairs') {
    checks.push(checkFk('dentalChairId', item.dentalChairId, index.chairOrg));
  }
  if (col !== 'quotes') {
    checks.push(checkFk('quoteId', item.quoteId, index.quoteOrg, col === 'quoteItems'));
  }
  if (col !== 'treatments') {
    checks.push(checkFk('treatmentId', item.treatmentId, index.treatmentOrg));
  }
  if (col !== 'insurancePlans') {
    checks.push(checkFk('planId', item.planId, index.planOrg, col === 'planServicePrices'));
    checks.push(checkFk('insurancePlanId', item.insurancePlanId, index.planOrg));
    checks.push(checkFk('appliedPlanId', item.appliedPlanId, index.planOrg));
  }
  if (col !== 'odontograms') {
    checks.push(checkFk('odontogramId', item.odontogramId, index.odontogramOrg, col === 'odontogramItems'));
  }
  if (col !== 'cashRegisters') {
    checks.push(checkFk('cashRegisterId', item.cashRegisterId, index.cashRegisterOrg, col === 'cashMovements'));
  }
  if (col !== 'employees') {
    checks.push(checkFk('employeeId', item.employeeId, index.employeeOrg, col === 'employeeSalaries'));
    checks.push(checkFk('assignedAdvisorId', item.assignedAdvisorId, index.employeeOrg));
  }
  if (col !== 'payrollSettlements') {
    checks.push(checkFk('settlementId', item.settlementId, index.settlementOrg, col === 'payrollSettlementItems'));
  }
  if (col !== 'appointments') {
    checks.push(checkFk('appointmentId', item.appointmentId, index.appointmentOrg));
  }

  for (const failed of checks) {
    if (failed) return failed;
  }
  return { valid: true };
}

/**
 * Filtra un mapa de secuencias con clave `${orgId}::...` para exponer solo la organización activa.
 */
function filterOrgSequenceMap(rawMap: unknown, targetOrgId: string): Record<string, number> {
  const result: Record<string, number> = {};
  if (!rawMap || typeof rawMap !== 'object') return result;
  const prefix = `${targetOrgId}::`;
  for (const [k, v] of Object.entries(rawMap as Record<string, any>)) {
    if (k.startsWith(prefix)) {
      result[k] = Number(v) || 0;
    }
  }
  return result;
}

/**
 * Construye un snapshot completo y estrictamente aislado para una sola organización (`targetOrgId`),
 * filtrando absolutamente todas las colecciones (clínicas, comerciales, nómina, secuencias y auditoría).
 */
export function buildOrgScopedStatePayload(
  serverDbState: { data: Record<string, any>; organizationsList: any[] },
  targetOrgId: string,
  opts: {
    includeSuperAdminUsers: boolean;
    auditLimit: number | null;
  }
): {
  data: Record<string, any>;
  auditLogsTotal: number;
  targetOrg: any | null;
} {
  const src = serverDbState.data || {};
  const orgsList = serverDbState.organizationsList || [];
  const targetOrg =
    orgsList.find((o: any) => o.id === targetOrgId) ||
    (src.organization?.id === targetOrgId ? src.organization : null);

  const scopedBranches = (src.branches || []).filter((b: any) => b.organizationId === targetOrgId);
  const scopedBranchIds = new Set(scopedBranches.map((b: any) => b.id));

  const rawOrgUsers = (src.users || []).filter((u: any) => u.organizationId === targetOrgId);
  const scopedUsers = sanitizeUsersForClient(
    opts.includeSuperAdminUsers
      ? rawOrgUsers
      : rawOrgUsers.filter((u: any) => !isSuperAdminRole(u.roleId))
  );
  const scopedUserIds = new Set(rawOrgUsers.map((u: any) => u.id));

  const scopedPatients = (src.patients || []).filter((p: any) => p.organizationId === targetOrgId);
  const scopedPatientIds = new Set(scopedPatients.map((p: any) => p.id));

  const scopedServices = (src.services || []).filter((s: any) => s.organizationId === targetOrgId);
  const scopedServiceIds = new Set(scopedServices.map((s: any) => s.id));

  const scopedPlans = (src.insurancePlans || []).filter((ip: any) => ip.organizationId === targetOrgId);
  const scopedPlanIds = new Set(scopedPlans.map((ip: any) => ip.id));

  const scopedQuotes = (src.quotes || []).filter((q: any) => q.organizationId === targetOrgId);
  const scopedQuoteIds = new Set(scopedQuotes.map((q: any) => q.id));

  const scopedOdontograms = (src.odontograms || []).filter((o: any) => o.organizationId === targetOrgId);
  const scopedOdontogramIds = new Set(scopedOdontograms.map((o: any) => o.id));

  const scopedCashRegisters = (src.cashRegisters || []).filter((cr: any) => cr.organizationId === targetOrgId);
  const scopedCashRegisterIds = new Set(scopedCashRegisters.map((cr: any) => cr.id));

  const scopedEmployees = (src.employees || []).filter((e: any) => e.organizationId === targetOrgId);
  const scopedEmployeeIds = new Set(scopedEmployees.map((e: any) => e.id));

  const scopedSettlements = (src.payrollSettlements || []).filter((s: any) => s.organizationId === targetOrgId);
  const scopedSettlementIds = new Set(scopedSettlements.map((s: any) => s.id));

  const scopedAuditLogs = (src.auditLogs || []).filter((l: any) => l.organizationId === targetOrgId);

  return {
    targetOrg,
    auditLogsTotal: scopedAuditLogs.length,
    data: {
      ...src,
      organization: targetOrg || src.organization,
      branches: scopedBranches,
      branchSettings: (src.branchSettings || []).filter((bs: any) => scopedBranchIds.has(bs.branchId)),
      dentalChairs: (src.dentalChairs || []).filter((dc: any) => dc.organizationId === targetOrgId),
      users: scopedUsers,
      userBranches: (src.userBranches || []).filter(
        (ub: any) => scopedBranchIds.has(ub.branchId) && scopedUserIds.has(ub.userId)
      ),
      services: scopedServices,
      branchServices: (src.branchServices || []).filter(
        (bs: any) => scopedBranchIds.has(bs.branchId) && scopedServiceIds.has(bs.serviceId)
      ),
      insurancePlans: scopedPlans,
      planServicePrices: (src.planServicePrices || []).filter((psp: any) =>
        scopedPlanIds.has(psp.planId || psp.insurancePlanId)
      ),
      insuranceClaims: (src.insuranceClaims || []).filter((ic: any) => ic.organizationId === targetOrgId),
      patients: scopedPatients,
      patientBranches: (src.patientBranches || []).filter(
        (pb: any) => scopedPatientIds.has(pb.patientId) && scopedBranchIds.has(pb.branchId)
      ),
      appointments: (src.appointments || []).filter((a: any) => a.organizationId === targetOrgId),
      clinicalRecords: (src.clinicalRecords || []).filter((cr: any) => cr.organizationId === targetOrgId),
      odontograms: scopedOdontograms,
      odontogramItems: (src.odontogramItems || []).filter((oi: any) => scopedOdontogramIds.has(oi.odontogramId)),
      quotes: scopedQuotes,
      quoteItems: (src.quoteItems || []).filter((qi: any) => scopedQuoteIds.has(qi.quoteId)),
      treatments: (src.treatments || []).filter((t: any) => t.organizationId === targetOrgId),
      cashRegisters: scopedCashRegisters,
      cashMovements: (src.cashMovements || []).filter((cm: any) => scopedCashRegisterIds.has(cm.cashRegisterId)),
      payments: (src.payments || []).filter((p: any) => p.organizationId === targetOrgId),
      employees: scopedEmployees,
      employeeSalaries: (src.employeeSalaries || []).filter(
        (es: any) => es.organizationId === targetOrgId || scopedEmployeeIds.has(es.employeeId)
      ),
      commissionRules: (src.commissionRules || []).filter((cr: any) => cr.organizationId === targetOrgId),
      generatedCommissions: (src.generatedCommissions || []).filter((gc: any) => gc.organizationId === targetOrgId),
      payrollSettlements: scopedSettlements,
      payrollSettlementItems: (src.payrollSettlementItems || []).filter((psi: any) =>
        scopedSettlementIds.has(psi.settlementId)
      ),
      staffPayments: (src.staffPayments || []).filter((sp: any) => sp.organizationId === targetOrgId),
      branchReceiptSequences: filterOrgSequenceMap(src.branchReceiptSequences, targetOrgId),
      orgEntitySequences: filterOrgSequenceMap(src.orgEntitySequences, targetOrgId),
      auditLogs: opts.auditLimit !== null ? scopedAuditLogs.slice(0, opts.auditLimit) : scopedAuditLogs,
    },
  };
}
