import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildPatientQuoteDTO,
  buildPatientReceiptDTO,
  buildWhatsAppMessage,
} from '../src/utils/patientDocumentSanitizer.ts';
import {
  buildPatientQuotePdfDocument,
  buildPatientReceiptPdfDocument,
} from '../src/utils/patientDocumentPdf.ts';
import {
  mergeManualCashRegisterObservations,
  parseCashRegisterObservations,
} from '../src/utils/cashClosureArqueo.ts';
import { dbStore } from '../src/db/inMemoryStore.ts';

test('Recibos: muestra observación en DTO, PDF (A5 y 80mm) y WhatsApp solo cuando tiene texto', () => {
  const organization = {
    tradeName: 'Clínica García',
    name: 'Clínica García S.A.',
    address: 'Juan León Mallorquín c/ 14 de Mayo',
    city: 'Encarnación',
    country: 'Paraguay',
    phone: '+595 986 945 352',
  };
  const patient = {
    firstName: 'Luana',
    lastName: 'Fleitas',
    documentNumber: '4.567.890',
    documentType: 'CI',
    whatsapp: '0984805602',
  };

  // Caso 1: Con observación tipeada (con espacios laterales que deben limpiarse)
  const receiptWithObs = buildPatientReceiptDTO({
    payment: {
      receiptNumber: 'REC-0001-000101',
      amount: 250000,
      paymentMethod: 'EFECTIVO',
      status: 'COMPLETADO',
      notes: 'Cuota ortodoncia',
      observations: '  Pago correspondiente a 2da cuota, ajuste de brackets  ',
      createdAt: '2026-12-17T14:30:00.000Z',
    },
    patient,
    organization,
  });

  assert.equal(receiptWithObs.observation, 'Pago correspondiente a 2da cuota, ajuste de brackets');

  const waWithObs = buildWhatsAppMessage(receiptWithObs);
  assert.ok(
    waWithObs.includes('• Observación: Pago correspondiente a 2da cuota, ajuste de brackets'),
    'WhatsApp debe incluir la línea Observación cuando el cajero escribió contenido'
  );

  const pdfA5WithObs = buildPatientReceiptPdfDocument(receiptWithObs, { format: 'A5' }).output();
  assert.ok(pdfA5WithObs.includes('Observaci'));
  assert.ok(pdfA5WithObs.includes('Pago correspondiente a 2da cuota, ajuste de brackets'));
  assert.ok(!/onrender\.com|http:\/\/|https:\/\//i.test(pdfA5WithObs));

  const pdf80WithObs = buildPatientReceiptPdfDocument(receiptWithObs, {
    format: 'TICKET_80MM',
  }).output();
  assert.ok(pdf80WithObs.includes('Pago correspondiente a 2da cuota, ajuste de brackets'));

  // Caso 2: Sin observación (vacía o solo espacios) -> fila completamente oculta
  const receiptWithoutObs = buildPatientReceiptDTO({
    payment: {
      receiptNumber: 'REC-0001-000102',
      amount: 120000,
      paymentMethod: 'EFECTIVO',
      status: 'COMPLETADO',
      notes: 'Consulta y diagnóstico',
      observations: '   ',
      createdAt: '2026-12-17T14:35:00.000Z',
    },
    patient,
    organization,
  });

  assert.equal(receiptWithoutObs.observation, null);

  const waWithoutObs = buildWhatsAppMessage(receiptWithoutObs);
  assert.ok(
    !waWithoutObs.includes('Observación:'),
    'WhatsApp debe omitir la fila Observación cuando está vacía'
  );

  const pdfA5WithoutObs = buildPatientReceiptPdfDocument(receiptWithoutObs, {
    format: 'A5',
  }).output();
  assert.ok(
    !pdfA5WithoutObs.includes('Observaci'),
    'PDF A5 debe ocultar completamente la etiqueta Observación cuando está vacía'
  );

  const pdf80WithoutObs = buildPatientReceiptPdfDocument(receiptWithoutObs, {
    format: 'TICKET_80MM',
  }).output();
  assert.ok(
    !pdf80WithoutObs.includes('Observaci'),
    'PDF Ticket 80mm debe ocultar completamente la etiqueta Observación cuando está vacía'
  );
});

test('Caja: conserva notas manuales de apertura y cierre en líneas separadas, y guarda null si quedan vacías', () => {
  assert.equal(mergeManualCashRegisterObservations('', ''), null);
  assert.equal(mergeManualCashRegisterObservations('   ', null), null);
  assert.equal(
    mergeManualCashRegisterObservations('  Fondo en billetes chicos  ', ''),
    'Fondo en billetes chicos'
  );
  assert.equal(
    mergeManualCashRegisterObservations(null, '  Sobrante verificado de Gs. 5.000  '),
    'Sobrante verificado de Gs. 5.000'
  );
  assert.equal(
    mergeManualCashRegisterObservations('Fondo en billetes chicos', 'Sobrante verificado'),
    'Fondo en billetes chicos\nSobrante verificado'
  );
  assert.equal(
    mergeManualCashRegisterObservations('Nota igual', '  Nota igual  '),
    'Nota igual'
  );

  // Verificación con parser de observaciones: nunca inyecta frases automáticas en manualObservations
  const parsedBoth = parseCashRegisterObservations({
    closureType: 'MANUAL',
    observations: mergeManualCashRegisterObservations('Nota apertura', 'Nota cierre'),
  });
  assert.equal(parsedBoth.manualObservations, 'Nota apertura\nNota cierre');
  assert.equal(parsedBoth.systemEvents.length, 0);

  const parsedEmptyAuto = parseCashRegisterObservations({
    closureType: 'AUTOMATICO_SIN_ARQUEO',
    closingAmountExpected: 350000,
    observations: null,
  });
  assert.equal(parsedEmptyAuto.manualObservations, null);
  assert.equal(parsedEmptyAuto.systemEvents.length, 1);
  assert.equal(parsedEmptyAuto.systemEvents[0].kind, 'AUTO_CLOSE');
});

test('Caja (flujo en store): apertura y cierre guardan exactamente lo escrito o null si vacío', () => {
  const snap = dbStore.getSnapshot();
  const branch = snap.branches[0];
  const actorId = snap.users[0].id;
  assert.ok(branch && actorId);

  // Cerrar cualquier turno abierto previo en esa sucursal para aislar la prueba
  const existingOpen = dbStore.getOpenCashRegisterForBranch(branch.id);
  if (existingOpen) {
    dbStore.closeCashRegister({
      cashRegisterId: existingOpen.id,
      closingAmountReal: existingOpen.openingAmount || 0,
      withdrawalAmount: 0,
      observations: null,
      actorUserId: actorId,
    });
  }

  // Turno 1: Con nota manual en apertura y nota manual en cierre
  const reg1 = dbStore.openCashRegister({
    branchId: branch.id,
    openingAmount: 100000,
    observations: '  Recibí fondo en efectivo  ',
    actorUserId: actorId,
  });
  assert.equal(reg1.observations, 'Recibí fondo en efectivo');

  dbStore.closeCashRegister({
    cashRegisterId: reg1.id,
    closingAmountReal: 100000,
    withdrawalAmount: 0,
    observations: '  Arqueo exacto al cierre  ',
    actorUserId: actorId,
  });
  const closedReg1 = dbStore.getCashRegisters().find((r: any) => r.id === reg1.id);
  assert.equal(
    closedReg1?.observations,
    'Recibí fondo en efectivo\nArqueo exacto al cierre'
  );

  // Turno 2: Sin escribir nada ni en apertura ni en cierre -> queda null
  const reg2 = dbStore.openCashRegister({
    branchId: branch.id,
    openingAmount: 100000,
    observations: '   ',
    actorUserId: actorId,
  });
  assert.equal(reg2.observations, null);

  dbStore.closeCashRegister({
    cashRegisterId: reg2.id,
    closingAmountReal: 100000,
    withdrawalAmount: 0,
    observations: '',
    actorUserId: actorId,
  });
  const closedReg2 = dbStore.getCashRegisters().find((r: any) => r.id === reg2.id);
  assert.equal(closedReg2?.observations, null);
});

test('Presupuestos: observaciones vacías por defecto, no se sobrescriben al cambiar vigencia, y se muestran condicionalmente', () => {
  const organization = {
    tradeName: 'Clínica García',
    address: 'Juan León Mallorquín c/ 14 de Mayo',
    city: 'Encarnación',
    country: 'Paraguay',
    phone: '+595 986 945 352',
  };
  const patient = {
    firstName: 'Lucas',
    lastName: 'Arrua',
    whatsapp: '0984805602',
  };

  // Caso 1: Con observación escrita manualmente
  const dtoWithObs = buildPatientQuoteDTO({
    quote: {
      quoteNumber: 'PRE-2026-00901',
      createdAt: '2026-12-17T10:00:00.000Z',
      validUntil: '2027-01-31',
      totalAmount: 450000,
      discountAmount: 0,
      finalAmount: 450000,
      notes: 'Se puede abonar en 2 cuotas mensuales sin recargo.',
    },
    items: [
      {
        description: 'Endodoncia Molar',
        toothNumber: 36,
        quantity: 1,
        unitPrice: 450000,
        subtotal: 450000,
      },
    ],
    patient,
    organization,
    odontologist: { firstName: 'Carlos', lastName: 'Méndez', roleId: 'ODONTOLOGO' },
  });

  assert.equal(dtoWithObs.notes, 'Se puede abonar en 2 cuotas mensuales sin recargo.');
  const pdfWithObs = buildPatientQuotePdfDocument(dtoWithObs).output();
  assert.ok(pdfWithObs.includes('OBSERVACIONES'));
  assert.ok(pdfWithObs.includes('Se puede abonar en 2 cuotas mensuales sin recargo.'));
  assert.ok(!/onrender\.com|http:\/\/|https:\/\//i.test(pdfWithObs));

  const waWithObs = buildWhatsAppMessage(dtoWithObs);
  assert.ok(waWithObs.includes('*Observaciones:* Se puede abonar en 2 cuotas mensuales sin recargo.'));

  // Caso 2: Sin observación -> bloque oculto en PDF y WhatsApp
  const dtoWithoutObs = buildPatientQuoteDTO({
    quote: {
      quoteNumber: 'PRE-2026-00902',
      createdAt: '2026-12-17T10:00:00.000Z',
      validUntil: '2027-01-16',
      totalAmount: 120000,
      discountAmount: 0,
      finalAmount: 120000,
      notes: '',
    },
    items: [
      {
        description: 'Consulta y Diagnóstico',
        quantity: 1,
        unitPrice: 120000,
        subtotal: 120000,
      },
    ],
    patient,
    organization,
    odontologist: { firstName: 'Carlos', lastName: 'Méndez', roleId: 'ODONTOLOGO' },
  });

  assert.equal(dtoWithoutObs.notes, null);
  const pdfWithoutObs = buildPatientQuotePdfDocument(dtoWithoutObs).output();
  assert.ok(!pdfWithoutObs.includes('OBSERVACIONES'));
  const waWithoutObs = buildWhatsAppMessage(dtoWithoutObs);
  assert.ok(!waWithoutObs.includes('*Observaciones:*'));

  // Verificación estática de CreateQuoteModal: vacío por defecto y handleSelectValidDays no altera notes
  const createQuoteSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/quotes/CreateQuoteModal.tsx'),
    'utf8'
  );
  assert.ok(
    !createQuoteSrc.includes('Financiación hasta en 3 cuotas sin intereses'),
    'CreateQuoteModal no debe precargar textos automáticos en notas'
  );
  assert.ok(
    !createQuoteSrc.includes('syncValidityInNotes'),
    'Cambiar la vigencia en CreateQuoteModal no debe sobrescribir ni alterar las observaciones tipeadas'
  );
});
