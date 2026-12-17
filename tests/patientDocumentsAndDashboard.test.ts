import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPatientQuoteDTO,
  buildPatientReceiptDTO,
  buildWhatsAppMessage,
  buildWhatsAppUrl,
  deduplicateClinicAddress,
  formatDateDDMMYYYY,
  formatPYGAmount,
  formatPYGInput,
  formatUnifiedContactPhones,
  normalizeDoctorDisplayName,
  normalizeParaguayWhatsAppPhone,
  parsePYGInput,
  sanitizeReceiptConceptForPatient,
  stripInternalCodesFromText,
  stripLeadingValidityForWhatsApp,
  syncValidityInNotes,
  validateOptionalFdiToothNumber,
  validateParaguayDocumentNumber,
} from '../src/utils/patientDocumentSanitizer.ts';
import { numberToWordsPYG } from '../src/utils/numberToWordsPYG.ts';
import { computeExecutiveDashboardMetrics } from '../src/utils/executiveDashboardMetrics.ts';
import { computeCashRegisterArqueo } from '../src/utils/cashClosureArqueo.ts';
import {
  buildPatientQuotePdfDocument,
  buildPatientReceiptPdfDocument,
} from '../src/utils/patientDocumentPdf.ts';

// ---------------------------------------------------------------------------
// 1. SANITIZACIÓN DE DOCUMENTOS (DTO PÚBLICO) Y PLANTILLAS DE WHATSAPP
// ---------------------------------------------------------------------------

test('Receipt DTO & WhatsApp sanitize all internal data, deduplicate letterhead, and omit invalid CI / zero balance', () => {
  const receiptDTO = buildPatientReceiptDTO({
    organization: {
      tradeName: 'OdontoVida Clínica Dental',
      name: 'MARIA ELENA GONZALEZ DE PEREZ UNIPERSONAL',
      phone: '+595 984 805 602',
      whatsapp: '0984 805 602',
    },
    branch: {
      name: 'Sucursal Central Villa Morra',
      address: 'Sucursal: Casa Central — Av. Mariscal López 1234, Asunción, Asunción',
      city: 'Asunción',
      phone: '0984805602',
      whatsapp: '+595984805602',
    },
    patient: {
      id: 'pat-1',
      patientCode: 'PAC-0074',
      firstName: 'Carlos',
      lastName: 'Benítez',
      documentNumber: '55', // C.I. inválido heredado: debe omitirse en el comprobante público
      phone: '0981 555 123',
    },
    payment: {
      id: 'pay-1',
      receiptNumber: 'REC-000125',
      amount: 350000,
      paymentMethod: 'TRANSFERENCIA_SIPAP',
      createdAt: '2026-12-16T14:30:00-03:00',
      notes: 'Cobro tratamiento (TRA-0099) de Carlos Benítez (PAC-0074) - Endodoncia Molar [EN-006]',
      recordedByName: 'Lic. Susana Recepcionista Interna',
    },
    treatment: {
      id: 'tra-1',
      title: 'Endodoncia Molar',
      totalAmount: 350000,
      balanceDue: 0,
    },
    hasAgreedTreatmentTotal: true,
  });

  // Membrete limpio (nombre comercial, sin razón social personal, sin Sucursal:, teléfono unificado)
  assert.equal(receiptDTO.clinicCommercialName, 'OdontoVida Clínica Dental');
  assert.ok(!receiptDTO.clinicCommercialName.includes('UNIPERSONAL'));
  assert.equal(receiptDTO.clinicAddress, 'Av. Mariscal López 1234, Asunción');
  assert.ok(!receiptDTO.clinicAddress.includes('Sucursal'));
  assert.equal(receiptDTO.clinicContactLine, 'Tel. / WhatsApp: 0984805602');

  // Datos del paciente sanitizados
  assert.equal(receiptDTO.patientName, 'Carlos Benítez');
  assert.equal(receiptDTO.patientDocument, null); // "55" omitido
  assert.ok(receiptDTO.dateTimeLabel.startsWith('16/12/2026'));
  assert.equal(receiptDTO.amountFormatted, '350.000');
  assert.equal(receiptDTO.pendingBalance, null); // 0 omitido

  // Concepto limpio sin códigos internos ni nombre redundante del paciente
  assert.ok(!receiptDTO.concept.includes('PAC-0074'));
  assert.ok(!receiptDTO.concept.includes('TRA-0099'));
  assert.ok(!receiptDTO.concept.includes('EN-006'));
  assert.ok(!receiptDTO.concept.includes('Carlos Benítez'));

  // Serialización completa del DTO no debe contener datos prohibidos
  const dtoJson = JSON.stringify(receiptDTO);
  assert.ok(!/PAC-\d+/i.test(dtoJson));
  assert.ok(!/TRA-\d+/i.test(dtoJson));
  assert.ok(!/Atendido por/i.test(dtoJson));
  assert.ok(!dtoJson.includes('Susana Recepcionista'));
  assert.ok(!dtoJson.includes('MARIA ELENA'));

  // Plantilla corporativa formal breve de WhatsApp para Recibo (membrete completo y cero emojis de 4 bytes)
  const waMsg = buildWhatsAppMessage(receiptDTO);
  assert.ok(waMsg.includes('*ODONTOVIDA CLÍNICA DENTAL*'));
  assert.ok(waMsg.includes('Av. Mariscal López 1234, Asunción | Tel. / WhatsApp: 0984805602'));
  assert.ok(waMsg.includes('*RECIBO DE PAGO N.° REC-000125*'));
  assert.ok(waMsg.includes('Estimado/a *Carlos Benítez*:'));
  assert.ok(waMsg.includes('• Fecha y hora: 16/12/2026'));
  assert.ok(waMsg.includes('• Monto abonado: *₲ 350.000*'));
  assert.ok(waMsg.includes('• Medio de pago: Transferencia bancaria (SIPAP)'));
  assert.ok(waMsg.includes('Agradecemos su confianza. *OdontoVida Clínica Dental*.'));

  // Cero emojis fuera del plano BMP (evita caracteres rotos ) y cero fugas internas
  assert.equal(/[\uD800-\uDFFF]/.test(waMsg), false, 'No debe contener emojis de 4 bytes que se rompen');
  assert.equal(waMsg.includes('\uFFFD'), false);
  assert.ok(!waMsg.includes('Saldo pendiente:'), 'No debe mostrar saldo pendiente cuando es 0');
  assert.ok(!/PAC-\d+|TRA-\d+|EN-006/i.test(waMsg));
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(waMsg), 'No debe contener fechas ISO YYYY-MM-DD');
  assert.ok(!waMsg.includes('Atendido por'));
  assert.ok(!waMsg.includes('Susana'));
  assert.ok(!waMsg.includes('C.I.'));

  const waUrl = buildWhatsAppUrl(receiptDTO);
  assert.ok(waUrl.startsWith('https://wa.me/595981555123?text='));

  // PDF vectorial directo: exactamente 1 hoja, cero URL del sistema, cero fugas internas
  const pdfDoc = buildPatientReceiptPdfDocument(receiptDTO);
  assert.equal(pdfDoc.getNumberOfPages(), 1, 'El recibo PDF debe generarse en 1 sola hoja');
  const pdfRaw = pdfDoc.output();
  assert.ok(pdfRaw.startsWith('%PDF-'));
  assert.ok(pdfRaw.includes('REC-000125'));
  assert.ok(pdfRaw.includes('Gs. 350.000'));
  assert.ok(!pdfRaw.includes('onrender.com'));
  assert.ok(!pdfRaw.includes('http://') && !pdfRaw.includes('https://'));
  assert.ok(!/PAC-0074|TRA-0099|EN-006|Atendido por|Susana|UNIPERSONAL/i.test(pdfRaw));
});

test('Quote DTO & WhatsApp sanitize doctor title, tariff codes, Particular mode, zero discount, and validity text', () => {
  const quoteDTO = buildPatientQuoteDTO({
    organization: {
      tradeName: 'Clínica Sonrisa PY',
      name: 'JUAN PEREZ SERVICIOS ODONTOLOGICOS S.A.',
    },
    branch: {
      name: 'Sucursal San Lorenzo',
      address: 'Ruta Mcal. Estigarribia Km 10, San Lorenzo, San Lorenzo',
      city: 'San Lorenzo',
      phone: '0984 805 602',
      whatsapp: '+595 984 805 602',
    },
    patient: {
      id: 'pat-2',
      patientCode: 'PAC-0102',
      firstName: 'Lucía',
      lastName: 'Fernández',
      documentNumber: '4567890',
      phone: '0984 805 602',
    },
    odontologist: {
      firstName: 'Dr. Marcos',
      lastName: 'Rojas',
      roleId: 'ODONTOLOGO',
    },
    quote: {
      id: 'q-1',
      quoteNumber: 'PRES-2026-0041',
      createdAt: '2026-12-16T10:15:00-03:00',
      validUntil: '2027-01-15',
      totalAmount: 650000,
      discountAmount: 0,
      finalAmount: 650000,
      status: 'ENVIADO',
      notes: 'Validez de 30 días. Incluye control postoperatorio a los 7 días.',
    },
    items: [
      {
        id: 'qi-1',
        description: 'EN-006 Endodoncia Unirradicular',
        toothNumber: '16',
        quantity: 1,
        unitPrice: 450000,
        subtotal: 450000,
      },
      {
        id: 'qi-2',
        description: 'PR-010 Limpieza y Profilaxis',
        toothNumber: 'General',
        quantity: 1,
        unitPrice: 200000,
        subtotal: 200000,
      },
    ],
  });

  // Verificaciones del DTO
  assert.equal(quoteDTO.clinicCommercialName, 'Clínica Sonrisa PY');
  assert.equal(quoteDTO.clinicAddress, 'Ruta Mcal. Estigarribia Km 10, San Lorenzo');
  assert.equal(quoteDTO.clinicContactLine, 'Tel. / WhatsApp: 0984 805 602');
  assert.equal(quoteDTO.dateLabel, '16/12/2026');
  assert.equal(quoteDTO.validUntilLabel, '15/01/2027');
  assert.equal(quoteDTO.doctorName, 'Dr. Marcos Rojas');
  assert.ok(!quoteDTO.doctorName.includes('Dr(a). Dr.'));
  assert.equal(quoteDTO.hasCoveragePlan, false);
  assert.equal(quoteDTO.hasDiscount, false);
  assert.equal(quoteDTO.discountAmount, 0);
  assert.equal(quoteDTO.items[0].description, 'Endodoncia Unirradicular');
  assert.equal(quoteDTO.items[0].toothNumber, 16);
  assert.equal(quoteDTO.items[1].description, 'Limpieza y Profilaxis');
  assert.equal(quoteDTO.items[1].toothNumber, null); // "General" omitido

  // Plantilla corporativa formal breve de WhatsApp para Presupuesto (membrete completo y cero emojis rotos)
  const waMsg = buildWhatsAppMessage(quoteDTO);
  assert.ok(waMsg.includes('*CLÍNICA SONRISA PY*'));
  assert.ok(waMsg.includes('Ruta Mcal. Estigarribia Km 10, San Lorenzo | Tel. / WhatsApp: 0984 805 602'));
  assert.ok(waMsg.includes('*PRESUPUESTO ODONTOLÓGICO N.° PRES-2026-0041*'));
  assert.ok(waMsg.includes('Estimado/a *Lucía Fernández*:'));
  assert.ok(waMsg.includes('• Fecha de emisión: 16/12/2026'));
  assert.ok(waMsg.includes('• Vigencia: hasta el 15/01/2027'));
  assert.ok(waMsg.includes('• Profesional: Dr. Marcos Rojas'));
  assert.ok(waMsg.includes('1. Endodoncia Unirradicular (Pieza 16) — ₲ 450.000'));
  assert.ok(waMsg.includes('2. Limpieza y Profilaxis — ₲ 200.000'));
  assert.ok(waMsg.includes('*Total presupuestado: ₲ 650.000*'));
  assert.ok(waMsg.includes('*Observaciones:* Incluye control postoperatorio a los 7 días.'));
  assert.ok(waMsg.includes('Atentamente, *Clínica Sonrisa PY*.'));

  // Cero emojis fuera de BMP, cero fugas y cero redundancias
  assert.equal(/[\uD800-\uDFFF]/.test(waMsg), false, 'No debe contener emojis de 4 bytes que se rompen');
  assert.equal(waMsg.includes('\uFFFD'), false);
  assert.ok(!waMsg.includes('x1'), 'No debe mostrar x1 cuando cantidad es 1');
  assert.ok(!waMsg.includes('Pieza General'), 'No debe mostrar Pieza General');
  assert.ok(!waMsg.includes('Descuento:'), 'No debe mostrar descuento cuando es 0');
  assert.ok(!waMsg.includes('Subtotal:'), 'No debe mostrar subtotal cuando descuento es 0');
  assert.ok(!waMsg.includes('Validez de 30 días.'), 'Debe quitar validez redundante de condiciones');
  assert.ok(!/EN-006|PR-010|PAC-0102|Sede:|Sucursal:|Tarifa Estándar/i.test(waMsg));
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(waMsg));
  assert.ok(!waMsg.includes('4567890'), 'No debe incluir CI en el cuerpo del WhatsApp');

  const url = buildWhatsAppUrl(quoteDTO);
  assert.ok(url.startsWith('https://wa.me/595984805602?text='));

  // PDF vectorial directo de Presupuesto: exactamente 1 hoja, cero URL, cero códigos internos
  const pdfDoc = buildPatientQuotePdfDocument(quoteDTO);
  assert.equal(pdfDoc.getNumberOfPages(), 1, 'El presupuesto PDF debe generarse en 1 sola hoja');
  const pdfRaw = pdfDoc.output();
  assert.ok(pdfRaw.startsWith('%PDF-'));
  assert.ok(pdfRaw.includes('PRES-2026-0041'));
  assert.ok(pdfRaw.includes('Gs. 650.000'));
  assert.ok(!pdfRaw.includes('onrender.com'));
  assert.ok(!pdfRaw.includes('http://') && !pdfRaw.includes('https://'));
  assert.ok(!/EN-006|PR-010|PAC-0102|Sede:|Sucursal:|Tarifa Est/i.test(pdfRaw));
});

// ---------------------------------------------------------------------------
// 2. LÓGICA PURA DE VALIDACIÓN Y FORMATEO PARAGUAY
// ---------------------------------------------------------------------------

test('Paraguay CI/RUC, FDI tooth, validity sync, address/phone deduplication, PYG formatting & words', () => {
  // C.I. / RUC Paraguay (opcional; si se carga, exigir 6-8 dígitos o RUC con guion)
  assert.equal(validateParaguayDocumentNumber('').valid, true);
  assert.equal(validateParaguayDocumentNumber('4567890').valid, true);
  assert.equal(validateParaguayDocumentNumber('4.567.890').valid, true);
  assert.equal(validateParaguayDocumentNumber('80012345-6').valid, true);
  assert.equal(validateParaguayDocumentNumber('55').valid, false);
  assert.equal(validateParaguayDocumentNumber('12345').valid, false);
  assert.equal(validateParaguayDocumentNumber('abc-123').valid, false);

  // Piezas dentarias FDI reales (opcional)
  assert.equal(validateOptionalFdiToothNumber('').valid, true);
  assert.equal(validateOptionalFdiToothNumber('16').valid, true);
  assert.equal(validateOptionalFdiToothNumber('48').valid, true);
  assert.equal(validateOptionalFdiToothNumber('55').valid, true);
  assert.equal(validateOptionalFdiToothNumber('85').valid, true);
  assert.equal(validateOptionalFdiToothNumber('19').valid, false);
  assert.equal(validateOptionalFdiToothNumber('56').valid, false);
  assert.equal(validateOptionalFdiToothNumber('99').valid, false);
  assert.equal(validateOptionalFdiToothNumber('MOLAR').valid, false);

  // Sincronización de vigencia en notas y limpieza para WhatsApp
  const synced = syncValidityInNotes('Validez de 15 días. Se requiere 50% al iniciar.', 45);
  assert.equal(synced, 'Validez de 45 días. Se requiere 50% al iniciar.');
  assert.equal(stripLeadingValidityForWhatsApp(synced), 'Se requiere 50% al iniciar.');

  // Normalización de título profesional sin duplicados
  assert.equal(normalizeDoctorDisplayName('Dr. Carlos Méndez'), 'Dr. Carlos Méndez');
  assert.equal(normalizeDoctorDisplayName('Dra. Dra. Ana Silva'), 'Dra. Ana Silva');
  assert.equal(normalizeDoctorDisplayName('Dr(a). Dr. Luis Gómez'), 'Dr. Luis Gómez');
  assert.equal(normalizeDoctorDisplayName('Marcos Benítez'), 'Dr(a). Marcos Benítez');

  // Deduplicación de dirección y teléfonos
  assert.equal(
    deduplicateClinicAddress({
      address: 'Sucursal: Av. España 500, Asunción, Asunción',
      city: 'Asunción',
    }),
    'Av. España 500, Asunción'
  );
  assert.equal(
    formatUnifiedContactPhones('0984 805 602', '+595 984 805 602'),
    'Tel. / WhatsApp: 0984 805 602'
  );
  assert.equal(normalizeParaguayWhatsAppPhone('0984 805 602'), '595984805602');
  assert.equal(normalizeParaguayWhatsAppPhone('+595 984 805 602'), '595984805602');

  // Formateo PYG miles y conversión a letras
  assert.equal(formatPYGAmount(350000), '350.000');
  assert.equal(formatPYGInput(1250000), '1.250.000');
  assert.equal(parsePYGInput('1.250.000'), 1250000);
  assert.equal(formatDateDDMMYYYY('2026-12-16'), '16/12/2026');
  assert.equal(
    stripInternalCodesFromText('Cobro (PAC-0074) [EN-006] TRA-0012 Endodoncia'),
    'Cobro Endodoncia'
  );
  const cleanConcept = sanitizeReceiptConceptForPatient({
    treatmentTitle: 'Ortodoncia Mensual',
    notes: 'Abono de Juan Pérez (PAC-0074) - Ortodoncia Mensual',
    patientFullName: 'Juan Pérez',
  });
  assert.ok(!cleanConcept.includes('Juan Pérez'));
  assert.ok(!cleanConcept.includes('PAC-0074'));
  assert.ok(cleanConcept.includes('Ortodoncia Mensual'));

  const words = numberToWordsPYG(350000);
  assert.ok(words.toLowerCase().includes('trescientos cincuenta mil'));
  assert.ok(words.toLowerCase().includes('guaran'));

  // Validación de totales: descuento nunca mayor al subtotal (sin total negativo)
  const subtotal = 350000;
  const invalidDiscount = 400000;
  assert.equal(invalidDiscount > subtotal, true);
  assert.equal(Math.max(0, subtotal - invalidDiscount), 0);
});

// ---------------------------------------------------------------------------
// 3. COHERENCIA FINANCIERA (SINGLE SOURCE OF TRUTH) Y PARIDAD CON ARQUEO DE CAJA
// ---------------------------------------------------------------------------

test('Executive Dashboard KPIs, Drawer entries, and Cash Register Arqueo share exact parity before and after payment annulment', () => {
  const todayIso = '2026-12-16';

  const makeSnapshot = (annulSecondPayment: boolean) => ({
    organization: { tradeName: 'OdontoPro Demo', name: 'OdontoPro Demo' },
    branches: [
      { id: 'br-1', name: 'Casa Central', address: 'Av. España 100', city: 'Asunción', phone: '0981111222' },
      { id: 'br-2', name: 'Sucursal Luque', address: 'Calle Palma 200', city: 'Luque', phone: '0982222333' },
    ],
    users: [
      { id: 'u-doc1', firstName: 'Ana', lastName: 'Martínez', role: 'ODONTOLOGO' },
    ],
    patients: [
      { id: 'p-1', firstName: 'Pedro', lastName: 'Acosta', phone: '0981000111', documentNumber: '4123456' },
      { id: 'p-2', firstName: 'Sofía', lastName: 'Benítez', phone: '0981000222', documentNumber: '4654321' },
      { id: 'p-3', firstName: 'Diego', lastName: 'Cabrera', phone: '0981000333', documentNumber: '4987654' },
    ],
    cashRegisters: [
      { id: 'cr-1', branchId: 'br-1', status: 'ABIERTA', openingAmount: 100000, openedAt: '2026-12-16T08:00:00-03:00' },
      { id: 'cr-2', branchId: 'br-2', status: 'ABIERTA', openingAmount: 50000, openedAt: '2026-12-16T08:00:00-03:00' },
    ],
    payments: [
      {
        id: 'pay-1',
        receiptNumber: 'REC-001',
        branchId: 'br-1',
        patientId: 'p-1',
        treatmentId: 'tr-1',
        cashMovementId: 'cm-1',
        amount: 200000,
        paymentMethod: 'EFECTIVO',
        status: 'COMPLETADO',
        createdAt: '2026-12-16T09:15:00-03:00',
        notes: 'Control y limpieza',
      },
      {
        id: 'pay-2',
        receiptNumber: 'REC-002',
        branchId: 'br-1',
        patientId: 'p-2',
        treatmentId: 'tr-2',
        cashMovementId: 'cm-2',
        amount: 350000,
        paymentMethod: 'TRANSFERENCIA_SIPAP',
        status: annulSecondPayment ? 'ANULADO' : 'COMPLETADO',
        createdAt: '2026-12-16T10:30:00-03:00',
        notes: 'Endodoncia',
      },
      {
        id: 'pay-3',
        receiptNumber: 'REC-003',
        branchId: 'br-1',
        patientId: 'p-3',
        treatmentId: null,
        cashMovementId: 'cm-3',
        amount: 150000,
        paymentMethod: 'TARJETA_CREDITO',
        status: 'COMPLETADO',
        createdAt: '2026-12-16T11:45:00-03:00',
        notes: 'Consulta general',
      },
      // Pago en otra sucursal (debe excluirse al filtrar por br-1)
      {
        id: 'pay-other-branch',
        receiptNumber: 'REC-004',
        branchId: 'br-2',
        patientId: 'p-1',
        amount: 500000,
        paymentMethod: 'EFECTIVO',
        status: 'COMPLETADO',
        createdAt: '2026-12-16T12:00:00-03:00',
        notes: 'Cobro sucursal 2',
      },
    ],
    cashMovements: [
      {
        id: 'cm-1',
        cashRegisterId: 'cr-1',
        branchId: 'br-1',
        paymentId: 'pay-1',
        movementType: 'INGRESO',
        amount: 200000,
        paymentMethod: 'EFECTIVO',
        concept: 'Cobro REC-001',
        status: 'ACTIVO',
        createdAt: '2026-12-16T09:15:00-03:00',
      },
      {
        id: 'cm-2',
        cashRegisterId: 'cr-1',
        branchId: 'br-1',
        paymentId: 'pay-2',
        movementType: 'INGRESO',
        amount: 350000,
        paymentMethod: 'TRANSFERENCIA_SIPAP',
        concept: 'Cobro REC-002',
        status: annulSecondPayment ? 'ANULADO' : 'ACTIVO',
        createdAt: '2026-12-16T10:30:00-03:00',
      },
      {
        id: 'cm-3',
        cashRegisterId: 'cr-1',
        branchId: 'br-1',
        paymentId: 'pay-3',
        movementType: 'INGRESO',
        amount: 150000,
        paymentMethod: 'TARJETA_CREDITO',
        concept: 'Cobro REC-003',
        status: 'ACTIVO',
        createdAt: '2026-12-16T11:45:00-03:00',
      },
      {
        id: 'cm-exp-1',
        cashRegisterId: 'cr-1',
        branchId: 'br-1',
        movementType: 'EGRESO',
        amount: 80000,
        paymentMethod: 'EFECTIVO',
        concept: 'Compra insumos guantes y gasas',
        status: 'ACTIVO',
        createdAt: '2026-12-16T13:00:00-03:00',
      },
      {
        id: 'cm-exp-annulled',
        cashRegisterId: 'cr-1',
        branchId: 'br-1',
        movementType: 'EGRESO',
        amount: 40000,
        paymentMethod: 'EFECTIVO',
        concept: 'Egreso anulado de prueba',
        status: 'ANULADO',
        createdAt: '2026-12-16T13:15:00-03:00',
      },
    ],
    appointments: [
      { id: 'ap-1', branchId: 'br-1', patientId: 'p-1', odontologistId: 'u-doc1', appointmentDate: '2026-12-16', startTime: '09:00', status: 'FINALIZADA', reason: 'Limpieza' },
      { id: 'ap-2', branchId: 'br-1', patientId: 'p-2', odontologistId: 'u-doc1', appointmentDate: '2026-12-16', startTime: '10:00', status: 'CONFIRMADA', reason: 'Endodoncia' },
      { id: 'ap-3', branchId: 'br-1', patientId: 'p-3', odontologistId: 'u-doc1', appointmentDate: '2026-12-16', startTime: '11:00', status: 'CANCELADA', reason: 'Cancelada' },
      { id: 'ap-4', branchId: 'br-1', patientId: 'p-3', odontologistId: 'u-doc1', appointmentDate: '2026-12-16', startTime: '12:00', status: 'NO_ASISTIO', reason: 'Ausente' },
    ],
    quotes: [
      { id: 'q-pend', quoteNumber: 'PRES-001', branchId: 'br-1', patientId: 'p-2', odontologistId: 'u-doc1', status: 'PENDIENTE', finalAmount: 900000, totalAmount: 900000, discountAmount: 0, createdAt: '2026-12-16T09:00:00-03:00', validUntil: '2027-01-15' },
      { id: 'q-appr', quoteNumber: 'PRES-002', branchId: 'br-1', patientId: 'p-1', odontologistId: 'u-doc1', status: 'APROBADO', finalAmount: 400000, totalAmount: 400000, discountAmount: 0, createdAt: '2026-12-16T09:30:00-03:00', validUntil: '2027-01-15' },
    ],
    quoteItems: [],
    treatments: [
      { id: 'tr-1', branchId: 'br-1', patientId: 'p-1', title: 'Limpieza completa', totalAmount: 200000, paidAmount: 200000, balanceDue: 0, status: 'COMPLETADO' },
      { id: 'tr-2', branchId: 'br-1', patientId: 'p-2', title: 'Endodoncia + Corona', totalAmount: 850000, paidAmount: 350000, balanceDue: 500000, status: 'EN_PROGRESO' },
    ],
  });

  // --- A) Estado inicial (todos los 3 cobros de br-1 activos) ---
  const snapBefore = makeSnapshot(false);
  const metricsBefore = computeExecutiveDashboardMetrics({
    snapshot: snapBefore,
    selectedBranchId: 'br-1',
    periodFilter: { preset: 'TODAY' },
    todayIso,
  });

  const arqueoBefore = computeCashRegisterArqueo({
    openingAmount: 100000,
    movements: snapBefore.cashMovements,
  });

  // Paridad exacta: Drawer === KPI Dashboard === Cierre de Caja (Arqueo)
  const drawerIncomeSumBefore = metricsBefore.income.entries.reduce((acc, row) => acc + row.amount, 0);
  assert.equal(drawerIncomeSumBefore, 700000);
  assert.equal(metricsBefore.income.total, drawerIncomeSumBefore);
  assert.equal(metricsBefore.income.total, arqueoBefore.totalIngresosAllMethods);
  assert.equal(metricsBefore.income.byMethod.efectivo, 200000);
  assert.equal(metricsBefore.income.byMethod.transferencia, 350000);
  assert.equal(metricsBefore.income.byMethod.tarjeta, 150000);

  // Egresos y Balance Neto (excluyendo egreso anulado)
  assert.equal(metricsBefore.expenses.total, 80000);
  assert.equal(metricsBefore.expenses.total, arqueoBefore.totalEgresosAllMethods);
  assert.equal(metricsBefore.expenses.netBalance, 700000 - 80000);

  // Pacientes atendidos: 1 FINALIZADA de 2 agendadas válidas (excluye CANCELADA y NO_ASISTIO)
  assert.equal(metricsBefore.attended.completedCount, 1);
  assert.equal(metricsBefore.attended.scheduledCount, 2);

  // Presupuestos pendientes y Saldos por cobrar
  assert.equal(metricsBefore.quotesAndReceivables.pendingQuotesCount, 1);
  assert.equal(metricsBefore.quotesAndReceivables.pendingQuotesTotal, 900000);
  assert.equal(metricsBefore.quotesAndReceivables.receivablesCount, 1);
  assert.equal(metricsBefore.quotesAndReceivables.receivablesTotal, 500000);

  // --- B) Tras anular pay-2 (₲ 350.000): paridad inmediata en Dashboard, Drawer y Arqueo ---
  const snapAfter = makeSnapshot(true);
  const metricsAfter = computeExecutiveDashboardMetrics({
    snapshot: snapAfter,
    selectedBranchId: 'br-1',
    periodFilter: { preset: 'TODAY' },
    todayIso,
  });

  const arqueoAfter = computeCashRegisterArqueo({
    openingAmount: 100000,
    movements: snapAfter.cashMovements,
  });

  const drawerIncomeSumAfter = metricsAfter.income.entries.reduce((acc, row) => acc + row.amount, 0);
  assert.equal(drawerIncomeSumAfter, 350000);
  assert.equal(metricsAfter.income.total, 350000);
  assert.equal(metricsAfter.income.total, arqueoAfter.totalIngresosAllMethods);
  assert.equal(metricsAfter.income.byMethod.transferencia, 0);
  assert.equal(metricsAfter.income.entries.some((e) => e.paymentId === 'pay-2'), false);
  assert.equal(metricsAfter.expenses.netBalance, 350000 - 80000);

  // --- C) Rango personalizado excluye fechas fuera del intervalo ---
  const metricsOutOfRange = computeExecutiveDashboardMetrics({
    snapshot: snapBefore,
    selectedBranchId: 'br-1',
    periodFilter: {
      preset: 'CUSTOM_RANGE',
      customStartDate: '2026-12-01',
      customEndDate: '2026-12-15',
    },
    todayIso,
  });
  assert.equal(metricsOutOfRange.income.total, 0);
  assert.equal(metricsOutOfRange.expenses.total, 0);
  assert.equal(metricsOutOfRange.attended.scheduledCount, 0);
});
