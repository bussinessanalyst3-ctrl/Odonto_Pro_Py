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

test('Etapa 3 — Matriz integral de verificación con CASH_REQUIRE_OPEN_SHIFT=true (Caja Obligatoria + Plan de Ortodoncia + Inmutabilidad + Reversión + Históricos + Aislamiento)', async () => {
  const prevFlag = process.env.CASH_REQUIRE_OPEN_SHIFT;
  process.env.CASH_REQUIRE_OPEN_SHIFT = 'true';

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-etapa3-matrix-'));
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
    const superPass = 'MatrixSuper#2026';
    const superHash = createPbkdf2Hash(superPass);
    const superAdmin = serverState.data.users.find((u: any) => u.roleId === 'SUPER_ADMIN');
    superAdmin.passwordHash = superHash.hash;
    superAdmin.passwordSalt = superHash.salt;
    superAdmin.passwordIterations = superHash.iterations;

    const orgAId = serverState.data.organization.id;
    const branchA = serverState.data.branches[0];

    // Asegurar segunda sucursal en Empresa A
    let branchA2 = serverState.data.branches.find(
      (b: any) => b.organizationId === orgAId && b.id !== branchA.id
    );
    if (!branchA2) {
      branchA2 = {
        id: crypto.randomUUID(),
        organizationId: orgAId,
        name: 'Sucursal San Lorenzo',
        code: 'SL-02',
        city: 'San Lorenzo',
        address: 'Ruta 2 Km 14',
        phone: '+595 21 580 200',
        status: 'ACTIVE',
        isMain: false,
        createdAt: new Date().toISOString(),
      };
      serverState.data.branches.push(branchA2);
    }

    // Asegurar profesional de salud activo en Empresa A (Branch A y A2)
    let healthProA = serverState.data.users.find(
      (u: any) =>
        u.organizationId === orgAId &&
        (u.isHealthProfessional === true || u.roleId === 'ODONTOLOGO') &&
        u.status === 'ACTIVE'
    );
    if (!healthProA) {
      healthProA = {
        id: crypto.randomUUID(),
        organizationId: orgAId,
        branchIds: [branchA.id, branchA2.id],
        roleId: 'ODONTOLOGO',
        email: 'dr.ortodoncia.etapa3@clinica.test',
        firstName: 'Marcos',
        lastName: 'Ortodoncista',
        status: 'ACTIVE',
        isHealthProfessional: true,
        specialty: 'Ortodoncia',
        professionalLicense: 'MSPBS-7741',
        createdAt: new Date().toISOString(),
      };
      serverState.data.users.push(healthProA);
    }

    // Asegurar paciente en Empresa A
    let patientA = serverState.data.patients.find((p: any) => p.organizationId === orgAId);
    if (!patientA) {
      patientA = {
        id: crypto.randomUUID(),
        organizationId: orgAId,
        primaryBranchId: branchA.id,
        patientCode: 'PAC-0301',
        firstName: 'Lucía',
        lastName: 'Gómez',
        documentType: 'CI',
        documentNumber: '6234567',
        phone: '0981777888',
        status: 'ACTIVE',
        modality: 'PARTICULAR',
        createdAt: new Date().toISOString(),
      };
      serverState.data.patients.push(patientA);
    }

    // Sembrar un cobro histórico previo sin turno (cashRegisterId: null) para verificar paridad e integridad
    const historicalTreatId = crypto.randomUUID();
    const historicalPaymentId = crypto.randomUUID();
    serverState.data.treatments.push({
      id: historicalTreatId,
      organizationId: orgAId,
      branchId: branchA.id,
      patientId: patientA.id,
      odontologistId: healthProA.id,
      treatmentCode: 'TRA-HIST-01',
      planCategory: 'GENERAL',
      hasAgreedTotal: true,
      title: 'Limpieza Dental Histórica',
      totalAmount: 250000,
      paidAmount: 250000,
      balanceDue: 0,
      status: 'COMPLETADO',
      startDate: '2025-11-10',
      createdAt: '2025-11-10T10:00:00.000Z',
    });
    serverState.data.payments.push({
      id: historicalPaymentId,
      organizationId: orgAId,
      branchId: branchA.id,
      patientId: patientA.id,
      treatmentId: historicalTreatId,
      cashRegisterId: null,
      cashMovementId: null,
      receiptNumber: 'REC-HIST-0001',
      amount: 250000,
      paymentMethod: 'EFECTIVO',
      status: 'COMPLETADO',
      notes: 'Cobro previo anterior a caja obligatoria',
      receivedBy: superAdmin.id,
      createdAt: '2025-11-10T10:30:00.000Z',
    });

    const historicalPaymentsWithoutShiftBefore = serverState.data.payments.filter(
      (p: any) => p.organizationId === orgAId && !p.cashRegisterId && !p.cashMovementId
    ).length;
    assert.ok(historicalPaymentsWithoutShiftBefore >= 1);

    // Sembrar reclamo de seguro en Empresa A (Branch A) para probar liquidación en delta
    const claimId = crypto.randomUUID();
    const insurancePlanId = (serverState.data.insurancePlans || [])[0]?.id || crypto.randomUUID();
    if (!(serverState.data.insurancePlans || []).some((ip: any) => ip.id === insurancePlanId)) {
      serverState.data.insurancePlans.push({
        id: insurancePlanId,
        organizationId: orgAId,
        code: 'SEG-E3',
        name: 'Seguro Dental Etapa 3',
        status: 'ACTIVE',
      });
    }
    serverState.data.insuranceClaims.push({
      id: claimId,
      organizationId: orgAId,
      branchId: branchA.id,
      patientId: patientA.id,
      planId: insurancePlanId,
      claimNumber: 'CLM-E3-001',
      amountClaimed: 120000,
      amountApproved: 120000,
      status: 'PENDIENTE',
      createdAt: new Date().toISOString(),
    });

    // Sembrar tratamientos generales en Sucursal A y Sucursal A2
    const generalTreatAId = crypto.randomUUID();
    const generalTreatA2Id = crypto.randomUUID();
    serverState.data.treatments.push(
      {
        id: generalTreatAId,
        organizationId: orgAId,
        branchId: branchA.id,
        patientId: patientA.id,
        odontologistId: healthProA.id,
        treatmentCode: 'TRA-GEN-A1',
        planCategory: 'GENERAL',
        hasAgreedTotal: true,
        title: 'Obturación Composite General',
        totalAmount: 400000,
        paidAmount: 0,
        balanceDue: 400000,
        status: 'EN_PROGRESO',
        startDate: getTodayAsuncionISO(),
        createdAt: new Date().toISOString(),
      },
      {
        id: generalTreatA2Id,
        organizationId: orgAId,
        branchId: branchA2.id,
        patientId: patientA.id,
        odontologistId: healthProA.id,
        treatmentCode: 'TRA-GEN-A2',
        planCategory: 'GENERAL',
        hasAgreedTotal: true,
        title: 'Profilaxis Sucursal 2',
        totalAmount: 300000,
        paidAmount: 0,
        balanceDue: 300000,
        status: 'EN_PROGRESO',
        startDate: getTodayAsuncionISO(),
        createdAt: new Date().toISOString(),
      }
    );

    // Sembrar Empresa B para probar aislamiento multi-empresa
    const orgBId = crypto.randomUUID();
    const branchBId = crypto.randomUUID();
    const patientBId = crypto.randomUUID();
    const treatBId = crypto.randomUUID();
    const userBPass = 'OrgBAdmin#2026';
    const userBHash = createPbkdf2Hash(userBPass);
    const userB = {
      id: crypto.randomUUID(),
      organizationId: orgBId,
      branchIds: [branchBId],
      roleId: 'ADMIN_ORGANIZACION',
      email: 'admin.orgb.e3@clinica.test',
      firstName: 'Andrea',
      lastName: 'OrgB',
      status: 'ACTIVE',
      isHealthProfessional: true,
      passwordHash: userBHash.hash,
      passwordSalt: userBHash.salt,
      passwordIterations: userBHash.iterations,
      createdAt: new Date().toISOString(),
    };
    if (!Array.isArray(serverState.data.organizationsList)) {
      serverState.data.organizationsList = [serverState.data.organization];
    }
    serverState.data.organizationsList.push({
      id: orgBId,
      name: 'Clínica B Etapa 3',
      legalName: 'Clínica B S.R.L.',
      ruc: '80055555-3',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    });
    serverState.data.branches.push({
      id: branchBId,
      organizationId: orgBId,
      name: 'Casa Central B',
      code: 'CB-01',
      status: 'ACTIVE',
      isMain: true,
      createdAt: new Date().toISOString(),
    });
    serverState.data.users.push(userB);
    serverState.data.patients.push({
      id: patientBId,
      organizationId: orgBId,
      primaryBranchId: branchBId,
      patientCode: 'PAC-B001',
      firstName: 'Jorge',
      lastName: 'PacienteB',
      documentType: 'CI',
      documentNumber: '7111222',
      phone: '0982111222',
      status: 'ACTIVE',
      modality: 'PARTICULAR',
      createdAt: new Date().toISOString(),
    });
    serverState.data.treatments.push({
      id: treatBId,
      organizationId: orgBId,
      branchId: branchBId,
      patientId: patientBId,
      odontologistId: userB.id,
      treatmentCode: 'TRA-B001',
      planCategory: 'GENERAL',
      hasAgreedTotal: true,
      title: 'Tratamiento Empresa B',
      totalAmount: 200000,
      paidAmount: 0,
      balanceDue: 200000,
      status: 'EN_PROGRESO',
      startDate: getTodayAsuncionISO(),
      createdAt: new Date().toISOString(),
    });

    // Login Empresa A (SUPER_ADMIN) y Empresa B (ADMIN_ORGANIZACION)
    const loginA = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: superAdmin.email, password: superPass }),
    });
    assert.equal(loginA.status, 200);
    const cookieA = loginA.sidCookie;

    const loginB = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: userB.email, password: userBPass }),
    });
    assert.equal(loginB.status, 200);
    const cookieB = loginB.sidCookie;

    // Verificar bandera encendida en /api/db/state y cerrar cualquier caja abierta inicial
    const initialStateA = await apiRequest(baseUrl, '/api/db/state', { cookie: cookieA });
    assert.equal(initialStateA.status, 200);
    assert.equal(initialStateA.json.cashRequireOpenShift, true);

    for (const cr of (initialStateA.json.data.cashRegisters || []).filter(
      (r: any) => r.status === 'ABIERTA'
    )) {
      const movs = (initialStateA.json.data.cashMovements || []).filter(
        (m: any) => m.cashRegisterId === cr.id
      );
      const inCash = movs
        .filter((m: any) => m.movementType === 'INGRESO' && m.paymentMethod === 'EFECTIVO')
        .reduce((s: number, m: any) => s + Number(m.amount || 0), 0);
      const outCash = movs
        .filter((m: any) => m.movementType === 'EGRESO' && m.paymentMethod === 'EFECTIVO')
        .reduce((s: number, m: any) => s + Number(m.amount || 0), 0);
      const closeInit = await apiRequest(baseUrl, `/api/cash-registers/${cr.id}/close`, {
        method: 'POST',
        cookie: cookieA,
        body: JSON.stringify({
          closingAmountReal: Number(cr.openingAmount || 0) + inCash - outCash,
        }),
      });
      assert.equal(closeInit.status, 200);
    }

    // Crear planes de ortodoncia (alta de plan NO mueve dinero -> permitida aunque caja esté cerrada)
    const createOrthoCuotas = await apiRequest(baseUrl, '/api/treatments/orthodontics', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        patientId: patientA.id,
        branchId: branchA.id,
        odontologistId: healthProA.id,
        startDate: '2026-01-31',
        orthodonticsAppliance: 'Brackets autoligables',
        orthodonticsPaymentMode: 'CUOTAS',
        installmentCount: 3,
        agreedTotal: 1000000,
        orthodonticsDueDay: 31,
      }),
    });
    assert.equal(createOrthoCuotas.status, 201, createOrthoCuotas.text);
    const orthoCuotas = createOrthoCuotas.json.treatment;
    const orthoInstallments = createOrthoCuotas.json.installments;

    const createOrthoFree = await apiRequest(baseUrl, '/api/treatments/orthodontics', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        patientId: patientA.id,
        branchId: branchA.id,
        odontologistId: healthProA.id,
        startDate: getTodayAsuncionISO(),
        orthodonticsAppliance: 'Alineadores',
        orthodonticsPaymentMode: 'PAGOS_LIBRES',
        hasAgreedTotal: false,
      }),
    });
    assert.equal(createOrthoFree.status, 201, createOrthoFree.text);
    const orthoFree = createOrthoFree.json.treatment;

    // =========================================================================
    // CASO 1: CAJA CERRADA -> 409 CAJA_CERRADA SIN EXCEPCIONES (SUPER_ADMIN + DELTA)
    // =========================================================================
    const denyGeneral = await apiRequest(baseUrl, `/api/treatments/${generalTreatAId}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ amount: 150000, paymentMethod: 'EFECTIVO' }),
    });
    assert.equal(denyGeneral.status, 409);
    assert.equal(denyGeneral.json.code, 'CAJA_CERRADA');

    const denyOrtho = await apiRequest(baseUrl, `/api/treatments/${orthoCuotas.id}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        amount: 100000,
        paymentMethod: 'EFECTIVO',
        treatmentInstallmentId: orthoInstallments[0].id,
      }),
    });
    assert.equal(denyOrtho.status, 409);
    assert.equal(denyOrtho.json.code, 'CAJA_CERRADA');

    const stateClosed1 = await apiRequest(baseUrl, '/api/db/state', { cookie: cookieA });
    const closedShiftAny = (stateClosed1.json.data.cashRegisters || []).find(
      (r: any) => r.branchId === branchA.id
    );
    if (closedShiftAny) {
      const denyManualMov = await apiRequest(
        baseUrl,
        `/api/cash-registers/${closedShiftAny.id}/movements`,
        {
          method: 'POST',
          cookie: cookieA,
          body: JSON.stringify({
            movementType: 'INGRESO',
            amount: 50000,
            paymentMethod: 'EFECTIVO',
            concept: 'Ingreso manual con caja cerrada',
          }),
        }
      );
      assert.equal(denyManualMov.status, 409);
      assert.equal(denyManualMov.json.code, 'CAJA_CERRADA');
    }

    const denyDeltaPayment = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        baseVersion: stateClosed1.json.stateVersion,
        upserts: {
          payments: [
            {
              id: crypto.randomUUID(),
              organizationId: orgAId,
              branchId: branchA.id,
              patientId: patientA.id,
              treatmentId: generalTreatAId,
              receiptNumber: 'REC-E3-BLOCKED-1',
              amount: 50000,
              paymentMethod: 'EFECTIVO',
              status: 'COMPLETADO',
              createdAt: new Date().toISOString(),
            },
          ],
        },
        deletes: {},
      }),
    });
    assert.equal(denyDeltaPayment.status, 409);
    assert.equal(denyDeltaPayment.json.code, 'CAJA_CERRADA');

    const claimRecord = (stateClosed1.json.data.insuranceClaims || []).find((c: any) => c.id === claimId);
    const denyDeltaInsurance = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        baseVersion: stateClosed1.json.stateVersion,
        upserts: {
          insuranceClaims: [{ ...claimRecord, status: 'LIQUIDADO' }],
        },
        deletes: {},
      }),
    });
    assert.equal(denyDeltaInsurance.status, 409);
    assert.equal(denyDeltaInsurance.json.code, 'CAJA_CERRADA');

    // Auditoría de intentos rechazados
    const stateAuditDenied = await apiRequest(baseUrl, '/api/db/state', { cookie: cookieA });
    const deniedAudits = (stateAuditDenied.json.data.auditLogs || []).filter(
      (a: any) => a.action === 'CASH_SHIFT_REQUIRED_DENIED'
    );
    assert.ok(deniedAudits.length >= 4, 'Todos los rechazos por caja cerrada deben quedar auditados');

    // Verificar que StoreSyncEngine no entra en bucle de reintentos ante 409 CAJA_CERRADA
    const seed = generateInitialSeedData();
    let syncData: any = seed;
    let syncOrgs: any[] = [seed.organization];
    const syncActor = {
      userId: seed.users[0].id,
      role: 'ADMIN_ORGANIZACION',
      organizationId: seed.organization.id,
      allowedBranchIds: seed.branches.map((b: any) => b.id),
    };
    const ctx: StoreContext = {
      getData: () => syncData,
      setData: (next) => {
        syncData = next;
      },
      getOrganizationsList: () => syncOrgs,
      setOrganizationsList: (nextList) => {
        syncOrgs = nextList;
      },
      revokedUserSessions: new Map<string, number>(),
      getEffectiveActor: () => syncActor,
      getCurrentActor: () => syncActor,
      getSessionToken: () => 'test-token',
      notify: () => {},
      saveToStorage: () => {},
      saveToLocalStorageOnly: () => {},
      emitListeners: () => {},
      addAuditLog: () => null,
      revokeUserSessions: () => false,
      findUserByEmailOrUsername: () => null,
      getBranches: () => syncData.branches || [],
      getBranchSettings: () => null,
      getNextReceiptNumber: () => 'REC-001',
      getNextInvoiceNumber: () => '',
      getNextQuoteNumber: () => 'PRE-001',
      addCashMovement: () => null,
      addTreatment: () => null,
      recordPatientBranchVisit: () => {},
    };
    const syncEngine = new StoreSyncEngine(ctx);
    syncEngine.hasSyncedFromServer = true;
    syncEngine.commitSyncedSnapshot(10);
    let deltaCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(input || '');
      if (url.includes('/api/db/delta') && init?.method === 'POST') {
        deltaCalls += 1;
        return new Response(
          JSON.stringify({
            error: 'Debe abrir un turno de caja en esta sucursal antes de cobrar.',
            code: 'CAJA_CERRADA',
            branchId: seed.branches[0].id,
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          unchanged: true,
          stateVersion: 1,
          permissionsVersion: 1,
          cashRequireOpenShift: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as any;
    try {
      seed.payments.unshift({
        id: crypto.randomUUID(),
        organizationId: seed.organization.id,
        branchId: seed.branches[0].id,
        patientId: crypto.randomUUID(),
        receiptNumber: 'REC-E3-SYNC-01',
        amount: 50000,
        paymentMethod: 'EFECTIVO',
        status: 'COMPLETADO',
        receivedBy: seed.users[0].id,
        createdAt: new Date().toISOString(),
      });
      syncEngine.bumpMutationEpoch();
      await syncEngine.executeDeltaFlush(false);
      assert.equal(deltaCalls, 1, 'No debe reintentar en bucle ante 409 CAJA_CERRADA');
      assert.equal(syncEngine.getSyncStatus().retryAttempt, 0);
      assert.equal(syncEngine.getSyncStatus().failedChanges[0]?.code, 'CAJA_CERRADA');
    } finally {
      globalThis.fetch = origFetch;
    }

    // =========================================================================
    // CASO 2: APERTURA DE CAJA (TURNO #1) -> TODOS LOS COBROS Y MOVIMIENTOS LIGADOS AL TURNO
    // =========================================================================
    const openShift1 = await apiRequest(baseUrl, '/api/cash-registers/open', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ branchId: branchA.id, openingAmount: 200000 }),
    });
    assert.equal(openShift1.status, 201, openShift1.text);
    const shift1Id = openShift1.json.cashRegister.id;

    // 2.1 Cobro general (₲ 150.000 efectivo)
    const payGen1 = await apiRequest(baseUrl, `/api/treatments/${generalTreatAId}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ amount: 150000, paymentMethod: 'EFECTIVO' }),
    });
    assert.equal(payGen1.status, 201, payGen1.text);
    assert.equal(payGen1.json.payment.cashRegisterId, shift1Id);
    assert.ok(String(payGen1.json.payment.receiptNumber || '').startsWith('REC-'));

    // 2.2 Cobro parcial de ortodoncia cuota #1 (₲ 100.000 efectivo)
    const payOrthoPartial = await apiRequest(baseUrl, `/api/treatments/${orthoCuotas.id}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        amount: 100000,
        paymentMethod: 'EFECTIVO',
        treatmentInstallmentId: orthoInstallments[0].id,
      }),
    });
    assert.equal(payOrthoPartial.status, 201, payOrthoPartial.text);
    assert.equal(payOrthoPartial.json.payment.cashRegisterId, shift1Id);
    assert.equal(payOrthoPartial.json.installments[0].status, 'PARCIAL');

    // 2.3 Cobro de ortodoncia en cascada (₲ 500.000 transferencia -> salda cuota 1 y abona cuota 2)
    const payOrthoCascade = await apiRequest(baseUrl, `/api/treatments/${orthoCuotas.id}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        amount: 500000,
        paymentMethod: 'TRANSFERENCIA_SIPAP',
        treatmentInstallmentId: orthoInstallments[0].id,
      }),
    });
    assert.equal(payOrthoCascade.status, 201, payOrthoCascade.text);
    const cascadePayment = payOrthoCascade.json.payment;
    assert.equal(cascadePayment.cashRegisterId, shift1Id);
    assert.equal(cascadePayment.installmentAllocations.length, 2);
    assert.equal(payOrthoCascade.json.installments[0].status, 'PAGADA');
    assert.equal(payOrthoCascade.json.installments[1].status, 'PARCIAL');

    // 2.4 Cobro de ortodoncia PAGOS_LIBRES sin total fijo (₲ 180.000 efectivo)
    const payOrthoFree = await apiRequest(baseUrl, `/api/treatments/${orthoFree.id}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ amount: 180000, paymentMethod: 'EFECTIVO' }),
    });
    assert.equal(payOrthoFree.status, 201, payOrthoFree.text);
    assert.equal(payOrthoFree.json.payment.cashRegisterId, shift1Id);
    assert.equal(payOrthoFree.json.treatment.paidAmount, 180000);
    assert.equal(payOrthoFree.json.treatment.balanceDue, 0);

    // 2.5 Movimiento manual de caja (INGRESO ₲ 50.000 efectivo)
    const manualMov = await apiRequest(baseUrl, `/api/cash-registers/${shift1Id}/movements`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        movementType: 'INGRESO',
        amount: 50000,
        paymentMethod: 'EFECTIVO',
        concept: 'Venta cepillo ortodóntico',
      }),
    });
    assert.equal(manualMov.status, 201, manualMov.text);
    assert.equal(manualMov.json.cashMovement.cashRegisterId, shift1Id);

    // 2.6 Liquidación de seguro por delta permitida con Turno #1 abierto
    const stateDuringShift1 = await apiRequest(baseUrl, '/api/db/state', { cookie: cookieA });
    const settleClaimRes = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        baseVersion: stateDuringShift1.json.stateVersion,
        upserts: {
          insuranceClaims: [{ ...claimRecord, status: 'LIQUIDADO' }],
        },
        deletes: {},
      }),
    });
    assert.equal(settleClaimRes.status, 200, settleClaimRes.text);

    // Recibos REC únicos entre todos los cobros emitidos
    const recNumbers = [
      payGen1.json.payment.receiptNumber,
      payOrthoPartial.json.payment.receiptNumber,
      cascadePayment.receiptNumber,
      payOrthoFree.json.payment.receiptNumber,
    ];
    assert.equal(new Set(recNumbers).size, 4, 'Todos los recibos REC deben ser correlativos únicos');

    // =========================================================================
    // CASO 3: CIERRE DE TURNO #1 -> INMUTABILIDAD + REVERSIÓN EN TURNO #2
    // =========================================================================
    // Arqueo esperado en efectivo: 200.000 + 150.000 + 100.000 + 180.000 + 50.000 = 680.000
    const closeShift1 = await apiRequest(baseUrl, `/api/cash-registers/${shift1Id}/close`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ closingAmountReal: 680000 }),
    });
    assert.equal(closeShift1.status, 200, closeShift1.text);
    assert.equal(closeShift1.json.cashRegister.closingAmountExpected, 680000);
    assert.equal(closeShift1.json.cashRegister.differenceAmount, 0);

    // Intentar editar cobro del turno cerrado por delta -> 409 TURNO_CERRADO_INMUTABLE
    const stateAfterClose1 = await apiRequest(baseUrl, '/api/db/state', { cookie: cookieA });
    const tamperEdit = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        baseVersion: stateAfterClose1.json.stateVersion,
        upserts: {
          payments: [{ ...cascadePayment, amount: 1 }],
        },
        deletes: {},
      }),
    });
    assert.equal(tamperEdit.status, 409);
    assert.equal(tamperEdit.json.code, 'TURNO_CERRADO_INMUTABLE');

    // Intentar borrar cobro del turno cerrado por delta -> 409 TURNO_CERRADO_INMUTABLE
    const tamperDelete = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        baseVersion: stateAfterClose1.json.stateVersion,
        upserts: {},
        deletes: { payments: [cascadePayment.id] },
      }),
    });
    assert.equal(tamperDelete.status, 409);
    assert.equal(tamperDelete.json.code, 'TURNO_CERRADO_INMUTABLE');

    // Intentar anular cobro del turno cerrado SIN abrir Turno #2 -> 409 CAJA_CERRADA
    const annulWithoutShift = await apiRequest(baseUrl, `/api/payments/${cascadePayment.id}/annul`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ reason: 'Devolución con caja cerrada' }),
    });
    assert.equal(annulWithoutShift.status, 409);
    assert.equal(annulWithoutShift.json.code, 'CAJA_CERRADA');

    // Abrir Turno #2 -> anular cobro en cascada del Turno #1 -> REVERSIÓN en Turno #2 preservando Turno #1 intacto
    const openShift2 = await apiRequest(baseUrl, '/api/cash-registers/open', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ branchId: branchA.id, openingAmount: 100000 }),
    });
    assert.equal(openShift2.status, 201, openShift2.text);
    const shift2Id = openShift2.json.cashRegister.id;

    const reverseCascadeRes = await apiRequest(baseUrl, `/api/payments/${cascadePayment.id}/annul`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ reason: 'Reintegro autorizado por cambio de plan' }),
    });
    assert.equal(reverseCascadeRes.status, 200, reverseCascadeRes.text);
    assert.equal(reverseCascadeRes.json.reversed, true);
    // Cobro original del Turno #1 queda INMUTABLE
    assert.equal(reverseCascadeRes.json.payment.status, 'COMPLETADO');
    assert.equal(reverseCascadeRes.json.payment.amount, 500000);
    assert.equal(reverseCascadeRes.json.payment.cashRegisterId, shift1Id);
    // Reversión registrada en Turno #2 con referencia al cobro original y motivo
    assert.equal(reverseCascadeRes.json.reversalMovement.cashRegisterId, shift2Id);
    assert.equal(reverseCascadeRes.json.reversalMovement.movementType, 'EGRESO');
    assert.equal(reverseCascadeRes.json.reversalMovement.amount, 500000);
    assert.equal(reverseCascadeRes.json.reversalMovement.reversedPaymentId, cascadePayment.id);
    assert.match(String(reverseCascadeRes.json.reversalMovement.reversalReason || ''), /Reintegro autorizado/i);
    // Cuotas de ortodoncia restauradas exactamente al estado previo (cuota 1 PARCIAL 100.000, cuota 2 VENCIDA 0 por dueDate 2026-02-28 < hoy)
    assert.equal(reverseCascadeRes.json.restoredInstallments.length, 2);
    assert.equal(reverseCascadeRes.json.restoredInstallments[0].paidAmount, 100000);
    assert.equal(reverseCascadeRes.json.restoredInstallments[0].status, 'PARCIAL');
    assert.equal(reverseCascadeRes.json.restoredInstallments[1].paidAmount, 0);
    assert.equal(reverseCascadeRes.json.restoredInstallments[1].status, 'VENCIDA');
    assert.equal(reverseCascadeRes.json.restoredTreatment.paidAmount, 100000);
    assert.equal(reverseCascadeRes.json.restoredTreatment.balanceDue, 900000);

    // =========================================================================
    // CASO 4: COBROS HISTÓRICOS INTACTOS Y PARIDAD DE CONTEOS/TOTALES
    // =========================================================================
    const stateParity = await apiRequest(baseUrl, '/api/db/state', { cookie: cookieA });
    const histPayAfter = (stateParity.json.data.payments || []).find(
      (p: any) => p.id === historicalPaymentId
    );
    assert.ok(histPayAfter, 'El cobro histórico previo debe seguir existiendo intacto');
    assert.equal(histPayAfter.cashRegisterId, null, 'El cobro histórico previo conserva cashRegisterId = null');
    assert.equal(histPayAfter.amount, 250000);
    assert.equal(histPayAfter.status, 'COMPLETADO');

    const histTreatAfter = (stateParity.json.data.treatments || []).find(
      (t: any) => t.id === historicalTreatId
    );
    assert.equal(histTreatAfter.totalAmount, 250000);
    assert.equal(histTreatAfter.paidAmount, 250000);
    assert.equal(histTreatAfter.balanceDue, 0);

    // =========================================================================
    // CASO 5: AISLAMIENTO MULTI-SUCURSAL Y MULTI-EMPRESA
    // =========================================================================
    // Turno #2 está abierto en Sucursal A -> Sucursal A2 de Empresa A sigue bloqueada 409 CAJA_CERRADA
    const branchIsolationRes = await apiRequest(baseUrl, `/api/treatments/${generalTreatA2Id}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ amount: 100000, paymentMethod: 'EFECTIVO' }),
    });
    assert.equal(branchIsolationRes.status, 409);
    assert.equal(branchIsolationRes.json.code, 'CAJA_CERRADA');

    // Empresa B no puede operar sobre planes de Empresa A (404 anti-IDOR)
    const crossOrgPay = await apiRequest(baseUrl, `/api/treatments/${orthoCuotas.id}/payments`, {
      method: 'POST',
      cookie: cookieB,
      body: JSON.stringify({ amount: 50000, paymentMethod: 'EFECTIVO' }),
    });
    assert.equal(crossOrgPay.status, 404);

    // Empresa B en su propia sucursal sin caja abierta -> 409 CAJA_CERRADA (no hereda Turno #2 de Empresa A)
    const orgBClosedCash = await apiRequest(baseUrl, `/api/treatments/${treatBId}/payments`, {
      method: 'POST',
      cookie: cookieB,
      body: JSON.stringify({ amount: 50000, paymentMethod: 'EFECTIVO' }),
    });
    assert.equal(orgBClosedCash.status, 409);
    assert.equal(orgBClosedCash.json.code, 'CAJA_CERRADA');
  } finally {
    if (prevFlag === undefined) {
      delete process.env.CASH_REQUIRE_OPEN_SHIFT;
    } else {
      process.env.CASH_REQUIRE_OPEN_SHIFT = prevFlag;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
