import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { getTodayAsuncionISO } from '../src/config/appBrand.ts';
import {
  PARAGUAY_CASH_DENOMINATIONS,
  computeCashCarryoverAmount,
  computeCashRegisterArqueo,
  computeDenominationTotal,
  findPreviousBranchCarryover,
  getCashRegisterClosureLabel,
  isAutoClosedCashRegister,
} from '../src/utils/cashClosureArqueo.ts';
import {
  RECEIPT_CONCEPT_QUICK_CHIPS,
  buildContextualReceiptConcept,
  filterCatalogServicesForConcept,
  stripServiceTariffCode,
} from '../src/utils/receiptConceptHelper.ts';
import {
  buildPatientQuoteDTO,
  buildPatientReceiptDTO,
} from '../src/utils/patientDocumentSanitizer.ts';
import {
  INK_SAVING_PDF_PALETTE,
  buildPatientQuotePdfDocument,
  buildPatientReceiptPdfDocument,
} from '../src/utils/patientDocumentPdf.ts';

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

// =============================================================================
// 1. PURE UNIT TESTS — ARRASTRE CON SOBRANTE, DENOMINACIONES PYG Y ETIQUETAS
// =============================================================================

test('Fase 1 (Unit): fórmula de arrastre con sobrante (+₲ 20.000), retiro parcial, contador PYG y etiquetas de cierre', () => {
  // Caso 1: Esperado 1.000.000, contado real 1.020.000 (+20.000 sobrante), retiro 1.000.000 -> arrastra 20.000
  const carryoverWithWithdrawal = computeCashCarryoverAmount({
    closingAmountReal: 1_020_000,
    closingAmountExpected: 1_000_000,
    withdrawalAmount: 1_000_000,
    closureType: 'MANUAL',
  });
  assert.equal(carryoverWithWithdrawal, 20_000);

  // Caso 2: Mismo cierre con sobrante sin retiro -> arrastra 1.020.000
  const carryoverNoWithdrawal = computeCashCarryoverAmount({
    closingAmountReal: 1_020_000,
    closingAmountExpected: 1_000_000,
    withdrawalAmount: 0,
    closureType: 'MANUAL',
  });
  assert.equal(carryoverNoWithdrawal, 1_020_000);

  // Caso 3: Cierre automático sin arqueo físico -> arrastra el efectivo teórico esperado
  const carryoverAuto = computeCashCarryoverAmount({
    closingAmountReal: 0,
    closingAmountExpected: 435_000,
    withdrawalAmount: 0,
    closureType: 'AUTOMATICO_SIN_ARQUEO',
  });
  assert.equal(carryoverAuto, 435_000);

  // Caso 4: findPreviousBranchCarryover devuelve el último cierre de la sucursal seleccionada
  const prev = findPreviousBranchCarryover(
    [
      {
        id: 'cr-old',
        branchId: 'br-1',
        status: 'CERRADA',
        closingAmountReal: 300_000,
        closingAmountExpected: 300_000,
        withdrawalAmount: 0,
        carryoverAmount: 300_000,
        closedAt: '2026-12-10T18:00:00-03:00',
      },
      {
        id: 'cr-latest',
        branchId: 'br-1',
        status: 'CERRADA',
        closureType: 'MANUAL',
        closingAmountReal: 1_020_000,
        closingAmountExpected: 1_000_000,
        withdrawalAmount: 1_000_000,
        carryoverAmount: 20_000,
        closedAt: '2026-12-16T19:15:00-03:00',
      },
      {
        id: 'cr-other-branch',
        branchId: 'br-2',
        status: 'CERRADA',
        closingAmountReal: 900_000,
        closingAmountExpected: 900_000,
        closedAt: '2026-12-16T20:00:00-03:00',
      },
    ],
    'br-1'
  );
  assert.ok(prev);
  assert.equal(prev.sourceRegisterId, 'cr-latest');
  assert.equal(prev.amount, 20_000);
  assert.equal(prev.closureType, 'MANUAL');

  // Caso 5: Contador opcional de billetes y monedas PYG
  assert.equal(PARAGUAY_CASH_DENOMINATIONS[0].value, 100_000);
  const billTotal = computeDenominationTotal({
    100000: 5,
    50000: 4,
    20000: 3,
    10000: 2,
    5000: 1,
    1000: 5,
    500: 2,
  });
  assert.equal(billTotal, 500_000 + 200_000 + 60_000 + 20_000 + 5_000 + 5_000 + 1_000);

  // Caso 6: Etiquetas y detección retrocompatible de cierre automático
  assert.equal(isAutoClosedCashRegister({ closureType: 'AUTOMATICO_SIN_ARQUEO' }), true);
  assert.equal(isAutoClosedCashRegister({ closureType: 'MANUAL' }), false);
  assert.equal(isAutoClosedCashRegister({}), false);
  assert.equal(
    getCashRegisterClosureLabel({ status: 'CERRADA', closureType: 'AUTOMATICO_SIN_ARQUEO' }),
    'Cierre Automático (Sin arqueo físico)'
  );
  assert.equal(getCashRegisterClosureLabel({ status: 'CERRADA' }), 'Cerrada');
});

// =============================================================================
// 2. SERVER E2E — CIERRE AUTOMÁTICO IDEMPOTENTE, RESPALDO LAZY Y ARRASTRE
// =============================================================================

test('Fase 1 (E2E): cierre automático idempotente, respaldo lazy en apertura/cobro, arrastre con sobrante y ajuste auditado', async () => {
  const prevFlag = process.env.CASH_REQUIRE_OPEN_SHIFT;
  process.env.CASH_REQUIRE_OPEN_SHIFT = 'true';

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-autoclose-'));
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
    const superPass = 'AutoClose#2026';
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
        name: 'Sucursal Encarnación Centro',
        code: 'ENC-02',
        city: 'Encarnación',
        address: 'Av. Irrazábal 450',
        phone: '0984123456',
        status: 'ACTIVE',
        isMain: false,
        createdAt: new Date().toISOString(),
      };
      serverState.data.branches.push(branchB);
    }

    let patient = serverState.data.patients[0];
    if (!patient) {
      patient = {
        id: crypto.randomUUID(),
        organizationId: orgId,
        primaryBranchId: branchA.id,
        patientCode: 'PAC-0009',
        firstName: 'Lucas',
        lastName: 'Arrua',
        documentType: 'CI',
        documentNumber: '4852190',
        phone: '0984805602',
        status: 'ACTIVE',
        modality: 'PARTICULAR',
        createdAt: new Date().toISOString(),
      };
      serverState.data.patients.push(patient);
    }

    const loginRes = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: superAdmin.email, password: superPass }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.sidCookie;

    // Cerrar cualquier caja abierta previa del seed
    for (const cr of (serverState.data.cashRegisters || []).filter((r: any) => r.status === 'ABIERTA')) {
      cr.status = 'CERRADA';
      cr.closedAt = '2025-01-01T18:00:00-03:00';
      cr.closingAmountExpected = Number(cr.openingAmount || 0);
      cr.closingAmountReal = Number(cr.openingAmount || 0);
      cr.carryoverAmount = Number(cr.openingAmount || 0);
    }

    // -------------------------------------------------------------------------
    // A) Sembrar una caja ABIERTA de un día anterior en branchA con movimientos
    // -------------------------------------------------------------------------
    const staleRegisterId = crypto.randomUUID();
    serverState.data.cashRegisters.push({
      id: staleRegisterId,
      organizationId: orgId,
      branchId: branchA.id,
      openedBy: superAdmin.id,
      openedAt: '2025-12-10T08:00:00-03:00',
      openingAmount: 150_000,
      status: 'ABIERTA',
      notes: 'Turno olvidado ayer',
    });
    serverState.data.cashMovements.push(
      {
        id: crypto.randomUUID(),
        organizationId: orgId,
        branchId: branchA.id,
        cashRegisterId: staleRegisterId,
        movementType: 'INGRESO',
        amount: 300_000,
        paymentMethod: 'EFECTIVO',
        concept: 'Cobro efectivo',
        status: 'ACTIVO',
        createdBy: superAdmin.id,
        createdAt: '2025-12-10T10:00:00-03:00',
      },
      {
        id: crypto.randomUUID(),
        organizationId: orgId,
        branchId: branchA.id,
        cashRegisterId: staleRegisterId,
        movementType: 'EGRESO',
        amount: 45_000,
        paymentMethod: 'EFECTIVO',
        concept: 'Compra guantes',
        status: 'ACTIVO',
        createdBy: superAdmin.id,
        createdAt: '2025-12-10T12:00:00-03:00',
      },
      {
        id: crypto.randomUUID(),
        organizationId: orgId,
        branchId: branchA.id,
        cashRegisterId: staleRegisterId,
        movementType: 'INGRESO',
        amount: 500_000,
        paymentMethod: 'TRANSFERENCIA_SIPAP', // Digital: NO entra en efectivo teórico
        concept: 'Transferencia SIPAP',
        status: 'ACTIVO',
        createdBy: superAdmin.id,
        createdAt: '2025-12-10T13:00:00-03:00',
      },
      {
        id: crypto.randomUUID(),
        organizationId: orgId,
        branchId: branchA.id,
        cashRegisterId: staleRegisterId,
        movementType: 'INGRESO',
        amount: 200_000,
        paymentMethod: 'EFECTIVO',
        concept: 'Movimiento anulado',
        status: 'ANULADO', // Anulado: NO entra en efectivo teórico
        createdBy: superAdmin.id,
        createdAt: '2025-12-10T14:00:00-03:00',
      }
    );

    // Efectivo teórico esperado = 150.000 + 300.000 - 45.000 = 405.000
    // Disparar 3 llamadas CONCURRENTES a /api/cash-registers/sync-stale (idempotencia)
    const [sync1, sync2, sync3] = await Promise.all([
      apiRequest(baseUrl, '/api/cash-registers/sync-stale', {
        method: 'POST',
        cookie,
        body: JSON.stringify({ branchId: branchA.id }),
      }),
      apiRequest(baseUrl, '/api/cash-registers/sync-stale', {
        method: 'POST',
        cookie,
        body: JSON.stringify({ branchId: branchA.id }),
      }),
      apiRequest(baseUrl, '/api/cash-registers/sync-stale', {
        method: 'POST',
        cookie,
        body: JSON.stringify({ branchId: branchA.id }),
      }),
    ]);

    assert.equal(sync1.status, 200);
    assert.equal(sync2.status, 200);
    assert.equal(sync3.status, 200);

    const totalClosedAcrossConcurrentCalls =
      (sync1.json.closedRegisters?.length || 0) +
      (sync2.json.closedRegisters?.length || 0) +
      (sync3.json.closedRegisters?.length || 0);
    assert.equal(
      totalClosedAcrossConcurrentCalls,
      1,
      'Con llamadas concurrentes la caja vencida debe cerrarse exactamente 1 vez'
    );

    const closedStale = serverState.data.cashRegisters.find((r: any) => r.id === staleRegisterId);
    assert.equal(closedStale.status, 'CERRADA');
    assert.equal(closedStale.closureType, 'AUTOMATICO_SIN_ARQUEO');
    assert.equal(closedStale.closingAmountExpected, 405_000);
    assert.equal(closedStale.closingAmountReal, 405_000);
    assert.equal(closedStale.differenceAmount, 0);
    assert.equal(closedStale.carryoverAmount, 405_000);
    assert.equal(closedStale.autoClosedResponsibleUserId, superAdmin.id);
    assert.ok(closedStale.autoClosedAt);

    const autoCloseAudits = (serverState.data.auditLogs || []).filter(
      (a: any) => a.action === 'AUTO_CLOSE_CASH_REGISTER' && a.entityId === staleRegisterId
    );
    assert.equal(autoCloseAudits.length, 1, 'Debe registrarse exactamente 1 entrada de auditoría');
    assert.equal(autoCloseAudits[0].newValues?.responsibleUserId, superAdmin.id);
    assert.ok(String(autoCloseAudits[0].newValues?.responsibleUserName || '').length > 0);

    // -------------------------------------------------------------------------
    // B) Respaldo Lazy al abrir nueva caja en branchB con caja vencida previa
    // -------------------------------------------------------------------------
    const staleBranchBId = crypto.randomUUID();
    serverState.data.cashRegisters.push({
      id: staleBranchBId,
      organizationId: orgId,
      branchId: branchB.id,
      openedBy: superAdmin.id,
      openedAt: '2025-12-11T08:00:00-03:00',
      openingAmount: 220_000,
      status: 'ABIERTA',
    });

    // Abrir hoy en branchB SIN llamar antes a sync-stale: debe auto-cerrar la vencida y abrir la nueva
    const openBranchBRes = await apiRequest(baseUrl, '/api/cash-registers/open', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        branchId: branchB.id,
        openingAmount: 220_000,
      }),
    });
    assert.equal(openBranchBRes.status, 201);
    assert.equal(openBranchBRes.json.autoClosedRegisters.length, 1);
    assert.equal(openBranchBRes.json.autoClosedRegisters[0].id, staleBranchBId);
    assert.equal(openBranchBRes.json.cashRegister.carryoverSourceRegisterId, staleBranchBId);
    assert.equal(openBranchBRes.json.cashRegister.openingAdjusted, false);

    // -------------------------------------------------------------------------
    // C) Ajuste manual del saldo inicial: exige motivo obligatorio y se audita
    // -------------------------------------------------------------------------
    const rejectNoReason = await apiRequest(baseUrl, '/api/cash-registers/open', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        branchId: branchA.id,
        openingAmount: 500_000,
        openingAdjusted: true,
        openingAdjustmentReason: 'abc', // < 5 caracteres -> rechazado
      }),
    });
    assert.equal(rejectNoReason.status, 400);

    const openAdjustedRes = await apiRequest(baseUrl, '/api/cash-registers/open', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        branchId: branchA.id,
        openingAmount: 500_000,
        openingAdjusted: true,
        openingAdjustmentReason: 'Refuerzo de caja chica con billetes de cambio',
      }),
    });
    assert.equal(openAdjustedRes.status, 201);
    const todayBranchAShiftId = openAdjustedRes.json.cashRegister.id;
    assert.equal(openAdjustedRes.json.cashRegister.openingAdjusted, true);
    assert.equal(
      openAdjustedRes.json.cashRegister.openingAdjustmentReason,
      'Refuerzo de caja chica con billetes de cambio'
    );
    const openAudit = (serverState.data.auditLogs || []).find(
      (a: any) => a.action === 'OPEN_CASH_REGISTER' && a.entityId === todayBranchAShiftId
    );
    assert.ok(openAudit);
    assert.equal(openAudit.oldValues?.suggestedCarryoverAmount, 405_000);
    assert.equal(openAudit.newValues?.openingAdjusted, true);
    assert.equal(
      openAudit.newValues?.openingAdjustmentReason,
      'Refuerzo de caja chica con billetes de cambio'
    );

    // -------------------------------------------------------------------------
    // D) Cierre con sobrante (+₲ 20.000) y retiro parcial -> arrastre exacto
    // -------------------------------------------------------------------------
    // Agregamos ingreso efectivo de ₲ 500.000 => Esperado = 500.000 + 500.000 = 1.000.000
    const movRes = await apiRequest(baseUrl, `/api/cash-registers/${todayBranchAShiftId}/movements`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        movementType: 'INGRESO',
        amount: 500_000,
        paymentMethod: 'EFECTIVO',
        concept: 'Entrega a cuenta - Presupuesto #0143',
      }),
    });
    assert.equal(movRes.status, 201);

    // Rechazar retiro mayor al monto contado real
    const invalidWithdrawalRes = await apiRequest(
      baseUrl,
      `/api/cash-registers/${todayBranchAShiftId}/close`,
      {
        method: 'POST',
        cookie,
        body: JSON.stringify({
          closingAmountReal: 1_020_000,
          withdrawalAmount: 1_100_000,
        }),
      }
    );
    assert.equal(invalidWithdrawalRes.status, 400);

    // Cerrar con 1.020.000 contados (+20.000 sobrante) y retiro 1.000.000 -> arrastre = 20.000
    const closeWithOverageRes = await apiRequest(
      baseUrl,
      `/api/cash-registers/${todayBranchAShiftId}/close`,
      {
        method: 'POST',
        cookie,
        body: JSON.stringify({
          closingAmountReal: 1_020_000,
          withdrawalAmount: 1_000_000,
          notes: 'Arqueo con sobrante de 20.000 y depósito bancario de 1.000.000',
        }),
      }
    );
    assert.equal(closeWithOverageRes.status, 200);
    assert.equal(closeWithOverageRes.json.cashRegister.closingAmountExpected, 1_000_000);
    assert.equal(closeWithOverageRes.json.cashRegister.closingAmountReal, 1_020_000);
    assert.equal(closeWithOverageRes.json.cashRegister.differenceAmount, 20_000);
    assert.equal(closeWithOverageRes.json.cashRegister.withdrawalAmount, 1_000_000);
    assert.equal(closeWithOverageRes.json.cashRegister.carryoverAmount, 20_000);
    assert.equal(closeWithOverageRes.json.cashRegister.closureType, 'MANUAL');

    // -------------------------------------------------------------------------
    // E) Respaldo Lazy al cobrar tratamiento si la caja abierta es de ayer
    // -------------------------------------------------------------------------
    const staleForPaymentId = crypto.randomUUID();
    serverState.data.cashRegisters.push({
      id: staleForPaymentId,
      organizationId: orgId,
      branchId: branchA.id,
      openedBy: superAdmin.id,
      openedAt: '2025-12-12T08:00:00-03:00',
      openingAmount: 20_000,
      status: 'ABIERTA',
    });

    const treatmentId = crypto.randomUUID();
    serverState.data.treatments.push({
      id: treatmentId,
      organizationId: orgId,
      branchId: branchA.id,
      patientId: patient.id,
      title: 'Endodoncia Molar',
      totalAmount: 450_000,
      paidAmount: 0,
      balanceDue: 450_000,
      status: 'EN_PROGRESO',
      startDate: getTodayAsuncionISO(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // Intentar cobrar hoy con una caja vencida de ayer -> la vencida se auto-cierra y el cobro exige caja de hoy (409)
    const payAgainstStaleRes = await apiRequest(baseUrl, `/api/treatments/${treatmentId}/payments`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        amount: 150_000,
        paymentMethod: 'EFECTIVO',
        paymentDate: getTodayAsuncionISO(),
        concept: 'Endodoncia Molar',
      }),
    });
    assert.equal(payAgainstStaleRes.status, 409);
    assert.equal(payAgainstStaleRes.json.code, 'CAJA_CERRADA');

    const staleAfterPayAttempt = serverState.data.cashRegisters.find((r: any) => r.id === staleForPaymentId);
    assert.equal(staleAfterPayAttempt.status, 'CERRADA');
    assert.equal(staleAfterPayAttempt.closureType, 'AUTOMATICO_SIN_ARQUEO');

    // Abrir caja de hoy con el arrastre de 20.000 y cobrar con concepto personalizado del selector híbrido
    const openTodayRes = await apiRequest(baseUrl, '/api/cash-registers/open', {
      method: 'POST',
      cookie,
      body: JSON.stringify({ branchId: branchA.id, openingAmount: 20_000 }),
    });
    assert.equal(openTodayRes.status, 201);
    const activeShiftId = openTodayRes.json.cashRegister.id;

    const payCustomConceptRes = await apiRequest(baseUrl, `/api/treatments/${treatmentId}/payments`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        amount: 150_000,
        paymentMethod: 'EFECTIVO',
        paymentDate: getTodayAsuncionISO(),
        concept: 'Cuota ortodoncia',
      }),
    });
    assert.equal(payCustomConceptRes.status, 201);
    assert.equal(payCustomConceptRes.json.payment.notes, 'Cuota ortodoncia');
    assert.ok(String(payCustomConceptRes.json.cashMovement.concept || '').startsWith('Cuota ortodoncia'));

    // Paridad exacta de arqueo tras cobrar con el selector híbrido
    const shiftMovs = serverState.data.cashMovements.filter((m: any) => m.cashRegisterId === activeShiftId);
    const arqueo = computeCashRegisterArqueo({
      openingAmount: 20_000,
      movements: shiftMovs,
    });
    assert.equal(arqueo.totalIngresosAllMethods, 150_000);
    assert.equal(arqueo.expectedCashInDrawer, 170_000);
  } finally {
    if (prevFlag === undefined) delete process.env.CASH_REQUIRE_OPEN_SHIFT;
    else process.env.CASH_REQUIRE_OPEN_SHIFT = prevFlag;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// =============================================================================
// 3. FASE 2 — SELECTOR HÍBRIDO DE CONCEPTOS EN RECIBOS
// =============================================================================

test('Fase 2: chips rápidos, búsqueda limpia sin código arancelario y autocompletado contextual', () => {
  assert.deepEqual(
    [...RECEIPT_CONCEPT_QUICK_CHIPS],
    [
      'Tratamiento odontológico',
      'Cuota ortodoncia',
      'Consulta y diagnóstico',
      'Entrega a cuenta',
    ]
  );

  // Limpieza de códigos de arancel del catálogo
  assert.equal(stripServiceTariffCode('EN-006 Endodoncia Unirradicular'), 'Endodoncia Unirradicular');
  assert.equal(stripServiceTariffCode('[PR-010] Limpieza y Profilaxis'), 'Limpieza y Profilaxis');
  assert.equal(stripServiceTariffCode('OR-002 - Control Mensual Ortodoncia'), 'Control Mensual Ortodoncia');

  // Búsqueda por código interno encuentra el servicio pero devuelve SOLO el nombre limpio
  const catalog = [
    { id: 's1', code: 'EN-006', name: 'EN-006 Endodoncia Unirradicular', category: 'Endodoncia', basePrice: 450_000, isActive: true },
    { id: 's2', code: 'PR-010', name: 'Limpieza y Profilaxis', category: 'Prevención', basePrice: 200_000, isActive: true },
    { id: 's3', code: 'IN-999', name: 'Servicio Inactivo', category: 'Otro', basePrice: 100_000, isActive: false },
  ];

  const byCode = filterCatalogServicesForConcept(catalog, 'EN-006');
  assert.equal(byCode.length, 1);
  assert.equal(byCode[0].cleanName, 'Endodoncia Unirradicular');
  assert.ok(!byCode[0].cleanName.includes('EN-006'));

  const allActive = filterCatalogServicesForConcept(catalog, '');
  assert.equal(allActive.length, 2, 'Los servicios inactivos no deben aparecer en el selector');

  // Autocompletado contextual con presupuesto aprobado
  const quoteSuggestion = buildContextualReceiptConcept({
    quoteNumber: 'PRE-2026-0143',
    treatmentTitle: 'EN-006 Endodoncia Unirradicular',
  });
  assert.equal(quoteSuggestion, 'Entrega a cuenta - Presupuesto #0143');

  // Autocompletado contextual con tratamiento y cuota de ortodoncia
  const installmentSuggestion = buildContextualReceiptConcept({
    treatmentTitle: 'Ortodoncia Metálica',
    installmentNumber: 4,
    isOrthoPlan: true,
  });
  assert.equal(installmentSuggestion, 'Cuota 4 - Ortodoncia Metálica');
});

// =============================================================================
// 4. FASE 3 — ESTÁNDAR UNIFICADO DE PDFs E IMPRESIÓN AHORRO DE TINTA
// =============================================================================

test('Fase 3: PDFs ahorro de tinta (A4 Presupuesto, A5 Recibo por defecto, Ticket 80mm) y CSS @media print', () => {
  assert.equal(INK_SAVING_PDF_PALETTE.backgroundHex, '#FFFFFF');
  assert.equal(INK_SAVING_PDF_PALETTE.textPrimaryHex, '#111827');

  const receiptDTO = buildPatientReceiptDTO({
    organization: {
      tradeName: 'OdontoPro Clínica Dental',
      name: 'RAZON SOCIAL INTERNA S.A.',
      phone: '0984 805 602',
    },
    branch: {
      name: 'Casa Central',
      address: 'Av. Irrazábal 1234, Encarnación',
      city: 'Encarnación',
      phone: '0984 805 602',
    },
    patient: {
      id: 'p-1',
      patientCode: 'PAC-0074',
      firstName: 'Lucas',
      lastName: 'Arrua',
      documentNumber: '4567890',
      phone: '0984805602',
    },
    payment: {
      id: 'pay-1',
      receiptNumber: 'REC-000512',
      amount: 250_000,
      paymentMethod: 'EFECTIVO',
      createdAt: '2026-12-16T15:00:00-03:00',
      notes: 'Cuota ortodoncia',
      recordedByName: 'Cajero Interno',
    },
    treatment: {
      id: 't-1',
      title: 'Ortodoncia',
      totalAmount: 1_500_000,
      balanceDue: 500_000,
    },
    hasAgreedTreatmentTotal: true,
  });

  // 1) Recibo por defecto -> A5 (148 x 210 mm), 1 sola página, cero rellenos de color ni URLs
  const receiptA5 = buildPatientReceiptPdfDocument(receiptDTO);
  assert.equal(receiptA5.getNumberOfPages(), 1);
  assert.ok(Math.abs(receiptA5.internal.pageSize.getWidth() - 148) < 1, 'Recibo por defecto debe ser A5 (148mm)');
  assert.ok(Math.abs(receiptA5.internal.pageSize.getHeight() - 210) < 1, 'Recibo por defecto debe ser A5 (210mm)');
  const rawA5 = receiptA5.output();
  assert.ok(rawA5.includes('REC-000512'));
  assert.ok(rawA5.includes('Gs. 250.000'));
  assert.ok(!rawA5.includes('onrender.com'));
  assert.ok(!rawA5.includes('http://') && !rawA5.includes('https://'));
  assert.ok(!/PAC-0074|Atendido por|Cajero Interno/i.test(rawA5));
  // Sin encabezados oscuros ni cajas rellenas de color (teal 15/92/99 -> 0.059 0.361 0.388 rg)
  assert.ok(!rawA5.includes('0.059 0.361 0.388 rg'), 'No debe usar bloques de relleno teal oscuros');

  // 2) Recibo formato Ticket 80mm -> 80mm ancho, 1 sola página, sobrio
  const receipt80 = buildPatientReceiptPdfDocument(receiptDTO, { format: 'TICKET_80MM' });
  assert.equal(receipt80.getNumberOfPages(), 1);
  assert.ok(Math.abs(receipt80.internal.pageSize.getWidth() - 80) < 1, 'Ticket térmico debe tener 80mm de ancho');
  const raw80 = receipt80.output();
  assert.ok(raw80.includes('REC-000512'));
  assert.ok(raw80.includes('Gs. 250.000'));
  assert.ok(!raw80.includes('onrender.com'));
  assert.ok(!/PAC-0074|Atendido por|Cajero Interno/i.test(raw80));

  // 3) Presupuesto -> A4 (210 x 297 mm), 1 página, sobrio ahorro de tinta
  const quoteDTO = buildPatientQuoteDTO({
    organization: { tradeName: 'OdontoPro Clínica Dental', name: 'RAZON INTERNA' },
    branch: { name: 'Casa Central', address: 'Av. Irrazábal 1234', city: 'Encarnación', phone: '0984805602' },
    patient: { id: 'p-1', patientCode: 'PAC-0074', firstName: 'Lucas', lastName: 'Arrua', documentNumber: '4567890' },
    odontologist: { firstName: 'Dr. Marcos', lastName: 'Rojas', roleId: 'ODONTOLOGO' },
    quote: {
      id: 'q-1',
      quoteNumber: 'PRE-2026-0143',
      createdAt: '2026-12-16T10:00:00-03:00',
      validUntil: '2027-01-15',
      totalAmount: 450_000,
      discountAmount: 0,
      finalAmount: 450_000,
      status: 'ENVIADO',
      notes: 'Validez de 30 días.',
    },
    items: [
      { id: 'qi-1', description: 'EN-006 Endodoncia Unirradicular', toothNumber: '16', quantity: 1, unitPrice: 450_000, subtotal: 450_000 },
    ],
  });

  const quotePdf = buildPatientQuotePdfDocument(quoteDTO);
  assert.equal(quotePdf.getNumberOfPages(), 1);
  assert.ok(Math.abs(quotePdf.internal.pageSize.getWidth() - 210) < 1, 'Presupuesto debe ser A4 (210mm)');
  assert.ok(Math.abs(quotePdf.internal.pageSize.getHeight() - 297) < 1, 'Presupuesto debe ser A4 (297mm)');
  const rawQuote = quotePdf.output();
  assert.ok(rawQuote.includes('PRE-2026-0143'));
  assert.ok(rawQuote.includes('Gs. 450.000'));
  assert.ok(!rawQuote.includes('0.059 0.361 0.388 rg'));
  assert.ok(!/EN-006|PAC-0074|onrender\.com/i.test(rawQuote));

  // 4) Verificar que src/index.css aplica reglas @media print ahorro de tinta (A5, 80mm, Cierre de Caja)
  const cssContent = fs.readFileSync(path.resolve('src/index.css'), 'utf8');
  assert.ok(cssContent.includes('@media print'));
  assert.ok(cssContent.includes('.patient-doc-print-portal--a5'));
  assert.ok(cssContent.includes('.patient-doc-print-portal--80mm'));
  assert.ok(cssContent.includes('.cash-closure-print-root'));
  assert.ok(cssContent.includes('background: #ffffff !important'));
});
