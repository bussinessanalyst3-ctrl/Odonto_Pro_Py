/**
 * Motor puro y compartido de Arqueo Profesional de Caja (OdontoPro).
 *
 * Reglas:
 * - Todos los montos están expresados en Guaraníes enteros (PYG).
 * - Los movimientos con status === 'ANULADO' quedan registrados para auditoría,
 *   pero se excluyen de todos los totales de caja y del consolidado por medio de pago.
 * - Separa explícitamente Efectivo, Transferencia SIPAP, Tarjeta de Crédito,
 *   Tarjeta de Débito, QR Bancario y Otros (ej. Cheque/Otro).
 * - Calcula tanto el Arqueo Físico de Efectivo en Cajón como el Total General Consolidado
 *   del turno sumando todos los medios de pago.
 */

export type CashMethodBucketKey =
  | 'EFECTIVO'
  | 'TRANSFERENCIA_SIPAP'
  | 'TARJETA_CREDITO'
  | 'TARJETA_DEBITO'
  | 'QR_BANCARIO'
  | 'OTROS';

export interface CashMethodBreakdownRow {
  key: CashMethodBucketKey;
  label: string;
  shortLabel: string;
  ingresos: number;
  egresos: number;
  ajustes: number;
  neto: number;
  count: number;
  isCashDrawer: boolean;
}

export interface CashClosureArqueoSummary {
  openingAmount: number;
  // Desglose por medio de pago (solo movimientos ACTIVOS)
  methods: CashMethodBreakdownRow[];
  byMethod: Record<CashMethodBucketKey, CashMethodBreakdownRow>;
  // Totales consolidados (todos los medios activos)
  activeCount: number;
  annulledCount: number;
  annulledTotalAmount: number;
  totalIngresosAllMethods: number;
  totalEgresosAllMethods: number;
  totalAjustesAllMethods: number;
  /** Suma neta recaudada del turno en TODOS los medios de pago (Efectivo + Transferencia + Crédito + Débito + QR + Otros) */
  totalNetoRecaudado: number;
  /** Fondo inicial + Total Neto Recaudado de todos los medios */
  totalGeneralConsolidado: number;
  // Arqueo físico de efectivo en cajón
  cashIngresos: number;
  cashEgresos: number;
  cashNeto: number;
  expectedCashInDrawer: number;
  countedCash: number | null;
  difference: number | null;
  /** Si el turno está cerrado (o con conteo ingresado): Fondo inicial + Total Neto Recaudado + Diferencia de arqueo */
  totalGeneralReal: number | null;
  // Total no-efectivo (Transferencia + Crédito + Débito + QR + Otros)
  totalNonCashNeto: number;
}

export interface CashMovementLike {
  id?: string;
  cashRegisterId?: string;
  movementType?: string;
  amount?: number;
  paymentMethod?: string;
  concept?: string;
  referenceNumber?: string | null;
  status?: string | null;
  performedBy?: string | null;
  historicalPerformedByName?: string | null;
  annulledReason?: string | null;
  annulledAt?: string | Date | null;
  createdAt?: string | Date | null;
}

export const CASH_PAYMENT_METHOD_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'EFECTIVO', label: 'Efectivo (₲)' },
  { value: 'TRANSFERENCIA_SIPAP', label: 'Transferencia Bancaria (SIPAP)' },
  { value: 'TARJETA_CREDITO', label: 'Tarjeta de Crédito' },
  { value: 'TARJETA_DEBITO', label: 'Tarjeta de Débito' },
  { value: 'QR_BANCARIO', label: 'Pago con QR Bancario' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'OTRO', label: 'Otro medio' },
];

export const ALLOWED_CASH_PAYMENT_METHODS = new Set<string>([
  'EFECTIVO',
  'TRANSFERENCIA_SIPAP',
  'TARJETA_CREDITO',
  'TARJETA_DEBITO',
  'QR_BANCARIO',
  'CHEQUE',
  'OTRO',
]);

const METHOD_META: Array<{
  key: CashMethodBucketKey;
  label: string;
  shortLabel: string;
  isCashDrawer: boolean;
}> = [
  { key: 'EFECTIVO', label: 'Efectivo (Cajón)', shortLabel: 'Efectivo', isCashDrawer: true },
  {
    key: 'TRANSFERENCIA_SIPAP',
    label: 'Transferencia Bancaria (SIPAP)',
    shortLabel: 'Transferencia',
    isCashDrawer: false,
  },
  {
    key: 'TARJETA_CREDITO',
    label: 'Tarjeta de Crédito',
    shortLabel: 'T. Crédito',
    isCashDrawer: false,
  },
  {
    key: 'TARJETA_DEBITO',
    label: 'Tarjeta de Débito',
    shortLabel: 'T. Débito',
    isCashDrawer: false,
  },
  {
    key: 'QR_BANCARIO',
    label: 'Pago QR Bancario',
    shortLabel: 'QR Bancario',
    isCashDrawer: false,
  },
  {
    key: 'OTROS',
    label: 'Otros Medios (Cheque / Otros)',
    shortLabel: 'Otros',
    isCashDrawer: false,
  },
];

export function isCashMovementAnnulled(movement: CashMovementLike | null | undefined): boolean {
  if (!movement) return false;
  return String(movement.status || 'ACTIVO').trim().toUpperCase() === 'ANULADO';
}

export function normalizePaymentMethodBucket(method: string | null | undefined): CashMethodBucketKey {
  const m = String(method || '').trim().toUpperCase();
  if (m === 'EFECTIVO') return 'EFECTIVO';
  if (m === 'TRANSFERENCIA_SIPAP' || m === 'TRANSFERENCIA') return 'TRANSFERENCIA_SIPAP';
  if (m === 'TARJETA_CREDITO') return 'TARJETA_CREDITO';
  if (m === 'TARJETA_DEBITO') return 'TARJETA_DEBITO';
  if (m === 'QR_BANCARIO' || m === 'QR') return 'QR_BANCARIO';
  return 'OTROS';
}

export function formatPaymentMethodLabel(method: string | null | undefined): string {
  const m = String(method || '').trim().toUpperCase();
  switch (m) {
    case 'EFECTIVO':
      return 'Efectivo';
    case 'TRANSFERENCIA_SIPAP':
    case 'TRANSFERENCIA':
      return 'Transferencia SIPAP';
    case 'TARJETA_CREDITO':
      return 'Tarjeta de Crédito';
    case 'TARJETA_DEBITO':
      return 'Tarjeta de Débito';
    case 'QR_BANCARIO':
    case 'QR':
      return 'QR Bancario';
    case 'CHEQUE':
      return 'Cheque';
    case 'OTRO':
      return 'Otro';
    default:
      return m ? m.replace(/_/g, ' ') : 'Sin especificar';
  }
}

export function computeCashRegisterArqueo(params: {
  openingAmount: number;
  movements: CashMovementLike[];
  countedCash?: number | null;
}): CashClosureArqueoSummary {
  const openingAmount = Math.round(Number(params.openingAmount || 0));
  const movements = Array.isArray(params.movements) ? params.movements : [];

  const byMethod: Record<CashMethodBucketKey, CashMethodBreakdownRow> = {} as Record<
    CashMethodBucketKey,
    CashMethodBreakdownRow
  >;

  for (const meta of METHOD_META) {
    byMethod[meta.key] = {
      key: meta.key,
      label: meta.label,
      shortLabel: meta.shortLabel,
      ingresos: 0,
      egresos: 0,
      ajustes: 0,
      neto: 0,
      count: 0,
      isCashDrawer: meta.isCashDrawer,
    };
  }

  let activeCount = 0;
  let annulledCount = 0;
  let annulledTotalAmount = 0;
  let totalIngresosAllMethods = 0;
  let totalEgresosAllMethods = 0;
  let totalAjustesAllMethods = 0;

  for (const mov of movements) {
    const amt = Math.round(Number(mov?.amount || 0));
    if (isCashMovementAnnulled(mov)) {
      annulledCount += 1;
      annulledTotalAmount += amt;
      continue;
    }

    activeCount += 1;
    const bucketKey = normalizePaymentMethodBucket(mov?.paymentMethod);
    const row = byMethod[bucketKey];
    const movType = String(mov?.movementType || 'INGRESO').trim().toUpperCase();

    row.count += 1;
    if (movType === 'INGRESO') {
      row.ingresos += amt;
      totalIngresosAllMethods += amt;
    } else if (movType === 'EGRESO') {
      row.egresos += amt;
      totalEgresosAllMethods += amt;
    } else if (movType === 'AJUSTE') {
      // Mantiene paridad con el comportamiento previo de caja: AJUSTE queda trazado en contador sin alterar ingresos/egresos base
      row.ajustes += amt;
      totalAjustesAllMethods += amt;
    }
    row.neto = row.ingresos - row.egresos;
  }

  const methods = METHOD_META.map((meta) => byMethod[meta.key]);
  const cashRow = byMethod.EFECTIVO;
  const cashIngresos = cashRow.ingresos;
  const cashEgresos = cashRow.egresos;
  const cashNeto = cashRow.neto;
  const expectedCashInDrawer = openingAmount + cashIngresos - cashEgresos;

  const totalNetoRecaudado = totalIngresosAllMethods - totalEgresosAllMethods;
  const totalGeneralConsolidado = openingAmount + totalNetoRecaudado;
  const totalNonCashNeto = totalNetoRecaudado - cashNeto;

  const hasCounted =
    params.countedCash !== undefined &&
    params.countedCash !== null &&
    Number.isFinite(Number(params.countedCash));
  const countedCash = hasCounted ? Math.round(Number(params.countedCash)) : null;
  const difference = countedCash !== null ? countedCash - expectedCashInDrawer : null;
  const totalGeneralReal = difference !== null ? totalGeneralConsolidado + difference : null;

  return {
    openingAmount,
    methods,
    byMethod,
    activeCount,
    annulledCount,
    annulledTotalAmount,
    totalIngresosAllMethods,
    totalEgresosAllMethods,
    totalAjustesAllMethods,
    totalNetoRecaudado,
    totalGeneralConsolidado,
    cashIngresos,
    cashEgresos,
    cashNeto,
    expectedCashInDrawer,
    countedCash,
    difference,
    totalGeneralReal,
    totalNonCashNeto,
  };
}

/**
 * Neutraliza inyección de fórmulas en celdas CSV (Excel/LibreOffice/Sheets).
 */
export function escapeCsvCell(rawValue: string | number | null | undefined): string {
  const str = rawValue === null || rawValue === undefined ? '' : String(rawValue);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  const escaped = safe.replace(/"/g, '""');
  return `"${escaped}"`;
}

export interface CashClosureCsvRow {
  fechaHora: string;
  tipo: string;
  estado: string;
  medioPago: string;
  concepto: string;
  referencia: string;
  responsable: string;
  montoPyg: number;
  motivoAnulacion?: string;
}

export function buildCashClosureCsv(params: {
  clinicName: string;
  branchName: string;
  shiftPeriod: string;
  summary: CashClosureArqueoSummary;
  rows: CashClosureCsvRow[];
}): string {
  const lines: string[] = [];
  lines.push([escapeCsvCell('ARQUEO Y CIERRE DE CAJA'), escapeCsvCell(params.clinicName)].join(';'));
  lines.push([escapeCsvCell('Sucursal'), escapeCsvCell(params.branchName)].join(';'));
  lines.push([escapeCsvCell('Turno'), escapeCsvCell(params.shiftPeriod)].join(';'));
  lines.push('');

  lines.push(
    [
      escapeCsvCell('Medio de Pago'),
      escapeCsvCell('Operaciones'),
      escapeCsvCell('Ingresos (PYG)'),
      escapeCsvCell('Egresos (PYG)'),
      escapeCsvCell('Neto (PYG)'),
    ].join(';')
  );
  for (const m of params.summary.methods) {
    if (m.key === 'OTROS' && m.count === 0) continue;
    lines.push(
      [
        escapeCsvCell(m.label),
        escapeCsvCell(m.count),
        escapeCsvCell(m.ingresos),
        escapeCsvCell(m.egresos),
        escapeCsvCell(m.neto),
      ].join(';')
    );
  }
  lines.push(
    [
      escapeCsvCell('TOTAL RECAUDADO NETO (TODOS LOS MEDIOS)'),
      escapeCsvCell(params.summary.activeCount),
      escapeCsvCell(params.summary.totalIngresosAllMethods),
      escapeCsvCell(params.summary.totalEgresosAllMethods),
      escapeCsvCell(params.summary.totalNetoRecaudado),
    ].join(';')
  );
  lines.push(
    [escapeCsvCell('Fondo Inicial de Apertura'), '', '', '', escapeCsvCell(params.summary.openingAmount)].join(';')
  );
  lines.push(
    [
      escapeCsvCell('TOTAL GENERAL CONSOLIDADO (FONDO + TODOS LOS MEDIOS)'),
      '',
      '',
      '',
      escapeCsvCell(params.summary.totalGeneralConsolidado),
    ].join(';')
  );
  lines.push(
    [
      escapeCsvCell('Efectivo Esperado en Cajón'),
      '',
      '',
      '',
      escapeCsvCell(params.summary.expectedCashInDrawer),
    ].join(';')
  );
  if (params.summary.countedCash !== null) {
    lines.push(
      [
        escapeCsvCell('Efectivo Físico Contado'),
        '',
        '',
        '',
        escapeCsvCell(params.summary.countedCash),
      ].join(';')
    );
    lines.push(
      [
        escapeCsvCell('Diferencia de Arqueo (Efectivo)'),
        '',
        '',
        '',
        escapeCsvCell(params.summary.difference ?? 0),
      ].join(';')
    );
  }

  lines.push('');
  lines.push(
    [
      escapeCsvCell('Fecha y Hora'),
      escapeCsvCell('Tipo'),
      escapeCsvCell('Estado'),
      escapeCsvCell('Medio de Pago'),
      escapeCsvCell('Concepto'),
      escapeCsvCell('Referencia / Recibo'),
      escapeCsvCell('Responsable'),
      escapeCsvCell('Monto (PYG)'),
      escapeCsvCell('Motivo Anulación'),
    ].join(';')
  );
  for (const r of params.rows) {
    lines.push(
      [
        escapeCsvCell(r.fechaHora),
        escapeCsvCell(r.tipo),
        escapeCsvCell(r.estado),
        escapeCsvCell(r.medioPago),
        escapeCsvCell(r.concepto),
        escapeCsvCell(r.referencia),
        escapeCsvCell(r.responsable),
        escapeCsvCell(r.montoPyg),
        escapeCsvCell(r.motivoAnulacion || ''),
      ].join(';')
    );
  }

  return '\uFEFF' + lines.join('\r\n');
}
