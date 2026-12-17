/**
 * Utilidades puras para el Selector Híbrido de Conceptos en Recibos (OdontoPro).
 *
 * Garantías:
 * - Valor predeterminado limpio fijo: "Tratamiento odontológico" (nunca precarga títulos de prueba ni textos internos).
 * - Inserta únicamente el nombre limpio del procedimiento (sin códigos internos de arancel como EN-006).
 * - Conserva almacenamiento 100% compatible en texto plano (string).
 */

export const DEFAULT_RECEIPT_CONCEPT = 'Tratamiento odontológico';

export const RECEIPT_CONCEPT_QUICK_CHIPS: readonly string[] = [
  'Tratamiento odontológico',
  'Cuota ortodoncia',
  'Consulta y diagnóstico',
  'Entrega a cuenta',
] as const;

export interface CatalogConceptOption {
  id: string;
  cleanName: string;
  category: string;
  basePrice: number;
  searchCode: string;
}

const TEST_OR_INTERNAL_TITLE_PATTERNS: RegExp[] = [
  /tratamiento\s+de\s+prueba/i,
  /auditor[ií]a\s+de\s+anulaci[oó]n/i,
  /\btest\b.*\b(auditor|anulaci|prueba|demo)\b/i,
  /\bprueba\b.*\b(sistema|qa|debug|mock)\b/i,
];

/**
 * Detecta si un título de tratamiento corresponde a un registro de prueba o interno
 * que JAMÁS debe sugerirse ni precargarse en un comprobante para el paciente.
 */
export function isInternalOrTestTreatmentTitle(rawTitle: string | null | undefined): boolean {
  const text = String(rawTitle || '').trim();
  if (!text) return false;
  return TEST_OR_INTERNAL_TITLE_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Elimina códigos internos de arancel (ej. "EN-006 - Endodoncia", "[PR-001] Limpieza", "(OR-012)")
 * para dejar únicamente el nombre limpio visible al paciente en el recibo.
 */
export function stripServiceTariffCode(
  rawName: string | null | undefined,
  explicitCode?: string | null
): string {
  let clean = String(rawName || '').trim();
  if (!clean) return '';

  if (explicitCode && explicitCode.trim()) {
    const escaped = explicitCode.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    clean = clean
      .replace(new RegExp(`^\\[?\\(?${escaped}\\]?\\)?\\s*[-–—:|/]?\\s*`, 'i'), '')
      .replace(new RegExp(`\\s*[\\(\\[]?${escaped}[\\)\\]]?\\s*$`, 'i'), '');
  }

  // Patrones genéricos de código interno de arancel al inicio o entre paréntesis (ej. EN-006, PR-012, TRA-0004)
  clean = clean
    .replace(/^\[?\(?[A-Z]{2,5}-\d{2,6}\]?\)?\s*[-–—:|/]?\s*/i, '')
    .replace(/\s*[\(\[][A-Z]{2,5}-\d{2,6}[\)\]]\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return clean;
}

/**
 * Construye una sugerencia contextual limpia (opcional, nunca para títulos de prueba/internos).
 */
export function buildContextualReceiptConcept(params: {
  quoteNumber?: string | null;
  treatmentTitle?: string | null;
  installmentNumber?: number | null;
  totalInstallments?: number | null;
  isOrthoPlan?: boolean;
}): string {
  const quoteNumRaw = String(params.quoteNumber || '').trim();
  const rawTitle = String(params.treatmentTitle || '').trim();
  const cleanTitle = isInternalOrTestTreatmentTitle(rawTitle)
    ? ''
    : stripServiceTariffCode(rawTitle);

  if (params.isOrthoPlan && params.installmentNumber) {
    const cuotaLabel = params.totalInstallments
      ? `Cuota ${params.installmentNumber}/${params.totalInstallments}`
      : `Cuota ${params.installmentNumber}`;
    return cleanTitle
      ? `${cuotaLabel} - ${cleanTitle}`
      : `${cuotaLabel} - Ortodoncia`;
  }

  if (quoteNumRaw) {
    const shortNumberMatch = quoteNumRaw.match(/(\d{3,6})$/);
    const quoteDisplay = shortNumberMatch ? `#${shortNumberMatch[1]}` : quoteNumRaw;
    return `Entrega a cuenta - Presupuesto ${quoteDisplay}`;
  }

  if (cleanTitle) {
    return cleanTitle;
  }

  return DEFAULT_RECEIPT_CONCEPT;
}

function normalizeForSearch(text: string): string {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Filtra las opciones predeterminadas limpias por término de búsqueda.
 */
export function filterDefaultReceiptConcepts(query: string): string[] {
  const normQuery = normalizeForSearch(query);
  if (!normQuery) return [...RECEIPT_CONCEPT_QUICK_CHIPS];
  const tokens = normQuery.split(/\s+/).filter(Boolean);
  return RECEIPT_CONCEPT_QUICK_CHIPS.filter((opt) => {
    const hay = normalizeForSearch(opt);
    return tokens.every((t) => hay.includes(t));
  });
}

/**
 * Filtra el catálogo de servicios activos de la clínica en tiempo real.
 * Permite buscar por nombre, categoría o código interno, pero retorna `cleanName`
 * libre de códigos internos para insertar en el comprobante.
 */
export function filterCatalogServicesForConcept(
  services: any[],
  query: string,
  limit = 50
): CatalogConceptOption[] {
  const activeServices = (Array.isArray(services) ? services : []).filter((s) => {
    if (!s || !s.name) return false;
    if (s.isActive === false) return false;
    const status = String(s.status || 'ACTIVE').trim().toUpperCase();
    return status === 'ACTIVE' || status === 'ACTIVO';
  });

  const normQuery = normalizeForSearch(query);
  const tokens = normQuery ? normQuery.split(/\s+/).filter(Boolean) : [];

  const results: CatalogConceptOption[] = [];
  const seenNames = new Set<string>();

  for (const svc of activeServices) {
    const cleanName = stripServiceTariffCode(svc.name, svc.code);
    if (!cleanName || isInternalOrTestTreatmentTitle(cleanName)) continue;

    if (tokens.length > 0) {
      const haystack = normalizeForSearch(
        `${cleanName} ${svc.category || ''} ${svc.code || ''}`
      );
      if (!tokens.every((t) => haystack.includes(t))) {
        continue;
      }
    }

    const dedupeKey = normalizeForSearch(cleanName);
    if (seenNames.has(dedupeKey)) continue;
    seenNames.add(dedupeKey);

    results.push({
      id: String(svc.id || cleanName),
      cleanName,
      category: String(svc.category || 'Servicio'),
      basePrice: Math.round(Number(svc.basePrice || 0)),
      searchCode: String(svc.code || ''),
    });

    if (results.length >= limit) break;
  }

  return results;
}
