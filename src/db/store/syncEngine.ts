import { generateInitialSeedData, SeedDataResult } from '../seeds/initial-seed.ts';
import { getApiBaseUrl } from '../../config/apiConfig.ts';
import { ensurePayrollIntegrity } from '../payrollEngine.ts';
import type { BackendActorContext, StoreContext } from './types.ts';

export const SYNC_COLLECTIONS = [
  'roles',
  'organizationsList',
  'branches',
  'branchSettings',
  'dentalChairs',
  'users',
  'userBranches',
  'services',
  'branchServices',
  'insurancePlans',
  'planServicePrices',
  'employees',
  'employeeSalaries',
  'commissionRules',
  'patients',
  'patientBranches',
  'appointments',
  'clinicalRecords',
  'odontograms',
  'odontogramItems',
  'quotes',
  'quoteItems',
  'treatments',
  'treatmentInstallments',
  'insuranceClaims',
  'cashRegisters',
  'cashMovements',
  'payments',
  'payrollSettlements',
  'generatedCommissions',
  'payrollSettlementItems',
  'staffPayments',
  'auditLogs',
] as const;

const ORG_SCOPED_RESET_COLLECTIONS = SYNC_COLLECTIONS.filter(
  (c) => c !== 'roles' && c !== 'organizationsList'
);

const PATIENT_DEPENDENT_COLLECTIONS = new Set<string>([
  'patientBranches',
  'appointments',
  'clinicalRecords',
  'odontograms',
  'quotes',
  'treatments',
  'treatmentInstallments',
  'insuranceClaims',
  'payments',
]);

export interface SyncFailedChange {
  id: string;
  collection: string;
  recordKey: string;
  module: string;
  code: string;
  message: string;
  originOrganizationId: string | null;
  statusCode?: number;
  field?: string;
  failedAt: string;
  retryable: boolean;
}

export interface SyncStatusSummary {
  pendingCount: number;
  isSyncing: boolean;
  retryAttempt: number;
  maxRetries: number;
  failedChanges: SyncFailedChange[];
  orgSwitchNotice: string | null;
}

export function getSyncRecordKey(collection: string, item: any): string {
  if (!item || typeof item !== 'object') return '';
  switch (collection) {
    case 'branchSettings':
      return String(item.branchId || item.id || '');
    case 'userBranches':
      return `${String(item.userId || '')}::${String(item.branchId || '')}`;
    case 'branchServices':
      return `${String(item.branchId || '')}::${String(item.serviceId || '')}`;
    case 'patientBranches':
      return `${String(item.patientId || '')}::${String(item.branchId || '')}`;
    default:
      return String(item.id || '');
  }
}

function makeCompoundKey(collection: string, recordKey: string): string {
  return `${collection}:${recordKey}`;
}

function inferClientModuleLabel(collection: string): string {
  switch (collection) {
    case 'treatments':
    case 'treatmentInstallments':
      return 'Tratamientos';
    case 'patients':
    case 'patientBranches':
      return 'Pacientes';
    case 'appointments':
      return 'Agenda';
    case 'clinicalRecords':
    case 'odontograms':
    case 'odontogramItems':
      return 'Historia Clínica';
    case 'quotes':
    case 'quoteItems':
      return 'Presupuestos';
    case 'payments':
    case 'cashRegisters':
    case 'cashMovements':
      return 'Caja y Cobros';
    case 'insurancePlans':
    case 'planServicePrices':
    case 'insuranceClaims':
      return 'Planes y Seguros';
    case 'services':
    case 'branchServices':
      return 'Servicios';
    case 'users':
    case 'userBranches':
      return 'Usuarios';
    case 'branches':
    case 'branchSettings':
    case 'dentalChairs':
      return 'Sucursales';
    default:
      return 'Sincronización';
  }
}

export class StoreSyncEngine {
  public serverStateVersion: number = 1;
  public serverPermissionsVersion: number | null = null;
  public cashRequireOpenShift: boolean = false;
  public hasSyncedFromServer: boolean = false;
  public lastSyncedSnapshots: Map<string, Map<string, string>> = new Map();
  public lastSyncedActiveOrgId: string | null = null;
  public lastSyncedRestrictionsJson: string = '[]';
  public deltaFlushQueue: Promise<void> = Promise.resolve();
  public deltaFlushScheduled: boolean = false;
  public mutationEpoch: number = 0;

  // Límites de reintento ante errores transitorios (5xx / red)
  public maxTransientRetries: number = 3;
  public retryBackoffMs: number[] = [1000, 2500, 5000];

  private ctx: StoreContext;
  private lastFlushError: Error | null = null;
  private retryAttempt: number = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private isSyncingNow: boolean = false;
  private failedChanges: Map<string, SyncFailedChange> = new Map();
  private pendingOriginOrgByKey: Map<string, string> = new Map();
  private orgSwitchNotice: string | null = null;

  constructor(ctx: StoreContext) {
    this.ctx = ctx;
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private scheduleRetryTimer(delayMs: number): void {
    this.clearRetryTimer();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.deltaFlushQueue = this.deltaFlushQueue
        .then(async () => {
          await this.executeDeltaFlush(false);
        })
        .catch(() => {});
    }, delayMs);
  }

  public resetTracking(): void {
    this.clearRetryTimer();
    this.retryAttempt = 0;
    this.isSyncingNow = false;
    this.hasSyncedFromServer = false;
    this.serverPermissionsVersion = null;
    this.lastSyncedSnapshots.clear();
    this.lastSyncedActiveOrgId = null;
    this.failedChanges.clear();
    this.pendingOriginOrgByKey.clear();
    this.orgSwitchNotice = null;
    this.lastFlushError = null;
    this.deltaFlushScheduled = false;
  }

  public resetHasSynced(): void {
    this.clearRetryTimer();
    this.retryAttempt = 0;
    this.hasSyncedFromServer = false;
    this.serverPermissionsVersion = null;
    this.deltaFlushScheduled = false;
  }

  public bumpMutationEpoch(): void {
    this.mutationEpoch += 1;
    this.tagDirtyRecordsWithActiveOrg();
  }

  private tagDirtyRecordsWithActiveOrg(): void {
    const activeOrgId = this.ctx.getData()?.organization?.id || '';
    if (!activeOrgId || !this.hasSyncedFromServer) return;

    for (const col of SYNC_COLLECTIONS) {
      if (col === 'roles' || col === 'organizationsList') continue;
      const prevMap = this.lastSyncedSnapshots.get(col) || new Map<string, string>();
      const curList = this.getCollectionArray(col);
      for (const item of curList) {
        const key = getSyncRecordKey(col, item);
        if (!key) continue;
        const compound = makeCompoundKey(col, key);
        if (this.pendingOriginOrgByKey.has(compound)) continue;
        const serialized = JSON.stringify(item);
        if (prevMap.get(key) !== serialized) {
          const itemOrgId =
            item && typeof item === 'object' && item.organizationId
              ? String(item.organizationId)
              : activeOrgId;
          this.pendingOriginOrgByKey.set(compound, itemOrgId);
        }
      }
    }
  }

  public getCollectionArray(col: string): any[] {
    if (col === 'organizationsList') {
      const list = this.ctx.getOrganizationsList();
      return Array.isArray(list) ? list : [];
    }
    const list = (this.ctx.getData() as any)?.[col];
    return Array.isArray(list) ? list : [];
  }

  public getSyncStatus(): SyncStatusSummary {
    let pendingCount = 0;
    if (this.hasSyncedFromServer) {
      const { serializedUpserts, deletedKeys } = this.computeDeltaAgainstSynced();
      for (const [col, map] of serializedUpserts.entries()) {
        if (col === 'auditLogs') continue;
        pendingCount += map.size;
      }
      for (const [col, list] of deletedKeys.entries()) {
        if (col === 'auditLogs') continue;
        pendingCount += list.length;
      }
    }
    return {
      pendingCount,
      isSyncing: this.isSyncingNow,
      retryAttempt: this.retryAttempt,
      maxRetries: this.maxTransientRetries,
      failedChanges: Array.from(this.failedChanges.values()),
      orgSwitchNotice: this.orgSwitchNotice,
    };
  }

  public dismissOrgSwitchNotice(): void {
    if (!this.orgSwitchNotice) return;
    this.orgSwitchNotice = null;
    this.ctx.emitListeners();
  }

  public commitSyncedSnapshot(stateVersion?: number): void {
    if (typeof stateVersion === 'number' && Number.isFinite(stateVersion)) {
      this.serverStateVersion = stateVersion;
    }
    const data = this.ctx.getData();
    const nextSnapshots = new Map<string, Map<string, string>>();
    for (const col of SYNC_COLLECTIONS) {
      const colMap = new Map<string, string>();
      for (const item of this.getCollectionArray(col)) {
        const key = getSyncRecordKey(col, item);
        if (!key) continue;
        colMap.set(key, JSON.stringify(item));
      }
      nextSnapshots.set(col, colMap);
    }
    this.lastSyncedSnapshots = nextSnapshots;
    this.lastSyncedActiveOrgId = data?.organization?.id || null;
    this.lastSyncedRestrictionsJson = JSON.stringify((data as any)?.regulatoryRestrictions || []);
    this.pendingOriginOrgByKey.clear();
  }

  public computeDeltaAgainstSynced(options?: { ignoreQuarantineForIds?: Set<string> }) {
    const data = this.ctx.getData();
    const activeOrgId = data?.organization?.id || '';
    const upserts: Record<string, any[]> = {};
    const deletes: Record<string, string[]> = {};
    const serializedUpserts = new Map<string, Map<string, string>>();
    const deletedKeys = new Map<string, string[]>();
    const orgMismatchQuarantined: SyncFailedChange[] = [];
    let hasChanges = false;

    const failedPatientIds = new Set<string>();
    const failedEntityIds = new Set<string>();
    for (const failed of this.failedChanges.values()) {
      if (options?.ignoreQuarantineForIds?.has(failed.id)) continue;
      failedEntityIds.add(failed.recordKey);
      if (failed.collection === 'patients') {
        failedPatientIds.add(failed.recordKey);
      }
    }

    for (const col of SYNC_COLLECTIONS) {
      const prevMap = this.lastSyncedSnapshots.get(col) || new Map<string, string>();
      const curList = this.getCollectionArray(col);
      const seenKeys = new Set<string>();
      const colUpserts: any[] = [];
      const colSerialized = new Map<string, string>();

      for (const item of curList) {
        const key = getSyncRecordKey(col, item);
        if (!key) continue;
        seenKeys.add(key);
        const compound = makeCompoundKey(col, key);

        // No volver a enviar registros en cuarentena (con error) para que no bloqueen otros cambios válidos
        if (this.failedChanges.has(compound) && !options?.ignoreQuarantineForIds?.has(compound)) {
          continue;
        }

        // No enviar un registro hijo cuyo paciente padre está pendiente con error
        if (
          PATIENT_DEPENDENT_COLLECTIONS.has(col) &&
          item?.patientId &&
          failedPatientIds.has(String(item.patientId))
        ) {
          continue;
        }

        // No enviar auditLog acompañante de una entidad actualmente en cuarentena
        if (col === 'auditLogs' && item?.entityId && failedEntityIds.has(String(item.entityId))) {
          continue;
        }

        const serialized = JSON.stringify(item);
        if (prevMap.get(key) !== serialized) {
          // Etiquetar y verificar empresa de origen para evitar envío cross-org tras cambio de empresa
          const isOrgScoped = col !== 'roles' && col !== 'organizationsList';
          if (isOrgScoped && activeOrgId) {
            const existingOrigin = this.pendingOriginOrgByKey.get(compound);
            const itemOrg = item?.organizationId ? String(item.organizationId) : '';
            const originOrgId = existingOrigin || itemOrg || activeOrgId;
            if (!existingOrigin) {
              this.pendingOriginOrgByKey.set(compound, originOrgId);
            }
            if (originOrgId && originOrgId !== activeOrgId) {
              if (col !== 'auditLogs' && !this.failedChanges.has(compound)) {
                orgMismatchQuarantined.push({
                  id: compound,
                  collection: col,
                  recordKey: key,
                  module: inferClientModuleLabel(col),
                  code: 'EMPRESA_CAMBIADA',
                  message:
                    'Este cambio pendiente pertenece a otra empresa y no se envió para proteger el aislamiento. Puede descartarlo.',
                  originOrganizationId: originOrgId,
                  failedAt: new Date().toISOString(),
                  retryable: false,
                });
              }
              continue;
            }
          }

          colUpserts.push(JSON.parse(serialized));
          colSerialized.set(key, serialized);
        }
      }

      if (colUpserts.length > 0) {
        upserts[col] = colUpserts;
        serializedUpserts.set(col, colSerialized);
        hasChanges = true;
      }

      const colDeletes: string[] = [];
      for (const prevKey of prevMap.keys()) {
        if (!seenKeys.has(prevKey)) {
          const compound = makeCompoundKey(col, prevKey);
          if (this.failedChanges.has(compound) && !options?.ignoreQuarantineForIds?.has(compound)) {
            continue;
          }
          const isOrgScoped = col !== 'roles' && col !== 'organizationsList';
          const originOrg = this.pendingOriginOrgByKey.get(compound);
          if (isOrgScoped && activeOrgId && originOrg && originOrg !== activeOrgId) {
            continue;
          }
          colDeletes.push(prevKey);
        }
      }
      if (colDeletes.length > 0) {
        deletes[col] = colDeletes;
        deletedKeys.set(col, colDeletes);
        hasChanges = true;
      }
    }

    if (orgMismatchQuarantined.length > 0) {
      for (const q of orgMismatchQuarantined) {
        this.failedChanges.set(q.id, q);
      }
    }

    const nextActiveOrgId = data?.organization?.id || null;
    const nextRestrictions = Array.isArray((data as any)?.regulatoryRestrictions)
      ? (data as any).regulatoryRestrictions
      : [];
    const nextRestrictionsJson = JSON.stringify(nextRestrictions);
    const restrictionsChanged = nextRestrictionsJson !== this.lastSyncedRestrictionsJson;

    const delta: any = {
      baseVersion: this.serverStateVersion,
      upserts,
      deletes,
    };

    const isSuperAdmin = this.ctx.getCurrentActor()?.role === 'SUPER_ADMIN';
    if (isSuperAdmin && restrictionsChanged) {
      delta.regulatoryRestrictions = [...nextRestrictions];
      hasChanges = true;
    }

    return {
      delta,
      serializedUpserts,
      deletedKeys,
      nextActiveOrgId,
      nextRestrictionsJson,
      hasChanges,
      orgMismatchDetected: orgMismatchQuarantined.length > 0,
    };
  }

  private commitSpecificKeys(
    serializedUpserts: Map<string, Map<string, string>>,
    deletedKeys: Map<string, string[]>,
    savedFilter?: Record<string, string[]>,
    deletedFilter?: Record<string, string[]>
  ): void {
    for (const [col, upMap] of serializedUpserts.entries()) {
      const allowedSet = savedFilter ? new Set(savedFilter[col] || []) : null;
      let colSnap = this.lastSyncedSnapshots.get(col);
      if (!colSnap) {
        colSnap = new Map<string, string>();
        this.lastSyncedSnapshots.set(col, colSnap);
      }
      for (const [k, v] of upMap.entries()) {
        if (allowedSet && !allowedSet.has(k)) continue;
        colSnap.set(k, v);
        const compound = makeCompoundKey(col, k);
        this.pendingOriginOrgByKey.delete(compound);
        this.failedChanges.delete(compound);
      }
    }

    for (const [col, delList] of deletedKeys.entries()) {
      const allowedSet = deletedFilter ? new Set(deletedFilter[col] || []) : null;
      const colSnap = this.lastSyncedSnapshots.get(col);
      if (colSnap) {
        for (const k of delList) {
          if (allowedSet && !allowedSet.has(k)) continue;
          colSnap.delete(k);
          const compound = makeCompoundKey(col, k);
          this.pendingOriginOrgByKey.delete(compound);
          this.failedChanges.delete(compound);
        }
      }
    }
  }

  private quarantineSentChanges(
    serializedUpserts: Map<string, Map<string, string>>,
    deletedKeys: Map<string, string[]>,
    params: {
      code: string;
      message: string;
      statusCode?: number;
      retryable: boolean;
      targetCollection?: string;
    }
  ): void {
    const activeOrgId = this.ctx.getData()?.organization?.id || null;
    const nowIso = new Date().toISOString();

    for (const [col, upMap] of serializedUpserts.entries()) {
      if (col === 'auditLogs') continue;
      if (params.targetCollection && params.targetCollection !== 'other' && col !== params.targetCollection) {
        continue;
      }
      for (const key of upMap.keys()) {
        const compound = makeCompoundKey(col, key);
        this.failedChanges.set(compound, {
          id: compound,
          collection: col,
          recordKey: key,
          module: inferClientModuleLabel(col),
          code: params.code,
          message: params.message,
          originOrganizationId: this.pendingOriginOrgByKey.get(compound) || activeOrgId,
          statusCode: params.statusCode,
          failedAt: nowIso,
          retryable: params.retryable,
        });
      }
    }

    for (const [col, delList] of deletedKeys.entries()) {
      if (col === 'auditLogs') continue;
      if (params.targetCollection && params.targetCollection !== 'other' && col !== params.targetCollection) {
        continue;
      }
      for (const key of delList) {
        const compound = makeCompoundKey(col, key);
        this.failedChanges.set(compound, {
          id: compound,
          collection: col,
          recordKey: key,
          module: inferClientModuleLabel(col),
          code: params.code,
          message: params.message,
          originOrganizationId: this.pendingOriginOrgByKey.get(compound) || activeOrgId,
          statusCode: params.statusCode,
          failedAt: nowIso,
          retryable: params.retryable,
        });
      }
    }
  }

  public async executeDeltaFlush(throwOnError = false): Promise<void> {
    const actor = this.ctx.getCurrentActor();
    const token = this.ctx.getSessionToken();
    if (typeof fetch === 'undefined' || (!actor && !token)) {
      return;
    }

    this.clearRetryTimer();

    const {
      delta,
      serializedUpserts,
      deletedKeys,
      nextActiveOrgId,
      nextRestrictionsJson,
      hasChanges,
      orgMismatchDetected,
    } = this.computeDeltaAgainstSynced();

    if (orgMismatchDetected) {
      this.ctx.emitListeners();
    }

    if (!hasChanges) {
      this.lastFlushError = null;
      return;
    }

    this.isSyncingNow = true;
    this.ctx.emitListeners();

    try {
      const baseUrl = getApiBaseUrl();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token && !token.startsWith('httpOnly_')) {
        headers.Authorization = `Bearer ${token}`;
      }
      const res = await fetch(`${baseUrl}/api/db/delta`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(delta),
      });

      if (res.ok) {
        this.lastFlushError = null;
        this.retryAttempt = 0;
        const payload = await res.json().catch(() => ({}));
        if (typeof payload?.stateVersion === 'number') {
          this.serverStateVersion = payload.stateVersion;
        }
        this.commitSpecificKeys(serializedUpserts, deletedKeys);
        if (delta.activeOrganizationId !== undefined) {
          this.lastSyncedActiveOrgId = nextActiveOrgId;
        }
        if (delta.regulatoryRestrictions !== undefined) {
          this.lastSyncedRestrictionsJson = nextRestrictionsJson;
        }
      } else {
        const errPayload = await res.json().catch(() => ({}));
        const errMessage =
          errPayload?.error ||
          (res.status === 403
            ? 'No tiene permisos para guardar este cambio en la base de datos.'
            : res.status === 401
              ? 'Sesión expirada. Vuelva a iniciar sesión para guardar los cambios.'
              : res.status === 409
                ? 'Conflicto de actualización: otro usuario modificó este registro. Se actualizaron los datos.'
                : res.status === 422
                  ? 'No se pudo guardar un registro porque falta una referencia obligatoria.'
                  : `No se pudo guardar en el servidor (HTTP ${res.status}).`);
        const flushErr = new Error(errMessage);
        this.lastFlushError = flushErr;

        if (res.status === 422) {
          // Error de validación / FK: NUNCA reintentar en bucle infinito
          this.retryAttempt = 0;
          if (typeof errPayload?.stateVersion === 'number') {
            this.serverStateVersion = errPayload.stateVersion;
          }

          // Confirmar parcialmente los registros válidos que SÍ se guardaron en el mismo lote
          if (errPayload?.saved || errPayload?.deleted) {
            this.commitSpecificKeys(
              serializedUpserts,
              deletedKeys,
              errPayload.saved || {},
              errPayload.deleted || {}
            );
          }

          const rejectedList: any[] = Array.isArray(errPayload?.rejected) ? errPayload.rejected : [];
          let quarantinedAny = false;
          const activeOrgId = this.ctx.getData()?.organization?.id || null;
          const nowIso = new Date().toISOString();

          for (const rej of rejectedList) {
            const col = String(rej?.collection || errPayload?.collection || '');
            const recordKey = String(rej?.recordId || '');
            if (col && recordKey) {
              const compound = makeCompoundKey(col, recordKey);
              this.failedChanges.set(compound, {
                id: compound,
                collection: col,
                recordKey,
                module: inferClientModuleLabel(col),
                code: String(rej?.code || errPayload?.code || 'REFERENCIA_INEXISTENTE'),
                message: String(rej?.message || errMessage),
                originOrganizationId: this.pendingOriginOrgByKey.get(compound) || activeOrgId,
                statusCode: 422,
                field: rej?.field ? String(rej.field) : undefined,
                failedAt: nowIso,
                retryable: true,
              });
              quarantinedAny = true;
            }
          }

          if (!quarantinedAny) {
            this.quarantineSentChanges(serializedUpserts, deletedKeys, {
              code: String(errPayload?.code || 'REFERENCIA_INEXISTENTE'),
              message: errMessage,
              statusCode: 422,
              retryable: true,
              targetCollection: errPayload?.collection ? String(errPayload.collection) : undefined,
            });
          }

          // Evitar que auditLogs acompañantes de los registros rechazados queden reintentando solos
          const auditUpserts = serializedUpserts.get('auditLogs');
          if (auditUpserts && auditUpserts.size > 0) {
            let auditSnap = this.lastSyncedSnapshots.get('auditLogs');
            if (!auditSnap) {
              auditSnap = new Map<string, string>();
              this.lastSyncedSnapshots.set('auditLogs', auditSnap);
            }
            for (const [k, v] of auditUpserts.entries()) {
              auditSnap.set(k, v);
              this.pendingOriginOrgByKey.delete(makeCompoundKey('auditLogs', k));
            }
          }
        } else if (res.status === 409) {
          // Error de negocio / conflicto: NUNCA reintentar en bucle
          this.retryAttempt = 0;
          this.clearRetryTimer();
          if (errPayload?.code === 'CAJA_CERRADA' || errPayload?.code === 'TURNO_CERRADO_INMUTABLE') {
            this.quarantineSentChanges(serializedUpserts, deletedKeys, {
              code: String(errPayload.code),
              message: errMessage,
              statusCode: 409,
              retryable: errPayload.code === 'CAJA_CERRADA',
            });
          }
          await this.syncFromServer();
        } else if (res.status === 401 || res.status === 403) {
          this.retryAttempt = 0;
          if (throwOnError) {
            await this.syncFromServer();
          } else {
            this.commitSyncedSnapshot();
          }
        } else if (res.status >= 400 && res.status < 500) {
          // Otros errores 4xx (400, 404): NUNCA reintentar en bucle
          this.retryAttempt = 0;
          this.quarantineSentChanges(serializedUpserts, deletedKeys, {
            code: String(errPayload?.code || `HTTP_${res.status}`),
            message: errMessage,
            statusCode: res.status,
            retryable: res.status !== 404,
          });
        } else {
          // Error 5xx: reintentar con espera exponencial acotada; al agotar intentos, pasar a "con error"
          this.retryAttempt += 1;
          if (!throwOnError && this.retryAttempt <= this.maxTransientRetries) {
            const delay =
              this.retryBackoffMs[Math.min(this.retryAttempt - 1, this.retryBackoffMs.length - 1)] ?? 5000;
            this.scheduleRetryTimer(delay);
          } else {
            this.quarantineSentChanges(serializedUpserts, deletedKeys, {
              code: `HTTP_${res.status}`,
              message:
                errMessage ||
                'No se pudieron guardar los cambios por un error temporal del servidor. Puede reintentar o descartar.',
              statusCode: res.status,
              retryable: true,
            });
          }
        }

        if (throwOnError) {
          throw flushErr;
        }
      }
    } catch (err: any) {
      const flushErr =
        err instanceof Error
          ? err
          : new Error('No se pudo conectar con el servidor para guardar los cambios en la base de datos.');
      this.lastFlushError = flushErr;

      if (throwOnError) {
        throw flushErr;
      }

      // Error de red transitorio: backoff exponencial acotado (nunca bucle infinito)
      this.retryAttempt += 1;
      if (this.retryAttempt <= this.maxTransientRetries) {
        const delay =
          this.retryBackoffMs[Math.min(this.retryAttempt - 1, this.retryBackoffMs.length - 1)] ?? 5000;
        this.scheduleRetryTimer(delay);
      } else {
        this.quarantineSentChanges(serializedUpserts, deletedKeys, {
          code: 'NETWORK_ERROR',
          message:
            'No se pudo conectar con el servidor tras varios intentos. Verifique su conexión y pulse Reintentar o Descartar.',
          retryable: true,
        });
      }
    } finally {
      this.isSyncingNow = false;
      this.ctx.emitListeners();
    }
  }

  public async retryFailedChange(id?: string): Promise<void> {
    const activeOrgId = this.ctx.getData()?.organization?.id || null;
    let releasedAny = false;

    if (id) {
      const entry = this.failedChanges.get(id);
      if (entry && entry.retryable) {
        if (!entry.originOrganizationId || !activeOrgId || entry.originOrganizationId === activeOrgId) {
          this.failedChanges.delete(id);
          releasedAny = true;
        }
      }
    } else {
      for (const [k, entry] of Array.from(this.failedChanges.entries())) {
        if (!entry.retryable) continue;
        if (!entry.originOrganizationId || !activeOrgId || entry.originOrganizationId === activeOrgId) {
          this.failedChanges.delete(k);
          releasedAny = true;
        }
      }
    }

    if (!releasedAny) return;
    this.retryAttempt = 0;
    this.ctx.emitListeners();
    await this.executeDeltaFlush(false);
  }

  public discardFailedChange(id?: string): void {
    const targets: SyncFailedChange[] = id
      ? this.failedChanges.has(id)
        ? [this.failedChanges.get(id)!]
        : []
      : Array.from(this.failedChanges.values());

    if (targets.length === 0) return;

    const data = this.ctx.getData() as any;
    const discardedEntityIds = new Set<string>();

    for (const entry of targets) {
      const { collection, recordKey } = entry;
      discardedEntityIds.add(recordKey);
      const prevSerialized = this.lastSyncedSnapshots.get(collection)?.get(recordKey);

      if (collection === 'organizationsList') {
        const list = [...this.ctx.getOrganizationsList()];
        const idx = list.findIndex((r) => getSyncRecordKey(collection, r) === recordKey);
        if (prevSerialized) {
          const restored = JSON.parse(prevSerialized);
          if (idx >= 0) list[idx] = restored;
          else list.push(restored);
        } else if (idx >= 0) {
          list.splice(idx, 1);
        }
        this.ctx.setOrganizationsList(list);
      } else if (Array.isArray(data?.[collection])) {
        const arr: any[] = [...data[collection]];
        const idx = arr.findIndex((r) => getSyncRecordKey(collection, r) === recordKey);
        if (prevSerialized) {
          const restored = JSON.parse(prevSerialized);
          if (idx >= 0) arr[idx] = restored;
          else arr.push(restored);
        } else if (idx >= 0) {
          arr.splice(idx, 1);
        }
        data[collection] = arr;
      }

      this.failedChanges.delete(entry.id);
      this.pendingOriginOrgByKey.delete(entry.id);
    }

    // Limpiar auditLogs locales aún no sincronizados asociados a las entidades descartadas
    if (discardedEntityIds.size > 0 && Array.isArray(data?.auditLogs)) {
      const auditSnap = this.lastSyncedSnapshots.get('auditLogs') || new Map<string, string>();
      data.auditLogs = data.auditLogs.filter((log: any) => {
        const logKey = getSyncRecordKey('auditLogs', log);
        if (!auditSnap.has(logKey) && log?.entityId && discardedEntityIds.has(String(log.entityId))) {
          this.pendingOriginOrgByKey.delete(makeCompoundKey('auditLogs', logKey));
          return false;
        }
        return true;
      });
    }

    this.retryAttempt = 0;
    this.ctx.saveToLocalStorageOnly();
    this.ctx.emitListeners();
  }

  /**
   * Limpia de forma atómica el estado en memoria, la cola pendiente y los reintentos
   * de la empresa saliente antes de cargar la empresa destino.
   */
  public prepareOrganizationSwitch(targetOrgId: string): { hadPendingChanges: boolean } {
    this.clearRetryTimer();
    this.retryAttempt = 0;
    this.deltaFlushScheduled = false;
    this.lastFlushError = null;

    const currentData = this.ctx.getData() as any;
    const prevOrgId = currentData?.organization?.id || null;
    const prevOrgName = currentData?.organization?.name || 'la empresa anterior';

    let pendingFromPrevOrg = 0;
    if (this.hasSyncedFromServer && prevOrgId && prevOrgId !== targetOrgId) {
      const { serializedUpserts, deletedKeys } = this.computeDeltaAgainstSynced();
      for (const [col, map] of serializedUpserts.entries()) {
        if (col === 'auditLogs') continue;
        pendingFromPrevOrg += map.size;
      }
      for (const [col, list] of deletedKeys.entries()) {
        if (col === 'auditLogs') continue;
        pendingFromPrevOrg += list.length;
      }
    }
    const failedCount = this.failedChanges.size;
    const hadPendingChanges = pendingFromPrevOrg > 0 || failedCount > 0;

    if (hadPendingChanges) {
      const total = pendingFromPrevOrg + failedCount;
      this.orgSwitchNotice = `Se descartaron ${total} cambio(s) sin sincronizar de ${prevOrgName} al cambiar de empresa para proteger el aislamiento de datos.`;
    } else {
      this.orgSwitchNotice = null;
    }

    this.failedChanges.clear();
    this.pendingOriginOrgByKey.clear();
    this.lastSyncedSnapshots.clear();
    this.hasSyncedFromServer = false;
    this.serverPermissionsVersion = null;
    this.lastSyncedActiveOrgId = null;

    // Limpiar en memoria todas las colecciones por empresa para no filtrar datos ni reenviar cambios viejos
    for (const col of ORG_SCOPED_RESET_COLLECTIONS) {
      if (Array.isArray(currentData?.[col])) {
        currentData[col] = [];
      }
    }
    currentData.branchReceiptSequences = {};
    currentData.orgEntitySequences = {};

    const targetOrg = this.ctx.getOrganizationsList().find((o) => o.id === targetOrgId);
    if (targetOrg) {
      currentData.organization = targetOrg;
    }

    this.mutationEpoch += 1;
    this.ctx.saveToLocalStorageOnly();
    this.ctx.emitListeners();
    return { hadPendingChanges };
  }

  public scheduleDeltaFlush(): void {
    const actor = this.ctx.getCurrentActor();
    const token = this.ctx.getSessionToken();
    if (typeof fetch === 'undefined' || (!actor && !token)) {
      return;
    }
    if (!this.hasSyncedFromServer) {
      return;
    }
    if (this.deltaFlushScheduled) return;
    this.deltaFlushScheduled = true;

    const runFlush = () => {
      if (!this.deltaFlushScheduled) return;
      this.deltaFlushScheduled = false;
      this.deltaFlushQueue = this.deltaFlushQueue
        .then(async () => {
          await this.executeDeltaFlush(false);
        })
        .catch(() => {});
    };

    if (typeof queueMicrotask === 'function') {
      queueMicrotask(runFlush);
    } else {
      Promise.resolve().then(runFlush);
    }
  }

  public async flushPendingSync(): Promise<void> {
    if (!this.hasSyncedFromServer) return;
    await Promise.resolve();
    await this.deltaFlushQueue;
    if (this.computeDeltaAgainstSynced().hasChanges) {
      this.deltaFlushQueue = this.deltaFlushQueue
        .then(() => this.executeDeltaFlush(false))
        .catch(() => {});
      await this.deltaFlushQueue;
    }
  }

  public async flushPendingSyncStrict(): Promise<void> {
    const actor = this.ctx.getCurrentActor();
    const token = this.ctx.getSessionToken();
    if (typeof fetch === 'undefined' || (!actor && !token) || !this.hasSyncedFromServer) {
      return;
    }

    this.clearRetryTimer();
    this.deltaFlushScheduled = false;
    this.lastFlushError = null;
    await this.deltaFlushQueue;

    if (this.computeDeltaAgainstSynced().hasChanges) {
      let strictError: Error | null = null;
      this.deltaFlushQueue = this.deltaFlushQueue
        .then(async () => {
          try {
            await this.executeDeltaFlush(true);
          } catch (err: any) {
            strictError = err instanceof Error ? err : new Error(String(err || 'Error al sincronizar cambios.'));
          }
        })
        .catch(() => {});
      await this.deltaFlushQueue;
      if (strictError) {
        throw strictError;
      }
    } else if (this.lastFlushError) {
      const err = this.lastFlushError;
      this.lastFlushError = null;
      throw err;
    }
  }

  public async syncFromServer(forceFull = false): Promise<boolean> {
    try {
      if (typeof fetch === 'undefined') return false;
      const actor = this.ctx.getCurrentActor();
      const token = this.ctx.getSessionToken();
      if (!actor && !token) return false;

      if (this.hasSyncedFromServer && !forceFull) {
        await Promise.resolve();
        await this.deltaFlushQueue;
        // Solo vaciar cambios válidos pendientes (los registros en cuarentena ya quedan excluidos)
        if (this.retryTimer === null && this.computeDeltaAgainstSynced().hasChanges) {
          this.deltaFlushQueue = this.deltaFlushQueue.then(() => this.executeDeltaFlush()).catch(() => {});
          await this.deltaFlushQueue;
        }
      }

      const epochBeforeGet = this.mutationEpoch;
      const requestedOrgId = this.ctx.getData()?.organization?.id || '';
      const baseUrl = getApiBaseUrl();
      const headers: Record<string, string> = {};
      if (token && !token.startsWith('httpOnly_')) {
        headers.Authorization = `Bearer ${token}`;
      }
      const query = new URLSearchParams({ auditLimit: '100' });
      if (actor?.role === 'SUPER_ADMIN' && requestedOrgId) {
        query.set('organizationId', requestedOrgId);
        if (!forceFull && this.lastSyncedActiveOrgId) {
          query.set('sinceOrgId', this.lastSyncedActiveOrgId);
        }
      }
      if (!forceFull && this.hasSyncedFromServer && Number.isFinite(this.serverStateVersion)) {
        query.set('sinceVersion', String(this.serverStateVersion));
        if (this.serverPermissionsVersion !== null) {
          query.set('sincePermVersion', String(this.serverPermissionsVersion));
        }
      }
      const res = await fetch(`${baseUrl}/api/db/state?${query.toString()}`, {
        method: 'GET',
        credentials: 'include',
        headers,
      });
      if (res.ok) {
        const payload = await res.json();
        // Descartar respuestas obsoletas si hubo una mutación o cambio de empresa mientras la petición viajaba
        if (this.mutationEpoch !== epochBeforeGet) {
          return false;
        }
        if (payload?.unchanged === true) {
          if (typeof payload.stateVersion === 'number' && Number.isFinite(payload.stateVersion)) {
            this.serverStateVersion = payload.stateVersion;
          }
          if (typeof payload.permissionsVersion === 'number' && Number.isFinite(payload.permissionsVersion)) {
            this.serverPermissionsVersion = payload.permissionsVersion;
          }
          if (typeof payload.cashRequireOpenShift === 'boolean') {
            const changed = this.cashRequireOpenShift !== payload.cashRequireOpenShift;
            this.cashRequireOpenShift = payload.cashRequireOpenShift;
            if (changed) this.ctx.emitListeners();
          }
          return true;
        }
        if (payload && payload.data && payload.organizationsList && Array.isArray(payload.organizationsList)) {
          const prevActiveOrgId = this.ctx.getData()?.organization?.id;
          const isSuperAdminActor = actor?.role === 'SUPER_ADMIN';

          this.ctx.setData(payload.data);
          this.ctx.setOrganizationsList(payload.organizationsList);
          if (typeof payload.permissionsVersion === 'number' && Number.isFinite(payload.permissionsVersion)) {
            this.serverPermissionsVersion = payload.permissionsVersion;
          }
          if (typeof payload.cashRequireOpenShift === 'boolean') {
            this.cashRequireOpenShift = payload.cashRequireOpenShift;
          }
          const data = this.ctx.getData();
          const orgsList = this.ctx.getOrganizationsList();

          const defaultSeed = generateInitialSeedData();
          if (!Array.isArray(data.insurancePlans)) {
            data.insurancePlans = defaultSeed.insurancePlans || [];
          }
          if (!Array.isArray(data.planServicePrices)) {
            data.planServicePrices = defaultSeed.planServicePrices || [];
          }
          if (!Array.isArray(data.insuranceClaims)) {
            data.insuranceClaims = defaultSeed.insuranceClaims || [];
          }
          if (data.patients && Array.isArray(data.patients)) {
            data.patients.forEach((p: any) => {
              if (!p.modality) {
                p.modality = 'PARTICULAR';
                p.insurancePlanId = null;
                p.insuranceMemberNumber = null;
              }
            });
          }
          ensurePayrollIntegrity(data);

          const preferredActiveId =
            isSuperAdminActor && prevActiveOrgId ? prevActiveOrgId : data.organization?.id;
          const matched =
            orgsList.find((o) => o.id === preferredActiveId) ||
            orgsList.find((o) => o.id === data.organization?.id);
          if (matched) {
            data.organization = matched;
          } else if (orgsList.length > 0) {
            data.organization = orgsList[0];
          }

          // Resolver automáticamente elementos en cuarentena si el servidor ya los contiene o si pertenecen a otra empresa
          const finalOrgId = data.organization?.id || null;
          for (const [k, failed] of Array.from(this.failedChanges.entries())) {
            if (failed.originOrganizationId && finalOrgId && failed.originOrganizationId !== finalOrgId) {
              this.failedChanges.delete(k);
              continue;
            }
            const colArr = this.getCollectionArray(failed.collection);
            if (colArr.some((row) => getSyncRecordKey(failed.collection, row) === failed.recordKey)) {
              this.failedChanges.delete(k);
            }
          }

          this.hasSyncedFromServer = true;
          this.commitSyncedSnapshot(Number(payload.stateVersion) || this.serverStateVersion);
          this.ctx.saveToLocalStorageOnly();
          this.ctx.emitListeners();
          return true;
        }
      }
    } catch {
      // Fallback a almacenamiento local si el backend no responde
    }
    return false;
  }

  public applyAuthoritativeUpserts(upserts: Record<string, any[]>, stateVersion?: number): void {
    const data = this.ctx.getData() as any;
    if (!data || !upserts || typeof upserts !== 'object') return;

    const prependCollections = new Set([
      'auditLogs',
      'patients',
      'employees',
      'appointments',
      'payments',
      'cashMovements',
      'cashRegisters',
      'generatedCommissions',
    ]);

    for (const [col, items] of Object.entries(upserts)) {
      if (!Array.isArray(items) || items.length === 0) continue;
      if (col === 'organizationsList') {
        const list = [...this.ctx.getOrganizationsList()];
        for (const item of items) {
          const key = getSyncRecordKey(col, item);
          if (!key) continue;
          const idx = list.findIndex((r) => getSyncRecordKey(col, r) === key);
          if (idx >= 0) list[idx] = item;
          else list.push(item);
        }
        this.ctx.setOrganizationsList(list);
      } else {
        if (!Array.isArray(data[col])) {
          data[col] = [];
        }
        const arr: any[] = data[col];
        for (const item of items) {
          const key = getSyncRecordKey(col, item);
          if (!key) continue;
          const idx = arr.findIndex((r) => getSyncRecordKey(col, r) === key);
          if (idx >= 0) {
            arr[idx] = item;
          } else if (prependCollections.has(col)) {
            arr.unshift(item);
          } else {
            arr.push(item);
          }
        }
      }

      let colSnap = this.lastSyncedSnapshots.get(col);
      if (!colSnap) {
        colSnap = new Map<string, string>();
        this.lastSyncedSnapshots.set(col, colSnap);
      }
      for (const item of items) {
        const key = getSyncRecordKey(col, item);
        if (key) {
          colSnap.set(key, JSON.stringify(item));
          const compound = makeCompoundKey(col, key);
          this.failedChanges.delete(compound);
          this.pendingOriginOrgByKey.delete(compound);
        }
      }
    }

    if (typeof stateVersion === 'number' && Number.isFinite(stateVersion)) {
      this.serverStateVersion = stateVersion;
    }
    this.hasSyncedFromServer = true;
    this.bumpMutationEpoch();
    this.ctx.saveToLocalStorageOnly();
    this.ctx.emitListeners();
  }

  public applyServerSeedState(serverData: SeedDataResult, serverOrganizationsList: any[], stateVersion?: number): void {
    if (!serverData || !Array.isArray(serverOrganizationsList)) return;
    this.clearRetryTimer();
    this.retryAttempt = 0;
    this.failedChanges.clear();
    this.pendingOriginOrgByKey.clear();
    this.orgSwitchNotice = null;
    this.ctx.setData(serverData);
    this.ctx.setOrganizationsList(serverOrganizationsList);
    this.ctx.revokedUserSessions.clear();
    this.hasSyncedFromServer = true;
    this.commitSyncedSnapshot(stateVersion);
    this.ctx.saveToLocalStorageOnly();
    this.ctx.emitListeners();
  }

  public async resetToSeedFromServer(
    sessionToken?: string | null,
    actor?: BackendActorContext | null
  ): Promise<{ success: boolean; error?: string }> {
    const token = sessionToken || this.ctx.getSessionToken();
    const effectiveActor = actor || this.ctx.getCurrentActor();
    if (!token && !effectiveActor) {
      throw new Error('401 No autorizado: Se requiere sesión activa de Super Administrador.');
    }

    const baseUrl = getApiBaseUrl();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token && !token.startsWith('httpOnly_')) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(`${baseUrl}/api/db/reset-seed`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({}),
    });

    const payload = await res.json().catch(() => ({}));
    if (!res.ok || !payload.success) {
      throw new Error(
        payload.error ||
          (res.status === 401
            ? '401 No autorizado: Sesión inválida o expirada.'
            : '403 Prohibido: Solo el Super Administrador puede restaurar los datos iniciales de prueba.')
      );
    }

    if (payload.data && Array.isArray(payload.organizationsList)) {
      this.applyServerSeedState(payload.data, payload.organizationsList, Number(payload.stateVersion) || undefined);
    } else {
      await this.syncFromServer();
    }

    return { success: true };
  }
}
