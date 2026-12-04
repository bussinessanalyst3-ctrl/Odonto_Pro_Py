import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LIST_PAGE_SIZE,
  LIST_PAGE_SIZE_OPTIONS,
  compareStringsSpanish,
  filterPreparedItems,
  matchesMultiWordSearch,
  normalizeSearchText,
  paginateItems,
  prepareSearchIndex,
  toTimestampSafe,
} from '../src/utils/listSearch.ts';

test('Punto 2 — Búsqueda insensible a mayúsculas, tildes y orden de palabras', () => {
  assert.equal(normalizeSearchText('  José   María  Gómez-Ñúñez  '), 'jose maria gomez-nunez');
  assert.equal(normalizeSearchText('Extracción de 3ros molares'), 'extraccion de 3ros molares');

  const patients = [
    {
      id: 'p1',
      code: 'PAC-00014',
      firstName: 'María José',
      lastName: 'Martínez Benítez',
      documentNumber: '4.521.890',
      phone: '+595 981 223 445',
    },
    {
      id: 'p2',
      code: 'PAC-00028',
      firstName: 'Carlos Andrés',
      lastName: 'López Giménez',
      documentNumber: '3.901.112',
      phone: '+595 971 889 100',
    },
    {
      id: 'p3',
      code: 'PAC-00105',
      firstName: 'Sofía Belén',
      lastName: 'Ramírez',
      documentNumber: '5.112.004',
      phone: '+595 985 400 777',
    },
  ];

  const indexed = prepareSearchIndex(patients, (p) => [
    p.code,
    p.firstName,
    p.lastName,
    p.documentNumber,
    p.phone,
  ]);

  // Orden invertido y sin tildes
  const byReversedName = filterPreparedItems(indexed, 'benitez maria');
  assert.deepEqual(
    byReversedName.map((p) => p.id),
    ['p1']
  );

  // Coincidencia parcial por código corto
  const byShortCode = filterPreparedItems(indexed, 'pac-00028');
  assert.deepEqual(
    byShortCode.map((p) => p.id),
    ['p2']
  );

  // Coincidencia combinada nombre + documento
  const byNameAndDoc = filterPreparedItems(indexed, '5.112 sofia');
  assert.deepEqual(
    byNameAndDoc.map((p) => p.id),
    ['p3']
  );

  // Búsqueda vacía devuelve todo el listado
  assert.equal(filterPreparedItems(indexed, '   ').length, 3);

  // Sin resultados
  assert.equal(filterPreparedItems(indexed, 'inexistente xyz').length, 0);

  assert.equal(
    matchesMultiWordSearch(
      normalizeSearchText('PRE-00045 Ortodoncia Metálica Completa Dr. Pérez'),
      'perez pre-00045 metalica'
    ),
    true
  );
});

test('Punto 2 — Paginación 25/50 por vista y ajuste seguro de página', () => {
  assert.equal(DEFAULT_LIST_PAGE_SIZE, 25);
  assert.deepEqual([...LIST_PAGE_SIZE_OPTIONS], [25, 50]);

  const rows = Array.from({ length: 63 }, (_, i) => ({ id: `row-${i + 1}`, seq: i + 1 }));

  // Página 1 con 25 por vista
  const p1 = paginateItems(rows, 1, 25);
  assert.equal(p1.totalItems, 63);
  assert.equal(p1.totalPages, 3);
  assert.equal(p1.currentPage, 1);
  assert.equal(p1.startIndex, 1);
  assert.equal(p1.endIndex, 25);
  assert.equal(p1.pageItems.length, 25);
  assert.equal(p1.pageItems[0].id, 'row-1');

  // Página 3 (última) con 25 por vista
  const p3 = paginateItems(rows, 3, 25);
  assert.equal(p3.currentPage, 3);
  assert.equal(p3.startIndex, 51);
  assert.equal(p3.endIndex, 63);
  assert.equal(p3.pageItems.length, 13);

  // Cambio a 50 por vista con página fuera de rango (página 3 -> se ajusta a 2)
  const clamped = paginateItems(rows, 3, 50);
  assert.equal(clamped.totalPages, 2);
  assert.equal(clamped.currentPage, 2);
  assert.equal(clamped.startIndex, 51);
  assert.equal(clamped.endIndex, 63);
  assert.equal(clamped.pageItems.length, 13);

  // Listado vacío
  const empty = paginateItems([], 4, 25);
  assert.equal(empty.totalItems, 0);
  assert.equal(empty.totalPages, 1);
  assert.equal(empty.currentPage, 1);
  assert.equal(empty.startIndex, 0);
  assert.equal(empty.endIndex, 0);
  assert.deepEqual(empty.pageItems, []);
});

test('Punto 2 — Rendimiento con volumen alto (3.000 registros pre-normalizados)', () => {
  const largeList = Array.from({ length: 3000 }, (_, i) => ({
    id: `REC-${String(i + 1).padStart(5, '0')}`,
    patient: i % 50 === 0 ? 'Ana Sofía González Cáceres' : `Paciente ${i + 1} Ejemplo`,
    method: i % 3 === 0 ? 'TRANSFERENCIA' : 'EFECTIVO',
    date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
  }));

  const indexed = prepareSearchIndex(largeList, (r) => [r.id, r.patient, r.method, r.date]);

  const t0 = performance.now();
  const hits = filterPreparedItems(indexed, 'caceres transferencia');
  const elapsedMs = performance.now() - t0;

  assert.ok(hits.length > 0);
  assert.equal(
    hits.every((h) => h.patient.includes('Cáceres') && h.method === 'TRANSFERENCIA'),
    true
  );
  assert.ok(elapsedMs < 250, `El filtrado sobre 3.000 registros tardó demasiado: ${elapsedMs.toFixed(1)}ms`);
});

test('Punto 2 — Ordenamiento en español y parseo seguro de fechas', () => {
  const names = ['Álvarez', 'Zorrilla', 'Benítez', 'abente'];
  const sorted = [...names].sort(compareStringsSpanish);
  assert.deepEqual(sorted, ['abente', 'Álvarez', 'Benítez', 'Zorrilla']);

  assert.equal(toTimestampSafe(null), 0);
  assert.equal(toTimestampSafe('fecha-invalida'), 0);
  assert.ok(toTimestampSafe('2026-12-03T12:00:00Z') > toTimestampSafe('2026-11-01T12:00:00Z'));
});
