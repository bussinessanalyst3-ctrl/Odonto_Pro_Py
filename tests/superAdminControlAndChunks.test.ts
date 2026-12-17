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
import { clearHealthMonitorStateForTests, sanitizeStackTrace } from '../server/healthMonitor.ts';
import { generateInitialSeedData } from '../src/db/seeds/initial-seed.ts';
import {
  canPerformControlledChunkReload,
  CHUNK_RELOAD_COOLDOWN_MS,
  inferActiveUiModule,
  isChunkReloadInProgress,
  isDynamicChunkLoadError,
  loadNamedModuleWithChunkRecovery,
  resetChunkRecoveryStateForTests,
  setActiveUiModule,
} from '../src/utils/chunkRecovery.ts';

async function apiRequest(
  baseUrl: string,
  reqPath: string,
  options: { method?: string; cookie?: string; body?: string; headers?: Record<string, string> } = {}
) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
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
  return { status: res.status, headers: res.headers, text, json, setCookie };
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

test('Fase 1 — Detección de errores de chunks dinámicos, guarda anti-bucle y sanitización de stack trace', () => {
  assert.equal(
    isDynamicChunkLoadError(
      new TypeError(
        'Failed to fetch dynamically imported module: https://odonto-pro-py.onrender.com/assets/QuotesManagementView-Bw2rRflK.js'
      )
    ),
    true
  );
  assert.equal(isDynamicChunkLoadError({ name: 'ChunkLoadError', message: 'Loading chunk 12 failed' }), true);
  assert.equal(isDynamicChunkLoadError(new Error('Cannot read properties of undefined')), false);

  // Guarda anti-bucle en sessionStorage simulado
  const mem = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
  };
  const t0 = 1_700_000_000_000;
  assert.equal(canPerformControlledChunkReload(mockStorage, t0), true, 'Primera recarga permitida');
  assert.equal(
    canPerformControlledChunkReload(mockStorage, t0 + 5_000),
    false,
    'Segunda recarga dentro de 30s bloqueada para evitar bucle infinito'
  );
  assert.equal(
    canPerformControlledChunkReload(mockStorage, t0 + CHUNK_RELOAD_COOLDOWN_MS + 100),
    true,
    'Recarga permitida nuevamente tras vencer enfriamiento'
  );

  const sanitized = sanitizeStackTrace(
    'Error: crash con Bearer eyJhbGciOiJIUzI1NiJ9.abcdefghij.klmnop y postgres://admin:pass@db.host/app\n  at Quotes (user@clinic.py)'
  );
  assert.ok(sanitized);
  assert.ok(!sanitized.includes('eyJhbGci'));
  assert.ok(!sanitized.includes('postgres://admin'));
  assert.ok(!sanitized.includes('user@clinic.py'));
});

test('Fase 1, 2 y 3 E2E — Cabeceras HTTP de producción, Monitoreo persistente, RBAC SuperAdmin y Override atómico con cascada', async () => {
  clearHealthMonitorStateForTests();
  const prevOwnerEmail = process.env.OWNER_EMAIL;
  process.env.OWNER_EMAIL = 'owner.plataforma@odontopro.py';

  // Crear dist temporal para probar cabeceras de caché en producción y 404 en chunks ausentes
  const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-dist-'));
  fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(tmpDist, 'index.html'), '<!doctype html><html><body>OdontoPro</body></html>', 'utf-8');
  fs.writeFileSync(
    path.join(tmpDist, 'assets', 'QuotesManagementView-NEW999.js'),
    'export const QuotesManagementView = () => null;',
    'utf-8'
  );

  const app = await createConfiguredApp({ staticDistPath: tmpDist });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Sembrar estado limpio y determinista
    const seed = generateInitialSeedData();
    const orgId = seed.organization.id;
    const branch = seed.branches[0];
    let patient = seed.patients[0];
    if (!patient) {
      patient = {
        id: crypto.randomUUID(),
        organizationId: orgId,
        branchId: branch.id,
        firstName: 'Paciente',
        lastName: 'Prueba',
        documentNumber: '4555666',
        documentType: 'CI',
        phone: '0981123456',
        status: 'ACTIVE',
        createdAt: new Date().toISOString(),
      } as any;
      seed.patients.push(patient);
    }
    let service = seed.services[0];
    if (!service) {
      service = {
        id: crypto.randomUUID(),
        organizationId: orgId,
        categoryId: 'cat-general',
        name: 'Limpieza Dental',
        code: 'SRV-001',
        price: 1_000_000,
        durationMinutes: 45,
        isActive: true,
        createdAt: new Date().toISOString(),
      } as any;
      seed.services.push(service);
    }
    const doctor = seed.users.find((u: any) => u.roleId === 'ODONTOLOGO') || seed.users[0];

    const pwd = createPbkdf2Hash('ClaveSegura2026!');
    const superUser = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      branchId: branch.id,
      roleId: 'SUPER_ADMIN',
      firstName: 'Super',
      lastName: 'Maestro',
      username: 'super.maestro',
      email: 'super.maestro@odontopro.py',
      passwordHash: pwd.hash,
      passwordSalt: pwd.salt,
      passwordIterations: pwd.iterations,
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    };
    const ownerNonSuperUser = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      branchId: branch.id,
      roleId: 'ADMIN_ORGANIZACION',
      firstName: 'Owner',
      lastName: 'Plataforma',
      username: 'owner.plataforma',
      email: 'owner.plataforma@odontopro.py',
      passwordHash: pwd.hash,
      passwordSalt: pwd.salt,
      passwordIterations: pwd.iterations,
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    };
    const adminOrgUser = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      branchId: branch.id,
      roleId: 'ADMIN_ORGANIZACION',
      firstName: 'Admin',
      lastName: 'Clinica',
      username: 'admin.clinica',
      email: 'admin.clinica@odontopro.py',
      passwordHash: pwd.hash,
      passwordSalt: pwd.salt,
      passwordIterations: pwd.iterations,
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    };
    const cajeroUser = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      branchId: branch.id,
      roleId: 'CAJA',
      firstName: 'Cajero',
      lastName: 'Turno',
      username: 'cajero.turno',
      email: 'cajero.turno@odontopro.py',
      passwordHash: pwd.hash,
      passwordSalt: pwd.salt,
      passwordIterations: pwd.iterations,
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
    };

    seed.users.push(superUser as any, ownerNonSuperUser as any, adminOrgUser as any, cajeroUser as any);
    seed.userBranches.push(
      { userId: superUser.id, branchId: branch.id, isDefault: true } as any,
      { userId: ownerNonSuperUser.id, branchId: branch.id, isDefault: true } as any,
      { userId: adminOrgUser.id, branchId: branch.id, isDefault: true } as any,
      { userId: cajeroUser.id, branchId: branch.id, isDefault: true } as any
    );
    seed.cashRegisters = [];
    seed.cashMovements = [];
    seed.payments = [];

    // Presupuesto inicial en BORRADOR para probar aprobación + cascada de override
    const quoteId = crypto.randomUUID();
    const quoteItemId = crypto.randomUUID();
    seed.quotes.push({
      id: quoteId,
      organizationId: orgId,
      branchId: branch.id,
      patientId: patient.id,
      odontologistId: doctor.id,
      quoteNumber: 'PRE-2026-00991',
      status: 'BORRADOR',
      totalAmount: 1_000_000,
      discountAmount: 0,
      finalAmount: 1_000_000,
      validUntil: '2026-12-31',
      notes: 'Presupuesto inicial',
      createdAt: new Date().toISOString(),
    } as any);
    seed.quoteItems.push({
      id: quoteItemId,
      quoteId,
      serviceId: service.id,
      serviceName: service.name || 'Tratamiento',
      description: service.name || 'Tratamiento',
      quantity: 1,
      unitPrice: 1_000_000,
      originalListPrice: 1_000_000,
      discount: 0,
      subtotal: 1_000_000,
    } as any);

    setServerDbState({ data: seed, organizationsList: [seed.organization] });

    // ------------------------------------------------------------------------
    // FASE 1: Verificar cabeceras HTTP de caché y 404 para chunks obsoletos
    // ------------------------------------------------------------------------
    const htmlRes = await fetch(`${baseUrl}/ui/quotes`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('cache-control') || '', /no-store/);
    assert.match(htmlRes.headers.get('cache-control') || '', /no-cache/);

    const validChunkRes = await fetch(`${baseUrl}/assets/QuotesManagementView-NEW999.js`);
    assert.equal(validChunkRes.status, 200);
    assert.match(validChunkRes.headers.get('cache-control') || '', /immutable/);
    assert.match(validChunkRes.headers.get('cache-control') || '', /max-age=31536000/);

    const staleChunkRes = await fetch(`${baseUrl}/assets/QuotesManagementView-Bw2rRflK.js`);
    assert.equal(
      staleChunkRes.status,
      404,
      'Un chunk JS antiguo ausente debe devolver 404 y nunca index.html con HTTP 200'
    );
    assert.match(staleChunkRes.headers.get('cache-control') || '', /no-store/);

    // ------------------------------------------------------------------------
    // FASE 2: RBAC estricto y registro de errores de chunk en monitoreo
    // ------------------------------------------------------------------------
    const superCookie = await loginAs(baseUrl, 'super.maestro', 'ClaveSegura2026!');
    const ownerCookie = await loginAs(baseUrl, 'owner.plataforma', 'ClaveSegura2026!');
    const adminOrgCookie = await loginAs(baseUrl, 'admin.clinica', 'ClaveSegura2026!');
    const cajeroCookie = await loginAs(baseUrl, 'cajero.turno', 'ClaveSegura2026!');

    // Reportar error de chunk desde un usuario estándar (simula fallo en /ui/quotes)
    const errReport = await apiRequest(baseUrl, '/api/client-errors', {
      method: 'POST',
      cookie: cajeroCookie,
      body: JSON.stringify({
        module: 'quotes',
        source: 'chunk',
        errorCode: 'CHUNK_LOAD_ERROR',
        route: '/ui/quotes',
        message: 'Failed to fetch dynamically imported module: https://odonto-pro-py.onrender.com/assets/QuotesManagementView-Bw2rRflK.js',
        stack: 'TypeError: Failed to fetch\n  at lazy (/assets/index.js) token=secret123',
      }),
    });
    assert.equal(errReport.status, 204);

    // Roles estándar y ADMIN_ORGANIZACION (que no sea OWNER_EMAIL) deben recibir 403
    for (const deniedCookie of [adminOrgCookie, cajeroCookie]) {
      const mRes = await apiRequest(baseUrl, '/api/superadmin/monitoring', { cookie: deniedCookie });
      assert.equal(mRes.status, 403);
      const rRes = await apiRequest(baseUrl, '/api/superadmin/records?entity=payment', { cookie: deniedCookie });
      assert.equal(rRes.status, 403);
    }

    // SUPER_ADMIN y OWNER_EMAIL acceden al monitoreo y ven el error de chunk sanitizado
    const monSuper = await apiRequest(baseUrl, '/api/superadmin/monitoring?source=chunk', { cookie: superCookie });
    assert.equal(monSuper.status, 200, monSuper.text);
    assert.ok(monSuper.json.errors.length >= 1, 'Debe registrar el error de chunk en monitoreo');
    assert.equal(monSuper.json.errors[0].source, 'chunk');
    assert.equal(monSuper.json.errors[0].module, 'quotes');
    assert.ok(!String(monSuper.json.errors[0].stackTrace || '').includes('secret123'));

    const monOwner = await apiRequest(baseUrl, '/api/superadmin/access', { cookie: ownerCookie });
    assert.equal(monOwner.status, 200);
    assert.equal(monOwner.json.isOwner, true);

    // ------------------------------------------------------------------------
    // FASE 3: Flujo real Presupuesto -> Tratamiento -> Cobro -> Cierre -> Override atómico
    // ------------------------------------------------------------------------
    const approveRes = await apiRequest(baseUrl, `/api/quotes/${quoteId}/approve`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ autoCreateTreatment: true }),
    });
    assert.equal(approveRes.status, 200, approveRes.text);
    const treatmentId = approveRes.json.treatment.id;

    const openCashRes = await apiRequest(baseUrl, '/api/cash-registers/open', {
      method: 'POST',
      cookie: cajeroCookie,
      body: JSON.stringify({ branchId: branch.id, openingAmount: 100_000 }),
    });
    assert.equal(openCashRes.status, 201, openCashRes.text);
    const cashRegisterId = openCashRes.json.cashRegister.id;

    const payRes = await apiRequest(baseUrl, `/api/treatments/${treatmentId}/payments`, {
      method: 'POST',
      cookie: cajeroCookie,
      body: JSON.stringify({
        amount: 600_000,
        paymentMethod: 'EFECTIVO',
        notes: 'Entrega inicial',
      }),
    });
    assert.equal(payRes.status, 201, payRes.text);
    const paymentId = payRes.json.payment.id;

    const closeCashRes = await apiRequest(baseUrl, `/api/cash-registers/${cashRegisterId}/close`, {
      method: 'POST',
      cookie: cajeroCookie,
      body: JSON.stringify({ closingAmountReal: 700_000, observations: 'Cierre normal' }),
    });
    assert.equal(closeCashRes.status, 200, closeCashRes.text);

    // 3a) Preview de override sobre recibo en turno CERRADO (600.000 -> 500.000) NO muta estado
    const prevPayRes = await apiRequest(baseUrl, '/api/superadmin/override/preview', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        entityType: 'payment',
        entityId: paymentId,
        changes: { amount: 500_000, paymentMethod: 'EFECTIVO', status: 'ACTIVO', notes: 'Entrega corregida' },
      }),
    });
    assert.equal(prevPayRes.status, 200, prevPayRes.text);
    assert.equal(prevPayRes.json.canCommit, true);
    assert.ok(prevPayRes.json.warnings.some((w: string) => w.includes('CERRADO')));
    assert.ok(prevPayRes.json.affectedModules.some((m: any) => m.entity === 'CASH_REGISTER'));
    assert.ok(prevPayRes.json.affectedModules.some((m: any) => m.entity === 'TREATMENT'));
    // Verificar que preview no modificó el monto real todavía
    const livePaymentBefore = getServerDbState().data.payments.find((p: any) => p.id === paymentId);
    assert.equal(livePaymentBefore.amount, 600_000);

    // 3b) Commit sin motivo suficiente debe fallar con 400
    const shortReasonRes = await apiRequest(baseUrl, '/api/superadmin/override/commit', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        entityType: 'payment',
        entityId: paymentId,
        changes: { amount: 500_000 },
        reason: 'corto',
      }),
    });
    assert.equal(shortReasonRes.status, 400);

    // 3c) Commit válido recalcula recibo, movimiento, cierre CERRADO y tratamiento en cascada + auditoría
    const commitPayRes = await apiRequest(baseUrl, '/api/superadmin/override/commit', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        entityType: 'payment',
        entityId: paymentId,
        changes: { amount: 500_000, paymentMethod: 'EFECTIVO', status: 'ACTIVO', notes: 'Entrega corregida' },
        reason: 'Corrección por error de digitación verificado contra comprobante físico',
      }),
    });
    assert.equal(commitPayRes.status, 200, commitPayRes.text);
    assert.equal(commitPayRes.json.auditLog.action, 'SUPERADMIN_OVERRIDE_PAYMENT');
    assert.equal(commitPayRes.json.auditLog.oldValues.amount, 600_000);
    assert.equal(commitPayRes.json.auditLog.newValues.after.amount, 500_000);

    const dbAfterPay = getServerDbState().data;
    const regAfterPay = dbAfterPay.cashRegisters.find((cr: any) => cr.id === cashRegisterId);
    const treatAfterPay = dbAfterPay.treatments.find((t: any) => t.id === treatmentId);
    assert.equal(regAfterPay.closingAmountExpected, 600_000, 'Fondo 100k + recibo corregido 500k = 600k');
    assert.equal(regAfterPay.differenceAmount, 100_000, 'Contado 700k - esperado 600k = +100k');
    assert.equal(treatAfterPay.paidAmount, 500_000);
    assert.equal(treatAfterPay.balanceDue, 500_000);

    // 3d) Override de Presupuesto aprobado: bloquear si total nuevo < ya cobrado (500.000)
    const invalidQuoteRes = await apiRequest(baseUrl, '/api/superadmin/override/commit', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        entityType: 'quote',
        entityId: quoteId,
        changes: {
          discountAmount: 0,
          items: [{ id: quoteItemId, serviceName: 'Tratamiento', quantity: 1, unitPrice: 400_000, discount: 0 }],
        },
        reason: 'Intento inválido por debajo de lo cobrado',
      }),
    });
    assert.equal(invalidQuoteRes.status, 409, 'Debe bloquear presupuesto con total menor a lo ya cobrado');

    // 3e) Override de Presupuesto aprobado válido (1.000.000 -> 1.200.000) cascada a tratamiento
    const validQuoteRes = await apiRequest(baseUrl, '/api/superadmin/override/commit', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        entityType: 'quote',
        entityId: quoteId,
        changes: {
          discountAmount: 0,
          items: [{ id: quoteItemId, serviceName: 'Tratamiento ampliado', quantity: 1, unitPrice: 1_200_000, discount: 0 }],
        },
        reason: 'Actualización de presupuesto aprobada por paciente tras radiografía adicional',
      }),
    });
    assert.equal(validQuoteRes.status, 200, validQuoteRes.text);
    const treatAfterQuote = getServerDbState().data.treatments.find((t: any) => t.id === treatmentId);
    assert.equal(treatAfterQuote.totalAmount, 1_200_000);
    assert.equal(treatAfterQuote.balanceDue, 700_000, '1.200.000 - 500.000 pagados = 700.000');

    // 3f) Override de Cierre de Caja cerrado (ajustar arqueo físico 700k -> 600k => diferencia 0)
    const commitCashRes = await apiRequest(baseUrl, '/api/superadmin/override/commit', {
      method: 'POST',
      cookie: ownerCookie,
      body: JSON.stringify({
        entityType: 'cash_register',
        entityId: cashRegisterId,
        changes: { closingAmountReal: 600_000, observations: 'Arqueo ajustado tras revisión de billetes' },
        reason: 'Conciliación de arqueo físico validada por auditoría interna',
      }),
    });
    assert.equal(commitCashRes.status, 200, commitCashRes.text);
    const regAfterCash = getServerDbState().data.cashRegisters.find((cr: any) => cr.id === cashRegisterId);
    assert.equal(regAfterCash.differenceAmount, 0);

    // Verificar auditoría global filtrada por overrides
    const auditRes = await apiRequest(baseUrl, '/api/superadmin/audit?onlyOverrides=1', { cookie: superCookie });
    assert.equal(auditRes.status, 200);
    assert.equal(auditRes.json.auditLogs.length, 3, 'Deben existir los 3 overrides inmutables en auditoría');
  } finally {
    if (prevOwnerEmail === undefined) delete process.env.OWNER_EMAIL;
    else process.env.OWNER_EMAIL = prevOwnerEmail;
    fs.rmSync(tmpDist, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Fase 4 — Recuperación silenciosa ante módulo undefined (vite:preloadError) sin crash reading default ni falsos positivos', async () => {
  resetChunkRecoveryStateForTests();

  const mem = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
  };

  setActiveUiModule('staff-payroll');
  assert.equal(inferActiveUiModule(), 'staff-payroll');

  // 1) Carga normal exitosa devuelve { default: componente }
  const DummyComponent = () => null;
  const loaded = await loadNamedModuleWithChunkRecovery(
    async () => ({ StaffPayrollManagementView: DummyComponent }),
    'StaffPayrollManagementView',
    'staff-payroll',
    { storage: mockStorage }
  );
  assert.equal(loaded.default, DummyComponent);

  // 2) Simular vite:preloadError + preventDefault() donde Vite resuelve import() como undefined:
  //    Debe recargar silenciosamente, NO reportar error al Monitor de Salud y NO lanzar TypeError reading 'default'
  let reloadCalls = 0;
  const reportedErrors: any[] = [];
  const t0 = 1_750_000_000_000;

  let settled = false;
  let rejectedErr: unknown = null;
  const pendingPromise = loadNamedModuleWithChunkRecovery(
    async () => undefined as any,
    'StaffPayrollManagementView',
    'staff-payroll',
    {
      storage: mockStorage,
      nowMs: t0,
      onReload: () => {
        reloadCalls += 1;
      },
      onReportPersistentError: (payload) => {
        reportedErrors.push(payload);
      },
    }
  )
    .then(() => {
      settled = true;
    })
    .catch((err) => {
      settled = true;
      rejectedErr = err;
    });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(reloadCalls, 1, 'Debe disparar exactamente una recarga automática limpia');
  assert.equal(isChunkReloadInProgress(), true, 'Debe marcar recarga en progreso para ErrorBoundary');
  assert.equal(reportedErrors.length, 0, 'No debe registrar error en Monitor de Salud cuando la autorecarga resuelve');
  assert.equal(settled, false, 'Debe mantener <Suspense> pendiente mientras el navegador recarga');
  assert.equal(rejectedErr, null);
  void pendingPromise;

  // 3) Simular que el fallo persiste después de la recarga (dentro de 30s de enfriamiento):
  //    Ahora NO recarga en bucle, reporta 1 único error con moduleId exacto ('staff-payroll') y lanza ChunkLoadError
  resetChunkRecoveryStateForTests();
  setActiveUiModule('staff-payroll');
  let persistentErr: any = null;
  try {
    await loadNamedModuleWithChunkRecovery(
      async () => {
        throw new TypeError(
          'Failed to fetch dynamically imported module: https://odonto-pro-py.onrender.com/assets/StaffPayrollManagementView-DwK1WyTK.js'
        );
      },
      'StaffPayrollManagementView',
      'staff-payroll',
      {
        storage: mockStorage,
        nowMs: t0 + 5_000,
        onReload: () => {
          reloadCalls += 1;
        },
        onReportPersistentError: (payload) => {
          reportedErrors.push(payload);
        },
      }
    );
  } catch (err) {
    persistentErr = err;
  }

  assert.equal(reloadCalls, 1, 'No debe entrar en bucle de recargas dentro de la ventana de 30s');
  assert.equal(reportedErrors.length, 1, 'Solo debe reportar al Monitor de Salud cuando el error persiste tras recargar');
  assert.equal(reportedErrors[0].moduleId, 'staff-payroll', 'Debe informar el módulo real y no other');
  assert.equal(reportedErrors[0].route, '/ui/staff-payroll');
  assert.equal(isDynamicChunkLoadError(persistentErr), true, 'Debe propagar ChunkLoadError limpio al ErrorBoundary');

  resetChunkRecoveryStateForTests();
});

