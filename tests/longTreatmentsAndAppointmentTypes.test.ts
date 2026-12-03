import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { dbStore } from '../src/db/inMemoryStore.ts';
import {
  APPOINTMENT_TYPE_META,
  addDaysToIsoDateSafe,
  computeSuggestedPaymentAmount,
  formatIsoDateShort,
  getAppointmentDisplayTitle,
  getNextControlDateStatus,
  isLongTreatmentPlan,
  normalizeAppointmentType,
  normalizeTreatmentPlanType,
} from '../src/utils/longTreatmentsAndAppointments.ts';

async function apiRequest(
  baseUrl: string,
  endpoint: string,
  opts: { method?: string; body?: string; headers?: Record<string, string>; cookie?: string } = {}
) {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (opts.cookie) {
    headers['Cookie'] = opts.cookie;
  }
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-json
  }
  const setCookie = res.headers.get('set-cookie');
  const sidMatch = setCookie?.match(/odontopro_sid=([^;]+)/);
  return {
    status: res.status,
    json,
    text,
    sidCookie: sidMatch ? `odontopro_sid=${sidMatch[1]}` : '',
  };
}

function resetStoreAsSuperAdmin() {
  const snap = dbStore.getSnapshot();
  const sa = snap.users.find((u) => u.roleId === 'SUPER_ADMIN') || snap.users[0];
  dbStore.resetToSeed({
    userId: sa.id,
    role: sa.roleId,
    organizationId: sa.organizationId,
  });
}

test('Utilidades compartidas — Planes largos (ortodoncia) y tipos de turno sin arancel', () => {
  assert.equal(normalizeTreatmentPlanType('cuotas'), 'CUOTAS');
  assert.equal(normalizeTreatmentPlanType('SESIONES'), 'SESIONES');
  assert.equal(normalizeTreatmentPlanType('otro'), 'ESTANDAR');
  assert.equal(normalizeTreatmentPlanType(null), 'ESTANDAR');

  assert.equal(normalizeAppointmentType('primera_consulta'), 'PRIMERA_CONSULTA');
  assert.equal(normalizeAppointmentType('CONTROL'), 'CONTROL');
  assert.equal(normalizeAppointmentType('URGENCIA'), 'URGENCIA');
  assert.equal(normalizeAppointmentType('SERVICIO'), 'SERVICIO');
  assert.equal(normalizeAppointmentType(undefined, true), 'SERVICIO');
  assert.equal(normalizeAppointmentType(undefined, false), 'PRIMERA_CONSULTA');

  assert.equal(
    getAppointmentDisplayTitle({ appointmentType: 'PRIMERA_CONSULTA', serviceId: null }, null),
    'Primera consulta'
  );
  assert.equal(
    getAppointmentDisplayTitle({ appointmentType: 'CONTROL', serviceId: null }, null),
    'Control / Revisión'
  );
  assert.equal(
    getAppointmentDisplayTitle({ appointmentType: 'URGENCIA', serviceId: null }, null),
    'Urgencia odontológica'
  );
  assert.equal(
    getAppointmentDisplayTitle({ appointmentType: 'SERVICIO', serviceId: 'srv-1' }, { name: 'Profilaxis Dental' }),
    'Profilaxis Dental'
  );

  assert.equal(addDaysToIsoDateSafe('2026-05-01', 30), '2026-05-31');
  assert.equal(addDaysToIsoDateSafe('2026-12-15', 30), '2027-01-14');
  assert.equal(formatIsoDateShort('2026-06-05'), '05/06/2026');

  assert.equal(isLongTreatmentPlan({ treatmentPlanType: 'ESTANDAR' }), false);
  assert.equal(isLongTreatmentPlan({ treatmentPlanType: 'CUOTAS', totalSessions: 24 }), true);
  assert.equal(isLongTreatmentPlan({ treatmentPlanType: 'SESIONES', totalSessions: 12 }), true);

  // Cuota mensual sugerida nunca excede el saldo restante
  assert.equal(
    computeSuggestedPaymentAmount({
      treatmentPlanType: 'CUOTAS',
      installmentAmount: 250_000,
      balanceDue: 6_000_000,
    }),
    250_000
  );
  assert.equal(
    computeSuggestedPaymentAmount({
      treatmentPlanType: 'CUOTAS',
      installmentAmount: 250_000,
      balanceDue: 120_000,
    }),
    120_000
  );
  assert.equal(
    computeSuggestedPaymentAmount({
      treatmentPlanType: 'SESIONES',
      installmentAmount: null,
      balanceDue: 1_500_000,
    }),
    1_500_000
  );

  assert.equal(getNextControlDateStatus('2026-05-10', '2026-05-15'), 'overdue');
  assert.equal(getNextControlDateStatus('2026-05-15', '2026-05-15'), 'today');
  assert.equal(getNextControlDateStatus('2026-06-01', '2026-05-15'), 'upcoming');
  assert.equal(getNextControlDateStatus(null, '2026-05-15'), null);
});

test('Store — Plan de ortodoncia a 24 cuotas, abono mes a mes, control sin cobro y turno sin servicio', () => {
  resetStoreAsSuperAdmin();
  const snap = dbStore.getSnapshot();
  const branch = snap.branches[0];
  const doctor = snap.users.find((u) => u.roleId === 'ODONTOLOGO') || snap.users[0];
  const actor = snap.users[0];
  const patient = dbStore.addPatient({
    firstName: 'Lucía',
    lastName: 'Mendoza',
    documentType: 'CI',
    documentNumber: '5123456',
    phone: '+595981555111',
    primaryBranchId: branch.id,
    modality: 'PARTICULAR',
    actorUserId: actor.id,
  });

  const orthoPlan = dbStore.addTreatment({
    patientId: patient.id,
    branchId: branch.id,
    odontologistId: doctor.id,
    title: 'Ortodoncia Fija Metálica (24 meses)',
    totalAmount: 6_500_000,
    paidAmount: 500_000,
    status: 'PLANIFICADO',
    treatmentPlanType: 'CUOTAS',
    totalSessions: 24,
    completedSessions: 0,
    downPaymentAmount: 500_000,
    installmentAmount: 250_000,
    nextControlDate: '2026-05-15',
    actorUserId: actor.id,
  });

  assert.equal(orthoPlan.treatmentPlanType, 'CUOTAS');
  assert.equal(orthoPlan.totalSessions, 24);
  assert.equal(orthoPlan.completedSessions, 0);
  assert.equal(orthoPlan.downPaymentAmount, 500_000);
  assert.equal(orthoPlan.installmentAmount, 250_000);
  assert.equal(orthoPlan.paidAmount, 500_000);
  assert.equal(orthoPlan.balanceDue, 6_000_000);
  assert.equal(orthoPlan.nextControlDate, '2026-05-15');

  // Cobro mensual con avance de sesión y actualización de próximo control
  const afterPayment = dbStore.recordTreatmentPayment(
    orthoPlan.id,
    250_000,
    'TRANSFERENCIA',
    'REC-ORTHO-0001',
    actor.id,
    undefined,
    null,
    { incrementSession: true, nextControlDate: '2026-06-15' }
  )!;
  assert.equal(afterPayment.paidAmount, 750_000);
  assert.equal(afterPayment.balanceDue, 5_750_000);
  assert.equal(afterPayment.completedSessions, 1);
  assert.equal(afterPayment.status, 'EN_PROGRESO');
  assert.equal(afterPayment.nextControlDate, '2026-06-15');

  // Control clínico sin cobro (solo avanza sesión y fecha de próximo control)
  const afterControl = dbStore.updateTreatmentProgress(
    orthoPlan.id,
    {
      incrementSession: true,
      nextControlDate: '2026-07-15',
      controlNote: 'Ajuste de elásticos intermaxilares',
    },
    actor.id
  )!;
  assert.equal(afterControl.completedSessions, 2);
  assert.equal(afterControl.balanceDue, 5_750_000, 'Registrar control sin cobro no debe alterar el saldo');
  assert.equal(afterControl.nextControlDate, '2026-07-15');
  assert.match(afterControl.notes || '', /Ajuste de elásticos intermaxilares/);

  // Turno de primera consulta sin servicio del catálogo
  const firstConsult = dbStore.addAppointment({
    branchId: branch.id,
    patientId: patient.id,
    odontologistId: doctor.id,
    appointmentType: 'PRIMERA_CONSULTA',
    serviceId: null,
    appointmentDate: '2026-08-20',
    startTime: '09:00:00',
    endTime: '09:30:00',
    durationMin: APPOINTMENT_TYPE_META.PRIMERA_CONSULTA.defaultDurationMin,
    reason: APPOINTMENT_TYPE_META.PRIMERA_CONSULTA.defaultReason,
    actorUserId: actor.id,
  });
  assert.equal(firstConsult.appointmentType, 'PRIMERA_CONSULTA');
  assert.equal(firstConsult.serviceId, null);
});

test('E2E API — Cobro mensual de ortodoncia, control sin cobro (PATCH /progress) y turnos sin arancel', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odontopro-long-treat-'));
  process.env.DATA_DIR = tmpDir;
  process.env.NODE_ENV = 'production';

  const { createConfiguredApp } = await import('../server.ts');
  const { getServerDbState } = await import('../server/stateStore.ts');
  const { createPbkdf2Hash } = await import('../server/crypto.ts');

  const app = await createConfiguredApp({ skipFrontend: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const state = getServerDbState();
    const superAdmin = state.data.users.find((u: any) => u.roleId === 'SUPER_ADMIN')!;
    const hash = createPbkdf2Hash('OrthoTest#2026');
    superAdmin.passwordHash = hash.hash;
    superAdmin.passwordSalt = hash.salt;
    superAdmin.passwordIterations = hash.iterations;

    const branch = state.data.branches[0];
    const doctor = state.data.users.find((u: any) => u.roleId === 'ODONTOLOGO') || superAdmin;
    const nowIso = new Date().toISOString();

    const patient = {
      id: 'pat-ortho-e2e-1',
      organizationId: state.data.organization.id,
      primaryBranchId: branch.id,
      patientCode: 'PA-9001',
      firstName: 'Martín',
      lastName: 'Villalba',
      documentType: 'CI',
      documentNumber: '5222333',
      phone: '+595981222333',
      modality: 'PARTICULAR',
      status: 'ACTIVE',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    state.data.patients.push(patient);

    // Agregar un usuario de recepción (SIN permisos de tratamientos) para probar 403
    const receptionistHash = createPbkdf2Hash('RecepTest#2026');
    const limitedUserId = 'usr-ortho-limited-ro';
    state.data.users.push({
      id: limitedUserId,
      organizationId: state.data.organization.id,
      firstName: 'Sofía',
      lastName: 'SoloLectura',
      fullName: 'Sofía SoloLectura',
      email: 'sofia.ro@odontopro.test',
      username: 'sofia.ro',
      roleId: 'RECEPCION',
      primaryBranchId: branch.id,
      branchIds: [branch.id],
      status: 'ACTIVE',
      isActive: true,
      passwordHash: receptionistHash.hash,
      passwordSalt: receptionistHash.salt,
      passwordIterations: receptionistHash.iterations,
      createdAt: nowIso,
    });

    // Sembrar plan largo de ortodoncia a 24 cuotas en el estado del servidor
    const orthoTreatmentId = 'treat-ortho-e2e-24m';
    state.data.treatments.unshift({
      id: orthoTreatmentId,
      organizationId: state.data.organization.id,
      branchId: branch.id,
      patientId: patient.id,
      quoteId: null,
      treatmentCode: 'TR-9001',
      serviceId: null,
      appliedModality: 'PARTICULAR',
      appliedPlanId: null,
      appliedPlanName: null,
      originalListPrice: 6_500_000,
      finalAppliedPrice: 6_500_000,
      title: 'Ortodoncia Autoligada 24 meses',
      totalAmount: 6_500_000,
      paidAmount: 500_000,
      balanceDue: 6_000_000,
      status: 'PLANIFICADO',
      startDate: '2026-05-01',
      completedDate: null,
      toothNumbers: [],
      odontologistId: doctor.id,
      notes: 'Entrega inicial abonada al instalar brackets.',
      treatmentPlanType: 'CUOTAS',
      totalSessions: 24,
      completedSessions: 0,
      downPaymentAmount: 500_000,
      installmentAmount: 250_000,
      nextControlDate: '2026-05-15',
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const loginRes = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        identifier: superAdmin.username || superAdmin.email,
        password: 'OrthoTest#2026',
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.sidCookie;

    // 1) Cobro de cuota mensual #1 con incremento de sesión y nuevo próximo control
    const payRes = await apiRequest(baseUrl, `/api/treatments/${orthoTreatmentId}/payments`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        amount: 250_000,
        paymentMethod: 'TRANSFERENCIA',
        incrementSession: true,
        nextControlDate: '2026-06-15',
      }),
    });
    assert.equal(payRes.status, 201, `Cobro mensual falló: ${payRes.text}`);
    assert.equal(payRes.json.treatment.paidAmount, 750_000);
    assert.equal(payRes.json.treatment.balanceDue, 5_750_000);
    assert.equal(payRes.json.treatment.completedSessions, 1);
    assert.equal(payRes.json.treatment.status, 'EN_PROGRESO');
    assert.equal(payRes.json.treatment.nextControlDate, '2026-06-15');

    // 2) Sobrepago rechazado con 409 CONFLICT_OVERPAYMENT
    const overpayRes = await apiRequest(baseUrl, `/api/treatments/${orthoTreatmentId}/payments`, {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        amount: 6_000_000,
        paymentMethod: 'EFECTIVO',
      }),
    });
    assert.equal(overpayRes.status, 409);
    assert.equal(overpayRes.json.code, 'CONFLICT_OVERPAYMENT');

    // 3) Registrar control clínico sin cobro vía PATCH /api/treatments/:id/progress
    const progressRes = await apiRequest(baseUrl, `/api/treatments/${orthoTreatmentId}/progress`, {
      method: 'PATCH',
      cookie,
      body: JSON.stringify({
        incrementSession: true,
        nextControlDate: '2026-07-15',
        controlNote: 'Cambio de arco 0.016 NiTi superior e inferior',
      }),
    });
    assert.equal(progressRes.status, 200, `PATCH progress falló: ${progressRes.text}`);
    assert.equal(progressRes.json.treatment.completedSessions, 2);
    assert.equal(progressRes.json.treatment.balanceDue, 5_750_000);
    assert.equal(progressRes.json.treatment.nextControlDate, '2026-07-15');
    assert.match(progressRes.json.treatment.notes, /Cambio de arco 0\.016 NiTi/);
    assert.equal(progressRes.json.auditLogs[0].action, 'UPDATE_PROGRESS');

    // 4) Fecha inválida en PATCH /progress retorna 400
    const badDateRes = await apiRequest(baseUrl, `/api/treatments/${orthoTreatmentId}/progress`, {
      method: 'PATCH',
      cookie,
      body: JSON.stringify({
        nextControlDate: '15/07/2026',
      }),
    });
    assert.equal(badDateRes.status, 400);

    // 5) Usuario sin permiso de tratamientos es rechazado con 403 en PATCH /progress
    const recepLogin = await apiRequest(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'sofia.ro', password: 'RecepTest#2026' }),
    });
    assert.equal(recepLogin.status, 200);
    const forbiddenProgress = await apiRequest(baseUrl, `/api/treatments/${orthoTreatmentId}/progress`, {
      method: 'PATCH',
      cookie: recepLogin.sidCookie,
      body: JSON.stringify({ incrementSession: true }),
    });
    assert.equal(forbiddenProgress.status, 403);

    // 6) Turno de Primera consulta sin arancel del catálogo (serviceId: null)
    const firstConsultRes = await apiRequest(baseUrl, '/api/appointments', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        branchId: branch.id,
        patientId: patient.id,
        odontologistId: doctor.id,
        appointmentType: 'PRIMERA_CONSULTA',
        serviceId: null,
        appointmentDate: '2026-09-10',
        startTime: '09:00',
      }),
    });
    assert.equal(firstConsultRes.status, 201, `Turno PRIMERA_CONSULTA falló: ${firstConsultRes.text}`);
    assert.equal(firstConsultRes.json.appointment.appointmentType, 'PRIMERA_CONSULTA');
    assert.equal(firstConsultRes.json.appointment.serviceId, null);
    assert.equal(firstConsultRes.json.appointment.endTime, '09:30:00');
    assert.match(firstConsultRes.json.appointment.reason, /Primera consulta/i);

    // 7) Turno de Control sin arancel del catálogo (duración por defecto 20 min)
    const controlRes = await apiRequest(baseUrl, '/api/appointments', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        branchId: branch.id,
        patientId: patient.id,
        odontologistId: doctor.id,
        appointmentType: 'CONTROL',
        serviceId: null,
        appointmentDate: '2026-09-10',
        startTime: '10:00',
        reason: 'Control mensual de ortodoncia',
      }),
    });
    assert.equal(controlRes.status, 201, `Turno CONTROL falló: ${controlRes.text}`);
    assert.equal(controlRes.json.appointment.appointmentType, 'CONTROL');
    assert.equal(controlRes.json.appointment.serviceId, null);
    assert.equal(controlRes.json.appointment.endTime, '10:20:00');

    // 8) Turno de Urgencia sin arancel + validación anti-solapamiento (409)
    const urgencyRes = await apiRequest(baseUrl, '/api/appointments', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        branchId: branch.id,
        patientId: patient.id,
        odontologistId: doctor.id,
        appointmentType: 'URGENCIA',
        serviceId: null,
        appointmentDate: '2026-09-10',
        startTime: '11:00',
      }),
    });
    assert.equal(urgencyRes.status, 201, `Turno URGENCIA falló: ${urgencyRes.text}`);
    assert.equal(urgencyRes.json.appointment.appointmentType, 'URGENCIA');
    assert.equal(urgencyRes.json.appointment.serviceId, null);

    const conflictRes = await apiRequest(baseUrl, '/api/appointments', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        branchId: branch.id,
        patientId: patient.id,
        odontologistId: doctor.id,
        appointmentType: 'CONTROL',
        serviceId: null,
        appointmentDate: '2026-09-10',
        startTime: '11:10',
      }),
    });
    assert.equal(conflictRes.status, 409, 'El control anti-solapamiento debe seguir activo para turnos sin servicio');

    // 9) Turno de tipo SERVICIO sin serviceId es rechazado (400)
    const missingServiceRes = await apiRequest(baseUrl, '/api/appointments', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        branchId: branch.id,
        patientId: patient.id,
        odontologistId: doctor.id,
        appointmentType: 'SERVICIO',
        serviceId: null,
        appointmentDate: '2026-09-10',
        startTime: '15:00',
      }),
    });
    assert.equal(missingServiceRes.status, 400);

    // 10) Tipo de turno desconocido es rechazado (400)
    const invalidTypeRes = await apiRequest(baseUrl, '/api/appointments', {
      method: 'POST',
      cookie,
      body: JSON.stringify({
        branchId: branch.id,
        patientId: patient.id,
        odontologistId: doctor.id,
        appointmentType: 'OTRO_NO_VALIDO',
        serviceId: null,
        appointmentDate: '2026-09-10',
        startTime: '16:00',
      }),
    });
    assert.equal(invalidTypeRes.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
