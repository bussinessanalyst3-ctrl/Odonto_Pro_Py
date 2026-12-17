import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_RECEIPT_CONCEPT,
  RECEIPT_CONCEPT_QUICK_CHIPS,
  buildContextualReceiptConcept,
  filterCatalogServicesForConcept,
  filterDefaultReceiptConcepts,
  isInternalOrTestTreatmentTitle,
} from '../src/utils/receiptConceptHelper.ts';
import {
  applyTestTreatmentCleanupInMemory,
  evaluateTestTreatmentsForCleanup,
} from '../src/utils/testTreatmentCleanup.ts';
import { buildCleanPrintDocumentTitle } from '../src/utils/cleanPrint.ts';
import { parseCashRegisterObservations } from '../src/utils/cashClosureArqueo.ts';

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
// ERROR 1: CONCEPTO LIMPIO EN RECIBOS + LIMPIEZA SEGURA DE TRATAMIENTOS DE PRUEBA
// =============================================================================

test('Error 1: concepto por defecto limpio, filtro de títulos de prueba, combobox desplegable y limpieza segura de TRA de prueba', () => {
  assert.equal(DEFAULT_RECEIPT_CONCEPT, 'Tratamiento odontológico');
  assert.deepEqual(
    [...RECEIPT_CONCEPT_QUICK_CHIPS],
    [
      'Tratamiento odontológico',
      'Cuota ortodoncia',
      'Consulta y diagnóstico',
      'Entrega a cuenta',
    ]
  );

  // Nunca precargar ni sugerir un tratamiento de prueba
  assert.equal(isInternalOrTestTreatmentTitle('Tratamiento de Prueba para Auditoría de Anulación'), true);
  assert.equal(isInternalOrTestTreatmentTitle('Endodoncia Molar'), false);
  assert.equal(
    buildContextualReceiptConcept({
      treatmentTitle: 'Tratamiento de Prueba para Auditoría de Anulación',
    }),
    'Tratamiento odontológico'
  );

  // Al abrir el combobox sin filtrar (query vacío) muestra las 4 opciones limpias + catálogo activo sin códigos internos
  assert.equal(filterDefaultReceiptConcepts('').length, 4);
  assert.deepEqual(filterDefaultReceiptConcepts('orto'), ['Cuota ortodoncia']);

  const catalog = filterCatalogServicesForConcept(
    [
      { id: '1', code: 'EN-006', name: 'EN-006 Endodoncia Molar', category: 'Endodoncia', basePrice: 450000, status: 'ACTIVE' },
      { id: '2', code: 'PR-001', name: 'Limpieza Dental', category: 'Prevención', basePrice: 150000, status: 'ACTIVE' },
      { id: '3', code: 'XX-001', name: 'Tratamiento de Prueba QA', category: 'Test', basePrice: 100000, status: 'ACTIVE' },
      { id: '4', code: 'IN-002', name: 'Servicio Inactivo', category: 'Otro', basePrice: 50000, status: 'INACTIVE' },
    ],
    ''
  );
  assert.equal(catalog.length, 2);
  assert.equal(catalog[0].cleanName, 'Endodoncia Molar');
  assert.equal(catalog[1].cleanName, 'Limpieza Dental');

  // Validar limpieza segura: elimina físicamente SOLO si paidAmount === 0 y sin vínculos
  const mockDb = {
    treatments: [
      { id: 't-del-1', treatmentCode: 'TRA-0002', title: 'Tratamiento de Prueba para Auditoría de Anulación', paidAmount: 0 },
      { id: 't-del-2', treatmentCode: 'TRA-0003', title: 'Tratamiento de Prueba para Auditoría de Anulación', paidAmount: 0 },
      { id: 't-skip-paid', treatmentCode: 'TRA-0004', title: 'Tratamiento de Prueba para Auditoría de Anulación', paidAmount: 100000 },
      { id: 't-skip-receipt', treatmentCode: 'TRA-0005', title: 'Tratamiento de Prueba para Auditoría de Anulación', paidAmount: 0 },
      { id: 't-skip-clinical', treatmentCode: 'TRA-0006', title: 'Tratamiento de Prueba para Auditoría de Anulación', paidAmount: 0 },
      { id: 't-real', treatmentCode: 'TRA-0007', title: 'Ortodoncia Metálica Completa', paidAmount: 0 },
    ],
    payments: [
      { id: 'pay-annulled', treatmentId: 't-skip-receipt', amount: 200000, status: 'ANULADO' },
    ],
    clinicalRecords: [
      { id: 'cr-1', treatmentId: 't-skip-clinical' },
    ],
    insuranceClaims: [],
    treatmentInstallments: [],
  };

  const dryPlan = evaluateTestTreatmentsForCleanup(mockDb);
  assert.equal(dryPlan.matchedTestTitleCount, 5);
  assert.equal(dryPlan.eligible.length, 2);
  assert.equal(dryPlan.skipped.length, 3);
  assert.deepEqual(
    dryPlan.eligible.map((e) => e.id).sort(),
    ['t-del-1', 't-del-2']
  );

  const applied = applyTestTreatmentCleanupInMemory(mockDb);
  assert.deepEqual(applied.deletedIds.sort(), ['t-del-1', 't-del-2']);
  assert.equal(mockDb.treatments.length, 4);
  assert.ok(mockDb.treatments.some((t) => t.id === 't-real'), 'Nunca debe tocar tratamientos reales');
  assert.ok(mockDb.treatments.some((t) => t.id === 't-skip-paid'), 'Nunca debe borrar si paidAmount > 0');
  assert.ok(mockDb.treatments.some((t) => t.id === 't-skip-receipt'), 'Nunca debe borrar si hay recibos vinculados');
  assert.ok(mockDb.treatments.some((t) => t.id === 't-skip-clinical'), 'Nunca debe borrar si hay fichas clínicas');

  // Verificar que testRunner.ts ya no inserta "Tratamiento de Prueba para Auditoría de Anulación" en BD real
  const runnerSrc = fs.readFileSync(path.resolve('src/testing/testRunner.ts'), 'utf8');
  assert.equal(
    runnerSrc.includes("title: 'Tratamiento de Prueba para Auditoría de Anulación'"),
    false,
    'testRunner.ts no debe crear tratamientos de prueba sobre la BD productiva'
  );
});

// =============================================================================
// ERROR 2: IMPRESIÓN LIMPIA SIN URL DEL SISTEMA, SIN TÍTULO ODONTOPRO Y @PAGE MARGIN 0MM
// =============================================================================

test('Error 2: títulos limpios temporales, @page margin 0mm en CSS y cero window.print() directos en componentes', () => {
  const receiptTitle = buildCleanPrintDocumentTitle('Recibo', 'REC-0001-000017', 'GARCÍA');
  assert.equal(receiptTitle, 'Recibo_REC-0001-000017');
  assert.ok(!receiptTitle.includes('OdontoPro'));

  const quoteTitle = buildCleanPrintDocumentTitle('Presupuesto', 'PRE-2026-0143', 'OdontoPro Clínica');
  assert.equal(quoteTitle, 'Presupuesto_PRE-2026-0143');
  assert.ok(!quoteTitle.includes('OdontoPro'));

  const fallbackTitle = buildCleanPrintDocumentTitle('', '', 'OdontoPro Clínica Dental');
  assert.ok(!/OdontoPro/i.test(fallbackTitle));

  // CSS @media print debe declarar @page { size: auto; margin: 0mm; } y .printable-document { padding: 15mm !important; }
  const css = fs.readFileSync(path.resolve('src/index.css'), 'utf8');
  assert.ok(css.includes('size: auto;'));
  assert.ok(css.includes('margin: 0mm;'));
  assert.ok(css.includes('.printable-document'));
  assert.ok(css.includes('padding: 15mm !important;'));

  // Ningún componente en src/components debe llamar directamente a window.print() sin pasar por printCleanDocument
  const walkComponents = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walkComponents(full));
      else if (entry.name.endsWith('.tsx') || entry.name.endsWith('.ts')) out.push(full);
    }
    return out;
  };
  const componentFiles = walkComponents(path.resolve('src/components'));
  const rawPrintCallers = componentFiles.filter((file) =>
    fs.readFileSync(file, 'utf8').includes('window.print(')
  );
  assert.deepEqual(
    rawPrintCallers,
    [],
    `Todos los componentes deben usar printCleanDocument en lugar de window.print(): ${rawPrintCallers.join(', ')}`
  );
});

// =============================================================================
// ERROR 3: OBSERVACIONES VACÍAS POR DEFECTO Y SEPARACIÓN ESTRICTA DE EVENTOS DEL SISTEMA
// =============================================================================

test('Error 3 (Unit): separación visual de texto legado vs observaciones manuales y formularios vacíos por defecto', () => {
  // Formularios de apertura y cierre no deben precargar frases falsas
  const openModalSrc = fs.readFileSync(path.resolve('src/components/cash/OpenCashRegisterModal.tsx'), 'utf8');
  assert.equal(openModalSrc.includes("'Apertura de turno.'"), false);
  const closeModalSrc = fs.readFileSync(path.resolve('src/components/cash/CloseCashRegisterModal.tsx'), 'utf8');
  assert.equal(closeModalSrc.includes('Arqueo conforme'), false);

  // Registro histórico legado con el caso exacto reportado en producción
  const legacyRegister = {
    id: 'cr-legacy-1',
    status: 'CERRADA',
    closureType: 'AUTOMATICO_SIN_ARQUEO',
    closingAmountExpected: 1_225_000,
    observations:
      'Fondo fijo para cambio inicial: 10× 20.000, 6× 50.000 | Arqueo conforme. Dinero en efectivo guardado en caja fuerte de sucursal. | Cierre Automático (Sin arqueo físico) por cambio de jornada. Responsable del turno: Gloria Riveros Torres. Efectivo teórico provisional: ₲ 1.225.000.',
  };

  const parsedLegacy = parseCashRegisterObservations(legacyRegister, {
    responsibleCashierName: 'Gloria Riveros Torres',
  });
  assert.equal(parsedLegacy.manualObservations, null, 'No debe mostrar afirmaciones falsas legadas como observaciones manuales');
  assert.equal(parsedLegacy.systemEvents.length, 1);
  assert.equal(parsedLegacy.systemEvents[0].kind, 'AUTO_CLOSE');
  assert.ok(parsedLegacy.systemEvents[0].detail.includes('Gloria Riveros Torres'));
  assert.ok(parsedLegacy.systemEvents[0].detail.includes('1.225.000'));

  // Registro nuevo con observación manual real + ajuste inicial estructurado
  const manualRegister = {
    id: 'cr-new-1',
    status: 'CERRADA',
    closureType: 'MANUAL',
    openingAdjusted: true,
    openingAdjustmentReason: 'Se agregó cambio adicional autorizado por gerencia',
    observations: 'Faltaron ₲ 5.000 por vuelto mal entregado a paciente de las 11:00.',
  };
  const parsedManual = parseCashRegisterObservations(manualRegister);
  assert.equal(
    parsedManual.manualObservations,
    'Faltaron ₲ 5.000 por vuelto mal entregado a paciente de las 11:00.'
  );
  assert.equal(parsedManual.systemEvents.length, 1);
  assert.equal(parsedManual.systemEvents[0].kind, 'OPENING_ADJUSTMENT');
});

test('Error 3 (E2E): abrir, cerrar y auto-cerrar caja sin escribir observaciones guarda null sin inventar textos', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-clean-obs-'));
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
    const superPass = 'CleanObs#2026';
    const superHash = createPbkdf2Hash(superPass);
    const superAdmin = serverState.data.users.find((u: any) => u.roleId === 'SUPER_ADMIN');
    superAdmin.passwordHash = superHash.hash;
    superAdmin.passwordSalt = superHash.salt;
    superAdmin.passwordIterations = superHash.iterations;

    const orgId = serverState.data.organization.id;
    const branchA = serverState.data.branches[0];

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

    // 1) Abrir caja SIN observaciones (incluso con ajuste inicial) -> observations DEBE ser null
    const openEmptyRes = await apiRequest(baseUrl, '/api/cash-registers/open', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        branchId: branchA.id,
        openingAmount: 250_000,
        observations: null,
        openingAdjusted: true,
        openingAdjustmentReason: 'Fondo inicial verificado por gerencia',
      }),
    });
    assert.equal(openEmptyRes.status, 201);
    assert.equal(openEmptyRes.json.cashRegister.observations, null);
    assert.equal(openEmptyRes.json.cashRegister.openingAdjusted, true);
    assert.equal(
      openEmptyRes.json.cashRegister.openingAdjustmentReason,
      'Fondo inicial verificado por gerencia'
    );

    // 2) Cerrar caja SIN observaciones -> observations sigue siendo null (nada de "Arqueo conforme...")
    const closeEmptyRes = await apiRequest(
      baseUrl,
      `/api/cash-registers/${openEmptyRes.json.cashRegister.id}/close`,
      {
        method: 'POST',
        cookie,
        body: JSON.stringify({
          closingAmountReal: 250_000,
          withdrawalAmount: 0,
          observations: '',
        }),
      }
    );
    assert.equal(closeEmptyRes.status, 200);
    assert.equal(closeEmptyRes.json.cashRegister.observations, null);

    // 3) Simular cierre automático de una caja de ayer sin observaciones -> observations permanece null
    const staleId = crypto.randomUUID();
    serverState.data.cashRegisters.push({
      id: staleId,
      organizationId: orgId,
      branchId: branchA.id,
      openedBy: superAdmin.id,
      openedAt: '2025-12-10T08:00:00-03:00',
      openingAmount: 100_000,
      status: 'ABIERTA',
      observations: null,
    });

    const syncRes = await apiRequest(baseUrl, '/api/cash-registers/sync-stale', {
      method: 'POST',
      cookie,
      body: JSON.stringify({ branchId: branchA.id }),
    });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.json.closedRegisters.length, 1);
    assert.equal(syncRes.json.closedRegisters[0].closureType, 'AUTOMATICO_SIN_ARQUEO');
    assert.equal(
      syncRes.json.closedRegisters[0].observations,
      null,
      'El cierre automático jamás debe inyectar texto del sistema en observations'
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
