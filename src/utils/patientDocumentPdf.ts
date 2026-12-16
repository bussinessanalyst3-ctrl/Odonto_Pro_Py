import { jsPDF } from 'jspdf';
import {
  PatientQuotePublicDTO,
  PatientReceiptPublicDTO,
} from './patientDocumentSanitizer.ts';

// Paleta institucional OdontoPro (RGB para jsPDF)
const COLOR_BRAND: [number, number, number] = [15, 92, 99]; // #0F5C63
const COLOR_BRAND_SOFT: [number, number, number] = [236, 245, 245]; // #ECF5F5
const COLOR_INK: [number, number, number] = [28, 31, 30]; // #1C1F1E
const COLOR_INK_SECONDARY: [number, number, number] = [82, 87, 85]; // #525755
const COLOR_INK_MUTED: [number, number, number] = [107, 112, 109]; // #6B706D
const COLOR_SURFACE_SUBTLE: [number, number, number] = [248, 247, 244]; // #F8F7F4
const COLOR_TABLE_HEAD: [number, number, number] = [242, 240, 235]; // #F2F0EB
const COLOR_BORDER: [number, number, number] = [226, 222, 213]; // #E2DED5
const COLOR_DANGER: [number, number, number] = [153, 27, 27]; // #991B1B
const COLOR_DANGER_BG: [number, number, number] = [254, 242, 242]; // #FEF2F2
const COLOR_DANGER_BORDER: [number, number, number] = [245, 194, 194]; // #F5C2C2

const PAGE_W = 210;
const PAGE_H = 297;
const MARGIN_X = 16;
const CONTENT_W = PAGE_W - MARGIN_X * 2;

/**
 * Normaliza texto para la fuente vectorial Helvetica (WinAnsi) de jsPDF,
 * reemplazando el símbolo ₲ por "Gs." y guiones tipográficos por equivalentes seguros.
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

function drawClinicLetterhead(
  doc: jsPDF,
  params: {
    clinicName: string;
    clinicAddress: string;
    clinicContactLine: string;
    docTitle: string;
    docNumber: string;
    dateLines: string[];
  }
): number {
  // Franja institucional superior discreta (2.5mm)
  doc.setFillColor(...COLOR_BRAND);
  doc.rect(0, 0, PAGE_W, 2.5, 'F');

  const topY = 14;
  const rightBoxW = 64;
  const rightBoxX = PAGE_W - MARGIN_X - rightBoxW;
  const leftMaxW = CONTENT_W - rightBoxW - 8;

  // Izquierda: Membrete comercial de la clínica
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(...COLOR_INK);
  const clinicNameLines = doc.splitTextToSize(toPdfSafeText(params.clinicName), leftMaxW);
  doc.text(clinicNameLines, MARGIN_X, topY + 4);

  let leftY = topY + 4 + clinicNameLines.length * 5.8 + 1;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...COLOR_INK_SECONDARY);

  if (params.clinicAddress) {
    const addrLines = doc.splitTextToSize(toPdfSafeText(params.clinicAddress), leftMaxW);
    doc.text(addrLines, MARGIN_X, leftY);
    leftY += addrLines.length * 4.2 + 0.5;
  }

  if (params.clinicContactLine) {
    const contactLines = doc.splitTextToSize(toPdfSafeText(params.clinicContactLine), leftMaxW);
    doc.text(contactLines, MARGIN_X, leftY);
    leftY += contactLines.length * 4.2;
  }

  // Derecha: Recuadro del comprobante
  const boxHeight = Math.max(20, 12 + params.dateLines.length * 4.2);
  doc.setFillColor(...COLOR_SURFACE_SUBTLE);
  doc.setDrawColor(...COLOR_BORDER);
  doc.setLineWidth(0.35);
  doc.roundedRect(rightBoxX, topY - 1, rightBoxW, boxHeight, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...COLOR_INK_MUTED);
  doc.text(toPdfSafeText(params.docTitle).toUpperCase(), rightBoxX + 4, topY + 4.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...COLOR_BRAND);
  doc.text(toPdfSafeText(params.docNumber), rightBoxX + 4, topY + 10.2);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(...COLOR_INK_SECONDARY);
  let dateY = topY + 15;
  for (const line of params.dateLines) {
    doc.text(toPdfSafeText(line), rightBoxX + 4, dateY);
    dateY += 4.2;
  }

  const dividerY = Math.max(leftY + 4, topY - 1 + boxHeight + 4.5);
  doc.setDrawColor(...COLOR_BRAND);
  doc.setLineWidth(0.6);
  doc.line(MARGIN_X, dividerY, PAGE_W - MARGIN_X, dividerY);

  return dividerY + 6;
}

function drawCleanDocumentFooter(
  doc: jsPDF,
  params: {
    clinicName: string;
    clinicAddress: string;
    clinicContactLine: string;
    note?: string | null;
  }
) {
  const totalPages = doc.getNumberOfPages();
  const contactSummary = [params.clinicName, params.clinicAddress, params.clinicContactLine]
    .filter(Boolean)
    .map(toPdfSafeText)
    .join('  |  ');

  for (let page = 1; page <= totalPages; page += 1) {
    doc.setPage(page);
    const footerLineY = PAGE_H - 16;
    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.3);
    doc.line(MARGIN_X, footerLineY, PAGE_W - MARGIN_X, footerLineY);

    if (params.note) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7.5);
      doc.setTextColor(...COLOR_INK_MUTED);
      doc.text(toPdfSafeText(params.note), MARGIN_X, footerLineY + 4.5);
    }

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...COLOR_INK_MUTED);
    const infoY = params.note ? footerLineY + 8.5 : footerLineY + 5;
    doc.text(contactSummary, MARGIN_X, infoY, { maxWidth: CONTENT_W - 22 });

    if (totalPages > 1) {
      doc.text(`Pág. ${page} de ${totalPages}`, PAGE_W - MARGIN_X, infoY, { align: 'right' });
    }
  }
}

/**
 * Genera el documento PDF A4 vectorial para un Presupuesto Odontológico (solo DTO público).
 * Cero URL del sistema, cero códigos internos y estrictamente 1 copia.
 */
export function buildPatientQuotePdfDocument(dto: PatientQuotePublicDTO): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.setProperties({
    title: `Presupuesto ${dto.quoteNumber}`,
    subject: 'Presupuesto Odontológico',
    author: dto.clinicCommercialName,
  });

  let y = drawClinicLetterhead(doc, {
    clinicName: dto.clinicCommercialName,
    clinicAddress: dto.clinicAddress,
    clinicContactLine: dto.clinicContactLine,
    docTitle: 'Presupuesto Odontológico',
    docNumber: dto.quoteNumber,
    dateLines: [
      `Fecha de emisión: ${dto.dateLabel}`,
      `Válido hasta: ${dto.validUntilLabel}`,
    ],
  });

  // Bloque de datos del paciente y profesional
  const colGap = 6;
  const colW = (CONTENT_W - colGap) / 2;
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
    22,
    13 + Math.max(leftMetaLines.length, rightMetaLines.length) * 4.3 + 2
  );

  doc.setFillColor(...COLOR_SURFACE_SUBTLE);
  doc.setDrawColor(...COLOR_BORDER);
  doc.setLineWidth(0.3);
  doc.roundedRect(MARGIN_X, y, colW, infoBoxH, 1.8, 1.8, 'FD');
  doc.roundedRect(MARGIN_X + colW + colGap, y, colW, infoBoxH, 1.8, 1.8, 'FD');

  // Paciente
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...COLOR_INK_MUTED);
  doc.text('PACIENTE', MARGIN_X + 4, y + 5.2);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(...COLOR_INK);
  doc.text(toPdfSafeText(dto.patientName), MARGIN_X + 4, y + 10.6, { maxWidth: colW - 8 });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...COLOR_INK_SECONDARY);
  leftMetaLines.forEach((line, idx) => {
    doc.text(toPdfSafeText(line), MARGIN_X + 4, y + 15.2 + idx * 4.2, { maxWidth: colW - 8 });
  });

  // Profesional
  const rightColX = MARGIN_X + colW + colGap;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...COLOR_INK_MUTED);
  doc.text('PROFESIONAL TRATANTE', rightColX + 4, y + 5.2);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(...COLOR_INK);
  doc.text(toPdfSafeText(dto.doctorName), rightColX + 4, y + 10.6, { maxWidth: colW - 8 });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...COLOR_INK_SECONDARY);
  rightMetaLines.forEach((line, idx) => {
    doc.text(toPdfSafeText(line), rightColX + 4, y + 15.2 + idx * 4.2, { maxWidth: colW - 8 });
  });

  y += infoBoxH + 7;

  // Tabla de tratamientos
  const drawTableHeader = (startY: number): number => {
    doc.setFillColor(...COLOR_TABLE_HEAD);
    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.3);
    doc.rect(MARGIN_X, startY, CONTENT_W, 8, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(...COLOR_INK_SECONDARY);
    doc.text('PROCEDIMIENTO / TRATAMIENTO', MARGIN_X + 3, startY + 5.2);
    doc.text('PIEZA', MARGIN_X + 106, startY + 5.2, { align: 'center' });
    doc.text('CANT.', MARGIN_X + 122, startY + 5.2, { align: 'center' });
    doc.text('PRECIO UNIT.', MARGIN_X + 149, startY + 5.2, { align: 'right' });
    doc.text('SUBTOTAL', PAGE_W - MARGIN_X - 3, startY + 5.2, { align: 'right' });
    return startY + 8;
  };

  y = drawTableHeader(y);

  const descMaxW = 92;
  const maxBodyY = PAGE_H - 68;

  dto.items.forEach((item, index) => {
    const descLines = doc.splitTextToSize(toPdfSafeText(item.description), descMaxW);
    const planExtra = item.appliedPlanName ? 3.8 : 0;
    const rowH = Math.max(9.5, descLines.length * 4.2 + 4.8 + planExtra);

    if (y + rowH > maxBodyY && index > 0) {
      doc.addPage();
      y = 18;
      y = drawTableHeader(y);
    }

    if (index % 2 === 1) {
      doc.setFillColor(252, 251, 249);
      doc.rect(MARGIN_X, y, CONTENT_W, rowH, 'F');
    }

    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.2);
    doc.line(MARGIN_X, y + rowH, PAGE_W - MARGIN_X, y + rowH);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(...COLOR_INK);
    doc.text(descLines, MARGIN_X + 3, y + 5.2);

    if (item.appliedPlanName) {
      doc.setFontSize(7.5);
      doc.setTextColor(...COLOR_BRAND);
      doc.text(
        `Plan: ${toPdfSafeText(item.appliedPlanName)}`,
        MARGIN_X + 3,
        y + 5.2 + descLines.length * 4.2
      );
    }

    const midY = y + 5.4;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(...COLOR_INK_SECONDARY);
    doc.text(item.toothNumber ? String(item.toothNumber) : '-', MARGIN_X + 106, midY, {
      align: 'center',
    });
    doc.text(String(item.quantity), MARGIN_X + 122, midY, { align: 'center' });
    doc.text(`Gs. ${item.unitPriceFormatted}`, MARGIN_X + 149, midY, { align: 'right' });

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...COLOR_INK);
    doc.text(`Gs. ${item.subtotalFormatted}`, PAGE_W - MARGIN_X - 3, midY, { align: 'right' });

    y += rowH;
  });

  y += 6;

  // Resumen de totales (ocultar Subtotal si descuento === 0)
  const totalsW = 78;
  const totalsX = PAGE_W - MARGIN_X - totalsW;
  const totalsBoxH = dto.hasDiscount ? 26 : 13;

  if (y + totalsBoxH + 38 > PAGE_H - 18) {
    doc.addPage();
    y = 20;
  }

  if (dto.hasDiscount) {
    doc.setFillColor(...COLOR_SURFACE_SUBTLE);
    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.3);
    doc.roundedRect(totalsX, y, totalsW, totalsBoxH, 2, 2, 'FD');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(...COLOR_INK_SECONDARY);
    doc.text('Subtotal:', totalsX + 4, y + 6);
    doc.text(`Gs. ${dto.grossTotalFormatted}`, PAGE_W - MARGIN_X - 4, y + 6, { align: 'right' });

    doc.text('Descuento:', totalsX + 4, y + 11.5);
    doc.text(`-Gs. ${dto.discountFormatted}`, PAGE_W - MARGIN_X - 4, y + 11.5, {
      align: 'right',
    });

    doc.setDrawColor(...COLOR_BORDER);
    doc.line(totalsX + 3, y + 15, PAGE_W - MARGIN_X - 3, y + 15);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...COLOR_BRAND);
    doc.text('TOTAL PRESUPUESTADO', totalsX + 4, y + 21.5);
    doc.text(`Gs. ${dto.finalAmountFormatted}`, PAGE_W - MARGIN_X - 4, y + 21.5, {
      align: 'right',
    });
  } else {
    doc.setFillColor(...COLOR_BRAND_SOFT);
    doc.setDrawColor(...COLOR_BRAND);
    doc.setLineWidth(0.4);
    doc.roundedRect(totalsX, y, totalsW, totalsBoxH, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(...COLOR_BRAND);
    doc.text('TOTAL PRESUPUESTADO', totalsX + 4, y + 8.1);
    doc.setFontSize(11);
    doc.text(`Gs. ${dto.finalAmountFormatted}`, PAGE_W - MARGIN_X - 4, y + 8.1, {
      align: 'right',
    });
  }

  y += totalsBoxH + 8;

  // Condiciones y Observaciones
  if (dto.notes) {
    const noteLines = doc.splitTextToSize(toPdfSafeText(dto.notes), CONTENT_W - 8);
    const noteBoxH = 10 + noteLines.length * 4.2;
    doc.setFillColor(...COLOR_SURFACE_SUBTLE);
    doc.setDrawColor(...COLOR_BORDER);
    doc.setLineWidth(0.3);
    doc.roundedRect(MARGIN_X, y, CONTENT_W, noteBoxH, 1.8, 1.8, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(...COLOR_INK_MUTED);
    doc.text('CONDICIONES Y OBSERVACIONES', MARGIN_X + 4, y + 5.2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(...COLOR_INK_SECONDARY);
    doc.text(noteLines, MARGIN_X + 4, y + 10);

    y += noteBoxH + 10;
  } else {
    y += 6;
  }

  // Bloque de firmas (siempre en la parte inferior de la hoja actual)
  const sigY = Math.max(y + 12, PAGE_H - 36);
  if (sigY < PAGE_H - 22) {
    const sigW = 68;
    doc.setDrawColor(...COLOR_INK_MUTED);
    doc.setLineWidth(0.3);
    doc.line(MARGIN_X + 6, sigY, MARGIN_X + 6 + sigW, sigY);
    doc.line(PAGE_W - MARGIN_X - 6 - sigW, sigY, PAGE_W - MARGIN_X - 6, sigY);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...COLOR_INK_SECONDARY);
    doc.text(toPdfSafeText(dto.doctorName), MARGIN_X + 6 + sigW / 2, sigY + 4.5, {
      align: 'center',
    });
    doc.text('Conformidad del Paciente', PAGE_W - MARGIN_X - 6 - sigW / 2, sigY + 4.5, {
      align: 'center',
    });
  }

  drawCleanDocumentFooter(doc, {
    clinicName: dto.clinicCommercialName,
    clinicAddress: dto.clinicAddress,
    clinicContactLine: dto.clinicContactLine,
    note: 'Presupuesto referencial sujeto a evaluación clínica. Los valores expresados corresponden a Guaraníes (PYG).',
  });

  return doc;
}

export function downloadPatientQuotePdf(dto: PatientQuotePublicDTO): string {
  const doc = buildPatientQuotePdfDocument(dto);
  const filename = `Presupuesto_${sanitizeFilenameSegment(dto.quoteNumber, 'OdontoPro')}.pdf`;
  doc.save(filename);
  return filename;
}

/**
 * Genera el documento PDF A4 vectorial para un Recibo de Pago (solo DTO público).
 * Cero URL del sistema, cero códigos internos y estrictamente 1 copia en 1 hoja.
 */
export function buildPatientReceiptPdfDocument(dto: PatientReceiptPublicDTO): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.setProperties({
    title: `Recibo ${dto.receiptNumber}`,
    subject: 'Recibo de Pago',
    author: dto.clinicCommercialName,
  });

  let y = drawClinicLetterhead(doc, {
    clinicName: dto.clinicCommercialName,
    clinicAddress: dto.clinicAddress,
    clinicContactLine: dto.clinicContactLine,
    docTitle: 'Recibo de Pago',
    docNumber: dto.receiptNumber,
    dateLines: [`Fecha: ${dto.dateTimeLabel}`],
  });

  // Banner de estado si fue anulado o bloque de monto recibido
  const wordsLines = doc.splitTextToSize(`SON: ${toPdfSafeText(dto.amountInWords)}`, CONTENT_W - 10);
  const annulExtra = dto.isAnnulled && dto.annulledReason ? 6 : 0;
  const amountBoxH = 18 + wordsLines.length * 4.2 + annulExtra;

  if (dto.isAnnulled) {
    doc.setFillColor(...COLOR_DANGER_BG);
    doc.setDrawColor(...COLOR_DANGER_BORDER);
  } else {
    doc.setFillColor(...COLOR_BRAND_SOFT);
    doc.setDrawColor(...COLOR_BRAND);
  }
  doc.setLineWidth(0.4);
  doc.roundedRect(MARGIN_X, y, CONTENT_W, amountBoxH, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(...(dto.isAnnulled ? COLOR_DANGER : COLOR_BRAND));
  doc.text(
    dto.isAnnulled ? 'COMPROBANTE ANULADO' : 'MONTO RECIBIDO',
    MARGIN_X + 5,
    y + 6.5
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.setTextColor(...(dto.isAnnulled ? COLOR_DANGER : COLOR_INK));
  doc.text(`Gs. ${dto.amountFormatted}`, PAGE_W - MARGIN_X - 5, y + 9.5, { align: 'right' });

  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8.5);
  doc.setTextColor(...COLOR_INK_SECONDARY);
  doc.text(wordsLines, MARGIN_X + 5, y + 14.5);

  if (dto.isAnnulled && dto.annulledReason) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(...COLOR_DANGER);
    doc.text(
      `Motivo: ${toPdfSafeText(dto.annulledReason)}`,
      MARGIN_X + 5,
      y + 15 + wordsLines.length * 4.2
    );
  }

  y += amountBoxH + 8;

  // Tabla de detalle del recibo
  const rows: Array<{ label: string; value: string; highlight?: boolean }> = [
    { label: 'Recibimos de', value: dto.patientName },
  ];
  if (dto.patientDocument) {
    rows.push({ label: 'Documento', value: dto.patientDocument });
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
      highlight: true,
    });
  }

  const labelColW = 46;
  const valueColW = CONTENT_W - labelColW - 10;

  doc.setDrawColor(...COLOR_BORDER);
  doc.setLineWidth(0.3);

  rows.forEach((row, idx) => {
    const valLines = doc.splitTextToSize(toPdfSafeText(row.value), valueColW);
    const rowH = Math.max(10, valLines.length * 4.5 + 5.5);

    if (idx % 2 === 0) {
      doc.setFillColor(...COLOR_SURFACE_SUBTLE);
    } else {
      doc.setFillColor(255, 255, 255);
    }
    doc.rect(MARGIN_X, y, CONTENT_W, rowH, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...COLOR_INK_MUTED);
    doc.text(toPdfSafeText(row.label), MARGIN_X + 4, y + 6.2);

    doc.setFont('helvetica', row.highlight ? 'bold' : 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(...(row.highlight ? COLOR_BRAND : COLOR_INK));
    doc.text(valLines, MARGIN_X + labelColW + 4, y + 6.2);

    y += rowH;
  });

  // Firma y sello de la clínica
  const sigY = Math.max(y + 24, 180);
  const sigW = 72;
  const sigX = PAGE_W - MARGIN_X - sigW - 4;
  doc.setDrawColor(...COLOR_INK_MUTED);
  doc.setLineWidth(0.3);
  doc.line(sigX, sigY, sigX + sigW, sigY);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(...COLOR_INK_SECONDARY);
  doc.text(`Firma y Sello - ${toPdfSafeText(dto.clinicCommercialName)}`, sigX + sigW / 2, sigY + 4.8, {
    align: 'center',
  });

  drawCleanDocumentFooter(doc, {
    clinicName: dto.clinicCommercialName,
    clinicAddress: dto.clinicAddress,
    clinicContactLine: dto.clinicContactLine,
    note: dto.disclaimer,
  });

  return doc;
}

export function downloadPatientReceiptPdf(dto: PatientReceiptPublicDTO): string {
  const doc = buildPatientReceiptPdfDocument(dto);
  const filename = `Recibo_${sanitizeFilenameSegment(dto.receiptNumber, 'OdontoPro')}.pdf`;
  doc.save(filename);
  return filename;
}
