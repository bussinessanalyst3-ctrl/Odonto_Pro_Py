import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { StoreSyncEngine } from '../src/db/store/syncEngine.ts';
import type { StoreContext } from '../src/db/store/types.ts';
import { generateInitialSeedData } from '../src/db/seeds/initial-seed.ts';

async function apiRequest(
  baseUrl: string,
  endpoint: string,
  opts: { method?: string; body?: string; headers?: Record<string, string>; cookie?: string } = {}
) {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (opts.cookie) {
    headers['Cookie'] = opts.cookie;
  }
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-json response
  }
  const setCookie = res.headers.get('set-cookie');
  const sidMatch = setCookie?.match(/odontopro_sid=([^;]+)/);
  return {
    status: res.status,
    json,
    text,
    sidCookie: sidMatch ? `odontopro_sid=${sidMatch[1]}` : '',
  };
}

function createMockStoreContext(initialData: any, initialOrgs: any[], actor: any, token: string) {
  let data = initialData;
  let organizationsList = initialOrgs;
  let listenerCalls = 0;

  const ctx: StoreContext = {
    getData: () => data,
    setData: (next) => {
      data = next;
    },
    getOrganizationsList: () => organizationsList,
    setOrganizationsList: (nextList) => {
      organizationsList = nextList;
    },
    revokedUserSessions: new Map<string, number>(),
    getEffectiveActor: () => actor,
    getCurrentActor: () => actor,
    getSessionToken: () => token,
    notify: () => {
      listenerCalls += 1;
    },
    saveToStorage: () => {},
    saveToLocalStorageOnly: () => {},
    emitListeners: () => {
      listenerCalls += 1;
    },
    addAuditLog: () => null,
    revokeUserSessions: () => false,
    findUserByEmailOrUsername: () => null,
    getBranches: () => data.branches || [],
    getBranchSettings: () => null,
    getNextReceiptNumber: () => '001-001-0000001',
    getNextInvoiceNumber: () => '',
    getNextQuoteNumber: () => 'PRE-0001',
    addCashMovement: () => null,
    addTreatment: () => null,
    recordPatientBranchVisit: () => {},
  };

  return {
    ctx,
    getListenerCalls: () => listenerCalls,
  };
}

test('Servidor POST /api/db/delta — FK inexistente (422 sin bloquear válidos), cross-tenant (404), orden paciente→tratamiento, monitor y multi-switch SUPER_ADMIN', async () => {
  const prevDataDir = process.env.DATA_DIR;
  const prevNodeEnv = process.env.NODE_ENV;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-delta-fk-'));
  process.env.DATA_DIR = tmpDir;
  process.env.NODE_ENV = 'production';

  const { createConfiguredApp } = await import('../server.ts');
  const { getServerDbState } = await import('../server/stateStore.ts');
  const { createPbkdf2Hash } = await import('../server/crypto.ts');
  const { getOwnerSystemHealth, clearHealthMonitorStateForTests } = await import('../server/healthMonitor.ts');

  clearHealthMonitorStateForTests();

  const app = await createConfiguredApp({ skipFrontend: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const state = getServerDbState();
    const orgA = state.data.organization.id;
    const branchA = state.data.branches[0].id;

    // Configurar SUPER_ADMIN
    const superPass = 'SuperDelta#2026';
    const superHash = createPbkdf2Hash(superPass);
    const superAdmin = state.data.users.find((u: any) => u.roleId === 'SUPER_ADMIN');
    superAdmin.passwordHash = superHash.hash;
    superAdmin.passwordSalt = superHash.salt;
    superAdmin.passwordIterations = superHash.iterations;

    // Crear Org B + sucursal + admin + paciente exclusivo de Org B
    const orgB = '40f3ffdb-6306-4f89-a08b-e31435c8d76b';
    const branchB = 'branch-garcia-01';
    state.organizationsList.push({
      id: orgB,
      code: 'ORG-GARCIA',
      name: 'GARCÍA',
      legalName: 'Clínica Odontológica GARCÍA S.A.',
      taxId: '50554204-8',
      currency: 'PYG',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    });
    state.data.branches.push({
      id: branchB,
      organizationId: orgB,
      code: 'SUC-G1',
      name: 'Casa Central GARCÍA',
      city: 'Asunción',
      status: 'ACTIVE',
    });

    const adminAPass = 'AdminADelta#2026';
    const adminAHash = createPbkdf2Hash(adminAPass);
    const adminAId = 'user-admin-delta-a';
    state.data.users.push({
      id: adminAId,
      organizationId: orgA,
      roleId: 'ADMIN_ORGANIZACION',
      firstName: 'Admin',
      lastName: 'OrgA',
      email: 'admin.delta.a@odontopro.com.py',
      username: 'admin.delta.a',
      passwordHash: adminAHash.hash,
      passwordSalt: adminAHash.salt,
      passwordIterations: adminAHash.iterations,
      status: 'ACTIVE',
      permissionsVersion: 1,
    });
    state.data.userBranches.push({ userId: adminAId, branchId: branchA, isDefault: true });

    const patBId = 'pat-garcia-secret-01';
    state.data.patients.push({
      id: patBId,
      organizationId: orgB,
      primaryBranchId: branchB,
      firstName: 'Paciente',
      lastName: 'SecretoGarcia',
      documentNumber: '9988776',
      status: 'ACTIVE',
    });

    // Totales base antes de las pruebas
    const initialPatientsCount = state.data.patients.length;
    const initialTreatmentsCount = state.data.treatments.length;
    const initialQuotesCount = state.data.quotes.length;
    const initialPaymentsSum = (state.data.payments || []).reduce(
      (acc: number, p: any) => acc + (p.status !== 'ANULADO' ? Number(p.amount) || 0 : 0),
      0
    );

    // Login Admin A y SUPER_ADMIN
    const loginAdminA = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'admin.delta.a@odontopro.com.py', password: adminAPass }),
    });
    assert.equal(loginAdminA.status, 200);
    const cookieA = loginAdminA.sidCookie;

    const loginSuper = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: superAdmin.email, password: superPass }),
    });
    assert.equal(loginSuper.status, 200);
    const cookieSuper = loginSuper.sidCookie;

    // -------------------------------------------------------------------------
    // 1. Tratamiento con patientId inexistente -> 422 claro, SIN 500, NO bloquea registro válido del mismo lote
    // -------------------------------------------------------------------------
    const validSvcId = 'svc-valid-in-mixed-batch';
    const badTreatId = 'treat-missing-patient-01';
    const badAuditId = 'audit-for-bad-treat-01';
    const missingPatientId = '00000000-0000-4000-8000-000000000999';

    const mixedRes = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        upserts: {
          services: [
            {
              id: validSvcId,
              organizationId: orgA,
              category: 'PREVENTIVO',
              code: 'SRV-MIX-01',
              name: 'Control Preventivo Válido',
              basePrice: 150000,
              defaultDurationMin: 30,
              status: 'ACTIVE',
            },
          ],
          treatments: [
            {
              id: badTreatId,
              organizationId: orgA,
              branchId: branchA,
              patientId: missingPatientId,
              title: 'Limpieza con paciente ausente',
              totalAmount: 250000,
              paidAmount: 0,
              balanceDue: 250000,
              status: 'PLANIFICADO',
            },
          ],
          auditLogs: [
            {
              id: badAuditId,
              organizationId: orgA,
              action: 'CREATE',
              entity: 'TREATMENT',
              entityId: badTreatId,
              description: 'Audit acompañante de tratamiento rechazado',
              createdAt: new Date().toISOString(),
            },
          ],
        },
        deletes: {},
      }),
    });

    assert.equal(mixedRes.status, 422, 'Debe devolver HTTP 422 y nunca 500 ante patient_id inexistente');
    assert.equal(mixedRes.json.code, 'REFERENCIA_INEXISTENTE');
    assert.equal(mixedRes.json.partialCommit, true);
    assert.equal(mixedRes.json.module, 'treatments');
    assert.equal(mixedRes.json.collection, 'treatments');
    assert.equal(mixedRes.json.recordId, badTreatId);
    assert.match(mixedRes.json.error, /paciente no está sincronizado/i);
    assert.ok(Array.isArray(mixedRes.json.saved?.services) && mixedRes.json.saved.services.includes(validSvcId));
    assert.equal(mixedRes.json.rejected.length, 1);

    // El servicio válido SÍ quedó persistido, el tratamiento roto y su auditLog NO
    assert.ok(state.data.services.some((s: any) => s.id === validSvcId), 'El registro válido del mismo lote debe guardarse');
    assert.ok(!state.data.treatments.some((t: any) => t.id === badTreatId), 'El tratamiento roto no debe guardarse');
    assert.ok(!state.data.auditLogs.some((l: any) => l.id === badAuditId), 'El auditLog acompañante no debe guardarse');

    // También probar lote con SOLO un tratamiento con paciente inexistente
    const onlyBadRes = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        upserts: {
          treatments: [
            {
              id: 'treat-missing-only-02',
              organizationId: orgA,
              branchId: branchA,
              patientId: missingPatientId,
              title: 'Solo tratamiento roto',
              totalAmount: 180000,
              paidAmount: 0,
              balanceDue: 180000,
              status: 'PLANIFICADO',
            },
          ],
        },
        deletes: {},
      }),
    });
    assert.equal(onlyBadRes.status, 422);
    assert.equal(onlyBadRes.json.partialCommit, false);
    assert.equal(onlyBadRes.json.code, 'REFERENCIA_INEXISTENTE');

    // -------------------------------------------------------------------------
    // 2. Tratamiento con patientId de OTRA empresa -> 404 sin revelar datos de la otra empresa
    // -------------------------------------------------------------------------
    const crossTenantRes = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        upserts: {
          treatments: [
            {
              id: 'treat-cross-tenant-01',
              organizationId: orgA,
              branchId: branchA,
              patientId: patBId,
              title: 'Intento cross-tenant',
              totalAmount: 300000,
              paidAmount: 0,
              balanceDue: 300000,
              status: 'PLANIFICADO',
            },
          ],
        },
        deletes: {},
      }),
    });
    assert.equal(crossTenantRes.status, 404, 'Referencia a paciente de otra empresa debe rechazarse con 404');
    assert.ok(!crossTenantRes.text.includes('GARCÍA'), 'No debe filtrar nombre de la otra empresa');
    assert.ok(!crossTenantRes.text.includes('SecretoGarcia'), 'No debe filtrar datos clínicos de la otra empresa');
    assert.ok(!crossTenantRes.text.includes(patBId), 'No debe filtrar el ID de la otra empresa');
    assert.ok(!state.data.treatments.some((t: any) => t.id === 'treat-cross-tenant-01'));

    // -------------------------------------------------------------------------
    // 3. Paciente nuevo + tratamiento nuevo en el MISMO lote -> se guardan en orden (patients antes que treatments)
    // -------------------------------------------------------------------------
    const newPatId = 'pat-same-batch-01';
    const newTreatId = 'treat-same-batch-01';
    const sameBatchRes = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        upserts: {
          // Deliberadamente colocamos treatments ANTES que patients en el JSON para probar orden del servidor
          treatments: [
            {
              id: newTreatId,
              organizationId: orgA,
              branchId: branchA,
              patientId: newPatId,
              title: 'Endodoncia en mismo lote',
              totalAmount: 450000,
              paidAmount: 0,
              balanceDue: 450000,
              status: 'EN_PROGRESO',
            },
          ],
          patients: [
            {
              id: newPatId,
              organizationId: orgA,
              primaryBranchId: branchA,
              firstName: 'Lucía',
              lastName: 'Benítez',
              documentNumber: '4567891',
              status: 'ACTIVE',
            },
          ],
        },
        deletes: {},
      }),
    });
    assert.equal(sameBatchRes.status, 200, 'Paciente + tratamiento en el mismo lote deben guardarse correctamente');
    assert.equal(sameBatchRes.json.success, true);
    assert.ok(state.data.patients.some((p: any) => p.id === newPatId));
    assert.ok(state.data.treatments.some((t: any) => t.id === newTreatId && t.patientId === newPatId));

    // -------------------------------------------------------------------------
    // 4. Monitor de Salud registra los 422 como "conflict" separados de fallos 5xx
    // -------------------------------------------------------------------------
    const health = await getOwnerSystemHealth({ fresh: false });
    const treatmentsMod = health.modules.find((m) => m.id === 'treatments');
    assert.ok(treatmentsMod);
    assert.equal(treatmentsMod.errors24h, 0, 'Los conflictos 422 no deben inflar errores 5xx');
    assert.equal(treatmentsMod.status, 'green', 'Un conflicto de datos 422 no debe poner en rojo el semáforo de servidor');
    assert.ok((treatmentsMod.conflicts24h || 0) >= 2, 'Debe contabilizar los conflictos 422 en conflicts24h');
    assert.ok((health.summary.totalConflicts24h || 0) >= 2);
    const conflictEv = health.summary.recentErrors.find(
      (e) => e.source === 'conflict' && e.statusCode === 422 && e.errorCode === 'REFERENCIA_INEXISTENTE'
    );
    assert.ok(conflictEv, 'El monitor debe listar el conflicto 422 con su código real');

    // -------------------------------------------------------------------------
    // 5. SUPER_ADMIN cambia de empresa varias veces seguidas sin perder sesión ni mezclar datos
    // -------------------------------------------------------------------------
    for (const targetOrgId of [orgB, orgA, orgB, orgA, orgB]) {
      const stateRes = await apiRequest(
        baseUrl,
        `/api/db/state?organizationId=${encodeURIComponent(targetOrgId)}`,
        { cookie: cookieSuper }
      );
      assert.equal(stateRes.status, 200);
      assert.equal(stateRes.json.data.organization.id, targetOrgId);
      assert.ok(
        stateRes.json.data.users.every((u: any) => u.organizationId === targetOrgId),
        'Los usuarios devueltos deben pertenecer únicamente a la empresa seleccionada'
      );

      // La sesión del SUPER_ADMIN sigue completamente vigente tras cada cambio
      const permRes = await apiRequest(baseUrl, '/api/auth/permissions-version', {
        cookie: cookieSuper,
      });
      assert.equal(permRes.status, 200);
      assert.equal(permRes.json.role, 'SUPER_ADMIN');
    }

    // -------------------------------------------------------------------------
    // 6. Verificar integridad de totales y conteos existentes
    // -------------------------------------------------------------------------
    assert.equal(state.data.patients.length, initialPatientsCount + 1);
    assert.equal(state.data.treatments.length, initialTreatmentsCount + 1);
    assert.equal(state.data.quotes.length, initialQuotesCount);
    const finalPaymentsSum = (state.data.payments || []).reduce(
      (acc: number, p: any) => acc + (p.status !== 'ANULADO' ? Number(p.amount) || 0 : 0),
      0
    );
    assert.equal(finalPaymentsSum, initialPaymentsSum);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Cliente StoreSyncEngine — Sin reintentos infinitos en 422/500, cuarentena no bloqueante, Reintentar/Descartar y limpieza al cambiar de empresa', async () => {
  const originalFetch = globalThis.fetch;

  try {
    // -------------------------------------------------------------------------
    // A) Error 422 parcial: NO reintenta, confirma válidos, cuarentena el fallido, Descartar lo revierte
    // -------------------------------------------------------------------------
    const seed = generateInitialSeedData();
    const orgA = seed.organization;
    const orgB = {
      ...orgA,
      id: 'org-garcia-client-test',
      code: 'ORG-GARCIA',
      name: 'GARCÍA',
    };
    const actor = { userId: seed.users[0].id, role: 'SUPER_ADMIN', organizationId: orgA.id };
    const { ctx } = createMockStoreContext(seed, [orgA, orgB], actor, 'test-token-1');
    const engine = new StoreSyncEngine(ctx);
    engine.hasSyncedFromServer = true;
    engine.commitSyncedSnapshot(10);

    let deltaCalls = 0;
    const seenPayloads: any[] = [];
    globalThis.fetch = (async (_url: any, init: any) => {
      deltaCalls += 1;
      const body = JSON.parse(String(init?.body || '{}'));
      seenPayloads.push(body);

      if (deltaCalls === 1) {
        return new Response(
          JSON.stringify({
            success: false,
            partialCommit: true,
            stateVersion: 11,
            code: 'REFERENCIA_INEXISTENTE',
            module: 'treatments',
            collection: 'treatments',
            recordId: 'treat-orphan-client',
            field: 'patientId',
            error:
              'No se pudo guardar el tratamiento: el paciente no está sincronizado. Verifique el paciente e intente nuevamente.',
            saved: { services: ['svc-good-client'] },
            deleted: {},
            rejected: [
              {
                collection: 'treatments',
                module: 'treatments',
                recordId: 'treat-orphan-client',
                field: 'patientId',
                code: 'REFERENCIA_INEXISTENTE',
                message:
                  'No se pudo guardar el tratamiento: el paciente no está sincronizado. Verifique el paciente e intente nuevamente.',
              },
            ],
          }),
          { status: 422, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({ success: true, stateVersion: 12 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as any;

    seed.services.push({
      id: 'svc-good-client',
      organizationId: orgA.id,
      category: 'GENERAL',
      code: 'S-OK',
      name: 'Consulta Válida',
      description: '',
      defaultDurationMin: 30,
      basePrice: 120000,
      status: 'ACTIVE',
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);
    seed.treatments.push({
      id: 'treat-orphan-client',
      organizationId: orgA.id,
      branchId: seed.branches[0].id,
      patientId: 'missing-pat-999',
      title: 'Tratamiento sin paciente',
      totalAmount: 200000,
      paidAmount: 0,
      balanceDue: 200000,
      status: 'PLANIFICADO',
    } as any);
    engine.bumpMutationEpoch();

    await engine.executeDeltaFlush(false);

    assert.equal(deltaCalls, 1, 'Ante 422 no debe reintentar automáticamente');
    const statusAfter422 = engine.getSyncStatus();
    assert.equal(statusAfter422.failedChanges.length, 1);
    assert.equal(statusAfter422.failedChanges[0].id, 'treatments:treat-orphan-client');
    assert.match(statusAfter422.failedChanges[0].message, /paciente no está sincronizado/i);

    // Nuevo cambio válido posterior NO queda bloqueado por el tratamiento en cuarentena
    seed.services.push({
      id: 'svc-second-valid',
      organizationId: orgA.id,
      category: 'GENERAL',
      code: 'S-OK-2',
      name: 'Segundo Servicio Válido',
      description: '',
      defaultDurationMin: 30,
      basePrice: 90000,
      status: 'ACTIVE',
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);
    engine.bumpMutationEpoch();
    await engine.executeDeltaFlush(false);

    assert.equal(deltaCalls, 2);
    assert.ok(seenPayloads[1].upserts.services?.some((s: any) => s.id === 'svc-second-valid'));
    assert.equal(seenPayloads[1].upserts.treatments, undefined, 'El registro en cuarentena no debe reenviarse solo');

    // Descartar el registro fallido lo remueve de memoria y limpia el banner
    engine.discardFailedChange('treatments:treat-orphan-client');
    assert.equal(engine.getSyncStatus().failedChanges.length, 0);
    assert.ok(!seed.treatments.some((t: any) => t.id === 'treat-orphan-client'));

    // -------------------------------------------------------------------------
    // B) Error 500 transitorio: reintenta con backoff acotado y SE DETIENE (no bucle infinito),
    //    y luego permite Reintentar manualmente cuando el servidor se recupera
    // -------------------------------------------------------------------------
    engine.maxTransientRetries = 2;
    engine.retryBackoffMs = [15, 25];

    let serverDown = true;
    let attempts500 = 0;
    globalThis.fetch = (async () => {
      attempts500 += 1;
      if (serverDown) {
        return new Response(JSON.stringify({ error: 'Error interno temporal' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ success: true, stateVersion: 13 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as any;

    seed.services.push({
      id: 'svc-retry-test',
      organizationId: orgA.id,
      category: 'GENERAL',
      code: 'S-RET',
      name: 'Servicio Reintento Acotado',
      description: '',
      defaultDurationMin: 30,
      basePrice: 100000,
      status: 'ACTIVE',
      createdAt: new Date(),
      updatedAt: new Date(),
    } as any);
    engine.bumpMutationEpoch();

    await engine.executeDeltaFlush(false);
    // Esperar que corran los 2 reintentos con backoff (15ms + 25ms) y confirmar que se detiene
    await new Promise((r) => setTimeout(r, 150));

    assert.equal(attempts500, 3, 'Debe hacer 1 intento inicial + 2 reintentos máximos y detenerse');
    const statusAfter500 = engine.getSyncStatus();
    assert.equal(statusAfter500.failedChanges.length, 1);
    assert.equal(statusAfter500.failedChanges[0].code, 'HTTP_500');

    // Recuperar servidor y pulsar Reintentar
    serverDown = false;
    await engine.retryFailedChange('services:svc-retry-test');
    assert.equal(attempts500, 4);
    assert.equal(engine.getSyncStatus().failedChanges.length, 0);

    // -------------------------------------------------------------------------
    // C) Cambio de empresa limpia estado en memoria, cola pendiente y bloquea envío cross-org
    // -------------------------------------------------------------------------
    seed.patients.push({
      id: 'pat-pending-org-a',
      organizationId: orgA.id,
      primaryBranchId: seed.branches[0].id,
      firstName: 'Pendiente',
      lastName: 'OrgA',
      documentNumber: '1122334',
      status: 'ACTIVE',
    } as any);
    engine.bumpMutationEpoch();

    const prep = engine.prepareOrganizationSwitch(orgB.id);
    assert.equal(prep.hadPendingChanges, true, 'Debe detectar cambios pendientes de la empresa saliente');
    assert.equal(ctx.getData().organization.id, orgB.id);
    assert.equal(ctx.getData().patients.length, 0, 'Debe limpiar pacientes en memoria de la empresa anterior');
    assert.equal(ctx.getData().treatments.length, 0, 'Debe limpiar tratamientos en memoria de la empresa anterior');
    assert.equal(engine.hasSyncedFromServer, false);
    assert.ok(engine.getSyncStatus().orgSwitchNotice, 'Debe avisar al usuario que se limpiaron cambios pendientes');

    // Simular hidratación de Org B y verificar bloqueo por empresa de origen si se inyectara un registro ajeno
    engine.hasSyncedFromServer = true;
    engine.commitSyncedSnapshot(20);
    ctx.getData().treatments.push({
      id: 'treat-stray-org-a',
      organizationId: orgA.id,
      branchId: 'branch-a',
      patientId: 'pat-a',
      title: 'Residual de Org A',
      totalAmount: 100000,
      paidAmount: 0,
      balanceDue: 100000,
      status: 'PLANIFICADO',
    } as any);

    const deltaCheck = engine.computeDeltaAgainstSynced();
    assert.equal(deltaCheck.hasChanges, false, 'Un registro etiquetado con otra empresa nunca debe enviarse');
    assert.equal(deltaCheck.orgMismatchDetected, true);
    assert.equal(engine.getSyncStatus().failedChanges[0]?.code, 'EMPRESA_CAMBIADA');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
