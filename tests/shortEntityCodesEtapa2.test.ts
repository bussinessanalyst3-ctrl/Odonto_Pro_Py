import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildReceiptWhatsAppText } from '../src/utils/numberToWordsPYG.ts';
import {
  buildDoctorCommissionsCsv,
  computeDoctorCommissionsData,
} from '../src/components/reports/DoctorCommissionsReport.tsx';

const UUID_REGEX =
  /[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i;

test('Etapa 2 — buildReceiptWhatsAppText incluye códigos cortos PAC y TRA y nunca expone UUIDs', () => {
  const text = buildReceiptWhatsAppText({
    orgLegalName: 'Clínica Dental Modelo S.A.',
    taxId: '80012345-6',
    branchName: 'Casa Matriz',
    receiptNumber: 'REC-0001-000042',
    dateTimeLabel: '01/12/2026 10:30',
    patientName: 'María Gómez',
    patientCode: 'PAC-0007',
    patientDocument: '4.123.456',
    treatmentCode: 'TRA-0012',
    concept: 'Ortodoncia Metálica — Cuota 1',
    amount: 350000,
    paymentMethod: 'EFECTIVO',
    pendingBalance: 1650000,
    cashierName: 'Caja Central',
  });

  assert.ok(text.includes('N° de Recibo: REC-0001-000042'));
  assert.ok(text.includes('Paciente: María Gómez (PAC-0007)'));
  assert.ok(text.includes('Tratamiento: TRA-0012'));
  assert.ok(text.includes('Comprobante de pago interno. No válido como factura.'));
  assert.equal(UUID_REGEX.test(text), false);
});

test('Etapa 2 — DoctorCommissionsReport CSV incluye Codigo_Paciente y Codigo_Tratamiento y cero UUIDs', () => {
  const doctorId = '11111111-1111-4111-8111-111111111111';
  const patientId = '22222222-2222-4222-8222-222222222222';
  const treatmentId = '33333333-3333-4333-8333-333333333333';
  const paymentId = '44444444-4444-4444-8444-444444444444';
  const branchId = '55555555-5555-4555-8555-555555555555';

  const doctor = {
    id: doctorId,
    firstName: 'Carlos',
    lastName: 'Benítez',
    roleId: 'ODONTOLOGO',
    professionalLicense: 'MSPBS-9876',
    isHealthProfessional: true,
    isActive: true,
  };

  const fixtureSnapshot = {
    branches: [{ id: branchId, name: 'Casa Matriz', code: 'SUC-01' }],
    patients: [
      {
        id: patientId,
        patientCode: 'PAC-0007',
        firstName: 'María',
        lastName: 'Gómez',
        documentNumber: '4.123.456',
      },
    ],
    quotes: [],
    appointments: [],
    treatments: [
      {
        id: treatmentId,
        treatmentCode: 'TRA-0012',
        patientId,
        odontologistId: doctorId,
        branchId,
        title: 'Ortodoncia Metálica',
      },
    ],
    payments: [
      {
        id: paymentId,
        patientId,
        treatmentId,
        branchId,
        amount: 350000,
        status: 'COMPLETADO',
        receiptNumber: 'REC-0001-000042',
        createdAt: '2026-12-01T14:30:00.000Z',
      },
    ],
  };

  const data = computeDoctorCommissionsData({
    snapshot: fixtureSnapshot,
    doctorId,
    todayIso: '2026-12-01',
    commissionRate: 40,
    irpRetentionRate: 0,
  });

  assert.equal(data.finalItems.length, 1);
  assert.equal(data.finalItems[0].patientCode, 'PAC-0007');
  assert.equal(data.finalItems[0].treatmentCode, 'TRA-0012');

  const csv = buildDoctorCommissionsCsv({
    doctor,
    items: data.finalItems,
  });

  const headerLine = csv.replace(/^\uFEFF/, '').split('\n')[0];
  assert.ok(headerLine.includes('Codigo_Paciente'));
  assert.ok(headerLine.includes('Codigo_Tratamiento'));
  assert.ok(csv.includes('PAC-0007'));
  assert.ok(csv.includes('TRA-0012'));
  assert.equal(UUID_REGEX.test(csv), false);
});

test('Etapa 2 — ninguna pantalla intervenida muestra UUIDs truncados o completos al usuario', () => {
  const checkedFiles = [
    'src/components/patients/PatientDetailDrawer.tsx',
    'src/components/clinical/ClinicalRecordDetailModal.tsx',
    'src/components/audit/AuditLogDetailModal.tsx',
    'src/components/owner/OwnerClientsPanel.tsx',
    'src/components/CreatePatientModal.tsx',
    'src/components/cash/CashReceiptModal.tsx',
    'src/components/quotes/QuoteDetailModal.tsx',
  ];

  for (const relPath of checkedFiles) {
    const absPath = path.resolve(process.cwd(), relPath);
    const content = fs.readFileSync(absPath, 'utf8');
    assert.equal(
      /\.id\.slice\(/.test(content),
      false,
      `${relPath} no debe mostrar .id.slice(...)`
    );
    assert.equal(
      content.includes('{log.id}'),
      false,
      `${relPath} no debe renderizar {log.id}`
    );
    assert.equal(
      content.includes('UUID v4'),
      false,
      `${relPath} no debe mencionar UUID v4 en texto al usuario`
    );
  }
});

test('Etapa 2 — los módulos principales soportan búsqueda y visualización de códigos cortos', () => {
  const expectations: Array<{ file: string; tokens: string[] }> = [
    { file: 'src/components/AppHeader.tsx', tokens: ['patientCode', 'treatmentCode', 'appointmentCode'] },
    { file: 'src/components/patients/PatientManagementView.tsx', tokens: ['patientCode', 'PAC-0001'] },
    { file: 'src/components/treatments/TreatmentsManagementView.tsx', tokens: ['treatmentCode', 'patientCode', 'TRA-0001'] },
    { file: 'src/components/quotes/QuotesManagementView.tsx', tokens: ['patientCode', 'quoteNumber'] },
    { file: 'src/components/clinical/ClinicalRecordsView.tsx', tokens: ['recordCode', 'patientCode', 'EVO-'] },
    { file: 'src/components/appointments/AppointmentsCalendarView.tsx', tokens: ['appointmentCode', 'patientCode', 'CIT-0001'] },
    { file: 'src/components/cash/CashRegisterManagementView.tsx', tokens: ['patientCode', 'treatmentCode', 'REC-'] },
    { file: 'src/components/treatments/ClaimSheetModal.tsx', tokens: ['Codigo Paciente', 'Codigo Tratamiento'] },
    { file: 'src/components/payroll/StaffPayrollManagementView.tsx', tokens: ['Codigo_Colaborador'] },
    { file: 'src/components/reports/AdminFinancialReport.tsx', tokens: ['Codigo_Sucursal'] },
  ];

  for (const entry of expectations) {
    const content = fs.readFileSync(path.resolve(process.cwd(), entry.file), 'utf8');
    for (const token of entry.tokens) {
      assert.ok(content.includes(token), `${entry.file} debe contener ${token}`);
    }
  }
});
