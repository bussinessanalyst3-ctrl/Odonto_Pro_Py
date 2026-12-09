import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  allocatePaymentToInstallments,
  buildOrthodonticsPaymentConcept,
  computeClampedDueDate,
  computeInstallmentStatus,
  generateInstallmentSchedule,
  isInstallmentEditable,
  revertInstallmentAllocations,
  TreatmentInstallmentRecord,
} from '../src/utils/orthodonticsPlan.ts';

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

test('Etapa 2 — Motor puro de Ortodoncia: redondeo en última cuota, vencimiento día 31 en meses cortos/bisiesto, estados y cascada', () => {
  // 1) Redondeo entero PYG: ₲ 1.000.000 / 3 => 333.333, 333.333, 333.334
  const scheduleResult = generateInstallmentSchedule({
    count: 3,
    agreedTotal: 1000000,
    startDate: '2026-01-31',
    dueDay: 31,
    todayAsuncionIso: '2026-01-31',
  });

  assert.equal(scheduleResult.installments.length, 3);
  assert.equal(scheduleResult.totalAmount, 1000000);
  assert.deepEqual(
    scheduleResult.installments.map((i) => i.expectedAmount),
    [333333, 333333, 333334]
  );
  assert.equal(
    scheduleResult.installments.reduce((acc, i) => acc + i.expectedAmount, 0),
    1000000
  );
  // Meses cortos en año no bisiesto (2026): ene 31 -> feb 28 -> mar 31
  assert.deepEqual(
    scheduleResult.installments.map((i) => i.dueDate),
    ['2026-01-31', '2026-02-28', '2026-03-31']
  );

  // 2) Año bisiesto (2028) y abril (30 días)
  assert.equal(computeClampedDueDate(2028, 1, 1, 31), '2028-02-29');
  assert.equal(computeClampedDueDate(2026, 4, 0, 31), '2026-04-30');
  assert.equal(computeClampedDueDate(2026, 2, 0, 30), '2026-02-28');

  const records: TreatmentInstallmentRecord[] = scheduleResult.installments.map((draft, idx) => ({
    id: `inst-${idx + 1}`,
    organizationId: 'org-1',
    branchId: 'br-1',
    treatmentId: 'tr-1',
    patientId: 'pat-1',
    installmentNumber: draft.installmentNumber,
    dueDate: draft.dueDate,
    expectedAmount: draft.expectedAmount,
    paidAmount: 0,
    status: draft.status,
  }));

  // 3) Estados dinámicos respecto a hoy en America/Asuncion
  assert.equal(computeInstallmentStatus(records[0], '2026-01-31'), 'PENDIENTE');
  assert.equal(computeInstallmentStatus(records[0], '2026-02-01'), 'VENCIDA');
  assert.equal(isInstallmentEditable(records[0], 'EN_PROGRESO'), true);
  assert.equal(isInstallmentEditable(records[0], 'CANCELADO'), false);

  const mockTreatment = {
    planCategory: 'ORTODONCIA',
    orthodonticsPaymentMode: 'CUOTAS',
    orthodonticsAppliance: 'Brackets metálicos',
    totalSessions: 3,
  };

  // 4) Pago parcial + cascada automática + reversión exacta
  const partialRes = allocatePaymentToInstallments({
    installments: records,
    amount: 100000,
    targetInstallmentId: records[0].id,
    todayAsuncionIso: '2026-01-31',
  });
  assert.equal(partialRes.allocations.length, 1);
  assert.equal(partialRes.allocations[0].appliedAmount, 100000);
  assert.equal(partialRes.updatedInstallments[0].status, 'PARCIAL');
  assert.equal(isInstallmentEditable(partialRes.updatedInstallments[0], 'EN_PROGRESO'), false);

  const partialConcept = buildOrthodonticsPaymentConcept({
    treatment: mockTreatment,
    totalInstallmentsCount: 3,
    allocations: partialRes.allocations,
    updatedInstallments: partialRes.updatedInstallments,
  });
  assert.match(partialConcept, /cuota 1 de 3 \(pago parcial\)/i);

  // Aplicar estado tras pago parcial a la lista completa
  const afterPartial = records.map(
    (r) => partialRes.updatedInstallments.find((u) => u.id === r.id) || { ...r }
  );

  // Pago excedente que salda cuota 1 (233.333), cuota 2 (333.333) y abona cuota 3 (33.334)
  const cascadeRes = allocatePaymentToInstallments({
    installments: afterPartial,
    amount: 600000,
    targetInstallmentId: records[0].id,
    todayAsuncionIso: '2026-02-15',
  });
  assert.equal(cascadeRes.allocations.length, 3);
  assert.deepEqual(
    cascadeRes.allocations.map((a) => ({ n: a.installmentNumber, amt: a.appliedAmount })),
    [
      { n: 1, amt: 233333 },
      { n: 2, amt: 333333 },
      { n: 3, amt: 33334 },
    ]
  );
  assert.equal(cascadeRes.updatedInstallments[0].status, 'PAGADA');
  assert.equal(cascadeRes.updatedInstallments[1].status, 'PAGADA');
  assert.equal(cascadeRes.updatedInstallments[2].status, 'PARCIAL');
  assert.equal(cascadeRes.unallocatedRemainder, 0);

  const cascadeConcept = buildOrthodonticsPaymentConcept({
    treatment: mockTreatment,
    totalInstallmentsCount: 3,
    allocations: cascadeRes.allocations,
    updatedInstallments: cascadeRes.updatedInstallments,
  });
  assert.match(cascadeConcept, /cuotas 1 a 3 de 3/i);

  // Reversión limpia del pago en cascada
  const afterCascade = afterPartial.map(
    (r) => cascadeRes.updatedInstallments.find((u) => u.id === r.id) || { ...r }
  );
  const reverted = revertInstallmentAllocations({
    installments: afterCascade,
    allocations: cascadeRes.allocations,
    todayAsuncionIso: '2026-02-15',
  });
  assert.equal(reverted[0].paidAmount, 100000);
  assert.equal(reverted[0].status, 'PARCIAL');
  assert.equal(reverted[1].paidAmount, 0);
  assert.equal(reverted[1].status, 'PENDIENTE');
  assert.equal(reverted[2].paidAmount, 0);
  assert.equal(reverted[2].status, 'PENDIENTE');
});

test('Etapa 2 — E2E HTTP: Plan de Ortodoncia (Cuotas, Edición, Parcial/Cascada, Anulación, Pagos Libres sin tope, Control sin doble cobro, Cancelación, Aislamiento y Caja Obligatoria)', async () => {
  const prevFlag = process.env.CASH_REQUIRE_OPEN_SHIFT;
  delete process.env.CASH_REQUIRE_OPEN_SHIFT;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-ortho-etapa2-'));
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
    const superPass = 'OrthoPass#2026';
    const superHash = createPbkdf2Hash(superPass);
    const superAdmin = serverState.data.users.find((u: any) => u.roleId === 'SUPER_ADMIN');
    superAdmin.passwordHash = superHash.hash;
    superAdmin.passwordSalt = superHash.salt;
    superAdmin.passwordIterations = superHash.iterations;

    const orgId = serverState.data.organization.id;
    const branchA = serverState.data.branches[0];

    // Asegurar profesional de salud activo y un usuario NO profesional de salud
    let healthPro = serverState.data.users.find(
      (u: any) =>
        u.organizationId === orgId &&
        (u.isHealthProfessional === true || u.roleId === 'ODONTOLOGO') &&
        u.status === 'ACTIVE'
    );
    if (!healthPro) {
      healthPro = {
        id: crypto.randomUUID(),
        organizationId: orgId,
        branchIds: [branchA.id],
        roleId: 'ODONTOLOGO',
        email: 'dra.ortodoncia@clinica.test',
        firstName: 'Ana',
        lastName: 'Ortodoncista',
        status: 'ACTIVE',
        isHealthProfessional: true,
        specialty: 'Ortodoncia',
        professionalLicense: 'MSPBS-9981',
        createdAt: new Date().toISOString(),
      };
      serverState.data.users.push(healthPro);
    }

    let adminOnlyUser = serverState.data.users.find(
      (u: any) =>
        u.organizationId === orgId &&
        u.isHealthProfessional !== true &&
        u.roleId !== 'ODONTOLOGO' &&
        u.status === 'ACTIVE'
    );
    if (!adminOnlyUser) {
      adminOnlyUser = {
        id: crypto.randomUUID(),
        organizationId: orgId,
        branchIds: [branchA.id],
        roleId: 'RECEPCION',
        email: 'recepcion.ortho@clinica.test',
        firstName: 'Luis',
        lastName: 'Recepción',
        status: 'ACTIVE',
        isHealthProfessional: false,
        createdAt: new Date().toISOString(),
      };
      serverState.data.users.push(adminOnlyUser);
    }

    // Sembrar paciente de prueba
    let patient = serverState.data.patients.find((p: any) => p.organizationId === orgId);
    if (!patient) {
      patient = {
        id: crypto.randomUUID(),
        organizationId: orgId,
        primaryBranchId: branchA.id,
        patientCode: 'PAC-0010',
        firstName: 'Sofía',
        lastName: 'Ramírez',
        documentType: 'CI',
        documentNumber: '5123456',
        phone: '0981555111',
        status: 'ACTIVE',
        modality: 'PARTICULAR',
        createdAt: new Date().toISOString(),
      };
      serverState.data.patients.push(patient);
    }

    // Sembrar una segunda organización (Tenant B) para validar aislamiento estricto
    const orgBId = crypto.randomUUID();
    const branchBId = crypto.randomUUID();
    const userBPass = 'TenantB#2026';
    const userBHash = createPbkdf2Hash(userBPass);
    const userB = {
      id: crypto.randomUUID(),
      organizationId: orgBId,
      branchIds: [branchBId],
      roleId: 'ADMIN_ORGANIZACION',
      email: 'admin.tenantb@clinica.test',
      firstName: 'Carlos',
      lastName: 'TenantB',
      status: 'ACTIVE',
      isHealthProfessional: false,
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
      name: 'Clínica B Test',
      legalName: 'Clínica B S.A.',
      ruc: '80099999-1',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    });
    serverState.data.branches.push({
      id: branchBId,
      organizationId: orgBId,
      name: 'Sucursal B',
      code: 'SB-01',
      status: 'ACTIVE',
      isMain: true,
      createdAt: new Date().toISOString(),
    });
    serverState.data.users.push(userB);

    // Login SUPER_ADMIN (Tenant A)
    const loginA = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: superAdmin.email, password: superPass }),
    });
    assert.equal(loginA.status, 200);
    const cookieA = loginA.sidCookie;

    // Login Tenant B
    const loginB = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: userB.email, password: userBPass }),
    });
    assert.equal(loginB.status, 200);
    const cookieB = loginB.sidCookie;

    // 1) Validaciones de profesional obligatorio y solo profesional de la salud
    const missingProRes = await apiRequest(baseUrl, '/api/treatments/orthodontics', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        patientId: patient.id,
        branchId: branchA.id,
        odontologistId: '',
        startDate: '2026-01-31',
        orthodonticsAppliance: 'Brackets metálicos',
        orthodonticsPaymentMode: 'CUOTAS',
        installmentCount: 3,
        agreedTotal: 1000000,
        orthodonticsDueDay: 31,
      }),
    });
    assert.equal(missingProRes.status, 400);

    const nonHealthProRes = await apiRequest(baseUrl, '/api/treatments/orthodontics', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        patientId: patient.id,
        branchId: branchA.id,
        odontologistId: adminOnlyUser.id,
        startDate: '2026-01-31',
        orthodonticsAppliance: 'Brackets metálicos',
        orthodonticsPaymentMode: 'CUOTAS',
        installmentCount: 3,
        agreedTotal: 1000000,
        orthodonticsDueDay: 31,
      }),
    });
    assert.equal(nonHealthProRes.status, 400);

    // 2) Crear Plan de Ortodoncia por CUOTAS sin ningún servicio del catálogo
    const createCuotasRes = await apiRequest(baseUrl, '/api/treatments/orthodontics', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        patientId: patient.id,
        branchId: branchA.id,
        odontologistId: healthPro.id,
        startDate: '2026-01-31',
        orthodonticsAppliance: 'Brackets metálicos',
        orthodonticsPaymentMode: 'CUOTAS',
        installmentCount: 3,
        agreedTotal: 1000000,
        orthodonticsDueDay: 31,
        notes: 'Plan de prueba sin servicio de catálogo',
      }),
    });
    assert.equal(createCuotasRes.status, 201, `Error creando plan: ${createCuotasRes.text}`);
    const orthoPlan = createCuotasRes.json.treatment;
    const initialInstallments = createCuotasRes.json.installments;
    assert.equal(orthoPlan.planCategory, 'ORTODONCIA');
    assert.equal(orthoPlan.serviceId, null);
    assert.equal(orthoPlan.hasAgreedTotal, true);
    assert.equal(orthoPlan.totalAmount, 1000000);
    assert.equal(orthoPlan.balanceDue, 1000000);
    assert.ok(String(orthoPlan.treatmentCode || '').startsWith('TRA-'));
    assert.equal(initialInstallments.length, 3);
    assert.deepEqual(
      initialInstallments.map((i: any) => i.expectedAmount),
      [333333, 333333, 333334]
    );
    assert.deepEqual(
      initialInstallments.map((i: any) => i.dueDate),
      ['2026-01-31', '2026-02-28', '2026-03-31']
    );

    // 3) Editar cuota pendiente #2 antes de ser cobrada
    const inst1 = initialInstallments[0];
    const inst2 = initialInstallments[1];
    const editInst2Res = await apiRequest(
      baseUrl,
      `/api/treatments/${orthoPlan.id}/installments/${inst2.id}`,
      {
        method: 'PATCH',
        cookie: cookieA,
        body: JSON.stringify({
          expectedAmount: 350000,
          dueDate: '2026-02-25',
          notes: 'Ajuste acordado',
        }),
      }
    );
    assert.equal(editInst2Res.status, 200, editInst2Res.text);
    assert.equal(editInst2Res.json.installment.expectedAmount, 350000);
    assert.equal(editInst2Res.json.installment.dueDate, '2026-02-25');
    assert.equal(editInst2Res.json.treatment.totalAmount, 1016667);
    assert.equal(editInst2Res.json.treatment.balanceDue, 1016667);

    // 4) Cobro parcial de cuota #1 (₲ 100.000) -> cuota queda PARCIAL y bloqueada para edición
    const payPartialRes = await apiRequest(baseUrl, `/api/treatments/${orthoPlan.id}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        amount: 100000,
        paymentMethod: 'EFECTIVO',
        treatmentInstallmentId: inst1.id,
      }),
    });
    assert.equal(payPartialRes.status, 201, payPartialRes.text);
    assert.ok(String(payPartialRes.json.payment.receiptNumber || '').startsWith('REC-'));
    assert.match(String(payPartialRes.json.payment.notes || ''), /cuota 1 de 3 \(pago parcial\)/i);
    assert.equal(payPartialRes.json.installments[0].paidAmount, 100000);
    assert.equal(payPartialRes.json.installments[0].status, 'PARCIAL');

    // Intentar editar cuota #1 ya parcialmente pagada -> 409 INSTALLMENT_ALREADY_PAID
    const blockedEditRes = await apiRequest(
      baseUrl,
      `/api/treatments/${orthoPlan.id}/installments/${inst1.id}`,
      {
        method: 'PATCH',
        cookie: cookieA,
        body: JSON.stringify({ expectedAmount: 300000 }),
      }
    );
    assert.equal(blockedEditRes.status, 409);
    assert.equal(blockedEditRes.json.code, 'INSTALLMENT_ALREADY_PAID');

    // 5) Cobro con excedente (₲ 600.000) -> cascada automática sobre cuota 1 (233.333), cuota 2 (350.000) y cuota 3 (16.667)
    const payCascadeRes = await apiRequest(baseUrl, `/api/treatments/${orthoPlan.id}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        amount: 600000,
        paymentMethod: 'TRANSFERENCIA_SIPAP',
        treatmentInstallmentId: inst1.id,
      }),
    });
    assert.equal(payCascadeRes.status, 201, payCascadeRes.text);
    const cascadePayment = payCascadeRes.json.payment;
    assert.equal(cascadePayment.installmentAllocations.length, 3);
    assert.equal(
      cascadePayment.installmentAllocations.reduce((s: number, a: any) => s + a.appliedAmount, 0),
      600000
    );
    assert.match(String(cascadePayment.notes || ''), /cuotas 1 a 3 de 3/i);
    assert.equal(payCascadeRes.json.installments[0].status, 'PAGADA');
    assert.equal(payCascadeRes.json.installments[1].status, 'PAGADA');
    assert.equal(payCascadeRes.json.installments[2].paidAmount, 16667);
    assert.equal(payCascadeRes.json.installments[2].status, 'PARCIAL');

    // 6) Anular el cobro en cascada -> las cuotas se restauran con exactitud
    const annulRes = await apiRequest(baseUrl, `/api/payments/${cascadePayment.id}/annul`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ reason: 'Error de digitación en monto' }),
    });
    assert.equal(annulRes.status, 200, annulRes.text);
    assert.equal(annulRes.json.restoredInstallments.length, 3);
    assert.equal(annulRes.json.restoredInstallments[0].paidAmount, 100000);
    assert.equal(annulRes.json.restoredInstallments[0].status, 'PARCIAL');
    assert.equal(annulRes.json.restoredInstallments[1].paidAmount, 0);
    assert.equal(annulRes.json.restoredInstallments[2].paidAmount, 0);
    assert.equal(annulRes.json.restoredTreatment.paidAmount, 100000);
    assert.equal(annulRes.json.restoredTreatment.balanceDue, 916667);

    // 7) Aislamiento multi-tenant: Tenant B no puede editar cuotas ni cobrar un plan de Tenant A
    const crossTenantEdit = await apiRequest(
      baseUrl,
      `/api/treatments/${orthoPlan.id}/installments/${inst2.id}`,
      {
        method: 'PATCH',
        cookie: cookieB,
        body: JSON.stringify({ expectedAmount: 100000 }),
      }
    );
    assert.equal(crossTenantEdit.status, 404);

    const crossTenantPay = await apiRequest(baseUrl, `/api/treatments/${orthoPlan.id}/payments`, {
      method: 'POST',
      cookie: cookieB,
      body: JSON.stringify({ amount: 50000, paymentMethod: 'EFECTIVO' }),
    });
    assert.equal(crossTenantPay.status, 404);

    // 8) Crear Plan de Ortodoncia en PAGOS_LIBRES sin total fijo (hasAgreedTotal: false)
    const createFreeRes = await apiRequest(baseUrl, '/api/treatments/orthodontics', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        patientId: patient.id,
        branchId: branchA.id,
        odontologistId: healthPro.id,
        startDate: '2026-02-01',
        orthodonticsAppliance: 'Alineadores transparentes',
        orthodonticsPaymentMode: 'PAGOS_LIBRES',
        hasAgreedTotal: false,
      }),
    });
    assert.equal(createFreeRes.status, 201, createFreeRes.text);
    const freePlan = createFreeRes.json.treatment;
    assert.equal(freePlan.planCategory, 'ORTODONCIA');
    assert.equal(freePlan.orthodonticsPaymentMode, 'PAGOS_LIBRES');
    assert.equal(freePlan.hasAgreedTotal, false);
    assert.equal(freePlan.totalAmount, 0);
    assert.equal(freePlan.balanceDue, 0);
    assert.equal(createFreeRes.json.installments.length, 0);

    // Dos pagos libres sucesivos sin límite de saldo
    const freePay1 = await apiRequest(baseUrl, `/api/treatments/${freePlan.id}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ amount: 180000, paymentMethod: 'EFECTIVO' }),
    });
    assert.equal(freePay1.status, 201, freePay1.text);
    assert.match(String(freePay1.json.payment.notes || ''), /pago libre/i);
    assert.equal(freePay1.json.treatment.paidAmount, 180000);
    assert.equal(freePay1.json.treatment.balanceDue, 0);

    const freePay2 = await apiRequest(baseUrl, `/api/treatments/${freePlan.id}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ amount: 220000, paymentMethod: 'TARJETA_DEBITO' }),
    });
    assert.equal(freePay2.status, 201, freePay2.text);
    assert.equal(freePay2.json.treatment.paidAmount, 400000);
    assert.equal(freePay2.json.treatment.balanceDue, 0);

    // 9) Control clínico mensual SIN doble cobro
    const paymentsCountBeforeControl = serverState.data.payments.length;
    const movementsCountBeforeControl = serverState.data.cashMovements.length;
    const controlRes = await apiRequest(baseUrl, `/api/treatments/${freePlan.id}/progress`, {
      method: 'PATCH',
      cookie: cookieA,
      body: JSON.stringify({
        completedSessions: 1,
        controlNotes: 'Cambio de arco 0.016 NiTi — control mensual',
      }),
    });
    assert.equal(controlRes.status, 200, controlRes.text);
    assert.equal(controlRes.json.treatment.completedSessions, 1);
    assert.equal(serverState.data.payments.length, paymentsCountBeforeControl);
    assert.equal(serverState.data.cashMovements.length, movementsCountBeforeControl);

    // 10) Cancelar plan conserva todos los cobros ya registrados y bloquea nuevos cobros
    const cancelRes = await apiRequest(baseUrl, `/api/treatments/${freePlan.id}/status`, {
      method: 'PATCH',
      cookie: cookieA,
      body: JSON.stringify({ status: 'CANCELADO' }),
    });
    assert.equal(cancelRes.status, 200, cancelRes.text);
    assert.equal(cancelRes.json.treatment.status, 'CANCELADO');
    assert.equal(cancelRes.json.treatment.paidAmount, 400000);

    const payCancelledRes = await apiRequest(baseUrl, `/api/treatments/${freePlan.id}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ amount: 50000, paymentMethod: 'EFECTIVO' }),
    });
    assert.equal(payCancelledRes.status, 409);
    assert.equal(payCancelledRes.json.code, 'CONFLICT_TREATMENT_CANCELLED');

    // 11) Integración con Etapa 1 (CASH_REQUIRE_OPEN_SHIFT=true)
    const stateBeforeFlag = await apiRequest(baseUrl, '/api/db/state', { cookie: cookieA });
    for (const cr of (stateBeforeFlag.json.data.cashRegisters || []).filter(
      (r: any) => r.status === 'ABIERTA' && r.branchId === branchA.id
    )) {
      const movs = (stateBeforeFlag.json.data.cashMovements || []).filter(
        (m: any) => m.cashRegisterId === cr.id
      );
      const inCash = movs
        .filter((m: any) => m.movementType === 'INGRESO' && m.paymentMethod === 'EFECTIVO')
        .reduce((s: number, m: any) => s + Number(m.amount || 0), 0);
      const outCash = movs
        .filter((m: any) => m.movementType === 'EGRESO' && m.paymentMethod === 'EFECTIVO')
        .reduce((s: number, m: any) => s + Number(m.amount || 0), 0);
      const closeRes = await apiRequest(baseUrl, `/api/cash-registers/${cr.id}/close`, {
        method: 'POST',
        cookie: cookieA,
        body: JSON.stringify({
          closingAmountReal: Number(cr.openingAmount || 0) + inCash - outCash,
        }),
      });
      assert.equal(closeRes.status, 200);
    }

    process.env.CASH_REQUIRE_OPEN_SHIFT = 'true';
    const payWithClosedCash = await apiRequest(baseUrl, `/api/treatments/${orthoPlan.id}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ amount: 50000, paymentMethod: 'EFECTIVO' }),
    });
    assert.equal(payWithClosedCash.status, 409);
    assert.equal(payWithClosedCash.json.code, 'CAJA_CERRADA');

    // Abrir caja en branchA -> ahora el cobro de cuota funciona y queda ligado al turno
    const openCashRes = await apiRequest(baseUrl, '/api/cash-registers/open', {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({ branchId: branchA.id, openingAmount: 200000 }),
    });
    assert.equal(openCashRes.status, 201, openCashRes.text);
    const openedShiftId = openCashRes.json.cashRegister.id;

    const payWithOpenCash = await apiRequest(baseUrl, `/api/treatments/${orthoPlan.id}/payments`, {
      method: 'POST',
      cookie: cookieA,
      body: JSON.stringify({
        amount: 50000,
        paymentMethod: 'EFECTIVO',
        treatmentInstallmentId: inst1.id,
      }),
    });
    assert.equal(payWithOpenCash.status, 201, payWithOpenCash.text);
    assert.equal(payWithOpenCash.json.payment.cashRegisterId, openedShiftId);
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
