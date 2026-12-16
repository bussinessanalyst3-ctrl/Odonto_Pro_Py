import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  buildCashClosureCsv,
  computeCashRegisterArqueo,
  escapeCsvCell,
} from '../src/utils/cashClosureArqueo.ts';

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

test('Arqueo profesional — separa Efectivo, Transferencia, Crédito, Débito, QR, excluye ANULADO y neutraliza fórmulas CSV', () => {
  const summary = computeCashRegisterArqueo({
    openingAmount: 200_000,
    countedCash: 295_000,
    movements: [
      { id: '1', movementType: 'INGRESO', amount: 150_000, paymentMethod: 'EFECTIVO', status: 'ACTIVO' },
      { id: '2', movementType: 'EGRESO', amount: 50_000, paymentMethod: 'EFECTIVO', status: 'ACTIVO' },
      { id: '3', movementType: 'INGRESO', amount: 300_000, paymentMethod: 'TRANSFERENCIA_SIPAP', status: 'ACTIVO' },
      { id: '4', movementType: 'INGRESO', amount: 250_000, paymentMethod: 'TARJETA_CREDITO', status: 'ACTIVO' },
      { id: '5', movementType: 'INGRESO', amount: 120_000, paymentMethod: 'TARJETA_DEBITO', status: 'ACTIVO' },
      { id: '6', movementType: 'INGRESO', amount: 80_000, paymentMethod: 'QR_BANCARIO', status: 'ACTIVO' },
      // Anulado: NO debe sumar ni al efectivo ni al consolidado
      { id: '7', movementType: 'INGRESO', amount: 999_000, paymentMethod: 'EFECTIVO', status: 'ANULADO' },
    ],
  });

  assert.equal(summary.activeCount, 6);
  assert.equal(summary.annulledCount, 1);
  assert.equal(summary.annulledTotalAmount, 999_000);

  // Efectivo en cajón: 200.000 + 150.000 - 50.000 = 300.000
  assert.equal(summary.expectedCashInDrawer, 300_000);
  assert.equal(summary.countedCash, 295_000);
  assert.equal(summary.difference, -5_000);

  // Medios separados
  assert.equal(summary.byMethod.EFECTIVO.neto, 100_000);
  assert.equal(summary.byMethod.TRANSFERENCIA_SIPAP.neto, 300_000);
  assert.equal(summary.byMethod.TARJETA_CREDITO.neto, 250_000);
  assert.equal(summary.byMethod.TARJETA_DEBITO.neto, 120_000);
  assert.equal(summary.byMethod.QR_BANCARIO.neto, 80_000);

  // Todo suma al cierre: neto recaudado = 100 + 300 + 250 + 120 + 80 = 850.000; consolidado con fondo = 1.050.000
  assert.equal(summary.totalNetoRecaudado, 850_000);
  assert.equal(summary.totalGeneralConsolidado, 1_050_000);
  assert.equal(summary.totalGeneralReal, 1_045_000);

  // CSV formula neutralization
  assert.equal(escapeCsvCell('=CMD|calc'), `"'=CMD|calc"`);
  assert.equal(escapeCsvCell('+1+1'), `"'+1+1"`);
  const csv = buildCashClosureCsv({
    clinicName: 'Clínica Demo',
    branchName: 'Casa Central',
    shiftPeriod: '16/12/2026',
    summary,
    rows: [
      {
        fechaHora: '16/12/2026 10:00',
        tipo: 'INGRESO',
        estado: 'ACTIVO',
        medioPago: 'Tarjeta de Crédito',
        concepto: '=HYPERLINK("http://evil")',
        referencia: 'REC-0001',
        responsable: 'Admin',
        montoPyg: 250_000,
      },
    ],
  });
  assert.ok(csv.includes('Tarjeta de Crédito'));
  assert.ok(csv.includes('TOTAL GENERAL CONSOLIDADO'));
  assert.ok(csv.includes(`"'=HYPERLINK(""http://evil"")"`));
});

test('Caja Admin Edit/Annul + Arqueo Consolidado — RBAC estricto, sincronización de recibo/cuotas, aislamiento multi-empresa e inmutabilidad de turno cerrado', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-cash-admin-'));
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
    const orgId = serverState.data.organization.id;
    const branchA = serverState.data.branches[0];

    const pass = 'PassTest#2026';
    const hashObj = createPbkdf2Hash(pass);

    const superAdmin = serverState.data.users.find((u: any) => u.roleId === 'SUPER_ADMIN');
    superAdmin.passwordHash = hashObj.hash;
    superAdmin.passwordSalt = hashObj.salt;
    superAdmin.passwordIterations = hashObj.iterations;

    const createTestUser = (roleId: string, email: string, targetOrgId: string, targetBranchId: string) => {
      const id = crypto.randomUUID();
      serverState.data.users.push({
        id,
        organizationId: targetOrgId,
        roleId,
        firstName: roleId,
        lastName: 'Tester',
        email,
        username: email.split('@')[0],
        passwordHash: hashObj.hash,
        passwordSalt: hashObj.salt,
        passwordIterations: hashObj.iterations,
        status: 'ACTIVE',
        permissionsVersion: 1,
        customPermissions: [],
        revokedPermissions: [],
        assignedRestrictions: [],
        allowedNavTabs: [],
        createdAt: new Date().toISOString(),
      });
      serverState.data.userBranches.push({
        userId: id,
        branchId: targetBranchId,
        isDefault: true,
      });
      return id;
    };

    createTestUser('ADMIN_ORGANIZACION', 'admin.org@test.py', orgId, branchA.id);
    createTestUser('ADMIN_SUCURSAL', 'admin.suc@test.py', orgId, branchA.id);
    createTestUser('CAJA', 'cajero@test.py', orgId, branchA.id);

    // Segunda organización para verificar aislamiento multi-tenant (404)
    const orgBId = crypto.randomUUID();
    const branchBId = crypto.randomUUID();
    serverState.organizationsList.push({
      id: orgBId,
      code: 'ORGB',
      name: 'Clínica Externa B',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    });
    serverState.data.branches.push({
      id: branchBId,
      organizationId: orgBId,
      code: 'BRB',
      name: 'Sucursal B',
      city: 'Asunción',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    });
    createTestUser('ADMIN_ORGANIZACION', 'admin.orgb@test.py', orgBId, branchBId);

    // Profesional de salud + paciente para plan de ortodoncia vinculado a recibo
    const doctorId = createTestUser('ODONTOLOGO', 'doc.orto@test.py', orgId, branchA.id);
    const patientId = crypto.randomUUID();
    serverState.data.patients.push({
      id: patientId,
      organizationId: orgId,
      primaryBranchId: branchA.id,
      patientCode: 'PAC-9001',
      documentType: 'CI',
      documentNumber: '4555666',
      firstName: 'Sofía',
      lastName: 'Benítez',
      phone: '0981111222',
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    });

    // Cerrar cualquier turno abierto preexistente en branchA
    for (const cr of serverState.data.cashRegisters || []) {
      if (cr.branchId === branchA.id && cr.status === 'ABIERTA') {
        cr.status = 'CERRADA';
        cr.closedAt = new Date().toISOString();
      }
    }

    const login = async (email: string) => {
      const res = await apiRequest(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier: email, password: pass }),
      });
      assert.equal(res.status, 200, `Login falló para ${email}: ${res.text}`);
      return res.sidCookie;
    };

    const superCookie = await login(superAdmin.email);
    const adminOrgCookie = await login('admin.org@test.py');
    const adminSucCookie = await login('admin.suc@test.py');
    const cajeroCookie = await login('cajero@test.py');
    const orgBAdminCookie = await login('admin.orgb@test.py');

    // 1) Abrir turno de caja con fondo 200.000
    const openRes = await apiRequest(baseUrl, '/api/cash-registers/open', {
      method: 'POST',
      cookie: adminOrgCookie,
      body: JSON.stringify({
        branchId: branchA.id,
        openingAmount: 200_000,
        observations: 'Turno de prueba arqueo profesional',
      }),
    });
    assert.equal(openRes.status, 201, openRes.text);
    const cashRegisterId = openRes.json.cashRegister.id;

    // 2) Registrar movimientos de prueba (Efectivo, Transferencia, Crédito)
    const movManualRes = await apiRequest(baseUrl, `/api/cash-registers/${cashRegisterId}/movements`, {
      method: 'POST',
      cookie: cajeroCookie,
      body: JSON.stringify({
        movementType: 'INGRESO',
        amount: 150_000,
        paymentMethod: 'EFECTIVO',
        concept: 'Venta kit higiene dental',
      }),
    });
    assert.equal(movManualRes.status, 201, movManualRes.text);
    const manualMovementId = movManualRes.json.cashMovement.id;

    const movSipapRes = await apiRequest(baseUrl, `/api/cash-registers/${cashRegisterId}/movements`, {
      method: 'POST',
      cookie: cajeroCookie,
      body: JSON.stringify({
        movementType: 'INGRESO',
        amount: 300_000,
        paymentMethod: 'TRANSFERENCIA_SIPAP',
        concept: 'Transferencia varios',
        referenceNumber: 'SIPAP-001',
      }),
    });
    assert.equal(movSipapRes.status, 201, movSipapRes.text);

    // 3) Crear plan de ortodoncia (2 cuotas de 400.000) y cobrar cuota 1 (genera recibo REC + movimiento)
    const orthoPlanRes = await apiRequest(baseUrl, '/api/treatments/orthodontics', {
      method: 'POST',
      cookie: adminOrgCookie,
      body: JSON.stringify({
        branchId: branchA.id,
        patientId,
        odontologistId: doctorId,
        startDate: '2026-12-01',
        orthodonticsAppliance: 'Brackets metálicos',
        orthodonticsPaymentMode: 'CUOTAS',
        installmentCount: 2,
        agreedTotal: 800_000,
        orthodonticsDueDay: 10,
      }),
    });
    assert.equal(orthoPlanRes.status, 201, orthoPlanRes.text);
    const orthoTreatmentId = orthoPlanRes.json.treatment.id;
    const firstInstallmentId = orthoPlanRes.json.installments[0].id;

    const orthoPayRes = await apiRequest(baseUrl, `/api/treatments/${orthoTreatmentId}/payments`, {
      method: 'POST',
      cookie: cajeroCookie,
      body: JSON.stringify({
        amount: 400_000,
        paymentMethod: 'EFECTIVO',
        treatmentInstallmentId: firstInstallmentId,
      }),
    });
    assert.equal(orthoPayRes.status, 201, orthoPayRes.text);
    const orthoMovementId = orthoPayRes.json.cashMovement.id;
    const orthoPaymentId = orthoPayRes.json.payment.id;

    // 4) RBAC estricto: CAJERO y ADMIN_SUCURSAL deben recibir 403 al editar o anular
    const cajeroEdit = await apiRequest(
      baseUrl,
      `/api/cash-registers/${cashRegisterId}/movements/${manualMovementId}`,
      {
        method: 'PATCH',
        cookie: cajeroCookie,
        body: JSON.stringify({
          amount: 120_000,
          paymentMethod: 'EFECTIVO',
          concept: 'Intento cajero',
          reason: 'Motivo no autorizado',
        }),
      }
    );
    assert.equal(cajeroEdit.status, 403);

    const sucEdit = await apiRequest(
      baseUrl,
      `/api/cash-registers/${cashRegisterId}/movements/${manualMovementId}`,
      {
        method: 'PATCH',
        cookie: adminSucCookie,
        body: JSON.stringify({
          amount: 120_000,
          paymentMethod: 'EFECTIVO',
          concept: 'Intento admin sucursal',
          reason: 'Motivo no autorizado',
        }),
      }
    );
    assert.equal(sucEdit.status, 403);

    const sucAnnul = await apiRequest(
      baseUrl,
      `/api/cash-registers/${cashRegisterId}/movements/${manualMovementId}/annul`,
      {
        method: 'POST',
        cookie: adminSucCookie,
        body: JSON.stringify({ reason: 'Intento admin sucursal anular' }),
      }
    );
    assert.equal(sucAnnul.status, 403);

    // 5) Aislamiento multi-empresa: ADMIN_ORGANIZACION de otra clínica recibe 404
    const crossTenantEdit = await apiRequest(
      baseUrl,
      `/api/cash-registers/${cashRegisterId}/movements/${manualMovementId}`,
      {
        method: 'PATCH',
        cookie: orgBAdminCookie,
        body: JSON.stringify({
          amount: 100_000,
          paymentMethod: 'EFECTIVO',
          concept: 'Cross tenant',
          reason: 'Intento entre empresas',
        }),
      }
    );
    assert.equal(crossTenantEdit.status, 404);

    // 6) ADMIN_ORGANIZACION edita movimiento manual (cambia monto y medio a TARJETA_CREDITO)
    const editManualRes = await apiRequest(
      baseUrl,
      `/api/cash-registers/${cashRegisterId}/movements/${manualMovementId}`,
      {
        method: 'PATCH',
        cookie: adminOrgCookie,
        body: JSON.stringify({
          amount: 180_000,
          paymentMethod: 'TARJETA_CREDITO',
          concept: 'Venta kit higiene dental (POS Crédito)',
          referenceNumber: 'POS-991',
          reason: 'El cliente abonó con tarjeta de crédito y se corrigió monto',
        }),
      }
    );
    assert.equal(editManualRes.status, 200, editManualRes.text);
    assert.equal(editManualRes.json.cashMovement.amount, 180_000);
    assert.equal(editManualRes.json.cashMovement.paymentMethod, 'TARJETA_CREDITO');
    assert.equal(editManualRes.json.auditLogs[0].action, 'EDIT_CASH_MOVEMENT');

    // 7) SUPER_ADMIN edita movimiento vinculado a recibo REC de ortodoncia (400k Efectivo -> 350k Tarjeta Débito)
    const editOrthoRes = await apiRequest(
      baseUrl,
      `/api/cash-registers/${cashRegisterId}/movements/${orthoMovementId}`,
      {
        method: 'PATCH',
        cookie: superCookie,
        body: JSON.stringify({
          amount: 350_000,
          paymentMethod: 'TARJETA_DEBITO',
          concept: 'Ortodoncia - cuota 1 (ajustada débito)',
          reason: 'Corrección de monto y medio de pago por recibo emitido',
        }),
      }
    );
    assert.equal(editOrthoRes.status, 200, editOrthoRes.text);
    assert.equal(editOrthoRes.json.payment.id, orthoPaymentId);
    assert.equal(editOrthoRes.json.payment.amount, 350_000);
    assert.equal(editOrthoRes.json.payment.paymentMethod, 'TARJETA_DEBITO');
    assert.equal(editOrthoRes.json.treatment.paidAmount, 350_000);
    assert.equal(editOrthoRes.json.treatment.balanceDue, 450_000);
    assert.equal(editOrthoRes.json.installments[0].paidAmount, 350_000);
    assert.equal(editOrthoRes.json.installments[0].status, 'PARCIAL');

    // 8) ADMIN_ORGANIZACION anula el movimiento vinculado al recibo REC (debe anular recibo y restaurar cuota + saldo)
    const annulOrthoRes = await apiRequest(
      baseUrl,
      `/api/cash-registers/${cashRegisterId}/movements/${orthoMovementId}/annul`,
      {
        method: 'POST',
        cookie: adminOrgCookie,
        body: JSON.stringify({ reason: 'Cobro duplicado detectado antes del cierre' }),
      }
    );
    assert.equal(annulOrthoRes.status, 200, annulOrthoRes.text);
    assert.equal(annulOrthoRes.json.cashMovement.status, 'ANULADO');
    assert.equal(annulOrthoRes.json.payment.status, 'ANULADO');
    assert.equal(annulOrthoRes.json.restoredTreatment.paidAmount, 0);
    assert.equal(annulOrthoRes.json.restoredTreatment.balanceDue, 800_000);
    assert.equal(annulOrthoRes.json.restoredInstallments[0].paidAmount, 0);
    assert.equal(annulOrthoRes.json.auditLogs[0].action, 'ANNUL_CASH_MOVEMENT');

    // 9) Cerrar caja y verificar que el arqueo consolidado excluye el anulado y suma Crédito + Transferencia + Fondo
    // Activos restantes: Fondo 200.000 (Efectivo), 180.000 (Tarjeta Crédito), 300.000 (Transferencia SIPAP)
    // Efectivo esperado en cajón = 200.000 | Total consolidado = 680.000
    const closeRes = await apiRequest(baseUrl, `/api/cash-registers/${cashRegisterId}/close`, {
      method: 'POST',
      cookie: adminOrgCookie,
      body: JSON.stringify({
        closingAmountReal: 200_000,
        observations: 'Cierre verificado con arqueo consolidado',
      }),
    });
    assert.equal(closeRes.status, 200, closeRes.text);
    assert.equal(closeRes.json.cashRegister.closingAmountExpected, 200_000);
    assert.equal(closeRes.json.cashRegister.differenceAmount, 0);
    assert.equal(closeRes.json.arqueo.byMethod.TARJETA_CREDITO.neto, 180_000);
    assert.equal(closeRes.json.arqueo.byMethod.TRANSFERENCIA_SIPAP.neto, 300_000);
    assert.equal(closeRes.json.arqueo.totalNetoRecaudado, 480_000);
    assert.equal(closeRes.json.arqueo.totalGeneralConsolidado, 680_000);
    assert.equal(closeRes.json.arqueo.annulledCount, 1);

    // 10) Inmutabilidad de turno cerrado: ni SUPER_ADMIN puede editar o anular movimientos de un turno cerrado
    const closedEditRes = await apiRequest(
      baseUrl,
      `/api/cash-registers/${cashRegisterId}/movements/${manualMovementId}`,
      {
        method: 'PATCH',
        cookie: superCookie,
        body: JSON.stringify({
          amount: 190_000,
          paymentMethod: 'TARJETA_CREDITO',
          concept: 'Intento en turno cerrado',
          reason: 'No debería permitirse',
        }),
      }
    );
    assert.equal(closedEditRes.status, 409);
    assert.equal(closedEditRes.json.code, 'TURNO_CERRADO_INMUTABLE');

    const closedAnnulRes = await apiRequest(
      baseUrl,
      `/api/cash-registers/${cashRegisterId}/movements/${manualMovementId}/annul`,
      {
        method: 'POST',
        cookie: superCookie,
        body: JSON.stringify({ reason: 'Intento anular en turno cerrado' }),
      }
    );
    assert.equal(closedAnnulRes.status, 409);
    assert.equal(closedAnnulRes.json.code, 'TURNO_CERRADO_INMUTABLE');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
