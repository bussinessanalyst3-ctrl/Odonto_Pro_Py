import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { getTodayAsuncionISO } from '../src/config/appBrand.ts';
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

test('Etapa 1 — Caja Obligatoria: flag apagada por defecto, bloqueo 409 CAJA_CERRADA (incluido SUPER_ADMIN y /api/db/delta), sucursales, inmutabilidad y reversión en turno abierto', async () => {
  const prevFlag = process.env.CASH_REQUIRE_OPEN_SHIFT;
  delete process.env.CASH_REQUIRE_OPEN_SHIFT; // Apagada por defecto

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-cash-guard-'));
  process.env.DATA_DIR = tmpDir;
  process.env.NODE_ENV = 'production';
  delete process.env.DATABASE_URL;

  const { createConfiguredApp } = await import('../server.ts');
  const { getServerDbState } = await import('../server/stateStore.ts');
  const { createPbkdf2Hash } = await import('../server/crypto.ts');

  const app = await createConfiguredApp({ skipFrontend: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const serverState = getServerDbState();
    const superPass = 'SuperCash#2026';
    const superHash = createPbkdf2Hash(superPass);
    const superAdmin = serverState.data.users.find((u: any) => u.roleId === 'SUPER_ADMIN');
    superAdmin.passwordHash = superHash.hash;
    superAdmin.passwordSalt = superHash.salt;
    superAdmin.passwordIterations = superHash.iterations;

    const orgId = serverState.data.organization.id;
    const branchA = serverState.data.branches[0];
    let branchB = serverState.data.branches[1];
    if (!branchB) {
      branchB = {
        id: crypto.randomUUID(),
        organizationId: orgId,
        name: 'Sucursal Villa Morra',
        code: 'VM-02',
        city: 'Asunción',
        address: 'Av. Mariscal López 1234',
        phone: '+595 21 600 100',
        status: 'ACTIVE',
        isMain: false,
        createdAt: new Date().toISOString(),
      };
      serverState.data.branches.push(branchB);
    }

    // Sembrar paciente de prueba si no hay pacientes en el seed limpio
    let patient = serverState.data.patients[0];
    if (!patient) {
      patient = {
        id: crypto.randomUUID(),
        organizationId: orgId,
        primaryBranchId: branchA.id,
        patientCode: 'PAC-0001',
        firstName: 'María',
        lastName: 'Benítez',
        documentType: 'CI',
        documentNumber: '4567890',
        phone: '0981111222',
        status: 'ACTIVE',
        modality: 'PARTICULAR',
        createdAt: new Date().toISOString(),
      };
      serverState.data.patients.push(patient);
    }

    // Login SUPER_ADMIN
    const loginRes = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: superAdmin.email, password: superPass }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.sidCookie;

    // 1) Con bandera apagada por defecto: GET /api/db/state devuelve cashRequireOpenShift: false
    const stateOff = await apiRequest(baseUrl, '/api/db/state', { cookie });
    assert.equal(stateOff.status, 200);
    assert.equal(stateOff.json.cashRequireOpenShift, false);

    // Cerrar cualquier caja abierta en el seed para iniciar con todas cerradas
    for (const cr of (stateOff.json.data.cashRegisters || []).filter((r: any) => r.status === 'ABIERTA')) {
      const movs = (stateOff.json.data.cashMovements || []).filter((m: any) => m.cashRegisterId === cr.id);
      const inCash = movs
        .filter((m: any) => m.movementType === 'INGRESO' && m.paymentMethod === 'EFECTIVO')
        .reduce((s: number, m: any) => s + Number(m.amount || 0), 0);
      const outCash = movs
        .filter((m: any) => m.movementType === 'EGRESO' && m.paymentMethod === 'EFECTIVO')
        .reduce((s: number, m: any) => s + Number(m.amount || 0), 0);
      const closeRes = await apiRequest(baseUrl, `/api/cash-registers/${cr.id}/close`, {
        method: 'POST',
        cookie,
        body: JSON.stringify({ closingAmountReal: Number(cr.openingAmount || 0) + inCash - outCash }),
      });
      assert.equal(closeRes.status, 200);
    }

    // Crear dos tratamientos (uno en branchA y uno en branchB) vía delta
    const treatAId = crypto.randomUUID();
    const treatBId = crypto.randomUUID();
    const freshState = await apiRequest(baseUrl, '/api/db/state', { cookie });
    const createTreatsRes = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        baseVersion: freshState.json.stateVersion,
        upserts: {
          treatments: [
            {
              id: treatAId,
              organizationId: orgId,
              branchId: branchA.id,
              patientId: patient.id,
              title: 'Tratamiento Prueba Caja A',
              totalAmount: 600000,
              paidAmount: 0,
              balanceDue: 600000,
              status: 'EN_PROGRESO',
              startDate: getTodayAsuncionISO(),
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            {
              id: treatBId,
              organizationId: orgId,
              branchId: branchB.id,
              patientId: patient.id,
              title: 'Tratamiento Prueba Caja B',
              totalAmount: 400000,
              paidAmount: 0,
              balanceDue: 400000,
              status: 'EN_PROGRESO',
              startDate: getTodayAsuncionISO(),
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        },
        deletes: {},
      }),
    });
    assert.equal(createTreatsRes.status, 200);

    // 2) Bandera APAGADA: permite cobrar con caja cerrada sin romper compatibilidad
    const payOffRes = await apiRequest(baseUrl, `/api/treatments/${treatAId}/payments`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        amount: 100000,
        paymentMethod: 'EFECTIVO',
        paymentDate: getTodayAsuncionISO(),
      }),
    });
    assert.equal(payOffRes.status, 201);
    assert.equal(payOffRes.json.payment.cashRegisterId, null, 'Sin turno abierto el cobro previo/flag-off queda sin turno');

    // =========================================================================
    // ACTIVAR INTERRUPTOR CASH_REQUIRE_OPEN_SHIFT=true
    // =========================================================================
    process.env.CASH_REQUIRE_OPEN_SHIFT = 'true';

    const stateOn = await apiRequest(baseUrl, '/api/db/state', { cookie });
    assert.equal(stateOn.status, 200);
    assert.equal(stateOn.json.cashRequireOpenShift, true);

    // 3) Rechaza cobro en /api/treatments/:id/payments con caja cerrada (incluso SUPER_ADMIN) -> 409 CAJA_CERRADA
    const blockedPayRes = await apiRequest(baseUrl, `/api/treatments/${treatAId}/payments`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        amount: 100000,
        paymentMethod: 'EFECTIVO',
        paymentDate: getTodayAsuncionISO(),
      }),
    });
    assert.equal(blockedPayRes.status, 409);
    assert.equal(blockedPayRes.json.code, 'CAJA_CERRADA');

    // 4) Rechaza cobro operativo por /api/db/delta con caja cerrada (incluso SUPER_ADMIN) -> 409 CAJA_CERRADA
    const stateBeforeDelta = await apiRequest(baseUrl, '/api/db/state', { cookie });
    const blockedDeltaPay = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        baseVersion: stateBeforeDelta.json.stateVersion,
        upserts: {
          payments: [
            {
              id: crypto.randomUUID(),
              organizationId: orgId,
              branchId: branchA.id,
              patientId: patient.id,
              treatmentId: treatAId,
              cashRegisterId: crypto.randomUUID(), // spoofed por cliente
              receiptNumber: 'REC-BYPASS-0001',
              amount: 50000,
              paymentMethod: 'EFECTIVO',
              status: 'COMPLETADO',
              notes: 'Intento bypass delta',
              receivedBy: superAdmin.id,
              createdAt: new Date().toISOString(),
            },
          ],
        },
        deletes: {},
      }),
    });
    assert.equal(blockedDeltaPay.status, 409);
    assert.equal(blockedDeltaPay.json.code, 'CAJA_CERRADA');

    // 5) Cobro histórico retroactivo (fecha pasada) SIGUE PERMITIDO con caja cerrada
    const histPayRes = await apiRequest(baseUrl, `/api/treatments/${treatAId}/payments`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        amount: 50000,
        paymentMethod: 'EFECTIVO',
        paymentDate: '2025-01-15',
      }),
    });
    assert.equal(histPayRes.status, 201);
    assert.equal(histPayRes.json.payment.cashRegisterId, null);

    // Verificar que los intentos rechazados quedaron auditados
    const auditAfterReject = await apiRequest(baseUrl, '/api/db/state', { cookie });
    const deniedAudits = (auditAfterReject.json.data.auditLogs || []).filter(
      (a: any) => a.action === 'CASH_SHIFT_REQUIRED_DENIED'
    );
    assert.ok(deniedAudits.length >= 2, 'Los intentos rechazados por caja cerrada deben quedar auditados');

    // 6) Abrir Turno #1 en Sucursal A -> permite cobrar en Sucursal A, pero Sucursal B sigue bloqueada
    const openShift1Res = await apiRequest(baseUrl, '/api/cash-registers/open', {
      method: 'POST',
      cookie,
      body: JSON.stringify({ branchId: branchA.id, openingAmount: 300000 }),
    });
    assert.equal(openShift1Res.status, 201);
    const shift1Id = openShift1Res.json.cashRegister.id;

    // Cobro en Sucursal B sigue rechazado 409 CAJA_CERRADA
    const blockedBranchB = await apiRequest(baseUrl, `/api/treatments/${treatBId}/payments`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        amount: 100000,
        paymentMethod: 'EFECTIVO',
        paymentDate: getTodayAsuncionISO(),
      }),
    });
    assert.equal(blockedBranchB.status, 409);
    assert.equal(blockedBranchB.json.code, 'CAJA_CERRADA');

    // Cobro en Sucursal A se guarda y el servidor asigna cashRegisterId = shift1Id atómicamente
    const payShift1Res = await apiRequest(baseUrl, `/api/treatments/${treatAId}/payments`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        amount: 150000,
        paymentMethod: 'EFECTIVO',
        paymentDate: getTodayAsuncionISO(),
      }),
    });
    assert.equal(payShift1Res.status, 201);
    const paymentShift1 = payShift1Res.json.payment;
    assert.equal(paymentShift1.cashRegisterId, shift1Id);
    assert.equal(payShift1Res.json.cashMovement.cashRegisterId, shift1Id);

    // Delta en Sucursal A sobreescribe cualquier cashRegisterId enviado por el navegador con shift1Id
    const stateDuringShift1 = await apiRequest(baseUrl, '/api/db/state', { cookie });
    const deltaPayId = crypto.randomUUID();
    const deltaPayRes = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        baseVersion: stateDuringShift1.json.stateVersion,
        upserts: {
          payments: [
            {
              id: deltaPayId,
              organizationId: orgId,
              branchId: branchA.id,
              patientId: patient.id,
              treatmentId: treatAId,
              cashRegisterId: '00000000-0000-4000-8000-000000000099', // spoofed
              receiptNumber: 'REC-DELTA-SERVER-01',
              amount: 25000,
              paymentMethod: 'TRANSFERENCIA_SIPAP',
              status: 'COMPLETADO',
              notes: 'Cobro delta autorizado',
              receivedBy: '00000000-0000-4000-8000-000000000001',
              createdAt: new Date().toISOString(),
            },
          ],
        },
        deletes: {},
      }),
    });
    assert.equal(deltaPayRes.status, 200);
    const stateCheckServerShift = await apiRequest(baseUrl, '/api/db/state', { cookie });
    const savedDeltaPay = stateCheckServerShift.json.data.payments.find((p: any) => p.id === deltaPayId);
    assert.equal(savedDeltaPay.cashRegisterId, shift1Id, 'El servidor debe determinar el turno, no el navegador');

    // 7) Cerrar Turno #1 -> cobros del turno cerrado son INMUTABLES (no se editan ni borran)
    const closeShift1Res = await apiRequest(baseUrl, `/api/cash-registers/${shift1Id}/close`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({ closingAmountReal: 450000 }),
    });
    assert.equal(closeShift1Res.status, 200);

    // Movimiento contra turno cerrado con flag ON devuelve 409 CAJA_CERRADA
    const movOnClosedShift = await apiRequest(baseUrl, `/api/cash-registers/${shift1Id}/movements`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        movementType: 'INGRESO',
        amount: 50000,
        paymentMethod: 'EFECTIVO',
        concept: 'Intento movimiento turno cerrado',
      }),
    });
    assert.equal(movOnClosedShift.status, 409);
    assert.equal(movOnClosedShift.json.code, 'CAJA_CERRADA');

    // Intentar modificar cobro de turno cerrado por delta -> 409 TURNO_CERRADO_INMUTABLE
    const stateClosed = await apiRequest(baseUrl, '/api/db/state', { cookie });
    const tamperRes = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        baseVersion: stateClosed.json.stateVersion,
        upserts: {
          payments: [{ ...paymentShift1, amount: 999999 }],
        },
        deletes: {},
      }),
    });
    assert.equal(tamperRes.status, 409);
    assert.equal(tamperRes.json.code, 'TURNO_CERRADO_INMUTABLE');

    // Intentar eliminar cobro de turno cerrado por delta -> 409 TURNO_CERRADO_INMUTABLE
    const deleteClosedRes = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        baseVersion: stateClosed.json.stateVersion,
        upserts: {},
        deletes: { payments: [paymentShift1.id] },
      }),
    });
    assert.equal(deleteClosedRes.status, 409);
    assert.equal(deleteClosedRes.json.code, 'TURNO_CERRADO_INMUTABLE');

    // Intentar anular cobro de turno cerrado con caja cerrada -> 409 CAJA_CERRADA
    const annulWhileClosedRes = await apiRequest(baseUrl, `/api/payments/${paymentShift1.id}/annul`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({ reason: 'Devolución solicitada por el paciente' }),
    });
    assert.equal(annulWhileClosedRes.status, 409);
    assert.equal(annulWhileClosedRes.json.code, 'CAJA_CERRADA');

    // 8) Abrir Turno #2 -> anular cobro de Turno #1 crea REVERSIÓN en Turno #2 sin tocar el cobro original
    const openShift2Res = await apiRequest(baseUrl, '/api/cash-registers/open', {
      method: 'POST',
      cookie,
      body: JSON.stringify({ branchId: branchA.id, openingAmount: 200000 }),
    });
    assert.equal(openShift2Res.status, 201);
    const shift2Id = openShift2Res.json.cashRegister.id;

    const reverseRes = await apiRequest(baseUrl, `/api/payments/${paymentShift1.id}/annul`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({ reason: 'Devolución aprobada por dirección' }),
    });
    assert.equal(reverseRes.status, 200);
    assert.equal(reverseRes.json.reversed, true);
    assert.equal(reverseRes.json.payment.status, 'COMPLETADO', 'El cobro original de turno cerrado no debe modificarse');
    assert.equal(reverseRes.json.payment.cashRegisterId, shift1Id);
    assert.ok(reverseRes.json.reversalMovement);
    assert.equal(reverseRes.json.reversalMovement.cashRegisterId, shift2Id);
    assert.equal(reverseRes.json.reversalMovement.movementType, 'EGRESO');
    assert.equal(reverseRes.json.reversalMovement.amount, 150000);
    assert.equal(reverseRes.json.reversalMovement.reversedPaymentId, paymentShift1.id);
    assert.equal(reverseRes.json.reversalMovement.reversalReason, 'Devolución aprobada por dirección');

    // Intentar revertir el mismo cobro una segunda vez -> 409 CONFLICT_PAYMENT_ALREADY_REVERSED
    const reverseTwiceRes = await apiRequest(baseUrl, `/api/payments/${paymentShift1.id}/annul`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({ reason: 'Intento duplicado de reversión' }),
    });
    assert.equal(reverseTwiceRes.status, 409);
    assert.equal(reverseTwiceRes.json.code, 'CONFLICT_PAYMENT_ALREADY_REVERSED');
  } finally {
    if (prevFlag === undefined) delete process.env.CASH_REQUIRE_OPEN_SHIFT;
    else process.env.CASH_REQUIRE_OPEN_SHIFT = prevFlag;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Etapa 1 — Cliente StoreSyncEngine: ante 409 CAJA_CERRADA no reintenta en bucle infinito y registra el fallo limpio', async () => {
  const seed = generateInitialSeedData();
  let data: any = seed;
  let orgs: any[] = [seed.organization];
  const actor: any = {
    userId: seed.users[0].id,
    role: 'ADMIN_ORGANIZACION',
    organizationId: seed.organization.id,
    allowedBranchIds: seed.branches.map((b: any) => b.id),
  };

  const ctx: StoreContext = {
    getData: () => data,
    setData: (next) => { data = next; },
    getOrganizationsList: () => orgs,
    setOrganizationsList: (nextList) => { orgs = nextList; },
    revokedUserSessions: new Map<string, number>(),
    getEffectiveActor: () => actor,
    getCurrentActor: () => actor,
    getSessionToken: () => 'test-token',
    notify: () => {},
    saveToStorage: () => {},
    saveToLocalStorageOnly: () => {},
    emitListeners: () => {},
    addAuditLog: () => null,
    revokeUserSessions: () => false,
    findUserByEmailOrUsername: () => null,
    getBranches: () => data.branches || [],
    getBranchSettings: () => null,
    getNextReceiptNumber: () => 'REC-001',
    getNextInvoiceNumber: () => '',
    getNextQuoteNumber: () => 'PRE-001',
    addCashMovement: () => null,
    addTreatment: () => null,
    recordPatientBranchVisit: () => {},
  };

  const engine = new StoreSyncEngine(ctx);
  engine.hasSyncedFromServer = true;
  engine.commitSyncedSnapshot(10);

  let deltaCalls = 0;
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    if (url.includes('/api/db/delta') && init?.method === 'POST') {
      deltaCalls += 1;
      return new Response(
        JSON.stringify({
          error: 'Caja cerrada en Casa Central. Debe abrir un turno de caja.',
          code: 'CAJA_CERRADA',
          branchId: seed.branches[0].id,
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        unchanged: true,
        stateVersion: 10,
        permissionsVersion: 1,
        cashRequireOpenShift: true,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as any;

  try {
    data.payments.unshift({
      id: crypto.randomUUID(),
      organizationId: seed.organization.id,
      branchId: seed.branches[0].id,
      patientId: crypto.randomUUID(),
      receiptNumber: 'REC-LOOP-TEST',
      amount: 100000,
      paymentMethod: 'EFECTIVO',
      status: 'COMPLETADO',
      receivedBy: seed.users[0].id,
      createdAt: new Date().toISOString(),
    });
    engine.bumpMutationEpoch();
    await engine.executeDeltaFlush(false);

    assert.equal(deltaCalls, 1, 'Ante 409 CAJA_CERRADA debe ejecutarse exactamente 1 intento y cero reintentos en bucle');
    const status = engine.getSyncStatus();
    assert.equal(status.retryAttempt, 0);
    assert.equal(status.failedChanges.length, 1);
    assert.equal(status.failedChanges[0].code, 'CAJA_CERRADA');
    assert.equal(engine.cashRequireOpenShift, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});
