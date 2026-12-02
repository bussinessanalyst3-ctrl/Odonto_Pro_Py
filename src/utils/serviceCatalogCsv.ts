import { parseCsvText, sanitizeCsvCell } from './historicalCsv.ts';

export type CatalogImportStrategy = 'append' | 'replace_catalog';

export interface ParsedCatalogRowInput {
  rowNumber: number;
  sourceFile?: string;
  category: string;
  code: string;
  name: string;
  basePriceRaw: string;
  basePrice: number | null;
  defaultDurationMin: number;
  description: string;
  include: boolean;
  parseIssue?: string;
}

export interface ServiceCatalogTemplateColumn {
  key: string;
  label: string;
  required: boolean;
  example: string;
}

export const SERVICE_CATALOG_TEMPLATE_COLUMNS: ServiceCatalogTemplateColumn[] = [
  { key: 'categoria', label: 'Categoría', required: true, example: 'Operatoria Dental' },
  { key: 'codigo', label: 'Código (opcional)', required: false, example: 'OP-001' },
  { key: 'servicio', label: 'Nombre del Servicio', required: true, example: 'Restauración pequeña' },
  { key: 'precio_pyg', label: 'Precio Base (PYG)', required: true, example: '150000' },
  { key: 'duracion_min', label: 'Duración min (opcional)', required: false, example: '45' },
  { key: 'observaciones', label: 'Observaciones / Protocolo', required: false, example: 'Puede requerir 2 sesiones' },
];

export const DEFAULT_CATALOG_CATEGORIES = [
  'Diagnóstico y Prevención',
  'Operatoria Dental',
  'Endodoncia',
  'Periodoncia',
  'Ortodoncia',
  'Cirugía',
  'Cirugía Bucal',
  'Prótesis y Rehabilitación',
  'Prótesis Dental',
  'Implantología',
  'Estética Dental',
  'Odontopediatría',
];

const CATEGORY_PREFIX_MAP: Array<{ match: RegExp; prefix: string; defaultDurationMin: number }> = [
  { match: /operatoria|restaur/i, prefix: 'OP', defaultDurationMin: 45 },
  { match: /endodon/i, prefix: 'EN', defaultDurationMin: 60 },
  { match: /cirug|exodon/i, prefix: 'CI', defaultDurationMin: 45 },
  { match: /protes|rehabilit/i, prefix: 'PR', defaultDurationMin: 45 },
  { match: /ortodon/i, prefix: 'OR', defaultDurationMin: 30 },
  { match: /diagnost|preven/i, prefix: 'DG', defaultDurationMin: 30 },
  { match: /periodon/i, prefix: 'PE', defaultDurationMin: 45 },
  { match: /implant/i, prefix: 'IM', defaultDurationMin: 60 },
  { match: /estetic|blanque/i, prefix: 'ES', defaultDurationMin: 60 },
  { match: /pediatr/i, prefix: 'PD', defaultDurationMin: 30 },
];

export function normalizeCatalogTextKey(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

export function getCategoryCodePrefix(category: string): string {
  const normalized = normalizeCatalogTextKey(category);
  for (const entry of CATEGORY_PREFIX_MAP) {
    if (entry.match.test(normalized)) return entry.prefix;
  }
  const letters = normalized.replace(/[^a-z0-9]/g, '').toUpperCase().slice(0, 3);
  return letters.length >= 2 ? letters : 'SV';
}

export function getDefaultDurationForCategory(category: string): number {
  const normalized = normalizeCatalogTextKey(category);
  for (const entry of CATEGORY_PREFIX_MAP) {
    if (entry.match.test(normalized)) return entry.defaultDurationMin;
  }
  return 45;
}

/**
 * Parsea precios PYG desde CSV/Excel:
 * - Acepta enteros ('150000'), miles ('150.000', '1,500,000'), prefijos ('Gs. 150.000', '₲ 150.000')
 *   y flotantes exactos exportados por Excel/pandas ('150000.0', '150000.00', '150000,00').
 * - Rechaza valores vacíos, <= 0, negativos o con centavos distintos de cero ('150000.50').
 */
export function parseCatalogPygPrice(
  raw: unknown
): { ok: true; value: number } | { ok: false; code: 'EMPTY' | 'INVALID'; error: string } {
  const s = String(raw ?? '').trim();
  if (!s) {
    return { ok: false, code: 'EMPTY', error: 'Precio vacío (definir arancel referencial o excluir fila).' };
  }

  const cleaned = s.replace(/^(gs\.?|₲|pyg)\s*/i, '').replace(/\s+/g, '');
  if (!cleaned) {
    return { ok: false, code: 'EMPTY', error: 'Precio vacío.' };
  }
  if (cleaned.startsWith('-')) {
    return { ok: false, code: 'INVALID', error: 'El precio no puede ser negativo.' };
  }

  // Tolerar decimales exactos en cero exportados por Excel/pandas: 150000.0, 150000.00, 150.000,00
  let withoutZeroDecimals = cleaned;
  if (/^[0-9.,]+[.,]0{1,2}$/.test(cleaned)) {
    const lastSepIdx = Math.max(cleaned.lastIndexOf('.'), cleaned.lastIndexOf(','));
    const decimals = cleaned.slice(lastSepIdx + 1);
    if (/^0{1,2}$/.test(decimals)) {
      withoutZeroDecimals = cleaned.slice(0, lastSepIdx);
    }
  }

  // Rechazar centavos reales (ej. 150000.50 o 150000,25)
  if (/,\d{1,2}$/.test(withoutZeroDecimals) || /^\d+\.\d{1,2}$/.test(withoutZeroDecimals)) {
    return {
      ok: false,
      code: 'INVALID',
      error: 'En Guaraníes (PYG) no se admiten centavos distintos de cero.',
    };
  }

  const digitsOnly = withoutZeroDecimals.replace(/[.,]/g, '');
  if (!/^\d+$/.test(digitsOnly)) {
    return { ok: false, code: 'INVALID', error: `Formato de precio inválido: "${s}".` };
  }

  const num = Number(digitsOnly);
  if (!Number.isSafeInteger(num) || num <= 0) {
    return { ok: false, code: 'INVALID', error: 'El precio debe ser un entero mayor a ₲ 0.' };
  }

  return { ok: true, value: num };
}

export function sanitizeServiceCode(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 30);
}

export function parseDurationMinutes(raw: unknown, fallbackCategory: string): number {
  const s = String(raw ?? '').trim();
  if (!s) return getDefaultDurationForCategory(fallbackCategory);
  const digits = s.replace(/[^\d]/g, '');
  const n = Number(digits);
  if (!Number.isFinite(n) || n < 5) return getDefaultDurationForCategory(fallbackCategory);
  return Math.min(480, Math.round(n));
}

function pickFirstColumn(record: Record<string, string>, candidates: string[]): string {
  for (const key of candidates) {
    const val = record[key];
    if (val !== undefined && val !== '') return val;
  }
  return '';
}

/**
 * Convierte uno o varios archivos CSV de aranceles en filas estructuradas listas para
 * vista previa editable y envío a POST /api/services/import.
 * Acepta encabezados flexibles (categoria/especialidad, servicio/nombre/procedimiento,
 * precio_pyg/precio/arancel, observaciones/descripcion/notas, codigo, duracion_min).
 */
export function parseServiceCatalogCsvFiles(
  files: Array<{ fileName: string; content: string }>,
  existingCodes: string[] = []
): { rows: ParsedCatalogRowInput[]; warnings: string[] } {
  const rows: ParsedCatalogRowInput[] = [];
  const warnings: string[] = [];
  const usedCodes = new Set<string>(existingCodes.map((c) => sanitizeServiceCode(c)).filter(Boolean));
  const prefixCounters = new Map<string, number>();

  for (const code of usedCodes) {
    const m = code.match(/^([A-Z]{2,4})-(\d+)$/);
    if (m) {
      const prev = prefixCounters.get(m[1]) || 0;
      const num = parseInt(m[2], 10);
      if (num > prev) prefixCounters.set(m[1], num);
    }
  }

  const nextAutoCode = (category: string): string => {
    const prefix = getCategoryCodePrefix(category);
    let seq = (prefixCounters.get(prefix) || 0) + 1;
    let candidate = `${prefix}-${String(seq).padStart(3, '0')}`;
    while (usedCodes.has(candidate)) {
      seq += 1;
      candidate = `${prefix}-${String(seq).padStart(3, '0')}`;
    }
    prefixCounters.set(prefix, seq);
    usedCodes.add(candidate);
    return candidate;
  };

  let globalRow = 0;

  for (const file of files) {
    const parsed = parseCsvText(file.content);
    if (parsed.rows.length === 0) {
      warnings.push(`El archivo "${file.fileName}" no contiene filas de datos.`);
      continue;
    }

    for (const rawRow of parsed.rows) {
      globalRow += 1;
      const category =
        pickFirstColumn(rawRow, ['categoria', 'category', 'especialidad', 'rubro', 'area']) || 'General';
      const name = pickFirstColumn(rawRow, [
        'servicio',
        'nombre',
        'procedimiento',
        'tratamiento',
        'name',
        'service',
        'concepto',
      ]);
      const priceRaw = pickFirstColumn(rawRow, [
        'precio_pyg',
        'precio',
        'arancel',
        'precio_base',
        'base_price',
        'monto',
        'monto_gs',
        'precio_gs',
        'valor',
      ]);
      const description = pickFirstColumn(rawRow, [
        'observaciones',
        'observacion',
        'descripcion',
        'description',
        'notas',
        'nota',
        'detalle',
      ]);
      const rawCode = pickFirstColumn(rawRow, ['codigo', 'code', 'cod', 'sku']);
      const rawDuration = pickFirstColumn(rawRow, [
        'duracion_min',
        'duracion',
        'default_duration_min',
        'minutos',
        'tiempo',
      ]);

      const cleanCode = sanitizeServiceCode(rawCode);
      const assignedCode = cleanCode
        ? (usedCodes.add(cleanCode), cleanCode)
        : nextAutoCode(category);

      const priceParsed = parseCatalogPygPrice(priceRaw);
      const parseIssue = !name.trim()
        ? 'Nombre del servicio vacío.'
        : priceParsed.ok
          ? undefined
          : priceParsed.error;

      rows.push({
        rowNumber: globalRow,
        sourceFile: file.fileName,
        category: category.trim().slice(0, 100),
        code: assignedCode,
        name: name.trim().slice(0, 200),
        basePriceRaw: priceRaw,
        basePrice: priceParsed.ok ? priceParsed.value : null,
        defaultDurationMin: parseDurationMinutes(rawDuration, category),
        description: description.trim(),
        include: true,
        parseIssue,
      });
    }
  }

  return { rows, warnings };
}

export function buildServiceCatalogTemplateCsv(): string {
  const headerLine = SERVICE_CATALOG_TEMPLATE_COLUMNS.map((c) => c.key).join(';');
  const sampleRows = [
    ['Operatoria Dental', 'OP-001', 'Restauración pequeña', '150000', '45', 'Resina compuesta 1 superficie'],
    ['Endodoncia', 'EN-001', 'Endodoncia en dientes permanentes (molares)', '750000', '60', 'Instrumentación mecanizada'],
    ['Ortodoncia', 'OR-001', 'Aparatología convencional - cuota mensual', '180000', '30', 'Desde el 2do mes'],
  ];
  const dataLines = sampleRows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(';'));
  return '\uFEFF' + [headerLine, ...dataLines].join('\n');
}
