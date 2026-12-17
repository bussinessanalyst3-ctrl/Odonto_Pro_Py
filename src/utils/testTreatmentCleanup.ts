/**
 * Motor puro de validación segura para identificar y eliminar físicamente
 * registros de tratamientos de prueba ("Tratamiento de Prueba...") sin impacto financiero ni clínico.
 *
 * Criterios obligatorios para habilitar eliminación física:
 * 1. El título contiene "Tratamiento de Prueba" (insensible a mayúsculas/acentos).
 * 2. paidAmount === 0 (Cobrado = 0).
 * 3. Cero pagos / recibos vinculados (incluso anulados).
 * 4. Cero cuotas pagadas / instalamentos con cobros.
 * 5. Cero evoluciones / fichas clínicas vinculadas.
 * 6. Cero reclamos de aseguradoras vinculados.
 */

export interface TestTreatmentCandidateAudit {
  id: string;
  treatmentCode: string | null;
  title: string;
  patientId: string | null;
  paidAmount: number;
  linkedPaymentsCount: number;
  linkedClinicalRecordsCount: number;
  linkedInsuranceClaimsCount: number;
  linkedPaidInstallmentsCount: number;
  eligibleForPhysicalDelete: boolean;
  skipReasons: string[];
}

export interface TestTreatmentCleanupPlan {
  scannedCount: number;
  matchedTestTitleCount: number;
  eligible: TestTreatmentCandidateAudit[];
  skipped: TestTreatmentCandidateAudit[];
}

export function matchesTestTreatmentTitle(title: string | null | undefined): boolean {
  const normalized = String(title || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return normalized.includes('tratamiento de prueba');
}

export function evaluateTestTreatmentsForCleanup(dataset: {
  treatments: any[];
  payments?: any[];
  clinicalRecords?: any[];
  insuranceClaims?: any[];
  treatmentInstallments?: any[];
}): TestTreatmentCleanupPlan {
  const treatments = Array.isArray(dataset.treatments) ? dataset.treatments : [];
  const payments = Array.isArray(dataset.payments) ? dataset.payments : [];
  const clinicalRecords = Array.isArray(dataset.clinicalRecords) ? dataset.clinicalRecords : [];
  const insuranceClaims = Array.isArray(dataset.insuranceClaims) ? dataset.insuranceClaims : [];
  const installments = Array.isArray(dataset.treatmentInstallments)
    ? dataset.treatmentInstallments
    : [];

  const eligible: TestTreatmentCandidateAudit[] = [];
  const skipped: TestTreatmentCandidateAudit[] = [];

  for (const t of treatments) {
    if (!t || !t.id || !matchesTestTreatmentTitle(t.title)) continue;

    const paidAmount = Math.round(Number(t.paidAmount || 0));
    const linkedPaymentsCount = payments.filter((p) => p && p.treatmentId === t.id).length;
    const linkedClinicalRecordsCount = clinicalRecords.filter(
      (c) => c && c.treatmentId === t.id
    ).length;
    const linkedInsuranceClaimsCount = insuranceClaims.filter(
      (ic) => ic && ic.treatmentId === t.id
    ).length;
    const linkedPaidInstallmentsCount = installments.filter(
      (inst) => inst && inst.treatmentId === t.id && Number(inst.paidAmount || 0) > 0
    ).length;

    const skipReasons: string[] = [];
    if (paidAmount !== 0) {
      skipReasons.push(`Cobrado distinto de 0 (₲ ${paidAmount.toLocaleString('es-PY')})`);
    }
    if (linkedPaymentsCount > 0) {
      skipReasons.push(`Posee ${linkedPaymentsCount} pago(s)/recibo(s) vinculado(s)`);
    }
    if (linkedClinicalRecordsCount > 0) {
      skipReasons.push(`Posee ${linkedClinicalRecordsCount} ficha(s) clínica(s) vinculada(s)`);
    }
    if (linkedInsuranceClaimsCount > 0) {
      skipReasons.push(`Posee ${linkedInsuranceClaimsCount} reclamo(s) de seguro vinculado(s)`);
    }
    if (linkedPaidInstallmentsCount > 0) {
      skipReasons.push(`Posee ${linkedPaidInstallmentsCount} cuota(s) con pagos`);
    }

    const audit: TestTreatmentCandidateAudit = {
      id: String(t.id),
      treatmentCode: t.treatmentCode ? String(t.treatmentCode) : null,
      title: String(t.title || ''),
      patientId: t.patientId ? String(t.patientId) : null,
      paidAmount,
      linkedPaymentsCount,
      linkedClinicalRecordsCount,
      linkedInsuranceClaimsCount,
      linkedPaidInstallmentsCount,
      eligibleForPhysicalDelete: skipReasons.length === 0,
      skipReasons,
    };

    if (audit.eligibleForPhysicalDelete) {
      eligible.push(audit);
    } else {
      skipped.push(audit);
    }
  }

  return {
    scannedCount: treatments.length,
    matchedTestTitleCount: eligible.length + skipped.length,
    eligible,
    skipped,
  };
}

/**
 * Aplica la eliminación física en memoria (para almacenamiento JSON local o tests)
 * únicamente sobre los IDs previamente validados como elegibles.
 */
export function applyTestTreatmentCleanupInMemory(data: any): {
  plan: TestTreatmentCleanupPlan;
  deletedIds: string[];
} {
  const plan = evaluateTestTreatmentsForCleanup({
    treatments: data?.treatments || [],
    payments: data?.payments || [],
    clinicalRecords: data?.clinicalRecords || [],
    insuranceClaims: data?.insuranceClaims || [],
    treatmentInstallments: data?.treatmentInstallments || [],
  });

  const eligibleSet = new Set(plan.eligible.map((item) => item.id));
  if (eligibleSet.size === 0) {
    return { plan, deletedIds: [] };
  }

  if (Array.isArray(data.treatments)) {
    data.treatments = data.treatments.filter((t: any) => !eligibleSet.has(String(t?.id || '')));
  }
  if (Array.isArray(data.treatmentInstallments)) {
    data.treatmentInstallments = data.treatmentInstallments.filter(
      (inst: any) => !eligibleSet.has(String(inst?.treatmentId || ''))
    );
  }

  return {
    plan,
    deletedIds: Array.from(eligibleSet),
  };
}
