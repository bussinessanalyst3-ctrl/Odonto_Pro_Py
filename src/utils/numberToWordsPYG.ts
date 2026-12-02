/**
 * Utilidades puras para Recibos de Pago internos en Guaraníes (PYG):
 * - Conversión de monto entero en PYG a texto en español (monto en letras)
 * - Etiquetas legibles de medios de pago
 * - Generación de texto plano para compartir por WhatsApp
 */

const UNITS = [
  '',
  'UN',
  'DOS',
  'TRES',
  'CUATRO',
  'CINCO',
  'SEIS',
  'SIETE',
  'OCHO',
  'NUEVE',
];

const TEENS = [
  'DIEZ',
  'ONCE',
  'DOCE',
  'TRECE',
  'CATORCE',
  'QUINCE',
  'DIECISÉIS',
  'DIECISIETE',
  'DIECIOCHO',
  'DIECINUEVE',
];

const TWENTIES = [
  'VEINTE',
  'VEINTIÚN',
  'VEINTIDÓS',
  'VEINTITRÉS',
  'VEINTICUATRO',
  'VEINTICINCO',
  'VEINTISÉIS',
  'VEINTISIETE',
  'VEINTIOCHO',
  'VEINTINUEVE',
];

const TENS = [
  '',
  'DIEZ',
  'VEINTE',
  'TREINTA',
  'CUARENTA',
  'CINCUENTA',
  'SESENTA',
  'SETENTA',
  'OCHENTA',
  'NOVENTA',
];

const HUNDREDS = [
  '',
  'CIENTO',
  'DOSCIENTOS',
  'TRESCIENTOS',
  'CUATROCIENTOS',
  'QUINIENTOS',
  'SEISCIENTOS',
  'SETECIENTOS',
  'OCHOCIENTOS',
  'NOVECIENTOS',
];

function convertBelow1000(n: number): string {
  const num = Math.floor(n);
  if (num === 0) return '';
  if (num === 100) return 'CIEN';

  const parts: string[] = [];
  const h = Math.floor(num / 100);
  const rem = num % 100;

  if (h > 0) {
    parts.push(HUNDREDS[h]);
  }

  if (rem > 0) {
    if (rem < 10) {
      parts.push(UNITS[rem]);
    } else if (rem < 20) {
      parts.push(TEENS[rem - 10]);
    } else if (rem < 30) {
      parts.push(TWENTIES[rem - 20]);
    } else {
      const t = Math.floor(rem / 10);
      const u = rem % 10;
      parts.push(u > 0 ? `${TENS[t]} Y ${UNITS[u]}` : TENS[t]);
    }
  }

  return parts.join(' ');
}

function convertIntegerToSpanishWords(value: number): string {
  if (value === 0) return 'CERO';

  const parts: string[] = [];

  const billions = Math.floor(value / 1_000_000_000);
  const remAfterBillions = value % 1_000_000_000;
  const millions = Math.floor(remAfterBillions / 1_000_000);
  const remAfterMillions = remAfterBillions % 1_000_000;
  const thousands = Math.floor(remAfterMillions / 1_000);
  const rest = remAfterMillions % 1_000;

  if (billions > 0) {
    const billionsInThousandsOfMillions = billions;
    if (billionsInThousandsOfMillions === 1) {
      parts.push('MIL');
    } else {
      parts.push(`${convertBelow1000(billionsInThousandsOfMillions)} MIL`);
    }
    if (millions === 0) {
      parts.push('MILLONES');
    }
  }

  if (millions > 0) {
    if (millions === 1 && billions === 0) {
      parts.push('UN MILLÓN');
    } else {
      parts.push(`${convertBelow1000(millions)} MILLONES`);
    }
  }

  if (thousands > 0) {
    if (thousands === 1) {
      parts.push('MIL');
    } else {
      parts.push(`${convertBelow1000(thousands)} MIL`);
    }
  }

  if (rest > 0) {
    parts.push(convertBelow1000(rest));
  }

  return parts.join(' ').trim();
}

export function numberToWordsPYG(amount: number): string {
  const safeInt = Math.max(0, Math.round(Number(amount) || 0));
  if (safeInt === 0) return 'CERO GUARANÍES';
  if (safeInt === 1) return 'UN GUARANÍ';

  const words = convertIntegerToSpanishWords(safeInt);
  const isExactMillions = safeInt >= 1_000_000 && safeInt % 1_000_000 === 0;
  return isExactMillions ? `${words} DE GUARANÍES` : `${words} GUARANÍES`;
}

export function formatPaymentMethodLabel(method?: string | null): string {
  const key = String(method || '').trim().toUpperCase();
  switch (key) {
    case 'EFECTIVO':
      return 'Efectivo';
    case 'TRANSFERENCIA_SIPAP':
      return 'Transferencia bancaria (SIPAP)';
    case 'QR_BANCARIO':
    case 'QR':
      return 'Pago QR bancario';
    case 'TARJETA_DEBITO':
      return 'Tarjeta de débito';
    case 'TARJETA_CREDITO':
      return 'Tarjeta de crédito';
    case 'CHEQUE':
      return 'Cheque';
    default:
      return key ? key.replace(/_/g, ' ') : 'Efectivo';
  }
}

export const INTERNAL_RECEIPT_DISCLAIMER =
  'Comprobante de pago interno. No válido como factura.';

export interface ReceiptWhatsAppParams {
  orgLegalName?: string;
  taxId?: string;
  clinicPhone?: string;
  branchName?: string;
  branchAddress?: string;
  receiptNumber: string;
  dateTimeLabel: string;
  patientName: string;
  patientCode?: string | null;
  patientDocument?: string;
  treatmentCode?: string | null;
  concept: string;
  amount: number;
  paymentMethod: string;
  pendingBalance?: number | null;
  cashierName?: string;
  externalInvoiceNumber?: string | null;
  isAnnulled?: boolean;
  annulledReason?: string | null;
}

export function buildReceiptWhatsAppText(params: ReceiptWhatsAppParams): string {
  const intAmount = Math.round(Number(params.amount) || 0);
  const lines: string[] = [];

  lines.push('*RECIBO DE PAGO*');
  if (params.isAnnulled) {
    lines.push('ESTADO: ANULADO');
    if (params.annulledReason) {
      lines.push(`Motivo de anulación: ${params.annulledReason}`);
    }
  }
  if (params.orgLegalName) lines.push(params.orgLegalName);
  if (params.taxId) lines.push(`RUC: ${params.taxId}`);
  if (params.branchName) lines.push(`Sucursal: ${params.branchName}`);
  if (params.branchAddress) lines.push(`Dirección: ${params.branchAddress}`);
  if (params.clinicPhone) lines.push(`Tel.: ${params.clinicPhone}`);
  lines.push('------------------------------');
  lines.push(`N° de Recibo: ${params.receiptNumber}`);
  lines.push(`Fecha y hora: ${params.dateTimeLabel}`);
  lines.push(
    `Paciente: ${params.patientName || 'Paciente'}${
      params.patientCode ? ` (${params.patientCode})` : ''
    }`
  );
  if (params.patientDocument) lines.push(`C.I. / RUC: ${params.patientDocument}`);
  if (params.treatmentCode) lines.push(`Tratamiento: ${params.treatmentCode}`);
  lines.push(`Concepto: ${params.concept}`);
  lines.push(`Monto: ₲ ${intAmount.toLocaleString('es-PY')}`);
  lines.push(`Son: ${numberToWordsPYG(intAmount)}`);
  lines.push(`Medio de pago: ${formatPaymentMethodLabel(params.paymentMethod)}`);
  if (
    !params.isAnnulled &&
    params.pendingBalance !== undefined &&
    params.pendingBalance !== null &&
    Number.isFinite(params.pendingBalance)
  ) {
    const safeBal = Math.max(0, Math.round(params.pendingBalance));
    lines.push(
      safeBal > 0
        ? `Saldo pendiente: ₲ ${safeBal.toLocaleString('es-PY')}`
        : 'Saldo pendiente: ₲ 0 (Cancelado)'
    );
  }
  if (params.externalInvoiceNumber) {
    lines.push(`Factura externa ref.: ${params.externalInvoiceNumber}`);
  }
  if (params.cashierName) {
    lines.push(`Atendido por: ${params.cashierName}`);
  }
  lines.push('------------------------------');
  lines.push(INTERNAL_RECEIPT_DISCLAIMER);

  return lines.join('\n');
}
