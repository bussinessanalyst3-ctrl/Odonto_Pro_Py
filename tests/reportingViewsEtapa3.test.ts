import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const MIGRATION_PATH = path.resolve(
  process.cwd(),
  'supabase/migrations/202612010008_reporting_views_rep.sql'
);
const VERIFY_PATH = path.resolve(
  process.cwd(),
  'supabase/migrations/scripts/202612010008_rep_views_verify.sql'
);
const BI_ROLE_PATH = path.resolve(
  process.cwd(),
  'supabase/migrations/scripts/202612010008_bi_readonly_role.sql'
);

const EXPECTED_VIEWS = [
  'rep_pacientes',
  'rep_citas',
  'rep_presupuestos',
  'rep_tratamientos',
  'rep_pagos',
  'rep_evoluciones_clinicas',
] as const;

test('Etapa 3 — migración rep_* es estrictamente aditiva y no altera ninguna tabla base', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');

  assert.equal(/\bALTER\s+TABLE\b/i.test(sql), false, 'No debe contener ALTER TABLE');
  assert.equal(/\bDROP\s+TABLE\b/i.test(sql), false, 'No debe contener DROP TABLE');
  assert.equal(/\bDELETE\s+FROM\b/i.test(sql), false, 'No debe contener DELETE FROM');
  assert.equal(/\bTRUNCATE\b/i.test(sql), false, 'No debe contener TRUNCATE');
  assert.equal(/\bUPDATE\s+public\./i.test(sql), false, 'No debe contener UPDATE');
  assert.equal(/\bINSERT\s+INTO\b/i.test(sql), false, 'No debe contener INSERT INTO');
});

test('Etapa 3 — todas las vistas rep_* usan security_invoker, hora Paraguay, códigos cortos y cero UUIDs', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');

  for (const viewName of EXPECTED_VIEWS) {
    const viewRegex = new RegExp(
      `CREATE\\s+OR\\s+REPLACE\\s+VIEW\\s+public\\.${viewName}\\s+WITH\\s*\\(security_invoker\\s*=\\s*true\\)\\s*AS([\\s\\S]*?);`,
      'i'
    );
    const match = sql.match(viewRegex);
    assert.ok(match, `Debe existir la vista public.${viewName} con WITH (security_invoker = true)`);

    const viewBody = match[1];
    assert.ok(
      viewBody.includes('o.code AS codigo_clinica'),
      `${viewName} debe incluir codigo_clinica para filtrado por clínica`
    );
    assert.ok(
      viewBody.includes("AT TIME ZONE 'America/Asuncion'"),
      `${viewName} debe convertir timestamps a America/Asuncion`
    );

    // Extraer aliases de columnas del SELECT y verificar que no haya columnas UUID expuestas
    const selectPart = viewBody.split(/\bFROM\b/i)[0] || '';
    const aliases = Array.from(selectPart.matchAll(/\bAS\s+([a-z0-9_]+)/gi)).map((m) =>
      m[1].toLowerCase()
    );
    assert.ok(aliases.length >= 10, `${viewName} debe exponer columnas de negocio limpias`);
    for (const alias of aliases) {
      assert.equal(
        alias === 'id' || alias.endsWith('_id') || alias.includes('uuid'),
        false,
        `${viewName} no debe exponer columna UUID (${alias})`
      );
    }
  }

  // rep_pagos no debe exponer el campo legacy invoice_number
  const repPagosMatch = sql.match(
    /CREATE\s+OR\s+REPLACE\s+VIEW\s+public\.rep_pagos[\s\S]*?;/i
  );
  assert.ok(repPagosMatch);
  assert.equal(
    /\bpay\.invoice_number\b/i.test(repPagosMatch[0]),
    false,
    'rep_pagos no debe exponer la columna legacy invoice_number'
  );
  assert.ok(repPagosMatch[0].includes('pay.receipt_number AS numero_recibo'));
  assert.ok(repPagosMatch[0].includes('pay.external_invoice_number AS factura_externa_ref'));
  assert.ok(repPagosMatch[0].includes('AS monto_efectivo_pyg'));
});

test('Etapa 3 — blindaje Supabase revoca acceso de PUBLIC, anon y authenticated en las 6 vistas', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
  assert.ok(sql.includes('REVOKE ALL ON TABLE public.%I FROM PUBLIC'));
  assert.ok(sql.includes('REVOKE ALL ON TABLE public.%I FROM anon'));
  assert.ok(sql.includes('REVOKE ALL ON TABLE public.%I FROM authenticated'));

  const verifySql = fs.readFileSync(VERIFY_PATH, 'utf8');
  assert.equal(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE)\b/i.test(verifySql), false);
  for (const viewName of EXPECTED_VIEWS) {
    assert.ok(verifySql.includes(viewName), `El script de verificación debe comprobar ${viewName}`);
  }
});

test('Etapa 3 — plantilla de rol BI es estrictamente de solo lectura y nunca expone password_hash', () => {
  const biSql = fs.readFileSync(BI_ROLE_PATH, 'utf8');
  assert.ok(biSql.includes('default_transaction_read_only = on'));
  assert.ok(biSql.includes('NOSUPERUSER'));
  assert.ok(biSql.includes('GRANT SELECT (id, organization_id, first_name, last_name, professional_license, specialty, status)'));
  assert.equal(/\bGRANT\s+(ALL|INSERT|UPDATE|DELETE|TRUNCATE)\b/i.test(biSql), false);
  assert.equal(/\bGRANT\s+SELECT\s+ON\s+public\.users\b/i.test(biSql), false);
  assert.ok(biSql.includes('REEMPLAZAR_CON_CONTRASENA_SEGURA_32_CHARS'));
});
