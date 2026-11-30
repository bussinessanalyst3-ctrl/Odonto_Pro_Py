import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { dbStore } from '../src/db/inMemoryStore.ts';
import { collectUniqueRevenueEntries } from '../src/utils/reportPeriod.ts';
import {
  buildReceiptWhatsAppText,
  formatPaymentMethodLabel,
  INTERNAL_RECEIPT_DISCLAIMER,
  numberToWordsPYG,
} from '../src/utils/numberToWordsPYG.ts';
import {
  computeNextBranchReceipt,
  INTERNAL_RECEIPT_REGEX,
  resolveBranchReceiptCode,
} from '../src/utils/receiptNumbering.ts';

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
    // non-json
  }
  const setCookie = res.headers.get('set-cookie');
  const sidMatch = setCookie?.match(/odontopro_sid=([^;]+)/);
  return {
    status: res.status,
    json,
    sidCookie: sidMatch ? `odontopro_sid=${sidMatch[1]}` : '',
  };
}

test('Recibos internos: conversión PYG a letras y texto WhatsApp sin mencionar factura ni timbrado', () => {
  assert.equal(numberToWordsPYG(0), 'CERO GUARANÍES');
  assert.equal(numberToWordsPYG(1), 'UN GUARANÍ');
  assert.equal(numberToWordsPYG(100), 'CIEN GUARANÍES');
  assert.equal(numberToWordsPYG(101), 'CIENTO UN GUARANÍES');
  assert.equal(numberToWordsPYG(21000), 'VEINTIÚN MIL GUARANÍES');
  assert.equal(numberToWordsPYG(250000), 'DOSCIENTOS CINCUENTA MIL GUARANÍES');
  assert.equal(numberToWordsPYG(1000000), 'UN MILLÓN DE GUARANÍES');
  assert.equal(numberToWordsPYG(1250000), 'UN MILLÓN DOSCIENTOS CINCUENTA MIL GUARANÍES');
  assert.equal(numberToWordsPYG(2000000), 'DOS MILLONES DE GUARANÍES');
  assert.equal(numberToWordsPYG(15450000), 'QUINCE MILLONES CUATROCIENTOS CINCUENTA MIL GUARANÍES');

  assert.equal(formatPaymentMethodLabel('EFECTIVO'), 'Efectivo');
  assert.equal(formatPaymentMethodLabel('TRANSFERENCIA_SIPAP'), 'Transferencia bancaria (SIPAP)');
  assert.equal(formatPaymentMethodLabel('QR_BANCARIO'), 'Pago QR bancario');
  assert.equal(formatPaymentMethodLabel('TARJETA_DEBITO'), 'Tarjeta de débito');
  assert.equal(formatPaymentMethodLabel('TARJETA_CREDITO'), 'Tarjeta de crédito');

  const waText = buildReceiptWhatsAppText({
    orgLegalName: 'Clínica Dental Modelo S.R.L.',
    taxId: '80012345-6',
    clinicPhone: '+595 21 555 000',
    branchName: 'Sucursal Central (Asunción)',
    branchAddress: 'Av. Mariscal López 1234',
    receiptNumber: 'REC-0001-000125',
    dateTimeLabel: '30/11/2026 14:35',
    patientName: 'Carlos Benítez',
    patientDocument: '4567890',
    concept: 'Endodoncia Molar — Pago a cuenta',
    amount: 1250000,
    paymentMethod: 'TRANSFERENCIA_SIPAP',
    pendingBalance: 450000,
    cashierName: 'María González',
    externalInvoiceNumber: null,
  });

  assert.ok(waText.includes('*RECIBO DE PAGO*'));
  assert.ok(waText.includes('Clínica Dental Modelo S.R.L.'));
  assert.ok(waText.includes('RUC: 80012345-6'));
  assert.ok(waText.includes('REC-0001-000125'));
  assert.ok(waText.includes('30/11/2026 14:35'));
  assert.ok(waText.includes('₲ 1.250.000'));
  assert.ok(waText.includes('UN MILLÓN DOSCIENTOS CINCUENTA MIL GUARANÍES'));
  assert.ok(waText.includes('Saldo pendiente: ₲ 450.000'));
  assert.ok(waText.includes('María González'));
  assert.ok(waText.includes(INTERNAL_RECEIPT_DISCLAIMER));
  assert.ok(!/timbrado|condici[oó]n de venta|factura legal/i.test(waText));
});

test('Recibos internos: paridad numérica 100% antes/después, correlativo por sucursal, anulación sin reutilización y liquidación de seguro', () => {
  const snap = dbStore.getSnapshot();
  const actorId = snap.users[0].id;
  const adminActor = { userId: actorId, role: 'SUPER_ADMIN', organizationId: snap.organization.id };

  // Usar dos sucursales aisladas para verificar correlativos independientes
  const b1 =
    snap.branches[0]?.id ||
    dbStore.addBranch(
      { name: 'Sucursal Central', code: 'SUC-01', department: 'Central', city: 'Asunción', address: 'Av. Mariscal López 1234', phone: '+595 21 555 000' },
      adminActor
    ).id;
  const b2 =
    snap.branches[1]?.id ||
    dbStore.addBranch(
      { name: 'Sucursal Villa Morra', code: 'SUC-02', department: 'Central', city: 'Asunción', address: 'Av. España 456', phone: '+595 21 555 111' },
      adminActor
    ).id;

  const pat1 = dbStore.addPatient({
    firstName: 'Carlos',
    lastName: 'Benítez',
    documentType: 'CI',
    documentNumber: '4567890',
    phone: '+595981111222',
    email: 'carlos@example.com',
    birthDate: '1990-05-10',
    gender: 'M',
    primaryBranchId: b1,
  });
  const pat2 = dbStore.addPatient({
    firstName: 'Lucía',
    lastName: 'Gómez',
    documentType: 'CI',
    documentNumber: '5678901',
    phone: '+595982222333',
    email: 'lucia@example.com',
    birthDate: '1988-09-20',
    gender: 'F',
    primaryBranchId: b2,
  });

  const reg1 = dbStore.openCashRegister({ branchId: b1, openingAmount: 300000, actorUserId: actorId });
  const reg2 = dbStore.openCashRegister({ branchId: b2, openingAmount: 200000, actorUserId: actorId });

  const treat1 = dbStore.addTreatment({ patientId: pat1.id, branchId: b1, title: 'Endodoncia Molar', totalAmount: 1200000, actorUserId: actorId });
  const treat2 = dbStore.addTreatment({ patientId: pat2.id, branchId: b2, title: 'Ortodoncia Cuota', totalAmount: 800000, actorUserId: actorId });

  // Mismo escenario ejecutado ANTES de la migración
  dbStore.recordTreatmentPayment(treat1.id, 500000, 'EFECTIVO', '', actorId);
  dbStore.recordTreatmentPayment(treat1.id, 300000, 'TRANSFERENCIA_SIPAP', '', actorId, undefined, '001-002-0009999');
  dbStore.addCashMovement({
    cashRegisterId: reg1.id,
    movementType: 'INGRESO',
    amount: 150000,
    paymentMethod: 'QR_BANCARIO',
    concept: 'Consulta urgencia',
    patientId: pat1.id,
    actorUserId: actorId,
  });
  dbStore.addCashMovement({
    cashRegisterId: reg1.id,
    movementType: 'EGRESO',
    amount: 50000,
    paymentMethod: 'EFECTIVO',
    concept: 'Insumos descartables',
    actorUserId: actorId,
  });
  dbStore.recordTreatmentPayment(treat2.id, 400000, 'TARJETA_DEBITO', '', actorId);
  dbStore.recordTreatmentPayment(treat2.id, 200000, 'EFECTIVO', '', actorId);
  const paymentToAnnul = dbStore.getSnapshot().payments[0];
  dbStore.annulPayment({ paymentId: paymentToAnnul.id, reason: 'Error de digitacion prueba', actorUserId: actorId });

  const after = dbStore.getSnapshot();
  const rev = collectUniqueRevenueEntries({
    payments: after.payments,
    cashMovements: after.cashMovements,
    cashRegisters: after.cashRegisters,
  });

  const byMethod: Record<string, number> = {};
  const byBranch: Record<string, number> = {};
  for (const r of rev) {
    byMethod[r.paymentMethod] = (byMethod[r.paymentMethod] || 0) + r.amount;
    const bKey = r.branchId === b1 ? 'B1' : r.branchId === b2 ? 'B2' : 'OTHER';
    byBranch[bKey] = (byBranch[bKey] || 0) + r.amount;
  }

  const movs1 = after.cashMovements.filter((m: any) => m.cashRegisterId === reg1.id);
  const cash1Expected =
    reg1.openingAmount +
    movs1.filter((m: any) => m.movementType === 'INGRESO' && m.paymentMethod === 'EFECTIVO').reduce((s: number, m: any) => s + m.amount, 0) -
    movs1.filter((m: any) => m.movementType === 'EGRESO' && m.paymentMethod === 'EFECTIVO').reduce((s: number, m: any) => s + m.amount, 0);

  const movs2 = after.cashMovements.filter((m: any) => m.cashRegisterId === reg2.id);
  const cash2Expected =
    reg2.openingAmount +
    movs2.filter((m: any) => m.movementType === 'INGRESO' && m.paymentMethod === 'EFECTIVO').reduce((s: number, m: any) => s + m.amount, 0) -
    movs2.filter((m: any) => m.movementType === 'EGRESO' && m.paymentMethod === 'EFECTIVO').reduce((s: number, m: any) => s + m.amount, 0);

  // 1) Paridad numérica EXACTA con snapshot ANTES
  assert.equal(rev.reduce((s, r) => s + r.amount, 0), 1350000);
  assert.deepEqual(byBranch, { B1: 950000, B2: 400000 });
  assert.deepEqual(byMethod, {
    EFECTIVO: 500000,
    TRANSFERENCIA_SIPAP: 300000,
    QR_BANCARIO: 150000,
    TARJETA_DEBITO: 400000,
  });
  assert.equal(after.treatments.find((t: any) => t.id === treat1.id)?.paidAmount, 800000);
  assert.equal(after.treatments.find((t: any) => t.id === treat1.id)?.balanceDue, 400000);
  assert.equal(after.treatments.find((t: any) => t.id === treat2.id)?.paidAmount, 400000);
  assert.equal(after.treatments.find((t: any) => t.id === treat2.id)?.balanceDue, 400000);
  assert.equal(cash1Expected, 750000);
  assert.equal(cash2Expected, 200000);
  assert.equal(after.payments.filter((p: any) => p.status !== 'ANULADO').length, 4);
  assert.equal(after.payments.filter((p: any) => p.status === 'ANULADO').length, 1);

  // 2) Ningún pago nuevo tiene factura ficticia (invoiceNumber === null) y todos cumplen formato REC-XXXX-XXXXXX por sucursal
  const b1Code = resolveBranchReceiptCode(after.branches, b1, after.organization.id);
  const b2Code = resolveBranchReceiptCode(after.branches, b2, after.organization.id);
  assert.notEqual(b1Code, b2Code, 'Cada sucursal debe tener su propio prefijo determinista');

  for (const p of after.payments as any[]) {
    assert.equal(p.invoiceNumber, null, `Pago ${p.receiptNumber} no debe generar invoiceNumber ficticio`);
    assert.ok(INTERNAL_RECEIPT_REGEX.test(p.receiptNumber), `Formato esperado REC-XXXX-XXXXXX, recibido: ${p.receiptNumber}`);
  }

  const b1Receipts = after.payments.filter((p: any) => p.branchId === b1).map((p: any) => p.receiptNumber).sort();
  const b2Receipts = after.payments.filter((p: any) => p.branchId === b2).map((p: any) => p.receiptNumber).sort();
  assert.deepEqual(b1Receipts, [`REC-${b1Code}-000001`, `REC-${b1Code}-000002`, `REC-${b1Code}-000003`]);
  assert.deepEqual(b2Receipts, [`REC-${b2Code}-000001`, `REC-${b2Code}-000002`]);

  // Factura externa opcional queda aislada de invoiceNumber
  const payWithExt = after.payments.find((p: any) => p.amount === 300000) as any;
  assert.equal(payWithExt.invoiceNumber, null);
  assert.equal(payWithExt.externalInvoiceNumber, '001-002-0009999');

  // 3) Anulado mantiene su número y el próximo pago en Sucursal 2 avanza al siguiente (000003), jamás reutiliza 000002
  const annulledNumber = paymentToAnnul.receiptNumber;
  assert.equal(annulledNumber, `REC-${b2Code}-000002`);
  assert.throws(
    () => dbStore.recordTreatmentPayment(treat2.id, 100000, 'EFECTIVO', annulledNumber, actorId),
    /ya fue emitido/
  );
  dbStore.recordTreatmentPayment(treat2.id, 100000, 'EFECTIVO', '', actorId);
  const newestB2 = dbStore.getSnapshot().payments[0];
  assert.equal(newestB2.receiptNumber, `REC-${b2Code}-000003`);

  // 4) Cierre de caja cuadra exacto
  const closedReg1 = dbStore.closeCashRegister({
    cashRegisterId: reg1.id,
    closingAmountReal: cash1Expected,
    actorUserId: actorId,
    observations: 'Cierre de verificación',
  });
  assert.equal(closedReg1.status, 'CERRADA');
  assert.equal(closedReg1.differenceAmount, 0);

  // 5) Liquidación masiva de seguro (insurance batch settlement) no emite invoiceNumber ficticio y registra ingreso en caja
  const openReg2 = dbStore.getSnapshot().cashRegisters.find((cr: any) => cr.id === reg2.id);
  assert.equal(openReg2?.status, 'ABIERTA');
  const plan = dbStore.getSnapshot().insurancePlans[0];
  if (plan) {
    const createdClaim = dbStore.createInsuranceClaim({
      branchId: b2,
      planId: plan.id,
      patientId: pat2.id,
      serviceName: 'Profilaxis Cubierta',
      originalListPrice: 250000,
      copayAmount: 50000,
      coveredAmount: 200000,
      actorUserId: actorId,
    });
    const settleRes = dbStore.batchSettleInsuranceClaims({
      claimIds: [createdClaim.id],
      settlementReference: 'SIPAP-SEG-2026',
      paymentMethod: 'TRANSFERENCIA_SIPAP',
      targetCashRegisterId: reg2.id,
      actorUserId: actorId,
    });
    assert.equal(settleRes.totalAmount, 200000);
    assert.ok(settleRes.cashMovementId);
    const paymentsAfterSettle = dbStore.getSnapshot().payments as any[];
    for (const p of paymentsAfterSettle) {
      assert.equal(p.invoiceNumber, null);
    }
  }

  // 6) Registro histórico con invoiceNumber ficticio legado se conserva intacto y nunca contamina la nueva secuencia
  const histNext = computeNextBranchReceipt({
    payments: [
      { organizationId: after.organization.id, branchId: b1, receiptNumber: 'REC-001-001-0004120', invoiceNumber: '001-001-0002890', status: 'COMPLETADO' },
    ],
    branches: after.branches,
    organizationId: after.organization.id,
    branchId: b1,
  });
  assert.equal(histNext.receiptNumber, `REC-${b1Code}-000001`);
});

test('E2E HTTP Concurrencia: dos pagos simultáneos en misma sucursal reciben correlativos únicos sin duplicados ni invoiceNumber ficticio', async () => {
  const prevDataDir = process.env.DATA_DIR;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevNodeEnv = process.env.NODE_ENV;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-receipts-e2e-'));
  process.env.DATA_DIR = tmpDir;
  process.env.NODE_ENV = 'production';
  delete process.env.DATABASE_URL;

  const { createConfiguredApp } = await import('../server.ts');
  const { getServerDbState } = await import('../server/stateStore.ts');
  const { createPbkdf2Hash } = await import('../server/crypto.ts');

  const app = await createConfiguredApp({ skipFrontend: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const state = getServerDbState();
    const superAdmin = state.data.users.find((u: any) => u.roleId === 'SUPER_ADMIN') || state.data.users[0];
    const branch = state.data.branches[0];
    const hash = createPbkdf2Hash('ReceiptTest#2026');
    superAdmin.passwordHash = hash.hash;
    superAdmin.passwordSalt = hash.salt;
    superAdmin.passwordIterations = hash.iterations;

    const loginRes = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: superAdmin.username || superAdmin.email, password: 'ReceiptTest#2026' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.sidCookie;

    // Preparar paciente, tratamiento y caja abierta en la sucursal
    const patientId = 'pat-conc-receipt-01';
    state.data.patients.push({
      id: patientId,
      organizationId: state.data.organization.id,
      primaryBranchId: branch.id,
      firstName: 'Andrea',
      lastName: 'Rojas',
      documentType: 'CI',
      documentNumber: '5123456',
      phone: '+595981999888',
      modality: 'PARTICULAR',
      status: 'ACTIVO',
      createdAt: new Date().toISOString(),
    });

    const treatmentId = 'treat-conc-receipt-01';
    state.data.treatments.push({
      id: treatmentId,
      organizationId: state.data.organization.id,
      branchId: branch.id,
      patientId,
      title: 'Corona de Porcelana',
      totalAmount: 1000000,
      paidAmount: 0,
      balanceDue: 1000000,
      status: 'EN_PROGRESO',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    state.data.cashRegisters = state.data.cashRegisters.map((cr: any) =>
      cr.branchId === branch.id && cr.status === 'ABIERTA' ? { ...cr, status: 'CERRADA' } : cr
    );
    const openRes = await apiRequest(baseUrl, '/api/cash-registers/open', {
      method: 'POST',
      cookie,
      body: JSON.stringify({ branchId: branch.id, openingAmount: 100000 }),
    });
    assert.equal(openRes.status, 201);
    const registerId = openRes.json.cashRegister.id;

    // 1) Disparar DOS cobros simultáneos sobre la MISMA sucursal (Promise.all)
    const [r1, r2] = await Promise.all([
      apiRequest(baseUrl, `/api/treatments/${treatmentId}/payments`, {
        method: 'POST',
        cookie,
        body: JSON.stringify({
          amount: 250000,
          paymentMethod: 'EFECTIVO',
          externalInvoiceNumber: 'EXT-FAC-1001',
        }),
      }),
      apiRequest(baseUrl, `/api/treatments/${treatmentId}/payments`, {
        method: 'POST',
        cookie,
        body: JSON.stringify({
          amount: 350000,
          paymentMethod: 'TRANSFERENCIA_SIPAP',
        }),
      }),
    ]);

    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    assert.notEqual(r1.json.payment.receiptNumber, r2.json.payment.receiptNumber, 'Cobros simultáneos jamás deben duplicar número de recibo');
    assert.ok(INTERNAL_RECEIPT_REGEX.test(r1.json.payment.receiptNumber));
    assert.ok(INTERNAL_RECEIPT_REGEX.test(r2.json.payment.receiptNumber));
    assert.equal(r1.json.payment.invoiceNumber, null);
    assert.equal(r2.json.payment.invoiceNumber, null);
    assert.equal(r1.json.payment.externalInvoiceNumber, 'EXT-FAC-1001');
    assert.equal(r2.json.payment.externalInvoiceNumber, null);

    // Verificar saldo acumulado exacto (1.000.000 - 250.000 - 350.000 = 400.000)
    const updatedTreat = state.data.treatments.find((t: any) => t.id === treatmentId);
    assert.equal(updatedTreat.paidAmount, 600000);
    assert.equal(updatedTreat.balanceDue, 400000);

    // 2) Anular el segundo recibo y confirmar que NO se reutiliza su número en un cobro posterior
    const annulledRecNumber = r2.json.payment.receiptNumber;
    const annulRes = await apiRequest(baseUrl, `/api/payments/${r2.json.payment.id}/annul`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({ reason: 'Anulación de prueba por error en transferencia' }),
    });
    assert.equal(annulRes.status, 200);
    assert.equal(annulRes.json.payment.status, 'ANULADO');
    assert.equal(annulRes.json.payment.receiptNumber, annulledRecNumber);

    // Reintentar explícitamente con el número anulado debe fallar con 409
    const reuseAttempt = await apiRequest(baseUrl, `/api/treatments/${treatmentId}/payments`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        amount: 100000,
        paymentMethod: 'EFECTIVO',
        receiptNumber: annulledRecNumber,
      }),
    });
    assert.equal(reuseAttempt.status, 409);
    assert.equal(reuseAttempt.json.code, 'CONFLICT_DUPLICATE_RECEIPT');

    // Un nuevo movimiento de caja con paciente en la misma sucursal recibe el correlativo siguiente (no el anulado)
    const movRes = await apiRequest(baseUrl, `/api/cash-registers/${registerId}/movements`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        movementType: 'INGRESO',
        amount: 120000,
        paymentMethod: 'QR_BANCARIO',
        concept: 'Control post operatorio',
        patientId,
      }),
    });
    assert.equal(movRes.status, 201);
    assert.ok(movRes.json.payment);
    assert.notEqual(movRes.json.payment.receiptNumber, annulledRecNumber);
    assert.notEqual(movRes.json.payment.receiptNumber, r1.json.payment.receiptNumber);
    assert.ok(INTERNAL_RECEIPT_REGEX.test(movRes.json.payment.receiptNumber));
    assert.equal(movRes.json.payment.invoiceNumber, null);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevDbUrl !== undefined) process.env.DATABASE_URL = prevDbUrl;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
