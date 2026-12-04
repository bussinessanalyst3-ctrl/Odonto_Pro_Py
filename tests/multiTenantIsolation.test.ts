import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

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

test('Punto 3 — Aislamiento multiempresa estricto en /api/db/state, /api/db/delta, REST y SUPER_ADMIN', async () => {
  const prevDataDir = process.env.DATA_DIR;
  const prevNodeEnv = process.env.NODE_ENV;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-mt-'));
  process.env.DATA_DIR = tmpDir;
  process.env.NODE_ENV = 'production';

  const { createConfiguredApp } = await import('../server.ts');
  const { getServerDbState } = await import('../server/stateStore.ts');
  const { createPbkdf2Hash } = await import('../server/crypto.ts');

  const app = await createConfiguredApp({ skipFrontend: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const state = getServerDbState();
    const orgA = state.data.organization.id;
    const branchA = state.data.branches[0].id;
    const originalGlobalOrgId = orgA;

    // Configurar credenciales de SUPER_ADMIN
    const superPass = 'SuperAdmin#2026';
    const superHash = createPbkdf2Hash(superPass);
    const superAdmin = state.data.users.find((u: any) => u.roleId === 'SUPER_ADMIN');
    superAdmin.passwordHash = superHash.hash;
    superAdmin.passwordSalt = superHash.salt;
    superAdmin.passwordIterations = superHash.iterations;

    // Crear Organización B aislada en el entorno temporal de prueba
    const orgB = 'org-test-b-isolation';
    const branchB = 'branch-test-b-01';
    state.organizationsList.push({
      id: orgB,
      legalName: 'Clínica Dental Beta S.A.',
      tradeName: 'Clínica Beta',
      ruc: '80099999-1',
      currency: 'PYG',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    });
    state.data.branches.push({
      id: branchB,
      organizationId: orgB,
      code: 'SUC-B1',
      name: 'Sucursal Beta Central',
      city: 'Asunción',
      status: 'ACTIVE',
    });

    // Crear Admins y Odontólogos en Org A y Org B
    const adminAPass = 'AdminA#2026';
    const adminAHash = createPbkdf2Hash(adminAPass);
    const adminAId = 'user-admin-org-a';
    const docAId = 'user-doc-org-a';

    const adminBPass = 'AdminB#2026';
    const adminBHash = createPbkdf2Hash(adminBPass);
    const adminBId = 'user-admin-org-b';
    const docBId = 'user-doc-org-b';

    state.data.users.push(
      {
        id: adminAId,
        organizationId: orgA,
        roleId: 'ADMIN_ORGANIZACION',
        username: 'admin.a',
        firstName: 'Admin',
        lastName: 'Alpha',
        email: 'admin.a@test.py',
        passwordHash: adminAHash.hash,
        passwordSalt: adminAHash.salt,
        passwordIterations: adminAHash.iterations,
        status: 'ACTIVE',
        permissionsVersion: 1,
      },
      {
        id: docAId,
        organizationId: orgA,
        roleId: 'ODONTOLOGO',
        username: 'doc.a',
        firstName: 'Dra. Ana',
        lastName: 'Alpha',
        email: 'doc.a@test.py',
        professionalLicense: 'MAT-A-100',
        passwordHash: adminAHash.hash,
        passwordSalt: adminAHash.salt,
        passwordIterations: adminAHash.iterations,
        status: 'ACTIVE',
        permissionsVersion: 1,
      },
      {
        id: adminBId,
        organizationId: orgB,
        roleId: 'ADMIN_ORGANIZACION',
        username: 'admin.b',
        firstName: 'Admin',
        lastName: 'Beta',
        email: 'admin.b@test.py',
        passwordHash: adminBHash.hash,
        passwordSalt: adminBHash.salt,
        passwordIterations: adminBHash.iterations,
        status: 'ACTIVE',
        permissionsVersion: 1,
      },
      {
        id: docBId,
        organizationId: orgB,
        roleId: 'ODONTOLOGO',
        username: 'doc.b',
        firstName: 'Dr. Bruno',
        lastName: 'Beta',
        email: 'doc.b@test.py',
        professionalLicense: 'MAT-B-200',
        passwordHash: adminBHash.hash,
        passwordSalt: adminBHash.salt,
        passwordIterations: adminBHash.iterations,
        status: 'ACTIVE',
        permissionsVersion: 1,
      }
    );
    state.data.userBranches.push(
      { userId: adminAId, branchId: branchA, isDefault: true },
      { userId: docAId, branchId: branchA, isDefault: true },
      { userId: adminBId, branchId: branchB, isDefault: true },
      { userId: docBId, branchId: branchB, isDefault: true }
    );

    // Sembrar registros en Org A y Org B
    const patAId = 'pat-org-a-01';
    const patBId = 'pat-org-b-01';
    state.data.patients.push(
      {
        id: patAId,
        organizationId: orgA,
        primaryBranchId: branchA,
        fileNumber: 'F-A001',
        firstName: 'Carlos',
        lastName: 'Alpha',
        documentNumber: '1111111',
        status: 'ACTIVE',
      },
      {
        id: patBId,
        organizationId: orgB,
        primaryBranchId: branchB,
        fileNumber: 'F-B001',
        firstName: 'Beatriz',
        lastName: 'Beta',
        documentNumber: '2222222',
        status: 'ACTIVE',
      }
    );

    const svcAId = 'svc-org-a-01';
    const svcBId = 'svc-org-b-01';
    state.data.services.push(
      {
        id: svcAId,
        organizationId: orgA,
        code: 'SRV-A1',
        name: 'Limpieza Alpha',
        category: 'Prevención',
        basePrice: 180000,
        durationMinutes: 30,
        status: 'ACTIVE',
      },
      {
        id: svcBId,
        organizationId: orgB,
        code: 'SRV-B1',
        name: 'Ortodoncia Beta',
        category: 'Ortodoncia',
        basePrice: 950000,
        durationMinutes: 45,
        status: 'ACTIVE',
      }
    );

    const planAId = 'plan-org-a-01';
    const planBId = 'plan-org-b-01';
    state.data.insurancePlans.push(
      { id: planAId, organizationId: orgA, name: 'Plan Alpha', code: 'PA', status: 'ACTIVE' },
      { id: planBId, organizationId: orgB, name: 'Plan Beta', code: 'PB', status: 'ACTIVE' }
    );

    const quoteAId = 'quote-org-a-01';
    const quoteBId = 'quote-org-b-01';
    state.data.quotes.push(
      {
        id: quoteAId,
        organizationId: orgA,
        branchId: branchA,
        patientId: patAId,
        odontologistId: docAId,
        quoteNumber: 'P-A01',
        status: 'ENVIADO',
        subtotal: 180000,
        discountAmount: 0,
        total: 180000,
        totalAmount: 180000,
        finalAmount: 100000,
        patientAmount: 100000,
        insuranceCoverageAmount: 80000,
        coverageModality: 'PLAN_SEGURO',
        planId: planAId,
        appliedPlanId: planAId,
        insurancePlanId: planAId,
        createdAt: new Date().toISOString(),
      },
      {
        id: quoteBId,
        organizationId: orgB,
        branchId: branchB,
        patientId: patBId,
        odontologistId: docBId,
        quoteNumber: 'P-B01',
        status: 'ENVIADO',
        subtotal: 950000,
        discountAmount: 0,
        total: 950000,
        totalAmount: 950000,
        finalAmount: 600000,
        patientAmount: 600000,
        insuranceCoverageAmount: 350000,
        coverageModality: 'PLAN_SEGURO',
        planId: planBId,
        appliedPlanId: planBId,
        insurancePlanId: planBId,
        createdAt: new Date().toISOString(),
      }
    );
    state.data.quoteItems.push(
      { id: 'qi-a-1', quoteId: quoteAId, serviceId: svcAId, serviceNameSnapshot: 'Limpieza Alpha', quantity: 1, unitPrice: 180000, subtotal: 180000, total: 180000 },
      { id: 'qi-b-1', quoteId: quoteBId, serviceId: svcBId, serviceNameSnapshot: 'Ortodoncia Beta', quantity: 1, unitPrice: 950000, subtotal: 950000, total: 950000 }
    );

    const treatAId = 'treat-org-a-01';
    const treatBId = 'treat-org-b-01';
    state.data.treatments.push(
      {
        id: treatAId,
        organizationId: orgA,
        branchId: branchA,
        patientId: patAId,
        odontologistId: docAId,
        serviceId: svcAId,
        serviceNameSnapshot: 'Limpieza Alpha',
        status: 'EN_PROCESO',
        agreedPrice: 180000,
        paidAmount: 0,
        balanceDue: 180000,
        createdAt: new Date().toISOString(),
      },
      {
        id: treatBId,
        organizationId: orgB,
        branchId: branchB,
        patientId: patBId,
        odontologistId: docBId,
        serviceId: svcBId,
        serviceNameSnapshot: 'Ortodoncia Beta',
        status: 'EN_PROCESO',
        agreedPrice: 950000,
        paidAmount: 0,
        balanceDue: 950000,
        createdAt: new Date().toISOString(),
      }
    );

    const empAId = 'emp-org-a-01';
    const empBId = 'emp-org-b-01';
    state.data.employees.push(
      {
        id: empAId,
        organizationId: orgA,
        branchId: branchA,
        firstName: 'Sofía',
        lastName: 'Alpha',
        documentNumber: '3333333',
        area: 'OPERATIVA',
        position: 'Asistente Alpha',
        remunerationModality: 'SALARIO_FIJO',
        status: 'ACTIVE',
      },
      {
        id: empBId,
        organizationId: orgB,
        branchId: branchB,
        firstName: 'Mateo',
        lastName: 'Beta',
        documentNumber: '4444444',
        area: 'OPERATIVA',
        position: 'Asistente Beta',
        remunerationModality: 'SALARIO_FIJO',
        status: 'ACTIVE',
      }
    );

    const settBId = 'sett-org-b-01';
    state.data.payrollSettlements.push({
      id: settBId,
      organizationId: orgB,
      branchId: branchB,
      employeeId: empBId,
      periodYear: 2026,
      periodMonth: 12,
      status: 'BORRADOR',
      grossTotal: 3500000,
      netPayable: 3500000,
      paidAmount: 0,
      balanceDue: 3500000,
      createdAt: new Date().toISOString(),
    });
    state.data.payrollSettlementItems.push({
      id: 'si-b-1',
      settlementId: settBId,
      concept: 'Salario base Beta',
      amount: 3500000,
      type: 'HABER',
    });

    state.data.auditLogs.push(
      {
        id: 'aud-org-a-1',
        organizationId: orgA,
        branchId: branchA,
        userId: adminAId,
        userName: 'Admin Alpha',
        action: 'TEST_EVENT_A',
        module: 'TEST',
        entityType: 'PATIENT',
        entityId: patAId,
        summary: 'Evento exclusivo Org A',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'aud-org-b-1',
        organizationId: orgB,
        branchId: branchB,
        userId: adminBId,
        userName: 'Admin Beta',
        action: 'TEST_EVENT_B',
        module: 'TEST',
        entityType: 'PATIENT',
        entityId: patBId,
        summary: 'Evento exclusivo Org B',
        createdAt: new Date().toISOString(),
      }
    );

    state.data.branchReceiptSequences = {
      [`${orgA}::${branchA}`]: 15,
      [`${orgB}::${branchB}`]: 99,
    };
    state.data.orgEntitySequences = {
      [`${orgA}::PATIENT`]: 10,
      [`${orgB}::PATIENT`]: 42,
    };

    // Iniciar sesión como Admin A, Admin B y SUPER_ADMIN
    const loginA = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'admin.a@test.py', password: adminAPass }),
    });
    assert.equal(loginA.status, 200);

    const loginB = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'admin.b@test.py', password: adminBPass }),
    });
    assert.equal(loginB.status, 200);

    const loginSuper = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: superAdmin.email, password: superPass }),
    });
    assert.equal(loginSuper.status, 200);

    // 1. Verificar aislamiento total en GET /api/db/state para Admin A y Admin B
    const stateA = await apiRequest(baseUrl, `/api/db/state?organizationId=${orgB}`, { cookie: loginA.sidCookie });
    assert.equal(stateA.status, 200);
    assert.equal(stateA.json.data.organization.id, orgA);
    assert.ok(stateA.json.data.patients.every((p: any) => p.organizationId === orgA));
    assert.ok(!stateA.json.data.patients.some((p: any) => p.id === patBId));
    assert.ok(!stateA.json.data.services.some((s: any) => s.id === svcBId));
    assert.ok(!stateA.json.data.employees.some((e: any) => e.id === empBId));
    assert.ok(!stateA.json.data.payrollSettlements.some((s: any) => s.id === settBId));
    assert.ok(!stateA.json.data.payrollSettlementItems.some((i: any) => i.settlementId === settBId));
    assert.ok(!stateA.json.data.auditLogs.some((l: any) => l.organizationId === orgB));
    assert.equal(stateA.json.data.branchReceiptSequences[`${orgB}::${branchB}`], undefined);
    assert.equal(stateA.json.data.orgEntitySequences[`${orgB}::PATIENT`], undefined);

    const stateB = await apiRequest(baseUrl, '/api/db/state', { cookie: loginB.sidCookie });
    assert.equal(stateB.status, 200);
    assert.equal(stateB.json.data.organization.id, orgB);
    assert.ok(stateB.json.data.patients.every((p: any) => p.organizationId === orgB));
    assert.ok(!stateB.json.data.patients.some((p: any) => p.id === patAId));
    assert.ok(!stateB.json.data.services.some((s: any) => s.id === svcAId));
    assert.ok(!stateB.json.data.employees.some((e: any) => e.id === empAId));
    assert.ok(!stateB.json.data.auditLogs.some((l: any) => l.organizationId === orgA));
    assert.equal(stateB.json.data.branchReceiptSequences[`${orgA}::${branchA}`], undefined);

    // 2. Verificar SUPER_ADMIN estrictamente filtrado a la clínica activa sin mutar estado global
    const superStateB = await apiRequest(baseUrl, `/api/db/state?organizationId=${orgB}`, {
      cookie: loginSuper.sidCookie,
    });
    assert.equal(superStateB.status, 200);
    assert.equal(superStateB.json.activeOrganizationId, orgB);
    assert.equal(superStateB.json.data.organization.id, orgB);
    assert.ok(superStateB.json.data.patients.every((p: any) => p.organizationId === orgB));
    assert.ok(superStateB.json.data.employees.every((e: any) => e.organizationId === orgB));
    assert.ok(superStateB.json.data.auditLogs.every((l: any) => l.organizationId === orgB));
    assert.ok(superStateB.json.data.users.every((u: any) => u.organizationId === orgB));
    // El estado global en servidor no debe haber sido mutado al consultar Org B
    assert.equal(state.data.organization.id, originalGlobalOrgId);

    // SUPER_ADMIN pidiendo una organización inexistente recibe 404
    const superUnknown = await apiRequest(baseUrl, '/api/db/state?organizationId=org-no-existe', {
      cookie: loginSuper.sidCookie,
    });
    assert.equal(superUnknown.status, 404);

    // 3. GET /api/users y GET /api/audit-logs acotados por empresa incluso para SUPER_ADMIN
    const usersSuperB = await apiRequest(baseUrl, `/api/users?organizationId=${orgB}`, {
      cookie: loginSuper.sidCookie,
    });
    assert.equal(usersSuperB.status, 200);
    assert.ok(Array.isArray(usersSuperB.json) && usersSuperB.json.length > 0);
    assert.ok(usersSuperB.json.every((u: any) => u.organizationId === orgB));

    const auditSuperB = await apiRequest(baseUrl, `/api/audit-logs?organizationId=${orgB}`, {
      cookie: loginSuper.sidCookie,
    });
    assert.equal(auditSuperB.status, 200);
    assert.ok(auditSuperB.json.logs.length > 0);
    assert.ok(auditSuperB.json.logs.every((l: any) => l.organizationId === orgB));

    const auditAdminACross = await apiRequest(baseUrl, `/api/audit-logs?organizationId=${orgB}`, {
      cookie: loginA.sidCookie,
    });
    assert.equal(auditAdminACross.status, 200);
    assert.ok(auditAdminACross.json.logs.every((l: any) => l.organizationId === orgA));

    // 4. POST /api/db/delta: bloqueo IDOR de sobrescritura y borrado cruzado (404)
    const idorOverwrite = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: loginA.sidCookie,
      body: JSON.stringify({
        upserts: {
          patients: [
            {
              id: patBId,
              organizationId: orgA, // intenta secuestrar el ID de Org B
              primaryBranchId: branchA,
              firstName: 'HACKED',
              lastName: 'HACKED',
              documentNumber: '9999999',
              status: 'ACTIVE',
            },
          ],
        },
      }),
    });
    assert.equal(idorOverwrite.status, 404);
    const patBAfterOverwrite = state.data.patients.find((p: any) => p.id === patBId);
    assert.equal(patBAfterOverwrite.firstName, 'Beatriz');
    assert.equal(patBAfterOverwrite.organizationId, orgB);

    const idorDelete = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: loginA.sidCookie,
      body: JSON.stringify({
        deletes: {
          services: [svcBId],
        },
      }),
    });
    assert.equal(idorDelete.status, 404);
    assert.ok(state.data.services.some((s: any) => s.id === svcBId));

    // 5. POST /api/db/delta: rechaza organizationId ajeno (404) y FUERZA organizationId del actor si se omite
    const spoofCreate = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: loginA.sidCookie,
      body: JSON.stringify({
        upserts: {
          patients: [
            {
              id: 'pat-spoof-new-01',
              organizationId: orgB, // intenta crear paciente dentro de Org B
              primaryBranchId: branchA,
              firstName: 'Nuevo',
              lastName: 'Bloqueado',
              documentNumber: '5555555',
              status: 'ACTIVE',
            },
          ],
        },
      }),
    });
    assert.equal(spoofCreate.status, 404);
    assert.ok(!state.data.patients.some((p: any) => p.id === 'pat-spoof-new-01'));

    const omittedOrgCreate = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: loginA.sidCookie,
      body: JSON.stringify({
        upserts: {
          patients: [
            {
              id: 'pat-forced-org-01',
              primaryBranchId: branchA,
              firstName: 'Nuevo',
              lastName: 'Forzado',
              documentNumber: '5555556',
              status: 'ACTIVE',
            },
          ],
        },
      }),
    });
    assert.equal(omittedOrgCreate.status, 200);
    const createdForced = state.data.patients.find((p: any) => p.id === 'pat-forced-org-01');
    assert.equal(createdForced.organizationId, orgA);

    // 6. POST /api/db/delta: rechazo de FK cruzada entre empresas (incluso para SUPER_ADMIN)
    const crossFkDelta = await apiRequest(baseUrl, '/api/db/delta', {
      method: 'POST',
      cookie: loginSuper.sidCookie,
      body: JSON.stringify({
        upserts: {
          treatments: [
            {
              id: 'treat-cross-fk-01',
              organizationId: orgA,
              branchId: branchA,
              patientId: patBId, // paciente de Org B en tratamiento de Org A
              odontologistId: docAId,
              serviceId: svcAId,
              serviceNameSnapshot: 'Limpieza Alpha',
              status: 'PENDIENTE',
              agreedPrice: 100000,
              paidAmount: 0,
              balanceDue: 100000,
            },
          ],
        },
      }),
    });
    assert.equal(crossFkDelta.status, 404);
    assert.ok(!state.data.treatments.some((t: any) => t.id === 'treat-cross-fk-01'));

    // 7. Endpoints REST: acceso por ID de otra organización o FK cruzada devuelve 404 sin filtrar existencia
    const putCrossPatient = await apiRequest(baseUrl, `/api/patients/${patBId}`, {
      method: 'PUT',
      cookie: loginA.sidCookie,
      body: JSON.stringify({ firstName: 'Modificado' }),
    });
    assert.equal(putCrossPatient.status, 404);
    assert.equal(state.data.patients.find((p: any) => p.id === patBId).firstName, 'Beatriz');

    const postCrossPatientBranch = await apiRequest(baseUrl, '/api/patients', {
      method: 'POST',
      cookie: loginA.sidCookie,
      body: JSON.stringify({
        firstName: 'Intento',
        lastName: 'Cruzado',
        documentNumber: '6666666',
        phone: '+595981000001',
        primaryBranchId: branchB,
      }),
    });
    assert.equal(postCrossPatientBranch.status, 404);

    const postCrossAppt = await apiRequest(baseUrl, '/api/appointments', {
      method: 'POST',
      cookie: loginA.sidCookie,
      body: JSON.stringify({
        branchId: branchA,
        patientId: patBId,
        odontologistId: docAId,
        serviceId: svcAId,
        appointmentDate: '2026-12-10',
        startTime: '09:00',
        durationMin: 30,
      }),
    });
    assert.equal(postCrossAppt.status, 404);

    const postCrossPayment = await apiRequest(baseUrl, `/api/treatments/${treatBId}/payments`, {
      method: 'POST',
      cookie: loginA.sidCookie,
      body: JSON.stringify({ amount: 50000, paymentMethod: 'EFECTIVO' }),
    });
    assert.equal(postCrossPayment.status, 404);

    const postCrossQuoteApprove = await apiRequest(baseUrl, `/api/quotes/${quoteBId}/approve`, {
      method: 'POST',
      cookie: loginA.sidCookie,
    });
    assert.equal(postCrossQuoteApprove.status, 404);

    const postCrossUserReset = await apiRequest(baseUrl, `/api/users/${adminBId}/reset-password`, {
      method: 'POST',
      cookie: loginA.sidCookie,
      body: JSON.stringify({ newPassword: 'Hacked#2026' }),
    });
    assert.equal(postCrossUserReset.status, 404);

    const putCrossEmp = await apiRequest(baseUrl, `/api/payroll/employees/${empBId}`, {
      method: 'PUT',
      cookie: loginA.sidCookie,
      body: JSON.stringify({ position: 'Modificado' }),
    });
    assert.equal(putCrossEmp.status, 404);

    const approveCrossSett = await apiRequest(baseUrl, `/api/payroll/settlements/${settBId}/approve`, {
      method: 'POST',
      cookie: loginA.sidCookie,
    });
    assert.equal(approveCrossSett.status, 404);

    const postCrossClinical = await apiRequest(baseUrl, '/api/clinical-records', {
      method: 'POST',
      cookie: loginA.sidCookie,
      body: JSON.stringify({
        patientId: patBId,
        branchId: branchA,
        odontologistId: docAId,
        diagnosis: 'Intento cruzado',
        treatmentPerformed: 'Intento cruzado',
      }),
    });
    assert.equal(postCrossClinical.status, 404);

    // 8. Numeración independiente por empresa en claimNumber al aprobar presupuestos en Org A y Org B
    const approveA = await apiRequest(baseUrl, `/api/quotes/${quoteAId}/approve`, {
      method: 'POST',
      cookie: loginA.sidCookie,
    });
    assert.equal(approveA.status, 200);
    assert.ok(approveA.json.insuranceClaim?.claimNumber?.endsWith('-0001'));

    const approveB = await apiRequest(baseUrl, `/api/quotes/${quoteBId}/approve`, {
      method: 'POST',
      cookie: loginB.sidCookie,
    });
    assert.equal(approveB.status, 200);
    assert.ok(approveB.json.insuranceClaim?.claimNumber?.endsWith('-0001'));
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = prevDataDir;
    }
    if (prevNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = prevNodeEnv;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
