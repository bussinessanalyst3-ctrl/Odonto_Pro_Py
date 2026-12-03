import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_COMBOBOX_MAX_RESULTS,
  buildPatientComboboxOptions,
  buildPendingTreatmentComboboxOptions,
  buildProfessionalComboboxOptions,
  buildServiceComboboxOptions,
  extractOptionCategories,
  filterComboboxOptions,
  getRecentPatientIdsFromSnapshot,
  getRecentServiceIdsFromSnapshot,
  normalizeSearchText,
  prepareComboboxOptions,
} from '../src/utils/comboboxSearch.ts';

test('Paso 3 — Búsqueda en vivo sin tildes/mayúsculas, en cualquier orden de palabras y combinada con filtro por categoría', () => {
  assert.equal(normalizeSearchText('  Prótesis   y Rehabilitación  '), 'protesis y rehabilitacion');

  const services = [
    {
      id: 'srv-1',
      code: 'EN-015',
      name: 'Endodoncia en dientes permanentes (3eros molares)',
      category: 'Endodoncia',
      defaultDurationMin: 60,
      basePrice: 1200000,
      status: 'ACTIVE',
    },
    {
      id: 'srv-2',
      code: 'PR-004',
      name: 'Corona metal porcelana',
      category: 'Prótesis y Rehabilitación',
      defaultDurationMin: 45,
      basePrice: 1700000,
      status: 'ACTIVE',
    },
    {
      id: 'srv-3',
      code: 'OP-001',
      name: 'Restauración estética con resina',
      category: 'Operatoria Dental',
      defaultDurationMin: 30,
      basePrice: 180000,
      status: 'ACTIVE',
    },
    {
      id: 'srv-inactive',
      code: 'DIAG-01',
      name: 'Servicio histórico inactivo',
      category: 'Diagnóstico',
      defaultDurationMin: 30,
      basePrice: 100000,
      status: 'INACTIVE',
    },
  ];

  const options = buildServiceComboboxOptions(services);
  // Inactivo no aparece para documentos nuevos
  assert.equal(options.length, 3);
  assert.equal(options[0].rightText, '₲ 1.200.000');
  assert.equal(options[0].secondaryText, 'Endodoncia · 60 min');

  // Histórico inactivo sí aparece si coincide con includeInactiveId
  const optionsWithHistorical = buildServiceComboboxOptions(services, {
    includeInactiveId: 'srv-inactive',
  });
  assert.equal(optionsWithHistorical.length, 4);

  const categories = extractOptionCategories(options);
  assert.deepEqual(categories, ['Endodoncia', 'Prótesis y Rehabilitación', 'Operatoria Dental']);

  const prepared = prepareComboboxOptions(options, ['srv-3']);

  // Sin búsqueda: recientes primero
  const emptyQuery = filterComboboxOptions(prepared, '');
  assert.equal(emptyQuery.items[0].value, 'srv-3');
  assert.equal(emptyQuery.items[0].isRecent, true);

  // Palabras en cualquier orden, sin tildes ni mayúsculas ("endo 3ros")
  const endoMatch = filterComboboxOptions(prepared, 'endo 3ros');
  assert.equal(endoMatch.totalMatched, 1);
  assert.equal(endoMatch.items[0].value, 'srv-1');

  // Orden inverso + código + sin tildes ("protesis corona")
  const protesisMatch = filterComboboxOptions(prepared, 'PROTESIS corona');
  assert.equal(protesisMatch.totalMatched, 1);
  assert.equal(protesisMatch.items[0].value, 'srv-2');

  // Combinación de búsqueda + filtro por categoría
  const catMismatch = filterComboboxOptions(prepared, 'corona', 'Endodoncia');
  assert.equal(catMismatch.totalMatched, 0);

  const catMatch = filterComboboxOptions(prepared, 'PR-004', 'Prótesis y Rehabilitación');
  assert.equal(catMatch.totalMatched, 1);
  assert.equal(catMatch.items[0].value, 'srv-2');
});

test('Paso 3 — Pacientes, profesionales, tratamientos pendientes y tope visible de 50 sin recorte oculto', () => {
  const patients = [
    {
      id: 'pat-1',
      patientCode: 'PAC-0042',
      firstName: 'María José',
      lastName: 'Benítez',
      documentNumber: '4.521.300',
      phone: '+595 981 555 222',
    },
    {
      id: 'pat-2',
      patientCode: 'PAC-0043',
      firstName: 'Carlos',
      lastName: 'Gómez',
      documentNumber: '3.200.111',
      phone: '0971-222-333',
    },
  ];

  const patPrepared = prepareComboboxOptions(buildPatientComboboxOptions(patients));
  assert.equal(filterComboboxOptions(patPrepared, 'benitez maria').items[0]?.value, 'pat-1');
  assert.equal(filterComboboxOptions(patPrepared, '4521300').items[0]?.value, 'pat-1');
  assert.equal(filterComboboxOptions(patPrepared, 'pac-0042').items[0]?.value, 'pat-1');
  assert.equal(filterComboboxOptions(patPrepared, '0971222333').items[0]?.value, 'pat-2');

  const professionals = [
    { id: 'doc-1', firstName: 'Laura', lastName: 'Villalba', specialty: 'Endodoncia', roleId: 'ODONTOLOGO' },
    { id: 'doc-2', firstName: 'Diego', lastName: 'Paredes', specialty: 'Ortodoncia', roleId: 'ODONTOLOGO' },
  ];
  const profPrepared = prepareComboboxOptions(buildProfessionalComboboxOptions(professionals));
  assert.equal(filterComboboxOptions(profPrepared, 'ortodoncia diego').items[0]?.value, 'doc-2');

  const pendingTreatments = [
    {
      id: 'tr-1',
      treatmentCode: 'TRA-0007',
      patientId: 'pat-1',
      title: 'Endodoncia molar pieza 36',
      balanceDue: 450000,
      status: 'EN_PROGRESO',
    },
    {
      id: 'tr-paid',
      treatmentCode: 'TRA-0008',
      patientId: 'pat-2',
      title: 'Limpieza pagada',
      balanceDue: 0,
      status: 'COMPLETADO',
    },
  ];
  const pendingPrepared = prepareComboboxOptions(
    buildPendingTreatmentComboboxOptions(pendingTreatments, patients)
  );
  assert.equal(pendingPrepared.length, 1);
  assert.equal(filterComboboxOptions(pendingPrepared, 'tra-0007 benitez').items[0]?.value, 'tr-1');

  // Recientes desde snapshot
  const recentSvcs = getRecentServiceIdsFromSnapshot({
    treatments: [
      { serviceId: 'srv-old', createdAt: '2026-01-01T10:00:00Z' },
      { serviceId: 'srv-new', createdAt: '2026-06-01T10:00:00Z' },
    ],
    appointments: [{ serviceId: 'srv-mid', createdAt: '2026-03-01T10:00:00Z' }],
  });
  assert.deepEqual(recentSvcs, ['srv-new', 'srv-mid', 'srv-old']);

  const recentPats = getRecentPatientIdsFromSnapshot({
    appointments: [{ patientId: 'pat-2', createdAt: '2026-06-10T10:00:00Z' }],
    payments: [{ patientId: 'pat-1', paymentDate: '2026-06-01T10:00:00Z' }],
  });
  assert.deepEqual(recentPats, ['pat-2', 'pat-1']);

  // Tope explícito de 50 resultados y rendimiento con 3.000 pacientes
  const largePatients = Array.from({ length: 3000 }, (_, i) => ({
    id: `pat-bulk-${i}`,
    patientCode: `PAC-${String(i + 1).padStart(4, '0')}`,
    firstName: i === 2999 ? 'Zulema' : 'Paciente',
    lastName: `Apellido ${i + 1}`,
    documentNumber: `${4000000 + i}`,
    phone: `0981${String(i).padStart(6, '0')}`,
  }));

  const t0 = performance.now();
  const largePrepared = prepareComboboxOptions(buildPatientComboboxOptions(largePatients));
  const capped = filterComboboxOptions(largePrepared, '', 'TODAS', DEFAULT_COMBOBOX_MAX_RESULTS);
  const specific = filterComboboxOptions(largePrepared, 'zulema pac-3000');
  const elapsedMs = performance.now() - t0;

  assert.equal(capped.items.length, 50);
  assert.equal(capped.totalMatched, 3000);
  assert.equal(capped.hasMore, true);
  assert.equal(specific.totalMatched, 1);
  assert.equal(specific.items[0].value, 'pat-bulk-2999');
  assert.equal(specific.hasMore, false);
  assert.ok(elapsedMs < 500, `Filtrado en memoria demasiado lento: ${elapsedMs.toFixed(1)}ms`);
});
