import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROFESSIONAL_SELECT_PLACEHOLDER,
  getActiveHealthProfessionalsForScope,
  resolveDefaultProfessionalId,
} from '../src/utils/healthProfessional.ts';
import { evaluateCommissionsForEvent } from '../src/db/payrollEngine.ts';
import { addTreatment, createQuote } from '../src/db/store/billingInsuranceStore.ts';
import { generateInitialSeedData } from '../src/db/seeds/initial-seed.ts';

test('Punto 1 — resolveDefaultProfessionalId respeta reglas de preselección, edición e inicio vacío', () => {
  assert.equal(PROFESSIONAL_SELECT_PLACEHOLDER, 'Seleccione profesional');

  const doc1 = {
    id: 'doc-1',
    organizationId: 'org-a',
    roleId: 'ODONTOLOGO',
    firstName: 'Ana',
    lastName: 'Gómez',
    professionalLicense: 'MAT-101',
    status: 'ACTIVE',
  };
  const doc2 = {
    id: 'doc-2',
    organizationId: 'org-a',
    roleId: 'ODONTOLOGO',
    firstName: 'Bruno',
    lastName: 'Pérez',
    professionalLicense: 'MAT-202',
    status: 'ACTIVE',
  };
  const adminWithLicense = {
    id: 'admin-doc',
    organizationId: 'org-a',
    roleId: 'ADMIN_ORGANIZACION',
    firstName: 'Carla',
    lastName: 'Directora',
    professionalLicense: 'MAT-303',
    status: 'ACTIVE',
  };
  const recep = {
    id: 'recep-1',
    organizationId: 'org-a',
    roleId: 'RECEPCION',
    firstName: 'Laura',
    lastName: 'Recepción',
    status: 'ACTIVE',
  };
  const inactiveDoc = {
    id: 'doc-inactive',
    organizationId: 'org-a',
    roleId: 'ODONTOLOGO',
    firstName: 'Viejo',
    lastName: 'Doctor',
    status: 'INACTIVE',
  };

  // 1) Recepción / Admin con 2+ profesionales activos -> inicia vacío ("")
  assert.equal(
    resolveDefaultProfessionalId({
      professionals: [doc1, doc2],
      currentUserId: recep.id,
      isEditing: false,
    }),
    ''
  );

  // 2) Usuario logueado es ODONTOLOGO -> se preselecciona a sí mismo
  assert.equal(
    resolveDefaultProfessionalId({
      professionals: [doc1, doc2],
      currentUserId: doc2.id,
      isEditing: false,
    }),
    doc2.id
  );

  // 3) Usuario logueado con matrícula cargada (aunque rol sea ADMIN_ORGANIZACION) -> se preselecciona a sí mismo
  assert.equal(
    resolveDefaultProfessionalId({
      professionals: [doc1, adminWithLicense],
      currentUserId: adminWithLicense.id,
      isEditing: false,
    }),
    adminWithLicense.id
  );

  // 4) Clínica/sucursal con un ÚNICO profesional activo -> preselecciona ese único profesional (editable)
  assert.equal(
    resolveDefaultProfessionalId({
      professionals: [doc1, inactiveDoc],
      currentUserId: recep.id,
      isEditing: false,
    }),
    doc1.id
  );

  // 5) Sin profesionales activos -> inicia vacío ("")
  assert.equal(
    resolveDefaultProfessionalId({
      professionals: [inactiveDoc, recep],
      currentUserId: recep.id,
      isEditing: false,
    }),
    ''
  );

  // 6) Modo edición -> respeta SIEMPRE el profesional guardado (aunque esté inactivo o vacío), nunca reasigna
  assert.equal(
    resolveDefaultProfessionalId({
      professionals: [doc1, doc2],
      currentUserId: doc1.id,
      existingProfessionalId: inactiveDoc.id,
      isEditing: true,
    }),
    inactiveDoc.id
  );
  assert.equal(
    resolveDefaultProfessionalId({
      professionals: [doc1],
      currentUserId: doc1.id,
      existingProfessionalId: '',
      isEditing: true,
    }),
    ''
  );
});

test('Punto 1 — getActiveHealthProfessionalsForScope filtra por empresa activa y sucursal', () => {
  const users = [
    { id: 'd-a1', organizationId: 'org-a', roleId: 'ODONTOLOGO', status: 'ACTIVE' },
    { id: 'd-a2', organizationId: 'org-a', roleId: 'ODONTOLOGO', status: 'ACTIVE' },
    { id: 'd-a-inact', organizationId: 'org-a', roleId: 'ODONTOLOGO', status: 'INACTIVE' },
    { id: 'adm-a', organizationId: 'org-a', roleId: 'ADMIN_ORGANIZACION', status: 'ACTIVE' },
    { id: 'd-b1', organizationId: 'org-b', roleId: 'ODONTOLOGO', status: 'ACTIVE' },
  ];
  const userBranches = [
    { userId: 'd-a1', branchId: 'branch-a1' },
    { userId: 'd-a2', branchId: 'branch-a2' },
    { userId: 'd-b1', branchId: 'branch-b1' },
  ];

  // Solo profesionales activos de Org A asignados a branch-a1
  const scopedA1 = getActiveHealthProfessionalsForScope(users, {
    organizationId: 'org-a',
    branchId: 'branch-a1',
    userBranches,
  });
  assert.deepEqual(
    scopedA1.map((u) => u.id),
    ['d-a1']
  );

  // Sucursal sin mapeos explícitos en userBranches -> usa profesionales activos de Org A (nunca Org B)
  const scopedA3 = getActiveHealthProfessionalsForScope(users, {
    organizationId: 'org-a',
    branchId: 'branch-a-sin-mapeo',
    userBranches,
  });
  assert.deepEqual(
    scopedA3.map((u) => u.id),
    ['d-a1', 'd-a2']
  );
});

test('Punto 1 — Sin asignación silenciosa al primer odontólogo en store ni error en motor de comisiones', () => {
  const data = generateInitialSeedData();
  const orgId = data.organization.id;
  const branchId = data.branches[0].id;

  // Agregar dos odontólogos y un paciente exclusivamente en memoria
  data.users.push(
    {
      id: 'doc-silent-1',
      organizationId: orgId,
      roleId: 'ODONTOLOGO',
      firstName: 'Primero',
      lastName: 'Doctor',
      status: 'ACTIVE',
    },
    {
      id: 'doc-silent-2',
      organizationId: orgId,
      roleId: 'ODONTOLOGO',
      firstName: 'Segundo',
      lastName: 'Doctor',
      status: 'ACTIVE',
    }
  );
  const patId = 'pat-pure-test-01';
  data.patients.push({
    id: patId,
    organizationId: orgId,
    primaryBranchId: branchId,
    firstName: 'Paciente',
    lastName: 'Prueba',
    documentType: 'CI',
    documentNumber: '7777777',
    phone: '+595981777777',
    status: 'ACTIVE',
  });

  const actor = {
    userId: data.users[0].id,
    role: 'SUPER_ADMIN',
    organizationId: orgId,
    allowedBranchIds: [branchId],
  };
  let quoteSeq = 0;
  let receiptSeq = 0;
  const pureCtx: any = {
    getData: () => data,
    setData: () => {},
    getOrganizationsList: () => [data.organization],
    setOrganizationsList: () => {},
    revokedUserSessions: new Map<string, number>(),
    getEffectiveActor: () => actor,
    getCurrentActor: () => actor,
    getSessionToken: () => null,
    notify: () => {},
    saveToStorage: () => {},
    saveToLocalStorageOnly: () => {},
    emitListeners: () => {},
    addAuditLog: () => null,
    getBranches: () => data.branches,
    getBranchSettings: () => null,
    getNextQuoteNumber: () => `P-${String(++quoteSeq).padStart(4, '0')}`,
    getNextReceiptNumber: () => `R-${String(++receiptSeq).padStart(4, '0')}`,
    getNextInvoiceNumber: () => '001-001-0000001',
    addCashMovement: () => null,
  };

  // Crear presupuesto y tratamiento sin odontologistId -> NO debe asignarse silenciosamente doc-silent-1
  const q = createQuote(pureCtx, {
    branchId,
    patientId: patId,
    items: [{ description: 'Limpieza', quantity: 1, unitPrice: 150000, subtotal: 150000 }],
  });
  assert.equal(q.odontologistId, null);

  const t = addTreatment(pureCtx, {
    branchId,
    patientId: patId,
    title: 'Control general',
    totalAmount: 150000,
  });
  assert.equal(t.odontologistId, null);

  // Motor de comisiones maneja odontologistUserId=null sin errores
  const generated = evaluateCommissionsForEvent(data, {
    eventType: 'PAYMENT_COLLECTED',
    organizationId: orgId,
    branchId,
    patientId: patId,
    treatmentId: t.id,
    odontologistUserId: null,
    amount: 150000,
    eventDate: '2026-12-03',
  });
  assert.ok(Array.isArray(generated));
});
