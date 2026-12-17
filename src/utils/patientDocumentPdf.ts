import { jsPDF } from 'jspdf';
import {
  PatientQuotePublicDTO,
  PatientReceiptPublicDTO,
} from './patientDocumentSanitizer.ts';

/**
 * Estándar Unificado de PDF "Ahorro de Tinta" (OdontoPro).
 *
 * Principios obligatorios:
 * - Fondo de papel 100% blanco puro (#FFFFFF): cero franjas oscuras, cero cajas rellenas de color,
 *   cero encabezados de tabla con relleno sólido y cero badges oscuros.
 * - Paleta monocromática sobria de alta legibilidad:
 *   - Texto principal y montos: #111827
 *   - Etiquetas y metadatos:    #4B5563
 *   - Líneas divisorias finas:  #D1D5DB
 *   - Reglas de encabezado:     #1F2937 (1.5px / 0.55mm)
 * - Formatos:
 *   - Presupuestos y reportes: A4 limpio (210 x 297 mm)
 *   - Recibos de Pago: Media hoja A5 por defecto (148 x 210 mm) o Ticket térmico 80mm.
 */
export const INK_SAVING_PDF_PALETTE = {
  backgroundHex: '#FFFFFF',
  textPrimaryHex: '#111827',
  textSecondaryHex: '#4B5563',
  borderHairlineHex: '#D1D5DB',
  ruleStrongHex: '#1F2937',
  textPrimaryRgb: [17, 24, 39] as [number, number, number], // #111827
  textSecondaryRgb: [75, 85, 99] as [number, number, number], // #4B5563
  borderHairlineRgb: [209, 213, 219] as [number, number, number], // #D1D5DB
  ruleStrongRgb: [31, 41, 55] as [number, number, number], // #1F2937
} as const;

export type ReceiptPdfFormat = 'A5' | 'TICKET_80MM';

export interface PatientPdfOptions {
  logoDataUrl?: string | null;
}

export interface ReceiptPdfOptions extends PatientPdfOptions {
  format?: ReceiptPdfFormat;
}

const COLOR_PRIMARY = INK_SAVING_PDF_PALETTE.textPrimaryRgb;
const COLOR_SECONDARY = INK_SAVING_PDF_PALETTE.textSecondaryRgb;
const COLOR_BORDER = INK_SAVING_PDF_PALETTE.borderHairlineRgb;
const COLOR_RULE = INK_SAVING_PDF_PALETTE.ruleStrongRgb;

/**
 * Normaliza texto para la fuente vectorial Helvetica (WinAnsi) de jsPDF,
 * reemplazando el símbolo ₲ por "Gs." y caracteres tipográficos por equivalentes seguros.
 */
function toPdfSafeText(input: string | null | undefined): string {
  return String(input || '')
    .replace(/₲/g, 'Gs.')
    .replace(/[—–]/g, '-')
    .replace(/[•·]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeFilenameSegment(raw: string | null | undefined, fallback: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

/**
 * Inserta opcionalmente un logotipo compacto (altura máx. 12mm ~ 45px) sobre fondo blanco puro.
 * Devuelve el ancho reservado en mm (0 si no hay logo válido).
 */
function tryDrawCompactLogo(
  doc: jsPDF,
  logoDataUrl: string | null | undefined,
  x: number,
  y: number,
  maxHeightMm = 12,
  maxWidthMm = 28
): number {
  if (!logoDataUrl || typeof logoDataUrl !== 'string') return 0;
  const trimmed = logoDataUrl.trim();
  const match = trimmed.match(/^data:image\/(png|jpeg|jpg);base64,/i);
  if (!match) return 0;
  const fmt = match[1].toUpperCase() === 'PNG' ? 'PNG' : 'JPEG';
  try {
    const props = doc.getImageProperties(trimmed);
    const ratio = props.width > 0 && props.height > 0 ? props.width / props.height : 1;
    let drawH = maxHeightMm;
    let drawW = drawH * ratio;
    if (drawW > maxWidthMm) {
      drawW = maxWidthMm;
      drawH = drawW / ratio;
    }
    doc.addImage(trimmed, fmt, x, y, drawW, drawH);
    return drawW + 4;
  } catch {
    return 0;
  }
}

function drawInkSavingLetterhead(
  doc: jsPDF,
  params: {
    pageW: number;
    marginX: number;
    topY: number;
    clinicName: string;
    clinicAddress: string;
    clinicContactLine: string;
    docTitle: string;
    docNumber: string;
    dateLines: string[];
    logoDataUrl?: string | null;
    compact?: boolean;
  }
): number {
  const { pageW, marginX, topY, compact = false } = params;
  const contentW = pageW - marginX * 2;
  const rightBoxW = compact ? 50 : 64;
  const rightBoxX = pageW - marginX - rightBoxW;

  const logoOffsetX = tryDrawCompactLogo(
    doc,
    params.logoDataUrl,
    marginX,
    topY,
    compact ? 10 : 12,
    compact ? 22 : 28
  );
  const leftTextX = marginX + logoOffsetX;
  const leftMaxW = Math.max(36, contentW - rightBoxW - logoOffsetX - 6);

  // Izquierda: Membrete comercial sobre blanco puro
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(compact ? 13 : 16);
  doc.setTextColor(...COLOR_PRIMARY);
  const clinicNameLines = doc.splitTextToSize(toPdfSafeText(params.clinicName), leftMaxW);
  doc.text(clinicNameLines, leftTextX, topY + (compact ? 4 : 4.5));

  let leftY = topY + (compact ? 4 : 4.5) + clinicNameLines.length * (compact ? 4.6 : 5.6) + 0.8;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(compact ? 7.6 : 8.6);
  doc.setTextColor(...COLOR_SECONDARY);

  if (params.clinicAddress) {
    const addrLines = doc.splitTextToSize(toPdfSafeText(params.clinicAddress), leftMaxW);
    doc.text(addrLines, leftTextX, leftY);
    leftY += addrLines.length * (compact ? 3.5 : 4.0) + 0.5;
  }

  if (params.clinicContactLine) {
    const contactLines = doc.splitTextToSize(toPdfSafeText(params.clinicContactLine), leftMaxW);
    doc.text(contactLines, leftTextX, leftY);
    leftY += contactLines.length * (compact ? 3.5 : 4.0);
  }

  // Derecha: Recuadro outline limpio (solo borde 1px, interior 100% blanco)
  const boxHeight = Math.max(compact ? 17 : 20, (compact ? 10 : 11.5) + params.dateLines.length * (compact ? 3.6 : 4.1));
  doc.setDrawColor(...COLOR_BORDER);
  doc.setLineWidth(0.3);
  doc.roundedRect(rightBoxX, topY - 1, rightBoxW, boxHeight, 1.2, 1.2, 'S');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(compact ? 6.8 : 7.5);
  doc.setTextColor(...COLOR_SECONDARY);
  doc.text(toPdfSafeText(params.docTitle).toUpperCase(), rightBoxX + 3.2, topY + 3.8);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(compact ? 9.5 : 11);
  doc.setTextColor(...COLOR_PRIMARY);
  doc.text(toPdfSafeText(params.docNumber), rightBoxX + 3.2, topY + (compact ? 8.5 : 9.6));

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(compact ? 7.2 : 8.0);
  doc.setTextColor(...COLOR_SECONDARY);
  let dateY = topY + (compact ? 12.6 : 14.3);
  for (const line of params.dateLines) {
    doc.text(toPdfSafeText(line), rightBoxX + 3.2, dateY, { maxWidth: rightBoxW - 6 });
    dateY += compact ? 3.6 : 4.1;
  }

  // Regla separadora sobria 1.5px (#1F2937)
  const dividerY = Math.max(leftY + 3, topY - 1 + boxHeight + 3.5);
  doc.setDrawColor(...COLOR_RULE);
  doc.setLineWidth(0.55);
  doc.line(marginX, dividerY, pageW - marginX, dividerY);

  return dividerY + (compact ? 4.5 : 6);
}

function drawInkSavingFooter(
  doc: jsPDF,
  params: {
    pageW: number;
    pageH: number;
    marginX: number;
    clinicName: string;
    clinicAddress: string;
    clinicContactLine: string;
    note?: string | null;
    compact?: boolean;
  }
) {
  const { pageW, pageH, marginX, compact = false } = params;
  const contentW = pageW - marginX * 2;
  const totalPages = doc.getNumberOfPages();
  const contactSummary = [params.clinicName, params.clinicAddress, params.clinicContactLine]
    .filter(Boolean)
    .map(toPdfSafeText)
    .join('  |  ');

  for (let page = 1; page <= totalPages; page += 1) {
    doc.setPage(page);
    const footerLineY = pageH - (compact ? 13.5 : 16);
    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.28);
    doc.line(marginX, footerLineY, pageW - marginX, footerLineY);

    if (params.note) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(compact ? 6.8 : 7.4);
      doc.setTextColor(...COLOR_SECONDARY);
      doc.text(toPdfSafeText(params.note), marginX, footerLineY + (compact ? 3.8 : 4.4), {
        maxWidth: contentW,
      });
    }

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(compact ? 6.8 : 7.4);
    doc.setTextColor(...COLOR_SECONDARY);
    const infoY = params.note ? footerLineY + (compact ? 7.6 : 8.4) : footerLineY + 4.8;
    doc.text(contactSummary, marginX, infoY, { maxWidth: contentW - 18 });

    if (totalPages > 1) {
      doc.text(`Pág. ${page} de ${totalPages}`, pageW - marginX, infoY, { align: 'right' });
    }
  }
}

/**
 * Genera el documento PDF A4 vectorial en estándar Ahorro de Tinta para Presupuesto Odontológico.
 * Fondo 100% blanco puro, cero rellenos oscuros, cero URL del sistema y 1 copia exacta.
 */
export function buildPatientQuotePdfDocument(
  dto: PatientQuotePublicDTO,
  options?: PatientPdfOptions
): jsPDF {
  const pageW = 210;
  const pageH = 297;
  const marginX = 16;
  const contentW = pageW - marginX * 2;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.setProperties({
    title: `Presupuesto ${dto.quoteNumber}`,
    subject: 'Presupuesto Odontológico',
    author: dto.clinicCommercialName,
  });

  let y = drawInkSavingLetterhead(doc, {
    pageW,
    marginX,
    topY: 13,
    clinicName: dto.clinicCommercialName,
    clinicAddress: dto.clinicAddress,
    clinicContactLine: dto.clinicContactLine,
    docTitle: 'Presupuesto Odontológico',
    docNumber: dto.quoteNumber,
    dateLines: [
      `Fecha de emisión: ${dto.dateLabel}`,
      `Válido hasta: ${dto.validUntilLabel}`,
    ],
    logoDataUrl: options?.logoDataUrl,
  });

  // Bloque de datos del paciente y profesional (solo contornos finos, interior blanco)
  const colGap = 6;
  const colW = (contentW - colGap) / 2;
  const leftMetaLines: string[] = [];
  if (dto.patientDocument) leftMetaLines.push(`C.I. / RUC: ${dto.patientDocument}`);
  if (dto.patientPhoneDisplay) leftMetaLines.push(`Tel.: ${dto.patientPhoneDisplay}`);
  if (dto.patientCityDisplay) leftMetaLines.push(dto.patientCityDisplay);

  const rightMetaLines: string[] = [];
  if (dto.doctorLicense) rightMetaLines.push(`Reg. Prof.: ${dto.doctorLicense}`);
  if (dto.hasCoveragePlan && dto.coveragePlanName) {
    rightMetaLines.push(`Cobertura: ${dto.coveragePlanName}`);
  }

  const infoBoxH = Math.max(
    21,
    12.5 + Math.max(leftMetaLines.length, rightMetaLines.length) * 4.2 + 2
  );

  doc.setDrawColor(...COLOR_BORDER);
  doc.setLineWidth(0.3);
  doc.roundedRect(marginX, y, colW, infoBoxH, 1.2, 1.2, 'S');
  doc.roundedRect(marginX + colW + colGap, y, colW, infoBoxH, 1.2, 1.2, 'S');

  // Paciente
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.4);
  doc.setTextColor(...COLOR_SECONDARY);
  doc.text('PACIENTE', marginX + 3.5, y + 5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.2);
  doc.setTextColor(...COLOR_PRIMARY);
  doc.text(toPdfSafeText(dto.patientName), marginX + 3.5, y + 10.2, { maxWidth: colW - 7 });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.4);
  doc.setTextColor(...COLOR_SECONDARY);
  leftMetaLines.forEach((line, idx) => {
    doc.text(toPdfSafeText(line), marginX + 3.5, y + 14.8 + idx * 4.1, { maxWidth: colW - 7 });
  });

  // Profesional
  const rightColX = marginX + colW + colGap;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.4);
  doc.setTextColor(...COLOR_SECONDARY);
  doc.text('PROFESIONAL TRATANTE', rightColX + 3.5, y + 5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.2);
  doc.setTextColor(...COLOR_PRIMARY);
  doc.text(toPdfSafeText(dto.doctorName), rightColX + 3.5, y + 10.2, { maxWidth: colW - 7 });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.4);
  doc.setTextColor(...COLOR_SECONDARY);
  rightMetaLines.forEach((line, idx) => {
    doc.text(toPdfSafeText(line), rightColX + 3.5, y + 14.8 + idx * 4.1, { maxWidth: colW - 7 });
  });

  y += infoBoxH + 7;

  // Tabla de tratamientos: encabezado 100% transparente con línea 1.5px (#1F2937) arriba y abajo
  const drawTableHeader = (startY: number): number => {
    doc.setDrawColor(...COLOR_RULE);
    doc.setLineWidth(0.5);
    doc.line(marginX, startY, pageW - marginX, startY);
    doc.line(marginX, startY + 7.5, pageW - marginX, startY + 7.5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(...COLOR_PRIMARY);
    doc.text('PROCEDIMIENTO / TRATAMIENTO', marginX + 2, startY + 5);
    doc.text('PIEZA', marginX + 106, startY + 5, { align: 'center' });
    doc.text('CANT.', marginX + 122, startY + 5, { align: 'center' });
    doc.text('PRECIO UNIT.', marginX + 149, startY + 5, { align: 'right' });
    doc.text('SUBTOTAL', pageW - marginX - 2, startY + 5, { align: 'right' });
    return startY + 7.5;
  };

  y = drawTableHeader(y);

  const descMaxW = 92;
  const maxBodyY = pageH - 68;

  dto.items.forEach((item, index) => {
    const descLines = doc.splitTextToSize(toPdfSafeText(item.description), descMaxW);
    const planExtra = item.appliedPlanName ? 3.8 : 0;
    const rowH = Math.max(9.2, descLines.length * 4.2 + 4.6 + planExtra);

    if (y + rowH > maxBodyY && index > 0) {
      doc.addPage();
      y = 18;
      y = drawTableHeader(y);
    }

    // Separador fino #D1D5DB entre filas (sin relleno zebra)
    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.22);
    doc.line(marginX, y + rowH, pageW - marginX, y + rowH);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(...COLOR_PRIMARY);
    doc.text(descLines, marginX + 2, y + 5.1);

    if (item.appliedPlanName) {
      doc.setFontSize(7.5);
      doc.setTextColor(...COLOR_SECONDARY);
      doc.text(
        `Plan: ${toPdfSafeText(item.appliedPlanName)}`,
        marginX + 2,
        y + 5.1 + descLines.length * 4.2
      );
    }

    const midY = y + 5.2;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(...COLOR_SECONDARY);
    doc.text(item.toothNumber ? String(item.toothNumber) : '-', marginX + 106, midY, {
      align: 'center',
    });
    doc.text(String(item.quantity), marginX + 122, midY, { align: 'center' });
    doc.text(`Gs. ${item.unitPriceFormatted}`, marginX + 149, midY, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...COLOR_PRIMARY);
    doc.text(`Gs. ${item.subtotalFormatted}`, pageW - marginX - 2, midY, { align: 'right' });

    y += rowH;
  });

  y += 6;

  // Bloque de totales sobre fondo blanco (sin caja rellena)
  const totalsW = 78;
  const totalsX = pageW - marginX - totalsW;
  const totalsBoxH = dto.hasDiscount ? 24 : 12;

  if (y + totalsBoxH + 38 > pageH - 18) {
    doc.addPage();
    y = 20;
  }

  if (dto.hasDiscount) {
    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.3);
    doc.roundedRect(totalsX, y, totalsW, totalsBoxH, 1.2, 1.2, 'S');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.6);
    doc.setTextColor(...COLOR_SECONDARY);
    doc.text('Subtotal:', totalsX + 3.5, y + 5.6);
    doc.text(`Gs. ${dto.grossTotalFormatted}`, pageW - marginX - 3.5, y + 5.6, { align: 'right' });

    doc.text('Descuento:', totalsX + 3.5, y + 10.8);
    doc.text(`-Gs. ${dto.discountFormatted}`, pageW - marginX - 3.5, y + 10.8, {
      align: 'right',
    });

    doc.setDrawColor(...COLOR_RULE);
    doc.setLineWidth(0.45);
    doc.line(totalsX + 3, y + 14, pageW - marginX - 3, y + 14);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.2);
    doc.setTextColor(...COLOR_PRIMARY);
    doc.text('TOTAL PRESUPUESTADO', totalsX + 3.5, y + 20.4);
    doc.text(`Gs. ${dto.finalAmountFormatted}`, pageW - marginX - 3.5, y + 20.4, {
      align: 'right',
    });
  } else {
    doc.setDrawColor(...COLOR_RULE);
    doc.setLineWidth(0.5);
    doc.roundedRect(totalsX, y, totalsW, totalsBoxH, 1.2, 1.2, 'S');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(...COLOR_PRIMARY);
    doc.text('TOTAL PRESUPUESTADO', totalsX + 3.5, y + 7.6);
    doc.setFontSize(11);
    doc.text(`Gs. ${dto.finalAmountFormatted}`, pageW - marginX - 3.5, y + 7.6, {
      align: 'right',
    });
  }

  y += totalsBoxH + 8;

  // Condiciones y Observaciones (contorno fino, interior blanco)
  if (dto.notes) {
    const noteLines = doc.splitTextToSize(toPdfSafeText(dto.notes), contentW - 7);
    const noteBoxH = 9.5 + noteLines.length * 4.1;
    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.3);
    doc.roundedRect(marginX, y, contentW, noteBoxH, 1.2, 1.2, 'S');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.6);
    doc.setTextColor(...COLOR_SECONDARY);
    doc.text('OBSERVACIONES', marginX + 3.5, y + 5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.4);
    doc.setTextColor(...COLOR_PRIMARY);
    doc.text(noteLines, marginX + 3.5, y + 9.6);

    y += noteBoxH + 10;
  } else {
    y += 6;
  }

  // Bloque de firmas
  const sigY = Math.max(y + 12, pageH - 36);
  if (sigY < pageH - 22) {
    const sigW = 68;
    doc.setDrawColor(...COLOR_SECONDARY);
    doc.setLineWidth(0.3);
    doc.line(marginX + 6, sigY, marginX + 6 + sigW, sigY);
    doc.line(pageW - marginX - 6 - sigW, sigY, pageW - marginX - 6, sigY);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...COLOR_SECONDARY);
    doc.text(toPdfSafeText(dto.doctorName), marginX + 6 + sigW / 2, sigY + 4.4, {
      align: 'center',
    });
    doc.text('Conformidad del Paciente', pageW - marginX - 6 - sigW / 2, sigY + 4.4, {
      align: 'center',
    });
  }

  drawInkSavingFooter(doc, {
    pageW,
    pageH,
    marginX,
    clinicName: dto.clinicCommercialName,
    clinicAddress: dto.clinicAddress,
    clinicContactLine: dto.clinicContactLine,
    note: 'Presupuesto referencial sujeto a evaluación clínica. Los valores expresados corresponden a Guaraníes (PYG).',
  });

  return doc;
}

export function downloadPatientQuotePdf(
  dto: PatientQuotePublicDTO,
  options?: PatientPdfOptions
): string {
  const doc = buildPatientQuotePdfDocument(dto, options);
  const filename = `Presupuesto_${sanitizeFilenameSegment(dto.quoteNumber, 'OdontoPro')}.pdf`;
  doc.save(filename);
  return filename;
}

/**
 * Recibo de Pago en formato Media Hoja A5 (148 x 210 mm) — Estándar Ahorro de Tinta.
 */
function buildPatientReceiptA5Document(
  dto: PatientReceiptPublicDTO,
  options?: PatientPdfOptions
): jsPDF {
  const pageW = 148;
  const pageH = 210;
  const marginX = 11;
  const contentW = pageW - marginX * 2;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a5' });
  doc.setProperties({
    title: `Recibo ${dto.receiptNumber}`,
    subject: 'Recibo de Pago (A5)',
    author: dto.clinicCommercialName,
  });

  let y = drawInkSavingLetterhead(doc, {
    pageW,
    marginX,
    topY: 10,
    clinicName: dto.clinicCommercialName,
    clinicAddress: dto.clinicAddress,
    clinicContactLine: dto.clinicContactLine,
    docTitle: 'Recibo de Pago',
    docNumber: dto.receiptNumber,
    dateLines: [`Fecha: ${dto.dateTimeLabel}`],
    logoDataUrl: options?.logoDataUrl,
    compact: true,
  });

  // Bloque de monto recibido (solo borde limpio, interior 100% blanco)
  const wordsLines = doc.splitTextToSize(`SON: ${toPdfSafeText(dto.amountInWords)}`, contentW - 8);
  const annulExtra = dto.isAnnulled && dto.annulledReason ? 5 : 0;
  const amountBoxH = 15.5 + wordsLines.length * 3.8 + annulExtra;

  doc.setDrawColor(...COLOR_RULE);
  doc.setLineWidth(dto.isAnnulled ? 0.65 : 0.45);
  doc.roundedRect(marginX, y, contentW, amountBoxH, 1.2, 1.2, 'S');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...COLOR_SECONDARY);
  doc.text(
    dto.isAnnulled ? 'COMPROBANTE ANULADO - VALOR REVERTIDO' : 'MONTO RECIBIDO',
    marginX + 4,
    y + 5.5
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14.5);
  doc.setTextColor(...COLOR_PRIMARY);
  doc.text(`Gs. ${dto.amountFormatted}`, pageW - marginX - 4, y + 8.2, { align: 'right' });

  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.8);
  doc.setTextColor(...COLOR_SECONDARY);
  doc.text(wordsLines, marginX + 4, y + 12.6);

  if (dto.isAnnulled && dto.annulledReason) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.6);
    doc.setTextColor(...COLOR_PRIMARY);
    doc.text(
      `Motivo: ${toPdfSafeText(dto.annulledReason)}`,
      marginX + 4,
      y + 13.2 + wordsLines.length * 3.8
    );
  }

  y += amountBoxH + 6;

  // Tabla de detalle del recibo (fondo blanco puro, solo líneas divisorias finas #D1D5DB)
  const rows: Array<{ label: string; value: string; bold?: boolean }> = [
    { label: 'Recibimos de', value: dto.patientName, bold: true },
  ];
  if (dto.patientDocument) {
    rows.push({ label: 'C.I. / RUC', value: dto.patientDocument });
  }
  rows.push({ label: 'En concepto de', value: dto.concept });
  if (dto.installmentSummary) {
    rows.push({ label: 'Cuota / Plan', value: dto.installmentSummary });
  }
  rows.push({ label: 'Medio de pago', value: dto.paymentMethodLabel });
  if (dto.externalInvoiceRef) {
    rows.push({ label: 'Factura de referencia', value: dto.externalInvoiceRef });
  }
  if (dto.pendingBalance !== null && dto.pendingBalance > 0 && dto.pendingBalanceFormatted) {
    rows.push({
      label: 'Saldo pendiente',
      value: `Gs. ${dto.pendingBalanceFormatted}`,
      bold: true,
    });
  }
  if (dto.observation) {
    rows.push({
      label: 'Observación',
      value: dto.observation,
    });
  }

  const labelColW = 36;
  const valueColW = contentW - labelColW - 6;

  // Regla superior de bloque de detalle
  doc.setDrawColor(...COLOR_RULE);
  doc.setLineWidth(0.45);
  doc.line(marginX, y, pageW - marginX, y);

  rows.forEach((row) => {
    const valLines = doc.splitTextToSize(toPdfSafeText(row.value), valueColW);
    const rowH = Math.max(8.2, valLines.length * 4.0 + 4.2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(...COLOR_SECONDARY);
    doc.text(toPdfSafeText(row.label), marginX + 2, y + 5.2);

    doc.setFont('helvetica', row.bold ? 'bold' : 'normal');
    doc.setFontSize(8.6);
    doc.setTextColor(...COLOR_PRIMARY);
    doc.text(valLines, marginX + labelColW + 2, y + 5.2);

    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.24);
    doc.line(marginX, y + rowH, pageW - marginX, y + rowH);

    y += rowH;
  });

  // Firmas limpias (sin exponer funcionario interno)
  const sigY = Math.min(pageH - 25, Math.max(y + 18, 162));
  const sigW = 50;
  doc.setDrawColor(...COLOR_SECONDARY);
  doc.setLineWidth(0.28);
  doc.line(marginX + 4, sigY, marginX + 4 + sigW, sigY);
  doc.line(pageW - marginX - 4 - sigW, sigY, pageW - marginX - 4, sigY);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.4);
  doc.setTextColor(...COLOR_SECONDARY);
  doc.text(`Administración / Caja`, marginX + 4 + sigW / 2, sigY + 4, { align: 'center' });
  doc.text('Firma del Pagador', pageW - marginX - 4 - sigW / 2, sigY + 4, { align: 'center' });

  drawInkSavingFooter(doc, {
    pageW,
    pageH,
    marginX,
    clinicName: dto.clinicCommercialName,
    clinicAddress: dto.clinicAddress,
    clinicContactLine: dto.clinicContactLine,
    note: dto.disclaimer,
    compact: true,
  });

  return doc;
}

/**
 * Recibo de Pago en formato Ticket Térmico 80mm — Estándar Ahorro de Tinta.
 */
function buildPatientReceiptTicket80mmDocument(
  dto: PatientReceiptPublicDTO,
  options?: PatientPdfOptions
): jsPDF {
  const pageW = 80;
  const marginX = 5;
  const contentW = pageW - marginX * 2;
  const pageH = 190;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [pageW, pageH] });
  doc.setProperties({
    title: `Ticket Recibo ${dto.receiptNumber}`,
    subject: 'Recibo de Pago (Ticket 80mm)',
    author: dto.clinicCommercialName,
  });

  let y = 8;

  // Logo compacto opcional centrado
  if (options?.logoDataUrl) {
    const drawnW = tryDrawCompactLogo(doc, options.logoDataUrl, (pageW - 22) / 2, y, 10, 22);
    if (drawnW > 0) y += 12;
  }

  // Encabezado comercial centrado sobre fondo blanco
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...COLOR_PRIMARY);
  const clinicLines = doc.splitTextToSize(toPdfSafeText(dto.clinicCommercialName), contentW);
  doc.text(clinicLines, pageW / 2, y, { align: 'center' });
  y += clinicLines.length * 4.5 + 1;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.setTextColor(...COLOR_SECONDARY);
  if (dto.clinicAddress) {
    const addrLines = doc.splitTextToSize(toPdfSafeText(dto.clinicAddress), contentW);
    doc.text(addrLines, pageW / 2, y, { align: 'center' });
    y += addrLines.length * 3.2 + 0.5;
  }
  if (dto.clinicContactLine) {
    const contactLines = doc.splitTextToSize(toPdfSafeText(dto.clinicContactLine), contentW);
    doc.text(contactLines, pageW / 2, y, { align: 'center' });
    y += contactLines.length * 3.2 + 1;
  }

  // Separador sólido 1.5px (#1F2937)
  doc.setDrawColor(...COLOR_RULE);
  doc.setLineWidth(0.45);
  doc.line(marginX, y, pageW - marginX, y);
  y += 4.5;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...COLOR_PRIMARY);
  doc.text(dto.isAnnulled ? 'RECIBO ANULADO' : 'RECIBO DE PAGO', pageW / 2, y, { align: 'center' });
  y += 4.2;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(toPdfSafeText(dto.receiptNumber), pageW / 2, y, { align: 'center' });
  y += 3.8;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.4);
  doc.setTextColor(...COLOR_SECONDARY);
  doc.text(`Fecha: ${toPdfSafeText(dto.dateTimeLabel)}`, pageW / 2, y, { align: 'center' });
  y += 4;

  doc.setDrawColor(...COLOR_BORDER);
  doc.setLineWidth(0.28);
  doc.line(marginX, y, pageW - marginX, y);
  y += 4.5;

  // Monto destacado sobre blanco
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(...COLOR_PRIMARY);
  doc.text(`Gs. ${dto.amountFormatted}`, pageW / 2, y, { align: 'center' });
  y += 4.5;

  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.2);
  doc.setTextColor(...COLOR_SECONDARY);
  const wordsLines = doc.splitTextToSize(`Son: ${toPdfSafeText(dto.amountInWords)}`, contentW);
  doc.text(wordsLines, pageW / 2, y, { align: 'center' });
  y += wordsLines.length * 3.3 + 2.5;

  if (dto.isAnnulled && dto.annulledReason) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(...COLOR_PRIMARY);
    const reasonLines = doc.splitTextToSize(`Motivo: ${toPdfSafeText(dto.annulledReason)}`, contentW);
    doc.text(reasonLines, pageW / 2, y, { align: 'center' });
    y += reasonLines.length * 3.3 + 2;
  }

  doc.setDrawColor(...COLOR_BORDER);
  doc.setLineWidth(0.28);
  doc.line(marginX, y, pageW - marginX, y);
  y += 4.5;

  // Detalles en formato vertical limpio
  const ticketFields: Array<{ label: string; value: string; bold?: boolean }> = [
    { label: 'Paciente', value: dto.patientName, bold: true },
  ];
  if (dto.patientDocument) {
    ticketFields.push({ label: 'C.I. / RUC', value: dto.patientDocument });
  }
  ticketFields.push({ label: 'Concepto', value: dto.concept });
  if (dto.installmentSummary) {
    ticketFields.push({ label: 'Cuota / Plan', value: dto.installmentSummary });
  }
  ticketFields.push({ label: 'Medio de pago', value: dto.paymentMethodLabel });
  if (dto.externalInvoiceRef) {
    ticketFields.push({ label: 'Factura ref.', value: dto.externalInvoiceRef });
  }
  if (dto.pendingBalance !== null && dto.pendingBalance > 0 && dto.pendingBalanceFormatted) {
    ticketFields.push({
      label: 'Saldo pendiente',
      value: `Gs. ${dto.pendingBalanceFormatted}`,
      bold: true,
    });
  }
  if (dto.observation) {
    ticketFields.push({
      label: 'Observación',
      value: dto.observation,
    });
  }

  for (const field of ticketFields) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.1);
    doc.setTextColor(...COLOR_SECONDARY);
    doc.text(`${toPdfSafeText(field.label)}:`, marginX, y);
    y += 3.3;

    doc.setFont('helvetica', field.bold ? 'bold' : 'normal');
    doc.setFontSize(8.0);
    doc.setTextColor(...COLOR_PRIMARY);
    const valLines = doc.splitTextToSize(toPdfSafeText(field.value), contentW);
    doc.text(valLines, marginX, y);
    y += valLines.length * 3.5 + 2.2;
  }

  // Firma compacta + pie no fiscal
  y += 6;
  doc.setDrawColor(...COLOR_SECONDARY);
  doc.setLineWidth(0.25);
  doc.line(marginX + 10, y, pageW - marginX - 10, y);
  y += 3.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(...COLOR_SECONDARY);
  doc.text('Firma / Conformidad', pageW / 2, y, { align: 'center' });
  y += 5.5;

  doc.setDrawColor(...COLOR_BORDER);
  doc.line(marginX, y, pageW - marginX, y);
  y += 4;

  const discLines = doc.splitTextToSize(toPdfSafeText(dto.disclaimer), contentW);
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(6.6);
  doc.setTextColor(...COLOR_SECONDARY);
  doc.text(discLines, pageW / 2, y, { align: 'center' });

  return doc;
}

/**
 * Genera el documento PDF vectorial para un Recibo de Pago (solo DTO público) en estándar Ahorro de Tinta.
 * Por defecto genera Media Hoja A5 (`'A5'`), con soporte para Ticket térmico 80mm (`'TICKET_80MM'`).
 */
export function buildPatientReceiptPdfDocument(
  dto: PatientReceiptPublicDTO,
  options?: ReceiptPdfOptions
): jsPDF {
  const format: ReceiptPdfFormat = options?.format || 'A5';
  if (format === 'TICKET_80MM') {
    return buildPatientReceiptTicket80mmDocument(dto, options);
  }
  return buildPatientReceiptA5Document(dto, options);
}

export function downloadPatientReceiptPdf(
  dto: PatientReceiptPublicDTO,
  options?: ReceiptPdfOptions
): string {
  const format: ReceiptPdfFormat = options?.format || 'A5';
  const doc = buildPatientReceiptPdfDocument(dto, { ...options, format });
  const suffix = format === 'TICKET_80MM' ? '_80mm' : '_A5';
  const filename = `Recibo_${sanitizeFilenameSegment(dto.receiptNumber, 'OdontoPro')}${suffix}.pdf`;
  doc.save(filename);
  return filename;
}
