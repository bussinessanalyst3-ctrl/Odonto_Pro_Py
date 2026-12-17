import { formatPaymentMethodLabel, numberToWordsPYG } from './numberToWordsPYG.ts';
import { isHealthProfessional, ProfessionalLikeUser } from './healthProfessional.ts';

/**
 * Capa pura de sanitización, validación Paraguay y generación de DTOs públicos
 * orientados al paciente (Recibos, Presupuestos y WhatsApp).
 *
 * Garantiza que la trazabilidad interna permanezca intacta en BD/auditoría
 * pero nunca se filtre en vistas de paciente, impresiones PDF ni mensajes WhatsApp.
 */

export const PATIENT_RECEIPT_DISCLAIMER = 'Comprobante de pago sin valor fiscal.';

export const VALID_FDI_TEETH: ReadonlySet<number> = new Set([
  // Dentición permanente
  11, 12, 13, 14, 15, 16, 17, 18,
  21, 22, 23, 24, 25, 26, 27, 28,
  31, 32, 33, 34, 35, 36, 37, 38,
  41, 42, 43, 44, 45, 46, 47, 48,
  // Dentición temporal / decidua
  51, 52, 53, 54, 55,
  61, 62, 63, 64, 65,
  71, 72, 73, 74, 75,
  81, 82, 83, 84, 85,
]);

export function isValidFdiToothNumber(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return false;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isInteger(n) && VALID_FDI_TEETH.has(n);
}

export function validateOptionalFdiToothNumber(
  value: unknown
): { valid: boolean; toothNumber?: number; error?: string } {
  if (value === null || value === undefined || String(value).trim() === '') {
    return { valid: true, toothNumber: undefined };
  }
  const str = String(value).trim();
  if (!/^\d{2}$/.test(str)) {
    return {
      valid: false,
      error: `La pieza FDI "${str}" no es válida. Use códigos reales (11-48 permanentes o 51-85 temporales) o déjelo vacío.`,
    };
  }
  const n = Number(str);
  if (!VALID_FDI_TEETH.has(n)) {
    return {
      valid: false,
      error: `La pieza FDI ${n} no existe en la nomenclatura dental oficial (11-18, 21-28, 31-38, 41-48, 51-55, 61-65, 71-75, 81-85).`,
    };
  }
  return { valid: true, toothNumber: n };
}

/**
 * Validación de documento para Paraguay (opcional al guardar; si se ingresa, debe ser válido):
 * - C.I.: 6 a 8 dígitos (acepta puntos/espacios de formato).
 * - RUC: 6 a 8 dígitos + guion + 1 dígito verificador (ej. 80012345-6 o 4.382.910-5).
 * - PASAPORTE: 5 a 20 caracteres alfanuméricos/guion.
 */
export function validateParaguayDocumentNumber(
  rawValue: string | null | undefined,
  documentType?: string | null
): { valid: boolean; normalized: string; error?: string } {
  const trimmed = String(rawValue ?? '').trim();
  if (!trimmed) {
    return { valid: true, normalized: '' };
  }

  const docType = String(documentType || 'CI').trim().toUpperCase();

  if (docType === 'PASAPORTE' || docType === 'PASSPORT') {
    const cleanPass = trimmed.replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z0-9-]{5,20}$/.test(cleanPass)) {
      return {
        valid: false,
        normalized: trimmed,
        error: 'Ingrese un número de pasaporte válido (5 a 20 caracteres alfanuméricos) o déjelo vacío.',
      };
    }
    return { valid: true, normalized: trimmed };
  }

  const compact = trimmed.replace(/[\.\s]/g, '');

  if (docType === 'RUC' || compact.includes('-')) {
    if (!/^\d{6,8}-\d$/.test(compact)) {
      return {
        valid: false,
        normalized: trimmed,
        error: 'Ingrese un RUC válido con guion y dígito verificador (ej. 4382910-5 u 80012345-6), o déjelo vacío.',
      };
    }
    return { valid: true, normalized: trimmed };
  }

  if (!/^\d{6,8}$/.test(compact)) {
    return {
      valid: false,
      normalized: trimmed,
      error: 'Ingrese una C.I. válida de 6 a 8 dígitos (ej. 4.382.910) o un RUC con guion (ej. 80012345-6), o déjelo vacío.',
    };
  }

  return { valid: true, normalized: trimmed };
}

export function formatPublicPatientDocument(
  rawValue: string | null | undefined,
  documentType?: string | null
): string | null {
  const trimmed = String(rawValue ?? '').trim();
  if (!trimmed) return null;
  const check = validateParaguayDocumentNumber(trimmed, documentType);
  return check.valid && check.normalized ? check.normalized : null;
}

/**
 * Formatea un entero en Guaraníes con separador de miles con punto (determinista).
 */
export function formatPYGAmount(amount: number | string | null | undefined): string {
  const numeric = typeof amount === 'number' ? amount : Number(String(amount ?? 0).replace(/[^\d-]/g, ''));
  const safeInt = Number.isFinite(numeric) ? Math.round(numeric) : 0;
  const sign = safeInt < 0 ? '-' : '';
  const formatted = String(Math.abs(safeInt)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}${formatted}`;
}

export function formatPYGInput(amount: number | null | undefined): string {
  const safeInt = Math.max(0, Math.round(Number(amount) || 0));
  return formatPYGAmount(safeInt);
}

export function parsePYGInput(raw: string | number): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  }
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return 0;
  const parsed = parseInt(digits, 10);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

/**
 * Convierte cualquier fecha (YYYY-MM-DD, timestamp ISO o Date) a DD/MM/YYYY (Paraguay).
 */
export function formatDateDDMMYYYY(input: Date | string | null | undefined): string {
  if (!input) return '';
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const isoDateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoDateOnly) {
      return `${isoDateOnly[3]}/${isoDateOnly[2]}/${isoDateOnly[1]}`;
    }
    const alreadyDMY = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (alreadyDMY) return trimmed;
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/Asuncion',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).formatToParts(d);
    const day = parts.find((p) => p.type === 'day')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const year = parts.find((p) => p.type === 'year')?.value;
    if (day && month && year) return `${day}/${month}/${year}`;
  } catch {
    // Fallback abajo
  }
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = String(d.getUTCFullYear());
  return `${dd}/${mm}/${yyyy}`;
}

/**
 * Convierte cualquier fecha/hora a DD/MM/YYYY HH:mm en hora de Paraguay (America/Asuncion).
 */
export function formatDateTimeDDMMYYYYHHMM(input: Date | string | null | undefined): string {
  if (!input) return '';
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    return `${formatDateDDMMYYYY(input)} 00:00`;
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/Asuncion',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(d);
    const day = parts.find((p) => p.type === 'day')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const year = parts.find((p) => p.type === 'year')?.value;
    const hour = parts.find((p) => p.type === 'hour')?.value;
    const minute = parts.find((p) => p.type === 'minute')?.value;
    if (day && month && year && hour && minute) {
      return `${day}/${month}/${year} ${hour}:${minute}`;
    }
  } catch {
    // Fallback abajo
  }
  return formatDateDDMMYYYY(d);
}

/**
 * Normaliza nombres de profesionales evitando duplicar prefijos (ej. "Dr(a). Dr. Juan" -> "Dr. Juan").
 */
export function normalizeDoctorDisplayName(
  rawName: string | null | undefined,
  options?: { isHealthProfessional?: boolean; fallback?: string }
): string {
  const fallback = options?.fallback ?? 'Profesional Responsable';
  let cleaned = String(rawName || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;

  // Eliminar prefijos duplicados en cadena como "Dr(a). Dr. Juan" o "Dra. Dra. Ana"
  const prefixRegex = /^(dr\(a\)\.?|dra\.?|dr\.?)\s+/i;
  const collectedPrefixes: string[] = [];
  while (prefixRegex.test(cleaned)) {
    const m = cleaned.match(prefixRegex);
    if (!m) break;
    collectedPrefixes.push(m[1].toLowerCase());
    cleaned = cleaned.slice(m[0].length).trim();
  }

  if (!cleaned) return fallback;

  if (collectedPrefixes.length > 0) {
    // Preferir el prefijo más específico (Dra. o Dr.) si existía alguno
    const specific = [...collectedPrefixes].reverse().find((p) => p.startsWith('dra') || (p.startsWith('dr') && !p.includes('(a)')));
    if (specific) {
      return specific.startsWith('dra') ? `Dra. ${cleaned}` : `Dr. ${cleaned}`;
    }
    return `Dr(a). ${cleaned}`;
  }

  if (options?.isHealthProfessional !== false) {
    return `Dr(a). ${cleaned}`;
  }
  return cleaned;
}

function normalizeCompareToken(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Deduplica dirección, ciudad y país y remueve prefijos internos de sucursal/sede.
 * Ej: "Sucursal: Casa Central Encarnación — Encarnación, Paraguay, Encarnación" -> "Encarnación, Paraguay"
 */
export function deduplicateClinicAddress(params: {
  address?: string | null;
  city?: string | null;
  country?: string | null;
}): string {
  const rawParts: string[] = [];

  const cleanAddress = String(params.address || '')
    .replace(/^\s*(sucursal|sede)\s*:\s*[^—\-]+[\—\-]\s*/i, '')
    .replace(/^\s*(sucursal|sede)\s*:\s*/i, '')
    .trim();

  if (cleanAddress) {
    // Si tiene separador "—" que introduce una nomenclatura interna tipo "Casa Central Encarnación — Av. ..."
    const dashSegments = cleanAddress
      .split(/\s+—\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const effectiveAddress =
      dashSegments.length > 1 && /^(casa\s+central|sucursal|sede)/i.test(dashSegments[0])
        ? dashSegments.slice(1).join(', ')
        : cleanAddress;

    effectiveAddress.split(',').forEach((seg) => {
      const trimmed = seg.trim();
      if (trimmed) rawParts.push(trimmed);
    });
  }

  const city = String(params.city || '').trim();
  if (city) rawParts.push(city);

  const country = String(params.country || '').trim();
  if (country) rawParts.push(country);

  const uniqueParts: string[] = [];
  const seenTokens: string[] = [];

  for (const part of rawParts) {
    const token = normalizeCompareToken(part);
    if (!token) continue;
    const alreadyCovered = seenTokens.some(
      (existing) => existing === token || existing.includes(token)
    );
    if (!alreadyCovered) {
      uniqueParts.push(part);
      seenTokens.push(token);
    }
  }

  return uniqueParts.join(', ');
}

/**
 * Normaliza un número paraguayo para URLs `https://wa.me/{numero}` (solo dígitos internacionales sin +).
 * Ej: "+595 984 805 602" -> "595984805602", "0984 805 602" -> "595984805602"
 */
export function normalizeParaguayWhatsAppPhone(rawPhone?: string | null): string {
  let digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';

  if (digits.startsWith('00595')) {
    digits = digits.slice(2);
  }
  if (digits.startsWith('5950')) {
    digits = `595${digits.slice(4)}`;
  }
  if (digits.startsWith('595')) {
    return digits;
  }
  if (digits.startsWith('0') && digits.length >= 9) {
    return `595${digits.slice(1)}`;
  }
  if (digits.length === 9 && digits.startsWith('9')) {
    return `595${digits}`;
  }
  return digits;
}

/**
 * Unifica Teléfono y WhatsApp si corresponden al mismo número.
 */
export function formatUnifiedContactPhones(
  phone?: string | null,
  whatsapp?: string | null
): string {
  const cleanPhone = String(phone || '').trim();
  const cleanWa = String(whatsapp || '').trim();
  if (!cleanPhone && !cleanWa) return '';

  const normPhone = normalizeParaguayWhatsAppPhone(cleanPhone);
  const normWa = normalizeParaguayWhatsAppPhone(cleanWa);

  if (cleanPhone && cleanWa) {
    if (normPhone && normWa && normPhone === normWa) {
      return `Tel. / WhatsApp: ${cleanPhone}`;
    }
    return `Tel.: ${cleanPhone} · WhatsApp: ${cleanWa}`;
  }
  if (cleanPhone) return `Tel.: ${cleanPhone}`;
  return `WhatsApp: ${cleanWa}`;
}

export function resolveClinicCommercialName(organization?: {
  tradeName?: string | null;
  name?: string | null;
} | null): string {
  const trade = String(organization?.tradeName || '').trim();
  if (trade) return trade;
  const name = String(organization?.name || '').trim();
  return name || 'Clínica Odontológica';
}

/**
 * Elimina códigos internos (PAC-XXXX, TRA-XXXX, códigos de arancel como EN-006, OD-001, etc.)
 * de descripciones visibles para el paciente.
 */
export function stripInternalCodesFromText(rawText: string | null | undefined): string {
  let text = String(rawText || '').trim();
  if (!text) return '';

  // Remover referencias a ficha PAC-XXXX o TRA-XXXX
  text = text
    .replace(/\bFicha\s*:\s*PAC-\d+\b/gi, '')
    .replace(/[\(\[]\s*(?:PAC|TRA)-\d+\s*[\)\]]/gi, '')
    .replace(/\b(?:PAC|TRA)-\d+\b/gi, '')
    // Remover códigos de arancel tipo [EN-006], (EN-006), "EN-006 - ", "EN-006 · "
    .replace(/[\(\[]\s*[A-Z]{2,4}-\d{2,5}\s*[\)\]]/g, '')
    .replace(/(?:^|\s)[A-Z]{2,4}-\d{2,5}\s*(?:[-—·:|]\s*|\b)/g, ' ');

  return text
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s\-—·:|]+|[\s\-—·:|]+$/g, '')
    .trim();
}

/**
 * Construye un concepto limpio para el recibo visible al paciente:
 * - Sin códigos internos (PAC-, TRA-, aranceles)
 * - Sin repetir el nombre completo del paciente si ya figura en la cabecera del recibo
 * - Sin duplicar el título del tratamiento dentro de las notas
 */
export function sanitizeReceiptConceptForPatient(params: {
  treatmentTitle?: string | null;
  notes?: string | null;
  patientFullName?: string | null;
}): string {
  const cleanTitle = stripInternalCodesFromText(params.treatmentTitle);
  let cleanNotes = stripInternalCodesFromText(params.notes);

  const patientName = String(params.patientFullName || '').trim();
  if (patientName && cleanNotes) {
    const escapedName = patientName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const nameRegex = new RegExp(`(?:\\s*[-—·:(]\\s*)?\\b${escapedName}\\b(?:\\s*[)\\-—·:])?`, 'gi');
    const strippedNotes = cleanNotes
      .replace(nameRegex, ' ')
      .replace(/\b(?:de|del|para|paciente)\s*$/i, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[\s\-—·:|]+|[\s\-—·:|]+$/g, '')
      .trim();
    if (strippedNotes) {
      cleanNotes = strippedNotes;
    }
  }

  if (cleanTitle && cleanNotes) {
    const normTitle = normalizeCompareToken(cleanTitle);
    const normNotes = normalizeCompareToken(cleanNotes);
    if (normNotes === normTitle || normNotes.includes(normTitle)) {
      return cleanNotes;
    }
    if (normTitle.includes(normNotes)) {
      return cleanTitle;
    }
    return `${cleanTitle} — ${cleanNotes}`;
  }

  return cleanTitle || cleanNotes || 'Pago de servicios odontológicos';
}

/**
 * Sincroniza la frase "Validez de X días" dentro del texto de condiciones del presupuesto.
 */
export function syncValidityInNotes(currentNotes: string, validDays: number): string {
  const days = Math.max(1, Math.round(Number(validDays) || 30));
  const trimmed = String(currentNotes || '').trim();
  if (!trimmed) {
    return `Validez de ${days} días.`;
  }
  const validityPattern = /\b(validez\s+de|v[aá]lido\s+por)\s+\d+\s+d[ií]as\b/i;
  if (validityPattern.test(trimmed)) {
    return trimmed.replace(validityPattern, `Validez de ${days} días`);
  }
  return trimmed;
}

/**
 * Recorta "Validez de X días." al inicio de condiciones para WhatsApp (ya informado en "Válido hasta:").
 */
export function stripLeadingValidityForWhatsApp(notes?: string | null): string {
  const trimmed = String(notes || '').trim();
  if (!trimmed) return '';
  return trimmed
    .replace(/^\s*(?:validez\s+de|v[aá]lido\s+por)\s+\d+\s+d[ií]as\.?\s*/i, '')
    .trim();
}

// ============================================================================
// DTOs PÚBLICOS PARA PACIENTE (RECIBO Y PRESUPUESTO)
// ============================================================================

export interface PatientReceiptPublicDTO {
  kind: 'RECEIPT';
  clinicCommercialName: string;
  clinicAddress: string;
  clinicContactLine: string;
  receiptNumber: string;
  dateTimeLabel: string;
  patientName: string;
  patientDocument: string | null;
  patientWhatsAppPhone: string;
  concept: string;
  observation: string | null;
  installmentSummary: string | null;
  paymentMethodLabel: string;
  amount: number;
  amountFormatted: string;
  amountInWords: string;
  pendingBalance: number | null;
  pendingBalanceFormatted: string | null;
  externalInvoiceRef: string | null;
  isAnnulled: boolean;
  annulledReason: string | null;
  disclaimer: string;
}

export interface BuildPatientReceiptDTOInput {
  payment: any;
  patient?: any | null;
  branch?: any | null;
  organization?: any | null;
  treatment?: any | null;
  hasAgreedTreatmentTotal?: boolean;
}

export function buildPatientReceiptDTO(input: BuildPatientReceiptDTOInput): PatientReceiptPublicDTO {
  const { payment, patient, branch, organization, treatment, hasAgreedTreatmentTotal } = input;
  const isAnnulled = String(payment?.status || '').toUpperCase() === 'ANULADO';
  const amount = Math.max(0, Math.round(Number(payment?.amount) || 0));
  const amountFormatted = formatPYGAmount(amount);
  const amountInWords = numberToWordsPYG(amount);

  const patientName = patient
    ? `${patient.firstName || ''} ${patient.lastName || ''}`.trim() || 'Paciente'
    : 'Paciente';

  const patientDocument = formatPublicPatientDocument(
    patient?.documentNumber,
    patient?.documentType
  );

  const patientWhatsAppPhone = normalizeParaguayWhatsAppPhone(
    patient?.whatsapp || patient?.phone || ''
  );

  const clinicCommercialName = resolveClinicCommercialName(organization);
  const clinicAddress = deduplicateClinicAddress({
    address: branch?.address || organization?.address || '',
    city: branch?.city || organization?.city || '',
    country: organization?.country || '',
  });
  const clinicContactLine = formatUnifiedContactPhones(
    branch?.phone || organization?.phone || '',
    branch?.whatsapp || organization?.whatsapp || ''
  );

  const concept = sanitizeReceiptConceptForPatient({
    treatmentTitle: treatment?.title || null,
    notes: payment?.notes || null,
    patientFullName: patientName,
  });

  const rawObservation =
    typeof payment?.observations === 'string' ? payment.observations.trim() : '';
  const observation = rawObservation || null;

  const installmentSummary =
    Array.isArray(payment?.installmentAllocations) && payment.installmentAllocations.length > 1
      ? payment.installmentAllocations
          .map(
            (a: any) =>
              `Cuota ${a.installmentNumber}: ₲ ${formatPYGAmount(Number(a.appliedAmount || 0))}`
          )
          .join(' · ')
      : null;

  const rawPendingBalance =
    !isAnnulled && treatment && (hasAgreedTreatmentTotal ?? Number(treatment.totalAmount || 0) > 0)
      ? Math.max(0, Math.round(Number(treatment.balanceDue ?? 0)))
      : 0;

  const pendingBalance = rawPendingBalance > 0 ? rawPendingBalance : null;
  const externalInvoiceRef = payment?.externalInvoiceNumber
    ? String(payment.externalInvoiceNumber).trim() || null
    : null;

  return {
    kind: 'RECEIPT',
    clinicCommercialName,
    clinicAddress,
    clinicContactLine,
    receiptNumber: String(payment?.receiptNumber || ''),
    dateTimeLabel: formatDateTimeDDMMYYYYHHMM(payment?.createdAt || payment?.paymentDate),
    patientName,
    patientDocument,
    patientWhatsAppPhone,
    concept,
    observation,
    installmentSummary,
    paymentMethodLabel: formatPaymentMethodLabel(payment?.paymentMethod),
    amount,
    amountFormatted,
    amountInWords,
    pendingBalance,
    pendingBalanceFormatted: pendingBalance !== null ? formatPYGAmount(pendingBalance) : null,
    externalInvoiceRef,
    isAnnulled,
    annulledReason: payment?.annulledReason ? String(payment.annulledReason).trim() : null,
    disclaimer: PATIENT_RECEIPT_DISCLAIMER,
  };
}

export interface PatientQuoteItemPublicDTO {
  id?: string;
  description: string;
  toothNumber: number | null;
  quantity: number;
  unitPrice: number;
  unitPriceFormatted: string;
  subtotal: number;
  subtotalFormatted: string;
  appliedPlanName: string | null;
}

export interface PatientQuotePublicDTO {
  kind: 'QUOTE';
  clinicCommercialName: string;
  clinicAddress: string;
  clinicContactLine: string;
  quoteNumber: string;
  dateLabel: string;
  validUntilLabel: string;
  patientName: string;
  patientDocument: string | null;
  patientPhoneDisplay: string | null;
  patientCityDisplay: string | null;
  patientWhatsAppPhone: string;
  doctorName: string;
  doctorLicense: string | null;
  hasCoveragePlan: boolean;
  coveragePlanName: string | null;
  items: PatientQuoteItemPublicDTO[];
  grossTotal: number;
  grossTotalFormatted: string;
  discountAmount: number;
  discountFormatted: string;
  hasDiscount: boolean;
  finalAmount: number;
  finalAmountFormatted: string;
  notes: string | null;
  whatsappConditions: string | null;
}

export interface BuildPatientQuoteDTOInput {
  quote: any;
  items: any[];
  patient?: any | null;
  branch?: any | null;
  organization?: any | null;
  odontologist?: (ProfessionalLikeUser & { professionalLicense?: string | null }) | null;
}

export function buildPatientQuoteDTO(input: BuildPatientQuoteDTOInput): PatientQuotePublicDTO {
  const { quote, items, patient, branch, organization, odontologist } = input;

  const clinicCommercialName = resolveClinicCommercialName(organization);
  const clinicAddress = deduplicateClinicAddress({
    address: branch?.address || organization?.address || '',
    city: branch?.city || organization?.city || '',
    country: organization?.country || '',
  });
  const clinicContactLine = formatUnifiedContactPhones(
    branch?.phone || organization?.phone || '',
    branch?.whatsapp || organization?.whatsapp || ''
  );

  const patientName = patient
    ? `${patient.firstName || ''} ${patient.lastName || ''}`.trim() || 'Paciente'
    : 'Paciente';

  const patientDocument = formatPublicPatientDocument(
    patient?.documentNumber,
    patient?.documentType
  );

  const patientPhoneDisplay = String(patient?.phone || patient?.whatsapp || '').trim() || null;
  const patientCityDisplay = String(patient?.city || '').trim() || null;
  const patientWhatsAppPhone = normalizeParaguayWhatsAppPhone(
    patient?.whatsapp || patient?.phone || ''
  );

  const rawDoctorName = odontologist
    ? `${odontologist.firstName || ''} ${odontologist.lastName || ''}`.trim()
    : String(quote?.historicalDoctorName || '').trim();

  const doctorIsHealthProf = odontologist ? isHealthProfessional(odontologist) : true;
  const doctorName = normalizeDoctorDisplayName(rawDoctorName, {
    isHealthProfessional: doctorIsHealthProf,
    fallback: 'Profesional Responsable',
  });
  const doctorLicense =
    odontologist && isHealthProfessional(odontologist) && odontologist.professionalLicense
      ? String(odontologist.professionalLicense).trim()
      : null;

  const coveragePlanName = quote?.planName ? String(quote.planName).trim() : null;
  const hasCoveragePlan = Boolean(coveragePlanName);

  const sanitizedItems: PatientQuoteItemPublicDTO[] = (items || []).map((it) => {
    const qty = Math.max(1, Math.round(Number(it?.quantity) || 1));
    const unitPrice = Math.max(0, Math.round(Number(it?.unitPrice) || 0));
    const subtotal = Math.max(0, Math.round(Number(it?.subtotal ?? qty * unitPrice) || 0));
    const cleanTooth = isValidFdiToothNumber(it?.toothNumber) ? Number(it.toothNumber) : null;
    const cleanDesc =
      stripInternalCodesFromText(it?.description || it?.serviceName || '') ||
      'Procedimiento odontológico';
    return {
      id: it?.id,
      description: cleanDesc,
      toothNumber: cleanTooth,
      quantity: qty,
      unitPrice,
      unitPriceFormatted: formatPYGAmount(unitPrice),
      subtotal,
      subtotalFormatted: formatPYGAmount(subtotal),
      appliedPlanName: hasCoveragePlan && it?.appliedPlanName ? String(it.appliedPlanName).trim() : null,
    };
  });

  const computedGross = sanitizedItems.reduce((acc, it) => acc + it.subtotal, 0);
  const grossTotal = Math.max(0, Math.round(Number(quote?.totalAmount ?? computedGross) || 0));
  const discountAmount = Math.max(0, Math.round(Number(quote?.discountAmount) || 0));
  const finalAmount = Math.max(
    0,
    Math.round(Number(quote?.finalAmount ?? Math.max(0, grossTotal - discountAmount)) || 0)
  );

  const dateLabel = formatDateDDMMYYYY(quote?.createdAt) || formatDateDDMMYYYY(new Date());
  const validUntilFormatted = formatDateDDMMYYYY(quote?.validUntil);
  const validUntilLabel = validUntilFormatted || String(quote?.validUntil || '30 días');

  const rawNotes = String(quote?.notes || '').trim();
  const cleanNotes = rawNotes ? stripInternalCodesFromText(rawNotes) : null;
  const whatsappConditionsRaw = stripLeadingValidityForWhatsApp(cleanNotes);
  const whatsappConditions = whatsappConditionsRaw || null;

  return {
    kind: 'QUOTE',
    clinicCommercialName,
    clinicAddress,
    clinicContactLine,
    quoteNumber: String(quote?.quoteNumber || ''),
    dateLabel,
    validUntilLabel,
    patientName,
    patientDocument,
    patientPhoneDisplay,
    patientCityDisplay,
    patientWhatsAppPhone,
    doctorName,
    doctorLicense,
    hasCoveragePlan,
    coveragePlanName,
    items: sanitizedItems,
    grossTotal,
    grossTotalFormatted: formatPYGAmount(grossTotal),
    discountAmount,
    discountFormatted: formatPYGAmount(discountAmount),
    hasDiscount: discountAmount > 0,
    finalAmount,
    finalAmountFormatted: formatPYGAmount(finalAmount),
    notes: cleanNotes,
    whatsappConditions,
  };
}

// ============================================================================
// PLANTILLAS CORPORATIVAS FORMALES DE WHATSAPP (SIN EMOJIS DE 4 BYTES)
// ============================================================================

const WHATSAPP_DIVIDER = '━━━━━━━━━━━━━━━━━━━━━━';

export function buildWhatsAppMessage(dto: PatientQuotePublicDTO | PatientReceiptPublicDTO): string {
  const clinicUpper = dto.clinicCommercialName.toUpperCase();
  const letterheadDetails = [dto.clinicAddress, dto.clinicContactLine].filter(Boolean).join(' | ');

  if (dto.kind === 'QUOTE') {
    const lines: string[] = [`*${clinicUpper}*`];
    if (letterheadDetails) {
      lines.push(letterheadDetails);
    }
    lines.push(WHATSAPP_DIVIDER);
    lines.push(`*PRESUPUESTO ODONTOLÓGICO N.° ${dto.quoteNumber}*`);
    lines.push('');
    lines.push(`Estimado/a *${dto.patientName}*:`);
    lines.push('Remitimos el detalle del presupuesto correspondiente a su evaluación odontológica.');
    lines.push('');
    lines.push(`• Fecha de emisión: ${dto.dateLabel}`);
    lines.push(`• Vigencia: hasta el ${dto.validUntilLabel}`);
    lines.push(`• Profesional: ${dto.doctorName}`);
    lines.push('');
    lines.push('*Detalle de tratamientos:*');

    dto.items.forEach((item, index) => {
      const toothPart = item.toothNumber ? ` (Pieza ${item.toothNumber})` : '';
      const qtyPart = item.quantity > 1 ? ` x${item.quantity}` : '';
      lines.push(`${index + 1}. ${item.description}${toothPart}${qtyPart} — ₲ ${item.subtotalFormatted}`);
    });

    lines.push('');
    if (dto.hasDiscount) {
      lines.push(`Subtotal: ₲ ${dto.grossTotalFormatted}`);
      lines.push(`Descuento: -₲ ${dto.discountFormatted}`);
    }
    lines.push(`*Total presupuestado: ₲ ${dto.finalAmountFormatted}*`);

    if (dto.whatsappConditions) {
      lines.push('');
      lines.push(`*Observaciones:* ${dto.whatsappConditions}`);
    }

    lines.push(WHATSAPP_DIVIDER);
    lines.push('Para confirmar su aprobación o coordinar su turno, puede responder directamente a este mensaje.');
    lines.push(`Atentamente, *${dto.clinicCommercialName}*.`);

    return lines.join('\n');
  }

  // RECIBO DE PAGO — FORMATO CORPORATIVO FORMAL BREVE
  const lines: string[] = [`*${clinicUpper}*`];
  if (letterheadDetails) {
    lines.push(letterheadDetails);
  }
  lines.push(WHATSAPP_DIVIDER);
  lines.push(`*RECIBO DE PAGO N.° ${dto.receiptNumber}*`);

  if (dto.isAnnulled) {
    lines.push('*ESTADO: RECIBO ANULADO*');
    if (dto.annulledReason) {
      lines.push(`Motivo de anulación: ${dto.annulledReason}`);
    }
  }

  lines.push('');
  lines.push(`Estimado/a *${dto.patientName}*:`);
  lines.push('Confirmamos la recepción de su pago conforme al siguiente detalle:');
  lines.push('');
  lines.push(`• Fecha y hora: ${dto.dateTimeLabel}`);
  lines.push(`• Concepto: ${dto.concept}`);
  lines.push(`• Medio de pago: ${dto.paymentMethodLabel}`);
  lines.push(`• Monto abonado: *₲ ${dto.amountFormatted}*`);
  lines.push(`_(${dto.amountInWords})_`);

  if (dto.pendingBalance !== null && dto.pendingBalance > 0 && dto.pendingBalanceFormatted) {
    lines.push(`• Saldo pendiente: ₲ ${dto.pendingBalanceFormatted}`);
  }
  if (dto.observation) {
    lines.push(`• Observación: ${dto.observation}`);
  }

  lines.push(WHATSAPP_DIVIDER);
  lines.push(`_${dto.disclaimer}_`);
  lines.push(`Agradecemos su confianza. *${dto.clinicCommercialName}*.`);

  return lines.join('\n');
}

export function buildWhatsAppUrl(dto: PatientQuotePublicDTO | PatientReceiptPublicDTO): string {
  const message = buildWhatsAppMessage(dto);
  const phone = normalizeParaguayWhatsAppPhone(dto.patientWhatsAppPhone);
  return phone
    ? `https://wa.me/${phone}?text=${encodeURIComponent(message)}`
    : `https://wa.me/?text=${encodeURIComponent(message)}`;
}
