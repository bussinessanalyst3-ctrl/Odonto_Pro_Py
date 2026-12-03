import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  buildServiceCatalogTemplateCsv,
  parseCatalogPygPrice,
  parseServiceCatalogCsvFiles,
} from '../src/utils/serviceCatalogCsv.ts';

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
    text,
    sidCookie: sidMatch ? `odontopro_sid=${sidMatch[1]}` : '',
  };
}

test('Catálogo CSV — parseo de precios PYG (.0, miles, Gs.), comillas con punto y coma y detección de filas sin precio', () => {
  assert.deepEqual(parseCatalogPygPrice('150000.0'), { ok: true, value: 150000 });
  assert.deepEqual(parseCatalogPygPrice('150000.00'), { ok: true, value: 150000 });
  assert.deepEqual(parseCatalogPygPrice('Gs. 1.250.000'), { ok: true, value: 1250000 });
  assert.deepEqual(parseCatalogPygPrice('₲ 250.000,00'), { ok: true, value: 250000 });

  const emptyPrice = parseCatalogPygPrice('');
  assert.equal(emptyPrice.ok, false);
  assert.equal(emptyPrice.code, 'EMPTY');

  const centsPrice = parseCatalogPygPrice('150000.50');
  assert.equal(centsPrice.ok, false);
  assert.equal(centsPrice.code, 'INVALID');

  const zeroPrice = parseCatalogPygPrice('0');
  assert.equal(zeroPrice.ok, false);

  const csvA = [
    '\uFEFFcategoria;servicio;precio_pyg;observaciones',
    'Operatoria Dental;Restauración pequeña;150000.0;',
    'Endodoncia;Endodoncia en dientes permanentes (molares);750000.0;',
    'Cirugía;Cirugía de quistes y tumores de los maxilares;;A evaluar',
  ].join('\n');

  const csvB = [
    '\uFEFFcategoria;servicio;precio_pyg;observaciones',
    'Prótesis y Rehabilitación;Corona metal porcelana;1700000;',
    'Ortodoncia;Aparatología convencional - entrega inicial;250000;"Por ambas arcadas / 1er mes; puede que sea sup."',
  ].join('\n');

  const parsed = parseServiceCatalogCsvFiles([
    { fileName: 'arancel_a.csv', content: csvA },
    { fileName: 'arancel_b.csv', content: csvB },
  ]);

  assert.equal(parsed.warnings.length, 0);
  assert.equal(parsed.rows.length, 5);

  // Códigos automáticos por especialidad
  assert.equal(parsed.rows[0].code, 'OP-001');
  assert.equal(parsed.rows[0].basePrice, 150000);
  assert.equal(parsed.rows[1].code, 'EN-001');
  assert.equal(parsed.rows[1].defaultDurationMin, 60);

  // Fila sin precio ("A evaluar") detectada limpiamente para edición/exclusión en vista previa
  assert.equal(parsed.rows[2].code, 'CI-001');
  assert.equal(parsed.rows[2].basePrice, null);
  assert.ok(parsed.rows[2].parseIssue && parsed.rows[2].parseIssue.includes('Precio vacío'));
  assert.equal(parsed.rows[2].description, 'A evaluar');

  // Comillas con ';' interno preservadas intactas
  assert.equal(parsed.rows[3].code, 'PR-001');
  assert.equal(parsed.rows[4].code, 'OR-001');
  assert.equal(parsed.rows[4].description, 'Por ambas arcadas / 1er mes; puede que sea sup.');

  // Plantilla descargable se vuelve a parsear sin errores
  const tpl = buildServiceCatalogTemplateCsv();
  const tplParsed = parseServiceCatalogCsvFiles([{ fileName: 'plantilla.csv', content: tpl }]);
  assert.equal(tplParsed.rows.length, 3);
  assert.ok(tplParsed.rows.every((r) => r.basePrice !== null && !r.parseIssue));
});

test('Catálogo CSV E2E — POST /api/services/import: RBAC, aislamiento multiempresa, dry-run, replace_catalog no destructivo y append', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-catalog-import-'));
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
    const orgId = state.data.organization.id;
    const branchId = state.data.branches[0].id;

    // Clave conocida para SUPER_ADMIN y un usuario ODONTOLOGO (no admin)
    const superAdmin = state.data.users.find((u: any) => u.roleId === 'SUPER_ADMIN')!;
    const adminHash = createPbkdf2Hash('CatalogAdmin#2026');
    superAdmin.passwordHash = adminHash.hash;
    superAdmin.passwordSalt = adminHash.salt;
    superAdmin.passwordIterations = adminHash.iterations;

    const docHash = createPbkdf2Hash('DocNoImport#2026');
    const docUser = {
      id: 'usr-doc-catalog-test',
      organizationId: orgId,
      roleId: 'ODONTOLOGO',
      firstName: 'Marcos',
      lastName: 'Odonto',
      username: 'doc.catalog',
      email: 'doc.catalog@odontopro.test',
      passwordHash: docHash.hash,
      passwordSalt: docHash.salt,
      passwordIterations: docHash.iterations,
      phone: '+595981111222',
      status: 'ACTIVE',
      permissionsVersion: 1,
      createdAt: new Date().toISOString(),
    };
    state.data.users.push(docUser);
    state.data.userBranches.push({ userId: docUser.id, branchId, isPrimary: true });

    // Agregar un servicio de OTRA clínica para verificar aislamiento multiempresa estricto
    const otherOrgId = '99999999-9999-4999-8999-999999999999';
    const otherOrgService = {
      id: '88888888-8888-4888-8888-888888888881',
      organizationId: otherOrgId,
      category: 'Operatoria Dental',
      code: 'EXT-001',
      name: 'Servicio Otra Clínica Intocable',
      description: '',
      defaultDurationMin: 30,
      basePrice: 100000,
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      deletedAt: null,
    };
    state.data.services.push(otherOrgService);

    const initialOrgServicesCount = state.data.services.filter(
      (s: any) => s.organizationId === orgId && s.status !== 'INACTIVE'
    ).length;
    assert.ok(initialOrgServicesCount > 0);

    // 1) Sin sesión -> 401
    const unauth = await apiRequest(baseUrl, '/api/services/import', {
      method: 'POST',
      body: JSON.stringify({ mode: 'dry_run', importStrategy: 'append', rows: [{ name: 'A', basePrice: 100000 }] }),
    });
    assert.equal(unauth.status, 401);

    // 2) ODONTOLOGO -> 403 (solo SUPER_ADMIN o ADMIN_ORGANIZACION)
    const docLogin = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'doc.catalog', password: 'DocNoImport#2026' }),
    });
    assert.equal(docLogin.status, 200);
    const forbidden = await apiRequest(baseUrl, '/api/services/import', {
      method: 'POST',
      cookie: docLogin.sidCookie,
      body: JSON.stringify({ mode: 'dry_run', importStrategy: 'append', rows: [{ name: 'A', basePrice: 100000 }] }),
    });
    assert.equal(forbidden.status, 403);

    // 3) Login SUPER_ADMIN
    const adminLogin = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: superAdmin.email, password: 'CatalogAdmin#2026' }),
    });
    assert.equal(adminLogin.status, 200);

    const sampleRows = [
      { rowNumber: 1, category: 'Operatoria Dental', code: 'OP-001', name: 'Restauración pequeña', basePriceRaw: '150000.0', defaultDurationMin: 45, description: '', include: true },
      { rowNumber: 2, category: 'Endodoncia', code: 'EN-001', name: 'Endodoncia molar', basePriceRaw: '750000.0', defaultDurationMin: 60, description: '', include: true },
      { rowNumber: 3, category: 'Cirugía', code: 'CI-001', name: 'Cirugía de quistes', basePriceRaw: '', defaultDurationMin: 60, description: 'A evaluar', include: false },
      { rowNumber: 4, category: 'Ortodoncia', code: 'OR-001', name: 'Aparatología convencional - entrega inicial', basePriceRaw: '250000', defaultDurationMin: 30, description: 'Por ambas arcadas / 1er mes; puede que sea sup.', include: true },
    ];

    // 4) Dry-run en modo replace_catalog NO altera la BD
    const dryRun = await apiRequest(baseUrl, '/api/services/import', {
      method: 'POST',
      cookie: adminLogin.sidCookie,
      body: JSON.stringify({
        mode: 'dry_run',
        importStrategy: 'replace_catalog',
        rows: sampleRows,
      }),
    });
    assert.equal(dryRun.status, 200);
    assert.equal(dryRun.json.committed, false);
    assert.equal(dryRun.json.validCount, 3);
    assert.equal(dryRun.json.skippedCount, 1);
    assert.equal(dryRun.json.errorCount, 0);
    assert.equal(dryRun.json.willDeactivateCount, initialOrgServicesCount);

    // Confirmar que dry_run no tocó nada
    const afterDryRunActive = state.data.services.filter(
      (s: any) => s.organizationId === orgId && s.status !== 'INACTIVE'
    ).length;
    assert.equal(afterDryRunActive, initialOrgServicesCount);

    // 5) Commit en modo replace_catalog
    const commitReplace = await apiRequest(baseUrl, '/api/services/import', {
      method: 'POST',
      cookie: adminLogin.sidCookie,
      body: JSON.stringify({
        mode: 'commit',
        importStrategy: 'replace_catalog',
        rows: sampleRows,
      }),
    });
    assert.equal(commitReplace.status, 201);
    assert.equal(commitReplace.json.committed, true);
    assert.equal(commitReplace.json.willCreateCount, 3);
    assert.equal(commitReplace.json.willDeactivateCount, initialOrgServicesCount);

    const orgActiveAfterReplace = state.data.services.filter(
      (s: any) => s.organizationId === orgId && s.status !== 'INACTIVE'
    );
    const orgInactiveAfterReplace = state.data.services.filter(
      (s: any) => s.organizationId === orgId && s.status === 'INACTIVE'
    );
    assert.equal(orgActiveAfterReplace.length, 3);
    assert.equal(orgInactiveAfterReplace.length, initialOrgServicesCount);

    // Verificar que la otra clínica quedó 100% intacta y activa
    const otherStillActive = state.data.services.find((s: any) => s.id === otherOrgService.id);
    assert.equal(otherStillActive?.status, 'ACTIVE');

    // 6) Append con duplicado + 1 servicio nuevo -> omite duplicado y agrega el nuevo
    const commitAppend = await apiRequest(baseUrl, '/api/services/import', {
      method: 'POST',
      cookie: adminLogin.sidCookie,
      body: JSON.stringify({
        mode: 'commit',
        importStrategy: 'append',
        rows: [
          { rowNumber: 1, category: 'Operatoria Dental', name: 'Restauración pequeña', basePriceRaw: '150000', include: true },
          { rowNumber: 2, category: 'Prótesis y Rehabilitación', name: 'Corona metal porcelana', basePriceRaw: '1700000', include: true },
        ],
      }),
    });
    assert.equal(commitAppend.status, 201);
    assert.equal(commitAppend.json.validCount, 1);
    assert.equal(commitAppend.json.skippedCount, 1);

    const orgActiveAfterAppend = state.data.services.filter(
      (s: any) => s.organizationId === orgId && s.status !== 'INACTIVE'
    );
    assert.equal(orgActiveAfterAppend.length, 4);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Paso 1 y 2 — Aislamiento multiempresa: nueva clínica con copia base, importación dirigida por SUPER_ADMIN, GET /api/services y dbStore.getSnapshot()', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-catalog-isolation-'));
  process.env.DATA_DIR = tmpDir;
  process.env.NODE_ENV = 'production';

  const { createConfiguredApp } = await import('../server.ts');
  const { getServerDbState } = await import('../server/stateStore.ts');
  const { createPbkdf2Hash } = await import('../server/crypto.ts');
  const { STANDARD_SERVICES } = await import('../src/db/seeds/paraguay-catalogs.ts');
  const { dbStore } = await import('../src/db/inMemoryStore.ts');

  const app = await createConfiguredApp({ skipFrontend: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const state = getServerDbState();
    const baseOrgId = state.data.organization.id;
    const baseBranchId = state.data.branches[0].id;

    const superAdmin = state.data.users.find((u: any) => u.roleId === 'SUPER_ADMIN')!;
    const saHash = createPbkdf2Hash('SuperIso#2026');
    superAdmin.passwordHash = saHash.hash;
    superAdmin.passwordSalt = saHash.salt;
    superAdmin.passwordIterations = saHash.iterations;

    const orgAdminHash = createPbkdf2Hash('OrgAdminIso#2026');
    const baseOrgAdmin = {
      id: 'usr-orgadmin-iso-test',
      organizationId: baseOrgId,
      roleId: 'ADMIN_ORGANIZACION',
      firstName: 'Ana',
      lastName: 'Admin',
      username: 'admin.base.iso',
      email: 'admin.base.iso@odontopro.test',
      passwordHash: orgAdminHash.hash,
      passwordSalt: orgAdminHash.salt,
      passwordIterations: orgAdminHash.iterations,
      phone: '+595981999888',
      status: 'ACTIVE',
      permissionsVersion: 1,
      createdAt: new Date().toISOString(),
    };
    state.data.users.push(baseOrgAdmin);
    state.data.userBranches.push({ userId: baseOrgAdmin.id, branchId: baseBranchId, isPrimary: true });

    const saLogin = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: superAdmin.email, password: 'SuperIso#2026' }),
    });
    assert.equal(saLogin.status, 200);

    const baseAdminLogin = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'admin.base.iso', password: 'OrgAdminIso#2026' }),
    });
    assert.equal(baseAdminLogin.status, 200);

    // 1) Crear clínica nueva (GARCÍA) vía POST /api/organizations -> recibe su copia independiente del catálogo base
    const createGarcia = await apiRequest(baseUrl, '/api/organizations', {
      method: 'POST',
      cookie: saLogin.sidCookie,
      body: JSON.stringify({ name: 'GARCÍA', legalName: 'Clínica GARCÍA', taxId: '5055420-4' }),
    });
    assert.equal(createGarcia.status, 201);
    const garciaOrgId = createGarcia.json.id;
    assert.ok(garciaOrgId && garciaOrgId !== baseOrgId);

    const garciaSeedServices = await apiRequest(
      baseUrl,
      `/api/services?organizationId=${encodeURIComponent(garciaOrgId)}`,
      { cookie: saLogin.sidCookie }
    );
    assert.equal(garciaSeedServices.status, 200);
    assert.equal(garciaSeedServices.json.total, STANDARD_SERVICES.length);
    assert.ok(garciaSeedServices.json.services.every((s: any) => s.organizationId === garciaOrgId));

    // 2) SUPER_ADMIN importa catálogo CSV dirigido a GARCÍA (replace_catalog) -> NO toca OdontoPro
    const garciaRows = [
      { rowNumber: 1, category: 'Operatoria Dental', code: 'OP-001', name: 'Restauración García', basePriceRaw: '180000', include: true },
      { rowNumber: 2, category: 'Prótesis y Rehabilitación', code: 'PR-001', name: 'Corona García', basePriceRaw: '1650000', include: true },
      { rowNumber: 3, category: 'Ortodoncia', code: 'OR-001', name: 'Ortodoncia García', basePriceRaw: '300000', include: true },
    ];
    const importGarcia = await apiRequest(baseUrl, '/api/services/import', {
      method: 'POST',
      cookie: saLogin.sidCookie,
      body: JSON.stringify({
        organizationId: garciaOrgId,
        mode: 'commit',
        importStrategy: 'replace_catalog',
        rows: garciaRows,
      }),
    });
    assert.equal(importGarcia.status, 201);
    assert.equal(importGarcia.json.organizationId, garciaOrgId);
    assert.equal(importGarcia.json.willCreateCount, 3);
    assert.equal(importGarcia.json.willDeactivateCount, STANDARD_SERVICES.length);

    // Verificar en servidor: GARCÍA tiene exactamente 3 activos, OdontoPro sigue intacta con sus 12 activos
    const garciaAfter = await apiRequest(
      baseUrl,
      `/api/services?organizationId=${encodeURIComponent(garciaOrgId)}`,
      { cookie: saLogin.sidCookie }
    );
    assert.equal(garciaAfter.status, 200);
    assert.equal(garciaAfter.json.total, 3);
    assert.ok(garciaAfter.json.services.every((s: any) => s.organizationId === garciaOrgId));

    const baseAfter = await apiRequest(
      baseUrl,
      `/api/services?organizationId=${encodeURIComponent(baseOrgId)}`,
      { cookie: saLogin.sidCookie }
    );
    assert.equal(baseAfter.status, 200);
    assert.equal(baseAfter.json.total, STANDARD_SERVICES.length);
    assert.ok(baseAfter.json.services.every((s: any) => s.organizationId === baseOrgId));
    assert.ok(baseAfter.json.services.every((s: any) => !String(s.name).includes('García')));

    // 3) GET /api/db/state?organizationId=garciaOrgId filtra estrictamente en el servidor
    const garciaState = await apiRequest(
      baseUrl,
      `/api/db/state?organizationId=${encodeURIComponent(garciaOrgId)}`,
      { cookie: saLogin.sidCookie }
    );
    assert.equal(garciaState.status, 200);
    assert.equal(garciaState.json.data.organization.id, garciaOrgId);
    assert.ok(garciaState.json.data.services.every((s: any) => s.organizationId === garciaOrgId));
    const garciaActiveInState = garciaState.json.data.services.filter(
      (s: any) => !s.deletedAt && String(s.status || 'ACTIVE').toUpperCase() !== 'INACTIVE'
    );
    assert.equal(garciaActiveInState.length, 3);

    // 4) Usuario ADMIN_ORGANIZACION de OdontoPro NO puede consultar ni importar hacia GARCÍA -> 403
    const crossGet = await apiRequest(
      baseUrl,
      `/api/services?organizationId=${encodeURIComponent(garciaOrgId)}`,
      { cookie: baseAdminLogin.sidCookie }
    );
    assert.equal(crossGet.status, 403);

    const crossImport = await apiRequest(baseUrl, '/api/services/import', {
      method: 'POST',
      cookie: baseAdminLogin.sidCookie,
      body: JSON.stringify({
        organizationId: garciaOrgId,
        mode: 'dry_run',
        importStrategy: 'append',
        rows: [{ rowNumber: 1, category: 'Operatoria Dental', name: 'Hack', basePriceRaw: '100000', include: true }],
      }),
    });
    assert.equal(crossImport.status, 403);

    // 5) dbStore.getSnapshot() aísla services por empresa activa sin mezclar ni duplicar DIAG-01
    dbStore.applyServerSeedState(state.data, state.organizationsList);
    dbStore.switchOrganization(baseOrgId, {
      userId: superAdmin.id,
      role: 'SUPER_ADMIN',
      organizationId: baseOrgId,
      allowedBranchIds: [],
    });
    const baseSnap = dbStore.getSnapshot({
      userId: superAdmin.id,
      role: 'SUPER_ADMIN',
      organizationId: baseOrgId,
      allowedBranchIds: [],
    });
    assert.ok(baseSnap.services.every((s: any) => s.organizationId === baseOrgId));
    const baseDiag01 = baseSnap.services.filter((s: any) => s.code === 'DIAG-01');
    assert.equal(baseDiag01.length, 1);

    dbStore.switchOrganization(garciaOrgId, {
      userId: superAdmin.id,
      role: 'SUPER_ADMIN',
      organizationId: baseOrgId,
      allowedBranchIds: [],
    });
    const garciaSnap = dbStore.getSnapshot({
      userId: superAdmin.id,
      role: 'SUPER_ADMIN',
      organizationId: baseOrgId,
      allowedBranchIds: [],
    });
    assert.ok(garciaSnap.services.every((s: any) => s.organizationId === garciaOrgId));
    const garciaActiveSnap = garciaSnap.services.filter(
      (s: any) => !s.deletedAt && String(s.status || 'ACTIVE').toUpperCase() !== 'INACTIVE'
    );
    assert.equal(garciaActiveSnap.length, 3);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

