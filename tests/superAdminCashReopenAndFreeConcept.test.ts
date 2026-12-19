import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createConfiguredApp } from '../server.ts';
import { getServerDbState, setServerDbState } from '../server/stateStore.ts';
import { createPbkdf2Hash } from '../server/crypto.ts';
import {
  autoCloseAllStaleCashRegisters,
  isCashRegisterFromPreviousAsuncionDay,
} from '../server/cashShiftGuard.ts';
import { generateInitialSeedData } from '../src/db/seeds/initial-seed.ts';
import { getTodayAsuncionISO } from '../src/config/appBrand.ts';
import {
  buildPatientReceiptDTO,
  buildWhatsAppMessage,
} from '../src/utils/patientDocumentSanitizer.ts';
import { buildPatientReceiptPdfDocument } from '../src/utils/patientDocumentPdf.ts';
import {
  DEFAULT_RECEIPT_CONCEPT,
  RECEIPT_CONCEPT_QUICK_CHIPS,
  filterCatalogServicesForConcept,
} from '../src/utils/receiptConceptHelper.ts';

async function apiRequest(
  baseUrl: string,
  reqPath: string,
  options: { method?: string; cookie?: string; body?: string } = {}
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.cookie) headers.Cookie = options.cookie;
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method: options.method || 'GET',
    headers,
    body: options.body,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const setCookie = res.headers.get('set-cookie') || '';
  return { status: res.status, text, json, setCookie };
}

async function loginAs(baseUrl: string, identifier: string, password: string): Promise<string> {
  const res = await apiRequest(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier, password }),
  });
  assert.equal(res.status, 200, `Login falló para ${identifier}: ${res.text}`);
  const cookiePair = res.setCookie.split(';')[0];
  assert.ok(cookiePair, 'Debe emitir cookie de sesión');
  return cookiePair;
}

test('Reapertura segura SuperAdmin: evita bucle de auto-cierre, bloquea duplicados, advierte arrastre, limpia cierre y permite cierre manual', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-reopen-'));
  const prevDataDir = process.env.DATA_DIR;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevRequireOpen = process.env.CASH_REQUIRE_OPEN_SHIFT;
  process.env.DATA_DIR = tmpDir;
  process.env.CASH_REQUIRE_OPEN_SHIFT = 'true';
  delete process.env.DATABASE_URL;

  const app = await createConfiguredApp({ skipFrontend: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const seed = generateInitialSeedData();
    const orgId = seed.organization.id;
    const branchA = seed.branches[0];
    const branchB =
      seed.branches[1] ||
      (() => {
        const b = {
          id: crypto.randomUUID(),
          organizationId: orgId,
          name: 'Sucursal Norte',
          code: 'NOR-02',
          city: 'Asunción',
          address: 'Av. España 100',
          phone: '0981000222',
          status: 'ACTIVE',
          isMain: false,
          createdAt: new Date().toISOString(),
        } as any;
        seed.branches.push(b);
        return b;
      })();

    const pwd = createPbkdf2Hash('ReopenPass#2026');
    const superUser = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      branchId: branchA.id,
      roleId: 'SUPER_ADMIN',
      firstName: 'Super',
      lastName: 'Admin',
      username: 'super.reopen',
      email: 'super.reopen@odontopro.py',
      passwordHash: pwd.hash,
      passwordSalt: pwd.salt,
      passwordIterations: pwd.iterations,
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    };
    const cashierUser = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      branchId: branchA.id,
      roleId: 'CAJA',
      firstName: 'Cajero',
      lastName: 'Autorizado',
      username: 'cajero.reopen',
      email: 'cajero.reopen@odontopro.py',
      passwordHash: pwd.hash,
      passwordSalt: pwd.salt,
      passwordIterations: pwd.iterations,
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    };
    seed.users.push(superUser as any, cashierUser as any);
    seed.userBranches.push(
      { userId: superUser.id, branchId: branchA.id, isDefault: true } as any,
      { userId: superUser.id, branchId: branchB.id, isDefault: false } as any,
      { userId: cashierUser.id, branchId: branchA.id, isDefault: true } as any
    );

    const autoClosedShiftId = crypto.randomUUID();
    const linkedMovementId = crypto.randomUUID();
    const normalStaleShiftId = crypto.randomUUID();
    const subsequentClosedShiftId = crypto.randomUUID();

    // 1) Turno cerrado automáticamente de fecha anterior en Branch A (con movimiento y observación manual)
    seed.cashRegisters = [
      {
        id: autoClosedShiftId,
        organizationId: orgId,
        branchId: branchA.id,
        openedBy: cashierUser.id,
        closedBy: null,
        historicalOpenedByName: 'Cajero Autorizado',
        historicalClosedByName: 'Cierre Automático del Sistema',
        openingAmount: 100_000,
        closingAmountExpected: 350_000,
        closingAmountReal: 350_000,
        differenceAmount: 0,
        withdrawalAmount: 50_000,
        carryoverAmount: 300_000,
        status: 'CERRADA',
        closureType: 'AUTOMATICO_SIN_ARQUEO',
        autoClosedAt: '2026-12-10T23:59:00-03:00',
        autoClosedResponsibleUserId: cashierUser.id,
        skipAutoClose: false,
        openedAt: '2026-12-10T08:00:00-03:00',
        closedAt: '2026-12-10T23:59:00-03:00',
        observations: 'Nota manual de apertura conservada',
      } as any,
      // 2) Turno posterior que arrastró el saldo del turno anterior (para verificar advertencia)
      {
        id: subsequentClosedShiftId,
        organizationId: orgId,
        branchId: branchA.id,
        openedBy: cashierUser.id,
        closedBy: cashierUser.id,
        openingAmount: 300_000,
        closingAmountExpected: 300_000,
        closingAmountReal: 300_000,
        differenceAmount: 0,
        withdrawalAmount: 0,
        carryoverAmount: 300_000,
        carryoverSourceRegisterId: autoClosedShiftId,
        status: 'CERRADA',
        closureType: 'MANUAL',
        skipAutoClose: false,
        openedAt: '2026-12-11T08:00:00-03:00',
        closedAt: '2026-12-11T18:00:00-03:00',
        observations: null,
      } as any,
      // 3) Turno vencido ordinario en Branch B (sin skipAutoClose) que debe seguir auto-cerrándose
      {
        id: normalStaleShiftId,
        organizationId: orgId,
        branchId: branchB.id,
        openedBy: superUser.id,
        openingAmount: 80_000,
        status: 'ABIERTA',
        closureType: 'MANUAL',
        skipAutoClose: false,
        openedAt: '2026-12-10T08:00:00-03:00',
        closedAt: null,
        observations: null,
      } as any,
    ];

    seed.cashMovements = [
      {
        id: linkedMovementId,
        cashRegisterId: autoClosedShiftId,
        movementType: 'INGRESO',
        amount: 250_000,
        paymentMethod: 'EFECTIVO',
        concept: 'Cobro efectivo',
        performedBy: cashierUser.id,
        status: 'ACTIVO',
        createdAt: '2026-12-10T10:00:00-03:00',
      } as any,
    ];

    const patient =
      seed.patients[0] ||
      (() => {
        const p = {
          id: crypto.randomUUID(),
          organizationId: orgId,
          primaryBranchId: branchA.id,
          firstName: 'María',
          lastName: 'Gómez',
          documentNumber: '3344556',
          documentType: 'CI',
          phone: '0981555666',
          status: 'ACTIVE',
          createdAt: new Date().toISOString(),
        } as any;
        seed.patients.push(p);
        return p;
      })();

    const treatmentId = crypto.randomUUID();
    seed.treatments.push({
      id: treatmentId,
      organizationId: orgId,
      branchId: branchA.id,
      patientId: patient.id,
      title: 'Rehabilitación integral',
      totalAmount: 1_000_000,
      paidAmount: 0,
      balanceDue: 1_000_000,
      status: 'EN_PROGRESO',
      startDate: getTodayAsuncionISO(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);

    setServerDbState({ data: seed, organizationsList: [seed.organization] });

    const superCookie = await loginAs(baseUrl, 'super.reopen', 'ReopenPass#2026');
    const cashierCookie = await loginAs(baseUrl, 'cajero.reopen', 'ReopenPass#2026');

    // RBAC: cajero no puede reabrir caja por endpoint SuperAdmin
    const deniedReopen = await apiRequest(baseUrl, '/api/superadmin/override/commit', {
      method: 'POST',
      cookie: cashierCookie,
      body: JSON.stringify({
        entityType: 'cash_register',
        entityId: autoClosedShiftId,
        changes: { status: 'ABIERTA' },
        reason: 'Intento no autorizado de reapertura',
      }),
    });
    assert.equal(deniedReopen.status, 403);

    // Preview debe advertir sobre el turno posterior vinculado por arrastre
    const previewRes = await apiRequest(baseUrl, '/api/superadmin/override/preview', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        entityType: 'cash_register',
        entityId: autoClosedShiftId,
        changes: { status: 'ABIERTA' },
      }),
    });
    assert.equal(previewRes.status, 200, previewRes.text);
    assert.equal(previewRes.json.canCommit, true);
    assert.ok(
      previewRes.json.warnings.some((w: string) => w.includes(subsequentClosedShiftId.slice(0, 8))),
      'Debe advertir sobre el turno posterior que arrastró el saldo'
    );

    // Commit sin motivo suficiente debe fallar con 400
    const badReasonRes = await apiRequest(baseUrl, '/api/superadmin/override/commit', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        entityType: 'cash_register',
        entityId: autoClosedShiftId,
        changes: { status: 'ABIERTA' },
        reason: 'breve',
      }),
    });
    assert.equal(badReasonRes.status, 400);

    // Commit válido de reapertura
    const commitRes = await apiRequest(baseUrl, '/api/superadmin/override/commit', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        entityType: 'cash_register',
        entityId: autoClosedShiftId,
        changes: { status: 'ABIERTA' },
        reason: 'Reapertura autorizada para arqueo físico real del turno',
      }),
    });
    assert.equal(commitRes.status, 200, commitRes.text);
    assert.equal(commitRes.json.auditLog.action, 'SUPERADMIN_OVERRIDE_CASH_REGISTER');
    assert.equal(commitRes.json.auditLog.oldValues.closureType, 'AUTOMATICO_SIN_ARQUEO');
    assert.equal(commitRes.json.auditLog.oldValues.status, 'CERRADA');
    assert.equal(commitRes.json.auditLog.newValues.isReopen, true);
    assert.equal(commitRes.json.auditLog.newValues.after.skipAutoClose, true);

    const reopened = getServerDbState().data.cashRegisters.find((r: any) => r.id === autoClosedShiftId);
    assert.equal(reopened.status, 'ABIERTA');
    assert.equal(reopened.skipAutoClose, true);
    assert.equal(reopened.closedAt, null);
    assert.equal(reopened.closedBy, null);
    assert.equal(reopened.historicalClosedByName, null);
    assert.equal(reopened.closingAmountExpected, null);
    assert.equal(reopened.closingAmountReal, null);
    assert.equal(reopened.differenceAmount, null);
    assert.equal(reopened.withdrawalAmount, 0);
    assert.equal(reopened.carryoverAmount, null);
    assert.equal(reopened.closureType, 'MANUAL');
    assert.equal(reopened.autoClosedAt, null);
    assert.equal(reopened.autoClosedResponsibleUserId, null);
    assert.equal(reopened.openingAmount, 100_000, 'Debe preservar el fondo inicial');
    assert.equal(reopened.observations, 'Nota manual de apertura conservada', 'Debe preservar observaciones manuales');
    assert.equal(
      isCashRegisterFromPreviousAsuncionDay(reopened),
      false,
      'Con skipAutoClose=true no debe marcarse para auto-cierre'
    );

    // Ejecutar cron programado + sync-stale lazy:
    // - El turno reabierto (skipAutoClose=true) DEBE permanecer ABIERTA
    // - El turno ordinario en Branch B (skipAutoClose=false) SÍ debe cerrarse automáticamente
    await autoCloseAllStaleCashRegisters({ trigger: 'SCHEDULED_EOD' });
    const syncRes = await apiRequest(baseUrl, '/api/cash-registers/sync-stale', {
      method: 'POST',
      cookie: cashierCookie,
      body: JSON.stringify({ branchId: branchA.id }),
    });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.json.closedRegisters.length, 0, 'No debe auto-cerrar la caja reabierta en sync-stale');

    const reopenedAfterCron = getServerDbState().data.cashRegisters.find((r: any) => r.id === autoClosedShiftId);
    assert.equal(reopenedAfterCron.status, 'ABIERTA', 'Debe seguir ABIERTA tras cron y respaldo lazy');
    assert.equal(reopenedAfterCron.skipAutoClose, true);

    const normalStaleAfterCron = getServerDbState().data.cashRegisters.find((r: any) => r.id === normalStaleShiftId);
    assert.equal(normalStaleAfterCron.status, 'CERRADA', 'Un turno vencido normal sí debe auto-cerrarse');
    assert.equal(normalStaleAfterCron.closureType, 'AUTOMATICO_SIN_ARQUEO');

    // Bloqueo: no se debe poder reabrir otro turno cerrado en Branch A mientras autoClosedShiftId siga ABIERTA
    const blockedPreview = await apiRequest(baseUrl, '/api/superadmin/override/preview', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        entityType: 'cash_register',
        entityId: subsequentClosedShiftId,
        changes: { status: 'ABIERTA' },
      }),
    });
    assert.equal(blockedPreview.status, 200);
    assert.equal(blockedPreview.json.canCommit, false);
    assert.ok(
      blockedPreview.json.blockingErrors.some((e: string) =>
        e.includes(autoClosedShiftId.slice(0, 8))
      ),
      'El bloqueo debe identificar el turno activo en la misma sucursal'
    );

    const blockedCommit = await apiRequest(baseUrl, '/api/superadmin/override/commit', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        entityType: 'cash_register',
        entityId: subsequentClosedShiftId,
        changes: { status: 'ABIERTA' },
        reason: 'Intento bloqueado por caja abierta en misma sucursal',
      }),
    });
    assert.equal(blockedCommit.status, 409);

    // Emitir recibo con CONCEPTO LIBRE personalizado contra la caja reabierta (no la cierra por lazy!)
    const freeConcept = 'Ajuste especial férula oclusal superior';
    const payRes = await apiRequest(baseUrl, `/api/treatments/${treatmentId}/payments`, {
      method: 'POST',
      cookie: cashierCookie,
      body: JSON.stringify({
        amount: 400_000,
        paymentMethod: 'EFECTIVO',
        paymentDate: getTodayAsuncionISO(),
        concept: freeConcept,
        observations: 'Pago parcial acordado',
      }),
    });
    assert.equal(payRes.status, 201, payRes.text);
    assert.equal(payRes.json.payment.notes, freeConcept);
    assert.equal(payRes.json.payment.observations, 'Pago parcial acordado');
    assert.equal(payRes.json.treatment.balanceDue, 600_000, 'Debe descontar correctamente el saldo del tratamiento');

    // Verificar DTO, PDF A5/80mm y WhatsApp con concepto libre exacto y observación separada
    const receiptDTO = buildPatientReceiptDTO({
      organization: seed.organization,
      branch: branchA,
      patient,
      payment: payRes.json.payment,
      treatment: payRes.json.treatment,
      hasAgreedTreatmentTotal: true,
    });
    assert.equal(receiptDTO.concept, `Rehabilitación integral — ${freeConcept}`);
    assert.equal(receiptDTO.observation, 'Pago parcial acordado');
    const waText = buildWhatsAppMessage(receiptDTO);
    assert.ok(waText.includes(freeConcept));
    assert.ok(waText.includes('Pago parcial acordado'));
    const pdfA5 = buildPatientReceiptPdfDocument(receiptDTO);
    assert.equal(pdfA5.getNumberOfPages(), 1);
    assert.ok(pdfA5.output().includes('Ajuste especial'));

    // Cierre manual definitivo por cajero autorizado -> restablece skipAutoClose = false
    // Esperado = 100k apertura + 250k mov previo + 400k cobro libre = 750k
    const closeRes = await apiRequest(baseUrl, `/api/cash-registers/${autoClosedShiftId}/close`, {
      method: 'POST',
      cookie: cashierCookie,
      body: JSON.stringify({
        closingAmountReal: 750_000,
        observations: 'Arqueo físico confirmado',
      }),
    });
    assert.equal(closeRes.status, 200, closeRes.text);
    assert.equal(closeRes.json.cashRegister.status, 'CERRADA');
    assert.equal(closeRes.json.cashRegister.closureType, 'MANUAL');
    assert.equal(closeRes.json.cashRegister.skipAutoClose, false, 'El cierre manual debe restablecer skipAutoClose a false');
    assert.equal(closeRes.json.cashRegister.closingAmountExpected, 750_000);
    assert.equal(closeRes.json.cashRegister.differenceAmount, 0);
    assert.equal(
      closeRes.json.cashRegister.observations,
      'Nota manual de apertura conservada\nArqueo físico confirmado',
      'Debe conservar ambas notas manuales separadas por línea'
    );
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevRequireOpen === undefined) delete process.env.CASH_REQUIRE_OPEN_SHIFT;
    else process.env.CASH_REQUIRE_OPEN_SHIFT = prevRequireOpen;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Concepto de recibo: conserva predeterminados, limpia códigos del catálogo y excluye títulos de prueba', () => {
  assert.equal(DEFAULT_RECEIPT_CONCEPT, 'Tratamiento odontológico');
  assert.deepEqual([...RECEIPT_CONCEPT_QUICK_CHIPS], [
    'Tratamiento odontológico',
    'Cuota ortodoncia',
    'Consulta y diagnóstico',
    'Entrega a cuenta',
  ]);
  const clean = filterCatalogServicesForConcept(
    [
      { id: '1', code: 'EN-006', name: 'EN-006 Endodoncia Molar', category: 'Endodoncia', basePrice: 500_000, isActive: true },
      { id: '2', code: 'QA-001', name: 'Tratamiento de prueba auditoría', category: 'Otro', basePrice: 1000, isActive: true },
    ],
    ''
  );
  assert.equal(clean.length, 1);
  assert.equal(clean[0].cleanName, 'Endodoncia Molar');
});
