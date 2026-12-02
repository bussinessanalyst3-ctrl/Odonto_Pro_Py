/**
 * Simulador CLI (DRY-RUN, solo lectura) del rellenado de códigos cortos legibles.
 * Uso: npx tsx scripts/dry-run-entity-codes.ts
 *
 * - Si DATABASE_URL está configurada, lee las tablas existentes en modo solo lectura
 *   sin ejecutar ningún INSERT/UPDATE/DELETE y simula la asignación cronológica.
 * - Si no hay DATABASE_URL, ejecuta la simulación sobre el dataset semilla actual
 *   para validar la lógica y demostrar comparación de totales antes vs. después.
 */

import 'dotenv/config';
import pg from 'pg';
import { generateInitialSeedData } from '../src/db/seeds/initial-seed.ts';
import { simulateEntityCodesBackfill } from '../src/utils/entityCodes.ts';

async function loadDatasetFromPg(connectionString: string) {
  const pool = new pg.Pool({
    connectionString,
    ssl: connectionString.includes('localhost') || connectionString.includes('127.0.0.1')
      ? undefined
      : { rejectUnauthorized: false },
    max: 2,
    connectionTimeoutMillis: 8000,
  });

  try {
    const [patients, treatments, appointments, clinicalRecords, quotes, payments, cashMovements] =
      await Promise.all([
        pool.query('SELECT id, organization_id, created_at, to_jsonb(patients)->>\'patient_code\' AS patient_code FROM patients'),
        pool.query('SELECT id, organization_id, total_amount, paid_amount, balance_due, created_at, to_jsonb(treatments)->>\'treatment_code\' AS treatment_code FROM treatments'),
        pool.query('SELECT id, organization_id, created_at, to_jsonb(appointments)->>\'appointment_code\' AS appointment_code FROM appointments'),
        pool.query('SELECT id, organization_id, created_at, to_jsonb(clinical_records)->>\'record_code\' AS record_code FROM clinical_records'),
        pool.query('SELECT id, organization_id, quote_number, final_amount, created_at FROM quotes'),
        pool.query('SELECT id, organization_id, status, amount, created_at FROM payments'),
        pool.query('SELECT id, movement_type, amount FROM cash_movements'),
      ]);

    return {
      source: 'PostgreSQL (solo lectura)',
      data: {
        patients: patients.rows.map((r) => ({
          id: r.id,
          organizationId: r.organization_id,
          patientCode: r.patient_code || null,
          createdAt: r.created_at,
        })),
        treatments: treatments.rows.map((r) => ({
          id: r.id,
          organizationId: r.organization_id,
          treatmentCode: r.treatment_code || null,
          totalAmount: Number(r.total_amount || 0),
          paidAmount: Number(r.paid_amount || 0),
          balanceDue: Number(r.balance_due || 0),
          createdAt: r.created_at,
        })),
        appointments: appointments.rows.map((r) => ({
          id: r.id,
          organizationId: r.organization_id,
          appointmentCode: r.appointment_code || null,
          createdAt: r.created_at,
        })),
        clinicalRecords: clinicalRecords.rows.map((r) => ({
          id: r.id,
          organizationId: r.organization_id,
          recordCode: r.record_code || null,
          createdAt: r.created_at,
        })),
        quotes: quotes.rows.map((r) => ({
          id: r.id,
          organizationId: r.organization_id,
          quoteNumber: r.quote_number,
          finalAmount: Number(r.final_amount || 0),
          createdAt: r.created_at,
        })),
        payments: payments.rows.map((r) => ({
          id: r.id,
          organizationId: r.organization_id,
          status: r.status,
          amount: Number(r.amount || 0),
          createdAt: r.created_at,
        })),
        cashMovements: cashMovements.rows.map((r) => ({
          id: r.id,
          movementType: r.movement_type,
          amount: Number(r.amount || 0),
        })),
      },
    };
  } finally {
    await pool.end();
  }
}

async function main() {
  const dbUrl = process.env.DATABASE_URL?.trim();
  const loaded = dbUrl
    ? await loadDatasetFromPg(dbUrl)
    : (() => {
        const seed = generateInitialSeedData({ includeDemoData: true });
        return {
          source: 'Dataset inicial de prueba simulado previo a migración (sin DATABASE_URL configurada)',
          data: {
            ...seed,
            patients: seed.patients.map(({ patientCode: _c, ...rest }: any) => rest),
            treatments: seed.treatments.map(({ treatmentCode: _c, ...rest }: any) => rest),
            appointments: seed.appointments.map(({ appointmentCode: _c, ...rest }: any) => rest),
            clinicalRecords: seed.clinicalRecords.map(({ recordCode: _c, ...rest }: any) => rest),
            orgEntitySequences: {},
          },
        };
      })();

  const { report } = simulateEntityCodesBackfill(loaded.data);

  console.log('====================================================================');
  console.log('ODONTOPRO — DRY-RUN DE CÓDIGOS CORTOS LEGIBLES (ETAPA 1)');
  console.log(`Origen de datos: ${loaded.source}`);
  console.log('====================================================================');
  console.log('\n1. Resumen por entidad:');
  for (const [entity, stats] of Object.entries(report.countsByEntity)) {
    console.log(
      `   - ${entity.padEnd(16)} total=${stats.total} | ya_con_codigo=${stats.alreadyCoded} | por_asignar=${stats.newlyAssigned}`
    );
  }

  console.log('\n2. Comparación de totales (ANTES vs DESPUÉS):');
  console.log('   ANTES  :', JSON.stringify(report.totalsBefore));
  console.log('   DESPUÉS:', JSON.stringify(report.totalsAfter));
  console.log(
    `   DIFERENCIAS: ${report.totalsDiffs.length === 0 ? 'NINGUNA (0 diferencias)' : report.totalsDiffs.join('; ')}`
  );
  console.log(`   COLISIONES DE CÓDIGO: ${report.collisionsFound}`);

  console.log('\n3. Muestra de asignaciones simuladas (primeras 12):');
  for (const row of report.assignments.slice(0, 12)) {
    console.log(
      `   - ${row.entityType.padEnd(16)} ${row.assignedCode.padEnd(10)} <- ${row.id.slice(0, 8)}... (${row.createdAt || 'sin fecha'})`
    );
  }
  console.log('\n4. Contadores finales (org_entity_sequences):');
  console.log('  ', JSON.stringify(report.sequenceHighWaterMarks));
}

main().catch((err) => {
  console.error('Error ejecutando dry-run:', err?.message || err);
  process.exit(1);
});
