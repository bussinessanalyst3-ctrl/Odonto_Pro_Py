/**
 * Script seguro de limpieza de tratamientos de prueba ("Tratamiento de Prueba...") en OdontoPro.
 *
 * Uso:
 *   1) Simulación segura (solo lectura — por defecto):
 *        npx tsx scripts/cleanupTestTreatments.ts
 *   2) Eliminación física validada (requiere bandera explícita --apply):
 *        npx tsx scripts/cleanupTestTreatments.ts --apply
 *
 * Garantías de seguridad:
 * - Solo considera registros cuyo título contiene "Tratamiento de Prueba".
 * - Solo elimina físicamente si paid_amount = 0 y tiene CERO registros vinculados en:
 *   payments, clinical_records, insurance_claims y cuotas pagadas en treatment_installments.
 * - Ejecuta en transacción atómica (PostgreSQL) o con respaldo automático (JSON local).
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import {
  applyTestTreatmentCleanupInMemory,
  evaluateTestTreatmentsForCleanup,
} from '../src/utils/testTreatmentCleanup.ts';

const isApplyMode = process.argv.includes('--apply');

async function runPostgresCleanup(databaseUrl: string) {
  let dbUrl = databaseUrl;
  try {
    const parsed = new URL(dbUrl);
    const sslMode = parsed.searchParams.get('sslmode');
    if (
      (sslMode === 'require' || sslMode === 'prefer') &&
      !parsed.searchParams.has('uselibpqcompat') &&
      !parsed.searchParams.has('sslrootcert')
    ) {
      parsed.searchParams.set('uselibpqcompat', 'true');
      dbUrl = parsed.toString();
    }
  } catch {
    // Keep original URL
  }

  const isLocalhost = dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1');
  const pool = new pg.Pool({
    connectionString: dbUrl,
    ssl: isLocalhost ? false : { rejectUnauthorized: false },
  });

  const client = await pool.connect();
  try {
    const { rows: candidates } = await client.query(
      `
      SELECT
        t.id,
        t.treatment_code AS "treatmentCode",
        t.title,
        t.patient_id AS "patientId",
        COALESCE(t.paid_amount, 0) AS "paidAmount",
        (SELECT COUNT(*)::int FROM payments p WHERE p.treatment_id = t.id) AS "linkedPaymentsCount",
        (SELECT COUNT(*)::int FROM clinical_records cr WHERE cr.treatment_id = t.id) AS "linkedClinicalRecordsCount",
        (SELECT COUNT(*)::int FROM insurance_claims ic WHERE ic.treatment_id = t.id) AS "linkedInsuranceClaimsCount",
        (SELECT COUNT(*)::int FROM treatment_installments ti WHERE ti.treatment_id = t.id AND COALESCE(ti.paid_amount, 0) > 0) AS "linkedPaidInstallmentsCount"
      FROM treatments t
      WHERE LOWER(t.title) LIKE '%tratamiento de prueba%'
      ORDER BY t.created_at ASC
      `
    );

    const eligible = candidates.filter(
      (c) =>
        Number(c.paidAmount) === 0 &&
        Number(c.linkedPaymentsCount) === 0 &&
        Number(c.linkedClinicalRecordsCount) === 0 &&
        Number(c.linkedInsuranceClaimsCount) === 0 &&
        Number(c.linkedPaidInstallmentsCount) === 0
    );
    const skipped = candidates.filter((c) => !eligible.includes(c));

    console.log(`[Cleanup PostgreSQL] Modo: ${isApplyMode ? 'APPLY (Eliminación física)' : 'DRY-RUN (Solo lectura)'}`);
    console.log(`  Coincidencias "Tratamiento de Prueba": ${candidates.length}`);
    console.log(`  Elegibles para eliminar (Cobrado = 0, sin recibos ni fichas): ${eligible.length}`);
    console.log(`  Omitidos por tener pagos o vínculos: ${skipped.length}`);

    for (const item of eligible) {
      console.log(`  [ELEGIBLE] ${item.treatmentCode || item.id} — "${item.title}" (paid=0)`);
    }
    for (const item of skipped) {
      console.log(
        `  [OMITIDO]  ${item.treatmentCode || item.id} — paid=${item.paidAmount}, payments=${item.linkedPaymentsCount}, clinical=${item.linkedClinicalRecordsCount}, claims=${item.linkedInsuranceClaimsCount}`
      );
    }

    if (!isApplyMode) {
      console.log('\nSimulación finalizada. Ejecute con --apply para confirmar la eliminación física.');
      return;
    }

    if (eligible.length === 0) {
      console.log('\nNo hay registros elegibles para eliminar.');
      return;
    }

    const idsToDelete = eligible.map((e) => e.id);
    await client.query('BEGIN');
    await client.query(
      `DELETE FROM treatment_installments WHERE treatment_id = ANY($1::text[]) AND COALESCE(paid_amount, 0) = 0`,
      [idsToDelete]
    );
    const delRes = await client.query(
      `DELETE FROM treatments WHERE id = ANY($1::text[]) AND COALESCE(paid_amount, 0) = 0`,
      [idsToDelete]
    );
    await client.query('COMMIT');
    console.log(`\nEliminación física completada en transacción: ${delRes.rowCount} registro(s) eliminado(s).`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

function runJsonStoreCleanup() {
  const dataDir = process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.resolve('data');
  const dbFile = path.join(dataDir, 'db_store.json');

  if (!fs.existsSync(dbFile)) {
    console.log(`[Cleanup JSON] No se encontró archivo local en ${dbFile}.`);
    return;
  }

  const raw = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
  const targetData = raw?.data ? raw.data : raw;

  const plan = evaluateTestTreatmentsForCleanup({
    treatments: targetData?.treatments || [],
    payments: targetData?.payments || [],
    clinicalRecords: targetData?.clinicalRecords || [],
    insuranceClaims: targetData?.insuranceClaims || [],
    treatmentInstallments: targetData?.treatmentInstallments || [],
  });

  console.log(`[Cleanup JSON] Archivo: ${dbFile}`);
  console.log(`[Cleanup JSON] Modo: ${isApplyMode ? 'APPLY (Eliminación física)' : 'DRY-RUN (Solo lectura)'}`);
  console.log(`  Coincidencias "Tratamiento de Prueba": ${plan.matchedTestTitleCount}`);
  console.log(`  Elegibles para eliminar (Cobrado = 0, sin recibos ni fichas): ${plan.eligible.length}`);
  console.log(`  Omitidos por tener pagos o vínculos: ${plan.skipped.length}`);

  for (const item of plan.eligible) {
    console.log(`  [ELEGIBLE] ${item.treatmentCode || item.id} — "${item.title}"`);
  }
  for (const item of plan.skipped) {
    console.log(`  [OMITIDO]  ${item.treatmentCode || item.id} — ${item.skipReasons.join('; ')}`);
  }

  if (!isApplyMode) {
    console.log('\nSimulación finalizada. Ejecute con --apply para confirmar la eliminación física.');
    return;
  }

  if (plan.eligible.length === 0) {
    console.log('\nNo hay registros elegibles para eliminar.');
    return;
  }

  const backupFile = `${dbFile}.bak-${Date.now()}`;
  fs.copyFileSync(dbFile, backupFile);
  const { deletedIds } = applyTestTreatmentCleanupInMemory(targetData);
  fs.writeFileSync(dbFile, JSON.stringify(raw, null, 2), 'utf8');
  console.log(`\nRespaldo creado en: ${backupFile}`);
  console.log(`Eliminación física completada: ${deletedIds.length} registro(s) eliminado(s).`);
}

async function main() {
  if (process.env.DATABASE_URL) {
    await runPostgresCleanup(process.env.DATABASE_URL);
  } else {
    runJsonStoreCleanup();
  }
}

main().catch((err) => {
  console.error('[Cleanup Error]', err);
  process.exit(1);
});
