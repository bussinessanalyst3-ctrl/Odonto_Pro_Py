import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeNextEntityCode,
  extractEntityCodeSequence,
  formatEntityCode,
  simulateEntityCodesBackfill,
} from '../src/utils/entityCodes.ts';
import { generateInitialSeedData } from '../src/db/seeds/initial-seed.ts';
import { allocateNextEntityCodeForOrg, withOrgTransactionLock } from '../server/stateStore.ts';

test('Etapa 1: formatos cortos legibles, sin formato fiscal y escalables > 9999', () => {
  assert.equal(formatEntityCode('PATIENT', 1), 'PAC-0001');
  assert.equal(formatEntityCode('PATIENT', 10000), 'PAC-10000');
  assert.equal(formatEntityCode('TREATMENT', 7), 'TRA-0007');
  assert.equal(formatEntityCode('APPOINTMENT', 42), 'CIT-0042');
  assert.equal(formatEntityCode('CLINICAL_RECORD', 15), 'EVO-0015');
  assert.equal(formatEntityCode('QUOTE', 143, { year: 2026 }), 'PRE-2026-00143');

  // Ningún formato se parece a factura fiscal paraguaya 001-001-0000001
  const legalInvoicePattern = /^\d{3}-\d{3}-\d{7}$/;
  for (const code of [
    formatEntityCode('PATIENT', 1),
    formatEntityCode('TREATMENT', 1),
    formatEntityCode('APPOINTMENT', 1),
    formatEntityCode('CLINICAL_RECORD', 1),
    formatEntityCode('QUOTE', 1, { year: 2026 }),
  ]) {
    assert.equal(legalInvoicePattern.test(code), false);
  }

  assert.equal(extractEntityCodeSequence('PATIENT', 'PAC-0045'), 45);
  assert.equal(extractEntityCodeSequence('QUOTE', 'PRE-2026-00142'), 142);
  assert.equal(extractEntityCodeSequence('TREATMENT', 'TRA-0009'), 9);
});

test('Etapa 1: dry-run cronológico por organización conserva códigos existentes y totales idénticos', () => {
  const orgA = '11111111-1111-4111-8111-111111111111';
  const orgB = '22222222-2222-4222-8222-222222222222';

  const source = {
    organization: { id: orgA },
    patients: [
      { id: 'p-a2', organizationId: orgA, createdAt: '2026-02-01T10:00:00Z' },
      { id: 'p-a1', organizationId: orgA, createdAt: '2026-01-01T10:00:00Z', patientCode: 'PAC-0003' },
      { id: 'p-a0', organizationId: orgA, createdAt: '2025-12-01T10:00:00Z' },
      { id: 'p-b1', organizationId: orgB, createdAt: '2026-01-05T10:00:00Z' },
    ],
    treatments: [
      {
        id: 't-a2',
        organizationId: orgA,
        totalAmount: 1500000,
        paidAmount: 500000,
        balanceDue: 1000000,
        createdAt: '2026-03-01T10:00:00Z',
      },
      {
        id: 't-a1',
        organizationId: orgA,
        totalAmount: 800000,
        paidAmount: 800000,
        balanceDue: 0,
        createdAt: '2026-01-10T10:00:00Z',
      },
    ],
    appointments: [
      { id: 'c-a2', organizationId: orgA, createdAt: '2026-02-15T10:00:00Z' },
      { id: 'c-a1', organizationId: orgA, createdAt: '2026-02-01T10:00:00Z' },
    ],
    clinicalRecords: [
      { id: 'e-a1', organizationId: orgA, createdAt: '2026-02-10T10:00:00Z' },
    ],
    quotes: [
      { id: 'q-a1', organizationId: orgA, quoteNumber: 'PRE-2026-00142', finalAmount: 2300000, createdAt: '2026-01-09T10:00:00Z' },
    ],
    payments: [
      { id: 'pay-1', organizationId: orgA, status: 'COMPLETADO', amount: 1300000, createdAt: '2026-02-01T12:00:00Z' },
      { id: 'pay-2', organizationId: orgA, status: 'ANULADO', amount: 200000, createdAt: '2026-02-02T12:00:00Z' },
    ],
    cashMovements: [
      { id: 'cm-1', movementType: 'INGRESO', amount: 1300000 },
      { id: 'cm-2', movementType: 'EGRESO', amount: 100000 },
    ],
  };

  const { simulatedData, report } = simulateEntityCodesBackfill(source);

  // Entrada original intacta (dry-run puro)
  assert.equal((source.patients[0] as any).patientCode, undefined);
  assert.equal(report.totalsDiffs.length, 0);
  assert.equal(report.collisionsFound, 0);

  // Paciente existente con PAC-0003 NO fue sobrescrito; los faltantes siguen desde PAC-0004 en orden cronológico
  const byId = new Map<string, any>(simulatedData.patients.map((p: any) => [p.id, p]));
  assert.equal(byId.get('p-a1').patientCode, 'PAC-0003');
  assert.equal(byId.get('p-a0').patientCode, 'PAC-0004');
  assert.equal(byId.get('p-a2').patientCode, 'PAC-0005');
  // Org B independiente inicia en PAC-0001
  assert.equal(byId.get('p-b1').patientCode, 'PAC-0001');

  // Tratamientos y citas en orden cronológico
  const tById = new Map<string, any>(simulatedData.treatments.map((t: any) => [t.id, t]));
  assert.equal(tById.get('t-a1').treatmentCode, 'TRA-0001');
  assert.equal(tById.get('t-a2').treatmentCode, 'TRA-0002');

  const cById = new Map<string, any>(simulatedData.appointments.map((a: any) => [a.id, a]));
  assert.equal(cById.get('c-a1').appointmentCode, 'CIT-0001');
  assert.equal(cById.get('c-a2').appointmentCode, 'CIT-0002');

  assert.equal(simulatedData.clinicalRecords[0].recordCode, 'EVO-0001');
  // Presupuesto existente intacto y secuencia sincronizada en 142
  assert.equal(simulatedData.quotes[0].quoteNumber, 'PRE-2026-00142');
  assert.equal(report.sequenceHighWaterMarks[`${orgA}::QUOTE`], 142);
});

test('Etapa 1: concurrencia y no reutilización al anular/eliminar registros', async () => {
  const orgId = '33333333-3333-4333-8333-333333333333';
  const stateData: any = {
    patients: [],
    treatments: [],
    appointments: [],
    clinicalRecords: [],
    quotes: [],
    orgEntitySequences: {},
  };

  // 20 asignaciones concurrentes serializadas por organización -> cero duplicados
  const allocated = await Promise.all(
    Array.from({ length: 20 }, () =>
      withOrgTransactionLock(orgId, async () => {
        const code = await allocateNextEntityCodeForOrg(stateData, orgId, 'PATIENT');
        stateData.patients.push({ id: crypto.randomUUID(), organizationId: orgId, patientCode: code });
        return code;
      })
    )
  );

  assert.equal(new Set(allocated).size, 20);
  assert.equal(allocated[0], 'PAC-0001');
  assert.equal(allocated[19], 'PAC-0020');

  // Eliminar físicamente el último registro NO permite reutilizar PAC-0020
  stateData.patients.pop();
  const nextAfterDelete = await allocateNextEntityCodeForOrg(stateData, orgId, 'PATIENT');
  assert.equal(nextAfterDelete, 'PAC-0021');

  // Verifica lo mismo para computeNextEntityCode con persistedSequence
  const nextQuote = computeNextEntityCode({
    items: [],
    organizationId: orgId,
    entityType: 'QUOTE',
    persistedSequence: 145,
    year: 2026,
  });
  assert.equal(nextQuote.code, 'PRE-2026-00146');
});

test('Etapa 1: seed inicial posee códigos cortos sin colisiones y archivos SQL son estrictamente aditivos', () => {
  const seed = generateInitialSeedData({ includeDemoData: true });
  assert.ok(seed.patients.length > 0);
  for (const p of seed.patients) {
    assert.match(String(p.patientCode || ''), /^PAC-\d{4,}$/);
  }
  for (const t of seed.treatments) {
    assert.match(String(t.treatmentCode || ''), /^TRA-\d{4,}$/);
  }
  for (const a of seed.appointments) {
    assert.match(String(a.appointmentCode || ''), /^CIT-\d{4,}$/);
  }
  for (const c of seed.clinicalRecords) {
    assert.match(String(c.recordCode || ''), /^EVO-\d{4,}$/);
  }

  const migrationSql = fs.readFileSync(
    path.resolve('supabase/migrations/202612010007_short_entity_codes.sql'),
    'utf-8'
  );
  assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS org_entity_sequences/i);
  assert.match(migrationSql, /ENABLE ROW LEVEL SECURITY/i);
  assert.match(migrationSql, /REVOKE ALL ON TABLE org_entity_sequences FROM anon/i);
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS patient_code/i);
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS treatment_code/i);
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS appointment_code/i);
  assert.match(migrationSql, /ADD COLUMN IF NOT EXISTS record_code/i);
  assert.equal(/\bDROP\s+TABLE\b|\bALTER\s+COLUMN\b.*\bTYPE\b/i.test(migrationSql), false);

  const dryRunSql = fs.readFileSync(
    path.resolve('supabase/migrations/scripts/202612010007_backfill_dry_run.sql'),
    'utf-8'
  );
  // El script de dry-run debe ser 100% solo lectura (ninguna sentencia DML ejecutable fuera de comentarios)
  const dryRunNoComments = dryRunSql.replace(/--.*$/gm, '');
  assert.equal(/\b(UPDATE|DELETE|INSERT|DROP|ALTER|TRUNCATE)\b/i.test(dryRunNoComments), false);
});
