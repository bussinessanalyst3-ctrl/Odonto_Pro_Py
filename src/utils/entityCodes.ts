/**
 * Generación determinista de códigos cortos legibles por clínica (organization_id):
 * - Pacientes (patients.patient_code):               PAC-0001
 * - Tratamientos (treatments.treatment_code):        TRA-0001
 * - Citas / Turnos (appointments.appointment_code):  CIT-0001
 * - Evoluciones Clínicas (clinical_records.record_code): EVO-0001
 * - Presupuestos (quotes.quote_number):              PRE-<AÑO>-00001 (conservando los existentes intactos)
 *
 * Reglas:
 * - Nunca reemplaza ni altera las llaves primarias/foráneas UUID.
 * - Único por organización; los números nunca se reutilizan aunque un registro
 *   sea anulado, cancelado o eliminado lógicamente.
 * - Ningún formato se parece a una factura legal paraguaya (001-001-0000001).
 */

export type OrgEntitySequenceType =
  | 'PATIENT'
  | 'TREATMENT'
  | 'APPOINTMENT'
  | 'CLINICAL_RECORD'
  | 'QUOTE';

export interface EntityCodeSpec {
  entityType: OrgEntitySequenceType;
  collectionKey: 'patients' | 'treatments' | 'appointments' | 'clinicalRecords' | 'quotes';
  fieldName: 'patientCode' | 'treatmentCode' | 'appointmentCode' | 'recordCode' | 'quoteNumber';
  sqlTable: 'patients' | 'treatments' | 'appointments' | 'clinical_records' | 'quotes';
  sqlColumn: 'patient_code' | 'treatment_code' | 'appointment_code' | 'record_code' | 'quote_number';
  prefix: 'PAC' | 'TRA' | 'CIT' | 'EVO' | 'PRE';
  padLength: number;
  includeYear: boolean;
}

export const ENTITY_CODE_SPECS: Record<OrgEntitySequenceType, EntityCodeSpec> = {
  PATIENT: {
    entityType: 'PATIENT',
    collectionKey: 'patients',
    fieldName: 'patientCode',
    sqlTable: 'patients',
    sqlColumn: 'patient_code',
    prefix: 'PAC',
    padLength: 4,
    includeYear: false,
  },
  TREATMENT: {
    entityType: 'TREATMENT',
    collectionKey: 'treatments',
    fieldName: 'treatmentCode',
    sqlTable: 'treatments',
    sqlColumn: 'treatment_code',
    prefix: 'TRA',
    padLength: 4,
    includeYear: false,
  },
  APPOINTMENT: {
    entityType: 'APPOINTMENT',
    collectionKey: 'appointments',
    fieldName: 'appointmentCode',
    sqlTable: 'appointments',
    sqlColumn: 'appointment_code',
    prefix: 'CIT',
    padLength: 4,
    includeYear: false,
  },
  CLINICAL_RECORD: {
    entityType: 'CLINICAL_RECORD',
    collectionKey: 'clinicalRecords',
    fieldName: 'recordCode',
    sqlTable: 'clinical_records',
    sqlColumn: 'record_code',
    prefix: 'EVO',
    padLength: 4,
    includeYear: false,
  },
  QUOTE: {
    entityType: 'QUOTE',
    collectionKey: 'quotes',
    fieldName: 'quoteNumber',
    sqlTable: 'quotes',
    sqlColumn: 'quote_number',
    prefix: 'PRE',
    padLength: 5,
    includeYear: true,
  },
};

export function getParaguayCurrentYear(referenceDate: Date = new Date()): number {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Asuncion',
      year: 'numeric',
    }).formatToParts(referenceDate);
    const yearStr = parts.find((p) => p.type === 'year')?.value;
    const parsed = yearStr ? parseInt(yearStr, 10) : NaN;
    if (Number.isFinite(parsed) && parsed >= 2020 && parsed <= 2100) {
      return parsed;
    }
  } catch {
    // Fallback UTC si Intl timezone no está disponible
  }
  return referenceDate.getUTCFullYear();
}

export function formatEntityCode(
  entityType: OrgEntitySequenceType,
  sequence: number,
  options?: { year?: number }
): string {
  const spec = ENTITY_CODE_SPECS[entityType];
  const safeSeq = Math.max(1, Math.floor(Number(sequence) || 1));
  const padded = String(safeSeq).padStart(spec.padLength, '0');
  if (spec.includeYear) {
    const yr =
      options?.year && Number.isFinite(options.year)
        ? Math.floor(options.year)
        : getParaguayCurrentYear();
    return `${spec.prefix}-${yr}-${padded}`;
  }
  return `${spec.prefix}-${padded}`;
}

export function extractEntityCodeSequence(
  entityType: OrgEntitySequenceType,
  rawCode: unknown
): number | null {
  if (!rawCode) return null;
  const code = String(rawCode).trim().toUpperCase();
  if (!code) return null;
  const spec = ENTITY_CODE_SPECS[entityType];

  if (spec.includeYear) {
    // Reconoce PRE-2026-00142 o PRE-00142
    const match = code.match(new RegExp(`^${spec.prefix}-(?:\\d{4}-)?(\\d+)$`));
    if (!match || !match[1]) return null;
    const parsed = parseInt(match[1], 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  const match = code.match(new RegExp(`^${spec.prefix}-(\\d+)$`));
  if (!match || !match[1]) return null;
  const parsed = parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function getOrgEntitySequenceKey(
  organizationId: string,
  entityType: OrgEntitySequenceType
): string {
  return `${organizationId}::${entityType}`;
}

export function getMaxOrgEntitySequence(params: {
  items: any[];
  organizationId?: string | null;
  entityType: OrgEntitySequenceType;
  persistedSequence?: number;
}): number {
  const spec = ENTITY_CODE_SPECS[params.entityType];
  let maxSeq = Math.max(0, Math.floor(Number(params.persistedSequence) || 0));

  for (const item of Array.isArray(params.items) ? params.items : []) {
    if (!item) continue;
    if (params.organizationId && item.organizationId && item.organizationId !== params.organizationId) {
      continue;
    }
    const seq = extractEntityCodeSequence(params.entityType, item[spec.fieldName]);
    if (seq !== null && seq > maxSeq) {
      maxSeq = seq;
    }
  }

  return maxSeq;
}

export function computeNextEntityCode(params: {
  items: any[];
  organizationId?: string | null;
  entityType: OrgEntitySequenceType;
  persistedSequence?: number;
  year?: number;
}): { code: string; nextSequence: number } {
  const spec = ENTITY_CODE_SPECS[params.entityType];
  const existingCodes = new Set(
    (Array.isArray(params.items) ? params.items : [])
      .filter((item) => item && (!params.organizationId || !item.organizationId || item.organizationId === params.organizationId))
      .map((item) => String(item[spec.fieldName] || '').trim().toUpperCase())
      .filter(Boolean)
  );

  let nextSequence =
    getMaxOrgEntitySequence({
      items: params.items,
      organizationId: params.organizationId,
      entityType: params.entityType,
      persistedSequence: params.persistedSequence,
    }) + 1;

  let candidate = formatEntityCode(params.entityType, nextSequence, { year: params.year });
  while (existingCodes.has(candidate.toUpperCase())) {
    nextSequence += 1;
    candidate = formatEntityCode(params.entityType, nextSequence, { year: params.year });
  }

  return {
    code: candidate,
    nextSequence,
  };
}

export interface DataTotalsSnapshot {
  patientsCount: number;
  appointmentsCount: number;
  clinicalRecordsCount: number;
  treatmentsCount: number;
  treatmentsTotalAmount: number;
  treatmentsPaidAmount: number;
  treatmentsBalanceDue: number;
  quotesCount: number;
  quotesFinalAmount: number;
  paymentsCount: number;
  paymentsCompletedAmount: number;
  cashMovementsCount: number;
  cashMovementsNetAmount: number;
}

export function captureDataTotalsSnapshot(data: any): DataTotalsSnapshot {
  const patients = Array.isArray(data?.patients) ? data.patients : [];
  const appointments = Array.isArray(data?.appointments) ? data.appointments : [];
  const clinicalRecords = Array.isArray(data?.clinicalRecords) ? data.clinicalRecords : [];
  const treatments = Array.isArray(data?.treatments) ? data.treatments : [];
  const quotes = Array.isArray(data?.quotes) ? data.quotes : [];
  const payments = Array.isArray(data?.payments) ? data.payments : [];
  const cashMovements = Array.isArray(data?.cashMovements) ? data.cashMovements : [];

  return {
    patientsCount: patients.length,
    appointmentsCount: appointments.length,
    clinicalRecordsCount: clinicalRecords.length,
    treatmentsCount: treatments.length,
    treatmentsTotalAmount: treatments.reduce((sum: number, t: any) => sum + Math.round(Number(t?.totalAmount || 0)), 0),
    treatmentsPaidAmount: treatments.reduce((sum: number, t: any) => sum + Math.round(Number(t?.paidAmount || 0)), 0),
    treatmentsBalanceDue: treatments.reduce((sum: number, t: any) => sum + Math.round(Number(t?.balanceDue || 0)), 0),
    quotesCount: quotes.length,
    quotesFinalAmount: quotes.reduce((sum: number, q: any) => sum + Math.round(Number(q?.finalAmount || 0)), 0),
    paymentsCount: payments.length,
    paymentsCompletedAmount: payments
      .filter((p: any) => p?.status !== 'ANULADO')
      .reduce((sum: number, p: any) => sum + Math.round(Number(p?.amount || 0)), 0),
    cashMovementsCount: cashMovements.length,
    cashMovementsNetAmount: cashMovements.reduce(
      (sum: number, m: any) =>
        sum + (m?.movementType === 'EGRESO' ? -Math.round(Number(m?.amount || 0)) : Math.round(Number(m?.amount || 0))),
      0
    ),
  };
}

export interface BackfillAssignmentPreview {
  organizationId: string;
  entityType: Exclude<OrgEntitySequenceType, 'QUOTE'>;
  id: string;
  assignedCode: string;
  createdAt: string | null;
}

export interface BackfillSimulationReport {
  totalsBefore: DataTotalsSnapshot;
  totalsAfter: DataTotalsSnapshot;
  totalsDiffs: string[];
  collisionsFound: number;
  countsByEntity: Record<
    Exclude<OrgEntitySequenceType, 'QUOTE'>,
    { total: number; alreadyCoded: number; newlyAssigned: number }
  >;
  assignments: BackfillAssignmentPreview[];
  sequenceHighWaterMarks: Record<string, number>;
}

function compareCreatedAtThenId(a: any, b: any): number {
  const aMs = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
  const bMs = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
  const safeA = Number.isFinite(aMs) ? aMs : 0;
  const safeB = Number.isFinite(bMs) ? bMs : 0;
  if (safeA !== safeB) return safeA - safeB;
  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

/**
 * Simula (dry-run, sin mutar la entrada) el rellenado de códigos cortos para
 * registros existentes ordenados cronológicamente por (created_at, id) dentro
 * de cada organización, y valida que los conteos y totales financieros no varíen.
 */
export function simulateEntityCodesBackfill(sourceData: any): {
  simulatedData: any;
  report: BackfillSimulationReport;
} {
  const totalsBefore = captureDataTotalsSnapshot(sourceData);
  const simulatedData: any = {
    ...sourceData,
    patients: (sourceData?.patients || []).map((x: any) => ({ ...x })),
    treatments: (sourceData?.treatments || []).map((x: any) => ({ ...x })),
    appointments: (sourceData?.appointments || []).map((x: any) => ({ ...x })),
    clinicalRecords: (sourceData?.clinicalRecords || []).map((x: any) => ({ ...x })),
    quotes: (sourceData?.quotes || []).map((x: any) => ({ ...x })),
    orgEntitySequences: { ...(sourceData?.orgEntitySequences || {}) },
  };

  const targetTypes: Array<Exclude<OrgEntitySequenceType, 'QUOTE'>> = [
    'PATIENT',
    'TREATMENT',
    'APPOINTMENT',
    'CLINICAL_RECORD',
  ];

  const countsByEntity: BackfillSimulationReport['countsByEntity'] = {
    PATIENT: { total: 0, alreadyCoded: 0, newlyAssigned: 0 },
    TREATMENT: { total: 0, alreadyCoded: 0, newlyAssigned: 0 },
    APPOINTMENT: { total: 0, alreadyCoded: 0, newlyAssigned: 0 },
    CLINICAL_RECORD: { total: 0, alreadyCoded: 0, newlyAssigned: 0 },
  };
  const assignments: BackfillAssignmentPreview[] = [];
  let collisionsFound = 0;

  for (const entityType of targetTypes) {
    const spec = ENTITY_CODE_SPECS[entityType];
    const rows: any[] = simulatedData[spec.collectionKey] || [];
    countsByEntity[entityType].total = rows.length;

    const byOrg = new Map<string, any[]>();
    for (const row of rows) {
      const orgId = String(row.organizationId || simulatedData.organization?.id || '__default__');
      const list = byOrg.get(orgId) || [];
      list.push(row);
      byOrg.set(orgId, list);
    }

    for (const [orgId, orgRows] of byOrg.entries()) {
      const seqKey = getOrgEntitySequenceKey(orgId, entityType);
      const persistedSeq = Number(simulatedData.orgEntitySequences[seqKey] || 0);
      const usedCodes = new Set<string>();
      let highWater = Math.max(0, persistedSeq);

      for (const row of orgRows) {
        const existingCode = String(row[spec.fieldName] || '').trim();
        if (existingCode) {
          countsByEntity[entityType].alreadyCoded += 1;
          const upper = existingCode.toUpperCase();
          if (usedCodes.has(upper)) collisionsFound += 1;
          usedCodes.add(upper);
          const seq = extractEntityCodeSequence(entityType, existingCode);
          if (seq !== null && seq > highWater) highWater = seq;
        }
      }

      const missing = orgRows
        .filter((row) => !String(row[spec.fieldName] || '').trim())
        .sort(compareCreatedAtThenId);

      for (const row of missing) {
        highWater += 1;
        let candidate = formatEntityCode(entityType, highWater);
        while (usedCodes.has(candidate.toUpperCase())) {
          highWater += 1;
          candidate = formatEntityCode(entityType, highWater);
        }
        row[spec.fieldName] = candidate;
        usedCodes.add(candidate.toUpperCase());
        countsByEntity[entityType].newlyAssigned += 1;
        assignments.push({
          organizationId: orgId,
          entityType,
          id: String(row.id),
          assignedCode: candidate,
          createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
        });
      }

      simulatedData.orgEntitySequences[seqKey] = highWater;
    }
  }

  // Sincronizar también el high-water mark de QUOTE sin alterar ningún quote_number existente
  const quotesByOrg = new Map<string, any[]>();
  for (const q of simulatedData.quotes || []) {
    const orgId = String(q.organizationId || simulatedData.organization?.id || '__default__');
    const list = quotesByOrg.get(orgId) || [];
    list.push(q);
    quotesByOrg.set(orgId, list);
  }
  for (const [orgId, orgQuotes] of quotesByOrg.entries()) {
    const seqKey = getOrgEntitySequenceKey(orgId, 'QUOTE');
    const maxQuote = getMaxOrgEntitySequence({
      items: orgQuotes,
      organizationId: orgId,
      entityType: 'QUOTE',
      persistedSequence: Number(simulatedData.orgEntitySequences[seqKey] || 0),
    });
    if (maxQuote > 0) {
      simulatedData.orgEntitySequences[seqKey] = maxQuote;
    }
  }

  const totalsAfter = captureDataTotalsSnapshot(simulatedData);
  const totalsDiffs: string[] = [];
  for (const key of Object.keys(totalsBefore) as Array<keyof DataTotalsSnapshot>) {
    if (totalsBefore[key] !== totalsAfter[key]) {
      totalsDiffs.push(`${key}: antes=${totalsBefore[key]} vs despues=${totalsAfter[key]}`);
    }
  }

  return {
    simulatedData,
    report: {
      totalsBefore,
      totalsAfter,
      totalsDiffs,
      collisionsFound,
      countsByEntity,
      assignments,
      sequenceHighWaterMarks: { ...simulatedData.orgEntitySequences },
    },
  };
}
