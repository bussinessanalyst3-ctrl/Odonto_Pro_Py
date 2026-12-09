import { BASE_ROLES, STANDARD_SERVICES, PARAGUAY_DEPARTMENTS } from './paraguay-catalogs.ts';
import { ROLE_HIERARCHY } from '../../security/rbacHierarchy.ts';
import { simulateEntityCodesBackfill } from '../../utils/entityCodes.ts';

export interface SeedDataResult {
  organization: any;
  branches: any[];
  branchSettings: any[];
  dentalChairs: any[];
  roles: any[];
  users: any[];
  userBranches: any[];
  services: any[];
  branchServices: any[];
  insurancePlans: any[];
  planServicePrices: any[];
  insuranceClaims: any[];
  patients: any[];
  patientBranches: any[];
  appointments: any[];
  clinicalRecords: any[];
  odontograms: any[];
  odontogramItems: any[];
  quotes: any[];
  quoteItems: any[];
  treatments: any[];
  treatmentInstallments?: any[];
  cashRegisters: any[];
  cashMovements: any[];
  payments: any[];
  auditLogs: any[];
  employees: any[];
  employeeSalaries: any[];
  commissionRules: any[];
  generatedCommissions: any[];
  payrollSettlements: any[];
  payrollSettlementItems: any[];
  staffPayments: any[];
  branchReceiptSequences?: Record<string, number>;
  orgEntitySequences?: Record<string, number>;
}

export interface SeedOptions {
  includeDemoData?: boolean;
}

export function generateInitialSeedData(options: SeedOptions = {}): SeedDataResult {
  const includeDemoData = Boolean(options.includeDemoData);
  const orgId = '11111111-1111-4111-8111-111111111111';
  
  // 1. Organización Oficial (OdontoPro / Quality Solutions)
  const organization = {
    id: orgId,
    code: 'ODONTOPRO-PY',
    name: 'OdontoPro',
    tradeName: 'OdontoPro',
    legalName: 'Quality Solutions',
    companyType: 'E.A.S.',
    taxId: '7627641-4', // RUC Paraguay
    timbradoNumber: '15984260',
    timbradoVencimiento: '2026-12-31',
    countryCode: 'PRY',
    defaultCurrency: 'PYG',
    currencySymbol: '₲',
    timezone: 'America/Asuncion',
    phone: '+595 984 805 602',
    whatsapp: '+595 984 805 602',
    email: 'bussinessanalyst3@gmail.com',
    address: 'Encarnación, Paraguay',
    website: '',
    primaryColor: 'teal',
    customHexColor: '#0d9488',
    logoIcon: 'shield',
    status: 'ACTIVE',
    createdAt: new Date('2026-01-10T08:00:00.000Z'),
    updatedAt: new Date('2026-01-10T08:00:00.000Z'),
  };

  // 2. Sucursales
  const branchAsuId = '22222222-2222-4222-8222-222222222221';
  const branchSloId = '22222222-2222-4222-8222-222222222222';
  const branchLuqId = '22222222-2222-4222-8222-222222222223';

  const branches = [
    {
      id: branchAsuId,
      organizationId: orgId,
      code: 'SUC-ENC-01',
      name: 'Casa Central Encarnación',
      department: 'Itapúa',
      city: 'Encarnación',
      neighborhood: 'Centro',
      address: 'Encarnación, Paraguay',
      phone: '+595 984 805 602',
      whatsapp: '+595 984 805 602',
      email: 'bussinessanalyst3@gmail.com',
      openingTime: '07:30:00',
      closingTime: '19:30:00',
      status: 'ACTIVE',
      isMain: true,
      createdAt: new Date('2026-01-15T08:00:00.000Z'),
      updatedAt: new Date('2026-01-15T08:00:00.000Z'),
    },
    ...(includeDemoData
      ? [
          {
            id: branchSloId,
            organizationId: orgId,
            code: 'SUC-SLO-02',
            name: 'Sucursal San Lorenzo',
            department: 'Central',
            city: 'San Lorenzo',
            neighborhood: 'San Pedro',
            address: 'Ruta Mcal. Estigarribia Km 14.5 c/ Julia Miranda Cueto',
            phone: '+595 21 582 340',
            whatsapp: '+595 971 880 230',
            email: 'sanlorenzo@odontopro.com.py',
            openingTime: '08:00:00',
            closingTime: '19:00:00',
            status: 'ACTIVE',
            isMain: false,
            createdAt: new Date('2026-01-20T08:00:00.000Z'),
            updatedAt: new Date('2026-01-20T08:00:00.000Z'),
          },
          {
            id: branchLuqId,
            organizationId: orgId,
            code: 'SUC-LUQ-03',
            name: 'Sucursal Luque',
            department: 'Central',
            city: 'Luque',
            neighborhood: 'Cuarto Barrio',
            address: 'Avda. Corrales 312 c/ Cerro Corá',
            phone: '+595 21 643 110',
            whatsapp: '+595 982 770 450',
            email: 'luque@odontopro.com.py',
            openingTime: '08:00:00',
            closingTime: '18:30:00',
            status: 'ACTIVE',
            isMain: false,
            createdAt: new Date('2026-02-01T08:00:00.000Z'),
            updatedAt: new Date('2026-02-01T08:00:00.000Z'),
          },
        ]
      : []),
  ];

  const branchSettings = branches.map(b => ({
    branchId: b.id,
    appointmentDurationDefault: 30,
    slotInterval: 15,
    allowDoubleBooking: false,
    requireDocumentOnBooking: true,
    createdAt: new Date('2026-01-15T08:00:00.000Z'),
    updatedAt: new Date('2026-01-15T08:00:00.000Z'),
  }));

  // 2.1 Sillones Dentales (Dental Chairs) por Sucursal
  const chairAsu1 = '99999999-9999-4999-8999-999999999001';
  const chairAsu2 = '99999999-9999-4999-8999-999999999002';
  const chairSlo1 = '99999999-9999-4999-8999-999999999003';
  const chairSlo2 = '99999999-9999-4999-8999-999999999004';
  const chairLuq1 = '99999999-9999-4999-8999-999999999005';

  const dentalChairs = [
    {
      id: chairAsu1,
      organizationId: orgId,
      branchId: branchAsuId,
      name: 'Sillón 1 (Principal)',
      code: 'S1-ENC',
      room: 'Box Odontológico A',
      status: 'OPERATIVE',
      colorTag: 'teal',
      createdAt: new Date('2026-01-15T08:00:00.000Z'),
      updatedAt: new Date('2026-01-15T08:00:00.000Z'),
    },
    ...(includeDemoData
      ? [
          {
            id: chairAsu2,
            organizationId: orgId,
            branchId: branchAsuId,
            name: 'Sillón 2 (Quirúrgico/Endodoncia)',
            code: 'S2-ASU',
            room: 'Box Quirófano Menor B',
            status: 'OPERATIVE',
            colorTag: 'indigo',
            createdAt: new Date('2026-01-15T08:00:00.000Z'),
            updatedAt: new Date('2026-01-15T08:00:00.000Z'),
          },
          {
            id: chairSlo1,
            organizationId: orgId,
            branchId: branchSloId,
            name: 'Sillón 1 (General)',
            code: 'S1-SLO',
            room: 'Consultorio San Lorenzo 1',
            status: 'OPERATIVE',
            colorTag: 'teal',
            createdAt: new Date('2026-01-20T08:00:00.000Z'),
            updatedAt: new Date('2026-01-20T08:00:00.000Z'),
          },
          {
            id: chairSlo2,
            organizationId: orgId,
            branchId: branchSloId,
            name: 'Sillón 2 (Ortodoncia)',
            code: 'S2-SLO',
            room: 'Consultorio San Lorenzo 2',
            status: 'OPERATIVE',
            colorTag: 'amber',
            createdAt: new Date('2026-01-20T08:00:00.000Z'),
            updatedAt: new Date('2026-01-20T08:00:00.000Z'),
          },
          {
            id: chairLuq1,
            organizationId: orgId,
            branchId: branchLuqId,
            name: 'Sillón 1 (Integral)',
            code: 'S1-LUQ',
            room: 'Consultorio Luque A',
            status: 'OPERATIVE',
            colorTag: 'emerald',
            createdAt: new Date('2026-02-01T08:00:00.000Z'),
            updatedAt: new Date('2026-02-01T08:00:00.000Z'),
          },
        ]
      : []),
  ];

  // 3. Roles
  const roles = BASE_ROLES.map(r => ({
    ...r,
    permissions: ROLE_HIERARCHY[r.id]?.permissions ? [...ROLE_HIERARCHY[r.id].permissions] : [],
    createdAt: new Date('2026-01-10T08:00:00.000Z'),
  }));

  // 4. Usuarios (Jerarquía RBAC Completa y Protegida)
  // ÚNICO Super Administrador Inicial del Sistema
  const userOwnerAdminId = '33333333-3333-4333-8333-333333333330';
  const userAdminId = userOwnerAdminId;

  const users = [
    {
      id: userOwnerAdminId,
      organizationId: orgId,
      roleId: 'SUPER_ADMIN',
      username: 'bussinessanalyst3',
      firstName: 'Quality Solutions',
      lastName: 'Administrador Principal',
      email: 'bussinessanalyst3@gmail.com',
      passwordHash: 'cff443a9ff9e703b0965c3bd6b7250781659fa213d237a39254f8a2927570691',
      passwordSalt: 'dc7b5474eb79d83062d731f1e0932f26',
      passwordIterations: 100000,
      phone: '+595 984 805 602',
      professionalLicense: null,
      specialty: 'Dirección General & Auditoría Global',
      status: 'ACTIVE',
      lastLoginAt: new Date(),
      createdAt: new Date('2026-01-08T08:00:00.000Z'),
      updatedAt: new Date('2026-01-08T08:00:00.000Z'),
    },
  ];

  const userBranches = branches.map((b, idx) => ({
    userId: userOwnerAdminId,
    branchId: b.id,
    isDefault: idx === 0,
    createdAt: new Date(),
  }));

  // 5. Servicios Catálogo
  const services = STANDARD_SERVICES.map((s, idx) => ({
    id: `44444444-4444-4444-8444-444444444${String(idx + 1).padStart(3, '0')}`,
    organizationId: orgId,
    category: s.category,
    code: s.code,
    name: s.name,
    description: s.description,
    defaultDurationMin: s.defaultDurationMin,
    basePrice: s.basePrice,
    status: 'ACTIVE',
    createdAt: new Date('2026-01-12T08:00:00.000Z'),
    updatedAt: new Date('2026-01-12T08:00:00.000Z'),
  }));

  const branchServices = branches.flatMap(branch =>
    services.map(svc => ({
      branchId: branch.id,
      serviceId: svc.id,
      customPrice: svc.basePrice,
      isAvailable: true,
    }))
  );

  // 5.b Planes y Seguros Odontológicos
  const planBasicoId = '66666666-6666-4666-8666-666666666661';
  const planPremiumId = '66666666-6666-4666-8666-666666666662';
  const planCorpId = '66666666-6666-4666-8666-666666666663';

  const insurancePlans = [
    {
      id: planBasicoId,
      organizationId: orgId,
      code: 'SEG-BASICO',
      name: 'Seguro Dental Básico Familiar',
      description: 'Cobertura preventiva total con consultas y limpiezas 100% bonificadas y copagos accesibles en restauraciones.',
      status: 'ACTIVO',
      coverageTerms: 'Consulta y Limpieza: ₲ 0 (100% cubierto). Restauraciones simples: ₲ 80.000. Extracciones: ₲ 50.000.',
      createdAt: new Date('2026-01-15T08:00:00.000Z'),
      updatedAt: new Date('2026-01-15T08:00:00.000Z'),
    },
    {
      id: planPremiumId,
      organizationId: orgId,
      code: 'SEG-PREMIUM',
      name: 'Seguro OdontoPro Integral Premium',
      description: 'Máxima cobertura en ortodoncia, endodoncia, prótesis y estética dental con tarifas preferenciales VIP.',
      status: 'ACTIVO',
      coverageTerms: 'Consultas y profilaxis 100% cubiertas (₲ 0). Restauraciones: ₲ 40.000. Endodoncia: ₲ 250.000. Ortodoncia con 50% de descuento.',
      createdAt: new Date('2026-01-15T08:00:00.000Z'),
      updatedAt: new Date('2026-01-15T08:00:00.000Z'),
    },
    {
      id: planCorpId,
      organizationId: orgId,
      code: 'SEG-CORP',
      name: 'Convenio Odontológico Corporativo',
      description: 'Convenio interinstitucional para colaboradores de empresas asociadas y sus dependientes directos.',
      status: 'ACTIVO',
      coverageTerms: 'Descuento generalizado del 40% sobre aranceles de lista particular.',
      createdAt: new Date('2026-01-15T08:00:00.000Z'),
      updatedAt: new Date('2026-01-15T08:00:00.000Z'),
    },
  ];

  // Precios específicos por plan
  const planServicePrices = [
    // Plan Básico
    { id: '77777777-7777-4777-8777-777777777001', planId: planBasicoId, serviceId: services[0]?.id, price: 0, notes: '100% Cobertura Anual' },
    { id: '77777777-7777-4777-8777-777777777002', planId: planBasicoId, serviceId: services[1]?.id, price: 0, notes: '100% Cobertura Preventiva' },
    { id: '77777777-7777-4777-8777-777777777003', planId: planBasicoId, serviceId: services[2]?.id, price: 80000, notes: 'Copago Seguro Básico' },
    { id: '77777777-7777-4777-8777-777777777004', planId: planBasicoId, serviceId: services[3]?.id, price: 120000, notes: 'Copago Seguro Básico' },
    { id: '77777777-7777-4777-8777-777777777005', planId: planBasicoId, serviceId: services[4]?.id, price: 300000, notes: 'Arancel Bonificado' },

    // Plan Premium
    { id: '77777777-7777-4777-8777-777777777011', planId: planPremiumId, serviceId: services[0]?.id, price: 0, notes: '100% Cubierto VIP' },
    { id: '77777777-7777-4777-8777-777777777012', planId: planPremiumId, serviceId: services[1]?.id, price: 0, notes: '100% Cubierto VIP' },
    { id: '77777777-7777-4777-8777-777777777013', planId: planPremiumId, serviceId: services[2]?.id, price: 40000, notes: 'Copago Preferencial VIP' },
    { id: '77777777-7777-4777-8777-777777777014', planId: planPremiumId, serviceId: services[3]?.id, price: 70000, notes: 'Copago Preferencial VIP' },
    { id: '77777777-7777-4777-8777-777777777015', planId: planPremiumId, serviceId: services[4]?.id, price: 250000, notes: 'Tarifa Especial Premium' },
    { id: '77777777-7777-4777-8777-777777777016', planId: planPremiumId, serviceId: services[5]?.id, price: 450000, notes: 'Tarifa Especial Premium' },
    { id: '77777777-7777-4777-8777-777777777017', planId: planPremiumId, serviceId: services[6]?.id, price: 600000, notes: 'Descuento 50% Ortodoncia' },
  ];

  // 6. Pacientes Paraguayos de Demostración
  const pat1Id = '55555555-5555-4555-8555-555555555551';
  const pat2Id = '55555555-5555-4555-8555-555555555552';
  const pat3Id = '55555555-5555-4555-8555-555555555553';
  const pat4Id = '55555555-5555-4555-8555-555555555554';

  const patients = [
    {
      id: pat1Id,
      organizationId: orgId,
      primaryBranchId: branchAsuId,
      documentType: 'CI',
      documentNumber: '4.382.910',
      firstName: 'Gustavo Adolfo',
      lastName: 'Caballero Paredes',
      birthDate: '1992-06-14',
      gender: 'MASCULINO',
      phone: '+595 981 445 901',
      whatsapp: '+595 981 445 901',
      email: 'gustavo.caballero@gmail.com',
      department: 'Asunción (Distrito Capital)',
      city: 'Asunción (Centro)',
      neighborhood: 'Sajonia',
      address: 'Avda. Carlos Antonio López 1240',
      emergencyContactName: 'Marta Paredes (Madre)',
      emergencyContactPhone: '+595 981 112 233',
      bloodType: 'O+',
      allergies: 'Penicilina (reacción cutánea)',
      medicalConditions: 'Ninguna',
      medications: 'Ninguna',
      modality: 'PLAN_SEGURO',
      insurancePlanId: planBasicoId,
      insuranceMemberNumber: 'SDB-489201',
      assignedAdvisorId: 'e1111111-1111-4111-8111-111111111102',
      assignedAt: new Date('2026-02-10T09:00:00.000Z'),
      assignedByUserId: userOwnerAdminId,
      createdByUserId: null,
      createdByNameSnapshot: 'Origen histórico / Desconocido',
      status: 'ACTIVE',
      createdAt: new Date('2026-02-10T09:00:00.000Z'),
      updatedAt: new Date('2026-02-10T09:00:00.000Z'),
    },
    {
      id: pat2Id,
      organizationId: orgId,
      primaryBranchId: branchAsuId,
      documentType: 'CI',
      documentNumber: '3.729.104',
      firstName: 'Lourdes Patricia',
      lastName: 'Vera de Martínez',
      birthDate: '1987-11-23',
      gender: 'FEMENINO',
      phone: '+595 971 654 321',
      whatsapp: '+595 971 654 321',
      email: 'lourdes.vera@hotmail.com',
      department: 'Central',
      city: 'Fernando de la Mora',
      neighborhood: 'Zona Sur',
      address: 'Pitiantuta 589 c/ 11 de Septiembre',
      emergencyContactName: 'Ramón Martínez (Esposo)',
      emergencyContactPhone: '+595 971 998 811',
      bloodType: 'A+',
      allergies: 'Ninguna conocida',
      medicalConditions: 'Hipertensión controlada con Enalapril 10mg',
      medications: 'Enalapril 10mg / día',
      modality: 'PLAN_SEGURO',
      insurancePlanId: planPremiumId,
      insuranceMemberNumber: 'VIP-773192',
      assignedAdvisorId: 'e1111111-1111-4111-8111-111111111102',
      assignedAt: new Date('2026-02-14T10:30:00.000Z'),
      assignedByUserId: userOwnerAdminId,
      createdByUserId: null,
      createdByNameSnapshot: 'Origen histórico / Desconocido',
      status: 'ACTIVE',
      createdAt: new Date('2026-02-14T10:30:00.000Z'),
      updatedAt: new Date('2026-02-14T10:30:00.000Z'),
    },
    {
      id: pat3Id,
      organizationId: orgId,
      primaryBranchId: branchSloId,
      documentType: 'CI',
      documentNumber: '5.102.834',
      firstName: 'Enzo Sebastián',
      lastName: 'Ayala Rojas',
      birthDate: '2001-03-08',
      gender: 'MASCULINO',
      phone: '+595 983 332 211',
      whatsapp: '+595 983 332 211',
      email: 'enzo.ayala@outlook.com',
      department: 'Central',
      city: 'San Lorenzo',
      neighborhood: 'Barcequillo',
      address: 'Calle Pastora Céspedes 450',
      emergencyContactName: 'Silvia Rojas (Madre)',
      emergencyContactPhone: '+595 983 999 111',
      bloodType: 'B+',
      allergies: 'Aspirina',
      medicalConditions: 'Asma bronquial leve',
      medications: 'Salbutamol aerosol SOS',
      modality: 'PARTICULAR',
      insurancePlanId: null,
      insuranceMemberNumber: null,
      assignedAdvisorId: null,
      assignedAt: null,
      assignedByUserId: null,
      createdByUserId: null,
      createdByNameSnapshot: 'Origen histórico / Desconocido',
      status: 'ACTIVE',
      createdAt: new Date('2026-02-20T14:00:00.000Z'),
      updatedAt: new Date('2026-02-20T14:00:00.000Z'),
    },
    {
      id: pat4Id,
      organizationId: orgId,
      primaryBranchId: branchLuqId,
      documentType: 'CI',
      documentNumber: '4.891.220',
      firstName: 'Camila Raquel',
      lastName: 'Fernández Bogado',
      birthDate: '1998-09-30',
      gender: 'FEMENINO',
      phone: '+595 982 778 899',
      whatsapp: '+595 982 778 899',
      email: 'camila.fernandez@gmail.com',
      department: 'Central',
      city: 'Luque',
      neighborhood: 'Zárate Isla',
      address: 'Avda. Gral. Aquino c/ Las Residentas',
      emergencyContactName: 'Jorge Fernández (Padre)',
      emergencyContactPhone: '+595 982 444 333',
      bloodType: 'O+',
      allergies: 'Ninguna conocida',
      medicalConditions: 'Ninguna',
      medications: 'Ninguna',
      modality: 'PARTICULAR',
      insurancePlanId: null,
      insuranceMemberNumber: null,
      assignedAdvisorId: null,
      assignedAt: null,
      assignedByUserId: null,
      createdByUserId: null,
      createdByNameSnapshot: 'Origen histórico / Desconocido',
      status: 'ACTIVE',
      createdAt: new Date('2026-03-01T11:15:00.000Z'),
      updatedAt: new Date('2026-03-01T11:15:00.000Z'),
    }
  ];

  const patientBranches = [
    { patientId: pat1Id, branchId: branchAsuId, firstVisitDate: '2026-02-10', lastVisitDate: '2026-09-21' },
    { patientId: pat2Id, branchId: branchAsuId, firstVisitDate: '2026-02-14', lastVisitDate: '2026-09-21' },
    { patientId: pat3Id, branchId: branchSloId, firstVisitDate: '2026-02-20', lastVisitDate: '2026-09-20' },
    { patientId: pat4Id, branchId: branchLuqId, firstVisitDate: '2026-03-01', lastVisitDate: '2026-09-18' },
  ];

  // 7. Citas para hoy y la semana
  const app1Id = '66666666-6666-4666-8666-666666666661';
  const app2Id = '66666666-6666-4666-8666-666666666662';
  const app3Id = '66666666-6666-4666-8666-666666666663';

  const appointments = [
    {
      id: app1Id,
      organizationId: orgId,
      branchId: branchAsuId,
      dentalChairId: chairAsu1,
      patientId: pat1Id,
      odontologistId: userAdminId,
      serviceId: services[6].id, // Control Ortodoncia
      appointmentDate: '2026-09-21',
      startTime: '09:00:00',
      endTime: '09:30:00',
      durationMin: 30,
      status: 'EN_ATENCION',
      reason: 'Ajuste de brackets metálicos superior e inferior y cambio de ligaduras',
      notes: 'Paciente acudió puntual. Sin quejas de dolor.',
      createdBy: userAdminId,
      createdAt: new Date('2026-09-15T10:00:00.000Z'),
      updatedAt: new Date('2026-09-21T09:05:00.000Z'),
    },
    {
      id: app2Id,
      organizationId: orgId,
      branchId: branchAsuId,
      dentalChairId: chairAsu2,
      patientId: pat2Id,
      odontologistId: userAdminId,
      serviceId: services[4].id, // Endodoncia
      appointmentDate: '2026-09-21',
      startTime: '10:00:00',
      endTime: '11:00:00',
      durationMin: 60,
      status: 'EN_SALA',
      reason: 'Segunda sesión de endodoncia en pieza 24 con instrumentación rotatoria',
      notes: 'Confirmado por WhatsApp a las 07:30',
      createdBy: userAdminId,
      createdAt: new Date('2026-09-16T11:00:00.000Z'),
      updatedAt: new Date('2026-09-21T09:50:00.000Z'),
    },
    {
      id: app3Id,
      organizationId: orgId,
      branchId: branchSloId,
      dentalChairId: chairSlo1,
      patientId: pat3Id,
      odontologistId: userAdminId,
      serviceId: services[1].id, // Tartrectomía con Ultrasonido
      appointmentDate: '2026-09-21',
      startTime: '14:30:00',
      endTime: '15:15:00',
      durationMin: 45,
      status: 'CONFIRMADA',
      reason: 'Limpieza dental profunda periódica y fluorización',
      notes: 'Alergia a aspirina recordada en ficha',
      createdBy: userAdminId,
      createdAt: new Date('2026-09-18T14:20:00.000Z'),
      updatedAt: new Date('2026-09-20T17:00:00.000Z'),
    }
  ];

  // 8. Fichas clínicas y Odontogramas
  const cr1Id = '77777777-7777-4777-8777-777777777771';
  const odon1Id = '88888888-8888-4888-8888-888888888881';

  const clinicalRecords = [
    {
      id: cr1Id,
      organizationId: orgId,
      branchId: branchAsuId,
      patientId: pat1Id,
      odontologistId: userAdminId,
      appointmentId: app1Id,
      reasonForConsultation: 'Control mensual ortodóncico regular.',
      diagnosis: 'Maloclusión Clase II División 1 en fase intermedia de alineación y nivelación.',
      treatmentPerformed: 'Cambio de arcos termoactivados NiTi 0.016x0.022. Colocación de elásticos intermaxilares Clase II.',
      prescriptions: 'Ibuprofeno 400mg en caso de molestia masticatoria durante 24hs.',
      recommendations: 'Uso estricto de elásticos 24 horas al día, retirar solo para comidas y cepillado.',
      internalNotes: 'Excelente higiene bucal, sin caries activas detectadas.',
      attachments: [],
      createdAt: new Date('2026-09-21T09:20:00.000Z'),
      updatedAt: new Date('2026-09-21T09:20:00.000Z'),
    }
  ];

  const odontograms = [
    {
      id: odon1Id,
      organizationId: orgId,
      patientId: pat1Id,
      odontologistId: userAdminId,
      clinicalRecordId: cr1Id,
      version: 1,
      odontogramType: 'ADULTO',
      generalObservations: 'Arco dental completo. Apiñamiento anteroinferior resuelto al 80%.',
      createdAt: new Date('2026-02-10T09:30:00.000Z'),
      updatedAt: new Date('2026-09-21T09:25:00.000Z'),
    }
  ];

  const odontogramItems = [
    {
      id: '88888888-8888-4888-8888-888888888801',
      odontogramId: odon1Id,
      toothNumber: 16,
      surface: 'OCLUSAL',
      condition: 'OBTURACION',
      material: 'Resina Compuesta',
      notes: 'Restauración en buen estado, márgenes sellados.',
      colorCode: '#3B82F6',
      createdAt: new Date(),
    },
    {
      id: '88888888-8888-4888-8888-888888888802',
      odontogramId: odon1Id,
      toothNumber: 26,
      surface: 'OCLUSAL',
      condition: 'OBTURACION',
      material: 'Resina Compuesta',
      notes: 'Buen estado clínico.',
      colorCode: '#3B82F6',
      createdAt: new Date(),
    },
    {
      id: '88888888-8888-4888-8888-888888888803',
      odontogramId: odon1Id,
      toothNumber: 18,
      surface: 'GENERAL',
      condition: 'AUSENTE',
      material: null,
      notes: 'Exodoncia realizada previamente.',
      colorCode: '#6B7280',
      createdAt: new Date(),
    },
    {
      id: '88888888-8888-4888-8888-888888888804',
      odontogramId: odon1Id,
      toothNumber: 48,
      surface: 'GENERAL',
      condition: 'CARIES',
      material: null,
      notes: 'Caries en esmalte superficial detectada.',
      colorCode: '#EF4444',
      createdAt: new Date(),
    }
  ];

  // 9. Presupuestos y Tratamientos
  const quote1Id = '99999999-9999-4999-8999-999999999991';
  const treat1Id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';

  const quotes = [
    {
      id: quote1Id,
      organizationId: orgId,
      branchId: branchAsuId,
      patientId: pat1Id,
      odontologistId: userAdminId,
      quoteNumber: 'PRE-2026-00142',
      totalAmount: 3360000, // ₲ 3.360.000
      discountAmount: 160000,
      finalAmount: 3200000, // ₲ 3.200.000
      status: 'APROBADO',
      validUntil: '2026-10-31',
      notes: 'Plan integral ortodóncico con cuotas mensuales fijas en Guaraníes.',
      createdAt: new Date('2026-02-10T10:00:00.000Z'),
      updatedAt: new Date('2026-02-10T10:30:00.000Z'),
    }
  ];

  const quoteItems = [
    {
      id: '99999999-9999-4999-8999-999999999901',
      quoteId: quote1Id,
      serviceId: services[6].id, // Brackets
      toothNumber: null,
      description: 'Instalación aparatología ortodóncica fija metálica superior e inferior',
      quantity: 1,
      unitPrice: 1200000,
      subtotal: 1200000,
    },
    {
      id: '99999999-9999-4999-8999-999999999902',
      quoteId: quote1Id,
      serviceId: services[7].id, // Control mensual
      toothNumber: null,
      description: 'Paquete de 12 controles mensuales de ortodoncia',
      quantity: 12,
      unitPrice: 180000,
      subtotal: 2160000,
    }
  ];

  const treatments = [
    {
      id: treat1Id,
      organizationId: orgId,
      branchId: branchAsuId,
      patientId: pat1Id,
      quoteId: quote1Id,
      title: 'Tratamiento Integral de Ortodoncia Fija',
      totalAmount: 3200000,
      paidAmount: 1560000,
      balanceDue: 1640000,
      status: 'EN_PROGRESO',
      startDate: '2026-02-15',
      completedDate: null,
      createdAt: new Date('2026-02-10T10:30:00.000Z'),
      updatedAt: new Date('2026-09-21T09:30:00.000Z'),
    }
  ];

  // 10. Caja Chica y Movimientos Financieros
  const cashReg1Id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
  const cashMov1Id = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
  const cashMov2Id = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';

  const cashRegisters = [
    {
      id: cashReg1Id,
      organizationId: orgId,
      branchId: branchAsuId,
      openedBy: userAdminId,
      closedBy: null,
      openingAmount: 500000, // ₲ 500.000 de fondo de cambio inicial
      closingAmountExpected: null,
      closingAmountReal: null,
      differenceAmount: null,
      status: 'ABIERTA',
      openedAt: new Date('2026-09-21T07:30:00.000Z'),
      closedAt: null,
      observations: 'Caja mañana abierta con fondo de cambio en billetes de 20mil y 50mil.',
    }
  ];

  const cashMovements = [
    {
      id: cashMov1Id,
      cashRegisterId: cashReg1Id,
      movementType: 'INGRESO',
      amount: 180000, // ₲ 180.000
      paymentMethod: 'TRANSFERENCIA_SIPAP',
      concept: 'Pago Control Ortodoncia - Gustavo Caballero',
      referenceNumber: 'SIPAP-ITAU-9483021',
      performedBy: userAdminId,
      createdAt: new Date('2026-09-21T09:30:00.000Z'),
    },
    {
      id: cashMov2Id,
      cashRegisterId: cashReg1Id,
      movementType: 'INGRESO',
      amount: 550000, // ₲ 550.000
      paymentMethod: 'QR_BANCARIO',
      concept: 'Pago Tratamiento Endodóntico - Lourdes Vera',
      referenceNumber: 'BANCARD-QR-558291',
      performedBy: userAdminId,
      createdAt: new Date('2026-09-21T09:45:00.000Z'),
    }
  ];

  const payments = [
    {
      id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
      organizationId: orgId,
      branchId: branchAsuId,
      patientId: pat1Id,
      treatmentId: treat1Id,
      appointmentId: app1Id,
      cashMovementId: cashMov1Id,
      receiptNumber: 'REC-001-001-0004120',
      invoiceNumber: '001-001-0002890',
      amount: 180000,
      paymentMethod: 'TRANSFERENCIA_SIPAP',
      status: 'COMPLETADO',
      notes: 'Transferencia verificada en cuenta Banco Itaú Paraguay',
      receivedBy: userAdminId,
      createdAt: new Date('2026-09-21T09:30:00.000Z'),
    }
  ];

  // 11. Auditoría
  const auditLogs = [
    {
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1',
      organizationId: orgId,
      branchId: branchAsuId,
      userId: userAdminId,
      action: 'OPEN_CASH_REGISTER',
      entity: 'CASH_REGISTER',
      entityId: cashReg1Id,
      ipAddress: '190.52.144.12',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/128.0',
      oldValues: null,
      newValues: { status: 'ABIERTA', openingAmount: 500000 },
      description: 'Apertura de caja diaria con fondo de ₲ 500.000',
      createdAt: new Date('2026-09-21T07:30:00.000Z'),
    },
    {
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2',
      organizationId: orgId,
      branchId: branchAsuId,
      userId: userAdminId,
      action: 'CHECK_IN_PATIENT',
      entity: 'APPOINTMENT',
      entityId: app1Id,
      ipAddress: '190.52.144.12',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/128.0',
      oldValues: { status: 'PENDIENTE' },
      newValues: { status: 'EN_ATENCION' },
      description: 'Recepción del paciente Gustavo Caballero en sala y pase a sillón dental',
      createdAt: new Date('2026-09-21T09:05:00.000Z'),
    },
    {
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3',
      organizationId: orgId,
      branchId: branchAsuId,
      userId: userAdminId,
      action: 'READ_SENSITIVE',
      entity: 'CLINICAL_RECORD',
      entityId: cr1Id,
      ipAddress: '190.52.144.18',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      oldValues: null,
      newValues: null,
      description: 'Acceso a historia clínica sensible y anamnesis del paciente Gustavo Caballero por Lucas Eliezer Arrua Almada',
      createdAt: new Date('2026-09-21T09:12:00.000Z'),
    },
    {
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee4',
      organizationId: orgId,
      branchId: branchAsuId,
      userId: userAdminId,
      action: 'UPDATE',
      entity: 'ODONTOGRAM',
      entityId: odon1Id,
      ipAddress: '190.52.144.18',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      oldValues: { tooth48: 'SANO' },
      newValues: { tooth48: 'CARIES' },
      description: 'Actualización de hallazgo patológico en pieza dental 48 (Caries superficial en esmalte)',
      createdAt: new Date('2026-09-21T09:25:00.000Z'),
    },
    {
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5',
      organizationId: orgId,
      branchId: branchAsuId,
      userId: userAdminId,
      action: 'CREATE',
      entity: 'PAYMENT',
      entityId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
      ipAddress: '190.52.144.12',
      userAgent: 'OdontoPro Cash Engine',
      oldValues: null,
      newValues: { amount: 180000, paymentMethod: 'TRANSFERENCIA_SIPAP', receiptNumber: 'REC-001-001-0004120' },
      description: 'Cobro de consulta/control mensual por ₲ 180.000 vía SIPAP Banco Itaú',
      createdAt: new Date('2026-09-21T09:30:00.000Z'),
    },
    {
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee6',
      organizationId: orgId,
      branchId: branchSloId,
      userId: userAdminId,
      action: 'READ_SENSITIVE',
      entity: 'CLINICAL_RECORD',
      entityId: pat2Id,
      ipAddress: '181.124.89.44',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/130.0',
      oldValues: null,
      newValues: null,
      description: 'Consulta de antecedentes alérgicos a Penicilina en ficha de paciente Lourdes Vera',
      createdAt: new Date('2026-09-21T09:35:00.000Z'),
    },
    {
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee7',
      organizationId: orgId,
      branchId: branchAsuId,
      userId: userAdminId,
      action: 'CREATE',
      entity: 'QUOTE',
      entityId: quote1Id,
      ipAddress: '190.52.144.18',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      oldValues: null,
      newValues: { total: 3200000, itemsCount: 2 },
      description: 'Emisión de presupuesto ortodóncico PRE-2026-001 por ₲ 3.200.000',
      createdAt: new Date('2026-09-21T09:40:00.000Z'),
    },
    {
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee8',
      organizationId: orgId,
      branchId: null,
      userId: userAdminId,
      action: 'LOGIN',
      entity: 'USER_SESSION',
      entityId: userAdminId,
      ipAddress: '190.52.144.12',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      oldValues: null,
      newValues: { method: 'PASSWORD_HASH_VERIFIED' },
      description: 'Inicio de sesión exitoso con credenciales de Super Administrador',
      createdAt: new Date('2026-09-21T07:15:00.000Z'),
    }
  ];

  // 12. Reclamos y Liquidaciones de Seguros Odontológicos en Paraguay
  const insuranceClaims = [
    {
      id: 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaa1',
      organizationId: orgId,
      branchId: branchAsuId,
      planId: planBasicoId,
      claimNumber: 'LIQ-BAS-2026-0001',
      patientId: pat1Id,
      treatmentId: treat1Id,
      serviceId: services[0]?.id,
      patientMemberNumber: 'SDB-489201',
      serviceName: 'Consulta Diagnóstica Inicial y Odontograma Completo',
      toothNumber: null,
      originalListPrice: 150000,
      copayAmount: 0,
      coveredAmount: 150000,
      status: 'LIQUIDADO_COBRADO',
      submissionDate: new Date('2026-09-10T10:00:00.000Z'),
      settledDate: new Date('2026-09-18T14:30:00.000Z'),
      settlementReference: 'SIPAP-ITAU-883910-ASISMED',
      notes: 'Liquidación aprobada por auditoría médica y transferida vía SIPAP.',
      createdAt: new Date('2026-09-10T10:00:00.000Z'),
      updatedAt: new Date('2026-09-18T14:30:00.000Z'),
    },
    {
      id: 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaa2',
      organizationId: orgId,
      branchId: branchAsuId,
      planId: planBasicoId,
      claimNumber: 'LIQ-BAS-2026-0002',
      patientId: pat1Id,
      treatmentId: treat1Id,
      serviceId: services[2]?.id,
      patientMemberNumber: 'SDB-489201',
      serviceName: 'Restauración con Resina Fotocurable Oclusal',
      toothNumber: 16,
      originalListPrice: 220000,
      copayAmount: 80000,
      coveredAmount: 140000,
      status: 'APROBADO',
      submissionDate: new Date('2026-09-15T11:00:00.000Z'),
      settledDate: null,
      settlementReference: null,
      notes: 'Auditoría odontológica aprobada. Pendiente de liquidación en remesa mensual.',
      createdAt: new Date('2026-09-15T11:00:00.000Z'),
      updatedAt: new Date('2026-09-16T09:00:00.000Z'),
    },
    {
      id: 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaa3',
      organizationId: orgId,
      branchId: branchAsuId,
      planId: planPremiumId,
      claimNumber: 'LIQ-PREM-2026-0001',
      patientId: pat2Id,
      treatmentId: null,
      serviceId: services[4]?.id,
      patientMemberNumber: 'VIP-773192',
      serviceName: 'Endodoncia Mecanizada Pieza 24',
      toothNumber: 24,
      originalListPrice: 650000,
      copayAmount: 250000,
      coveredAmount: 400000,
      status: 'EN_AUDITORIA',
      submissionDate: new Date('2026-09-20T09:30:00.000Z'),
      settledDate: null,
      settlementReference: null,
      notes: 'Rx periapical pre y post operatoria adjuntada a plataforma médica.',
      createdAt: new Date('2026-09-20T09:30:00.000Z'),
      updatedAt: new Date('2026-09-20T09:30:00.000Z'),
    },
    {
      id: 'aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaa4',
      organizationId: orgId,
      branchId: branchAsuId,
      planId: planPremiumId,
      claimNumber: 'LIQ-PREM-2026-0002',
      patientId: pat2Id,
      treatmentId: null,
      serviceId: services[1]?.id,
      patientMemberNumber: 'VIP-773192',
      serviceName: 'Tartrectomía con Ultrasonido y Profilaxis VIP',
      toothNumber: null,
      originalListPrice: 200000,
      copayAmount: 0,
      coveredAmount: 200000,
      status: 'PENDIENTE_ENVIO',
      submissionDate: null,
      settledDate: null,
      settlementReference: null,
      notes: 'Generado automáticamente tras atención clínica. Pendiente de envío en lote.',
      createdAt: new Date('2026-09-21T08:00:00.000Z'),
      updatedAt: new Date('2026-09-21T08:00:00.000Z'),
    },
  ];

  // 13. Gestión Financiera del Personal, Salarios, Comisiones y Liquidaciones
  const emp1Id = 'e1111111-1111-4111-8111-111111111101';
  const emp2Id = 'e1111111-1111-4111-8111-111111111102';
  const emp3Id = 'e1111111-1111-4111-8111-111111111103';

  const employees = [
    {
      id: emp1Id,
      organizationId: orgId,
      branchId: branchAsuId,
      userId: userOwnerAdminId,
      employeeCode: 'EMP-0001',
      firstName: 'Quality Solutions',
      lastName: 'Director Clínico',
      documentType: 'CI',
      documentNumber: '7627641',
      phone: '+595 984 805 602',
      email: 'bussinessanalyst3@gmail.com',
      area: 'CLINICA',
      position: 'Director Odontológico / Especialista',
      hireDate: '2026-01-10',
      status: 'ACTIVE',
      remunerationModality: 'MIXTO',
      isAdvisor: false,
      observations: 'Vinculado a usuario principal sin duplicar credenciales.',
      createdAt: new Date('2026-01-10T08:00:00.000Z'),
      updatedAt: new Date('2026-01-10T08:00:00.000Z'),
    },
    ...(includeDemoData
      ? [
          {
            id: emp2Id,
            organizationId: orgId,
            branchId: branchAsuId,
            userId: null,
            employeeCode: 'EMP-0002',
            firstName: 'Sofía Belén',
            lastName: 'Benítez Galeano',
            documentType: 'CI',
            documentNumber: '4.612.890',
            phone: '+595 981 740 310',
            email: 'sofia.benitez@odontopro.com.py',
            area: 'COMERCIAL',
            position: 'Asesora Comercial Senior',
            hireDate: '2026-01-20',
            status: 'ACTIVE',
            remunerationModality: 'MIXTO',
            isAdvisor: true,
            observations: 'Personal comercial sin usuario obligatorio de acceso clínico.',
            createdAt: new Date('2026-01-20T08:00:00.000Z'),
            updatedAt: new Date('2026-01-20T08:00:00.000Z'),
          },
          {
            id: emp3Id,
            organizationId: orgId,
            branchId: branchSloId,
            userId: null,
            employeeCode: 'EMP-0003',
            firstName: 'Marcos Antonio',
            lastName: 'Villalba Aquino',
            documentType: 'CI',
            documentNumber: '4.920.514',
            phone: '+595 971 334 890',
            email: 'marcos.villalba@odontopro.com.py',
            area: 'OPERATIVA',
            position: 'Encargado Operativo de Sucursal',
            hireDate: '2026-02-01',
            status: 'ACTIVE',
            remunerationModality: 'SALARIO_FIJO',
            isAdvisor: false,
            observations: 'Operación de recepción, insumos y esterilización en San Lorenzo.',
            createdAt: new Date('2026-02-01T08:00:00.000Z'),
            updatedAt: new Date('2026-02-01T08:00:00.000Z'),
          },
        ]
      : []),
  ];

  const employeeSalaries = [
    {
      id: 'e2222222-2222-4222-8222-222222222201',
      organizationId: orgId,
      employeeId: emp1Id,
      area: 'CLINICA',
      baseSalary: 6500000,
      paymentFrequency: 'MENSUAL',
      effectiveDate: '2026-01-10',
      endDate: null,
      currency: 'PYG',
      status: 'VIGENTE',
      observations: 'Honorario base mensual dirección clínica',
      createdBy: userOwnerAdminId,
      createdAt: new Date('2026-01-10T08:00:00.000Z'),
    },
    {
      id: 'e2222222-2222-4222-8222-222222222202',
      organizationId: orgId,
      employeeId: emp2Id,
      area: 'COMERCIAL',
      baseSalary: 2899048,
      paymentFrequency: 'MENSUAL',
      effectiveDate: '2026-01-20',
      endDate: null,
      currency: 'PYG',
      status: 'VIGENTE',
      observations: 'Salario base mínimo vigente + comisiones por cobro efectivo',
      createdBy: userOwnerAdminId,
      createdAt: new Date('2026-01-20T08:00:00.000Z'),
    },
    {
      id: 'e2222222-2222-4222-8222-222222222203',
      organizationId: orgId,
      employeeId: emp3Id,
      area: 'OPERATIVA',
      baseSalary: 3100000,
      paymentFrequency: 'MENSUAL',
      effectiveDate: '2026-02-01',
      endDate: null,
      currency: 'PYG',
      status: 'VIGENTE',
      observations: 'Salario base operativo mensual',
      createdBy: userOwnerAdminId,
      createdAt: new Date('2026-02-01T08:00:00.000Z'),
    },
  ];

  const ruleComId = 'e3333333-3333-4333-8333-333333333301';
  const ruleClinId = 'e3333333-3333-4333-8333-333333333302';
  const ruleOpId = 'e3333333-3333-4333-8333-333333333303';

  const commissionRules = [
    {
      id: ruleComId,
      organizationId: orgId,
      branchId: null,
      name: 'Comisión Comercial sobre Operaciones Cobradas',
      description: 'Se devenga únicamente cuando el tratamiento/presupuesto registra cobro efectivo en caja para pacientes con asesor asignado.',
      area: 'COMERCIAL',
      triggerType: 'ON_PAYMENT_COLLECTED',
      calculationMode: 'PERCENTAGE',
      ratePercentage: 10,
      fixedAmount: null,
      minThresholdAmount: null,
      serviceId: null,
      targetEmployeeId: null,
      requiresCollectedPayment: true,
      requiresCompletedTreatment: false,
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      status: 'ACTIVE',
      createdBy: userOwnerAdminId,
      createdAt: new Date('2026-01-10T08:00:00.000Z'),
      updatedAt: new Date('2026-01-10T08:00:00.000Z'),
    },
    {
      id: ruleClinId,
      organizationId: orgId,
      branchId: null,
      name: 'Honorario Clínico por Tratamiento Finalizado',
      description: 'Se acredita al odontólogo tratante cuando el tratamiento cambia formalmente a estado COMPLETADO.',
      area: 'CLINICA',
      triggerType: 'ON_TREATMENT_COMPLETED',
      calculationMode: 'PERCENTAGE',
      ratePercentage: 30,
      fixedAmount: null,
      minThresholdAmount: null,
      serviceId: null,
      targetEmployeeId: null,
      requiresCollectedPayment: false,
      requiresCompletedTreatment: true,
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      status: 'ACTIVE',
      createdBy: userOwnerAdminId,
      createdAt: new Date('2026-01-10T08:00:00.000Z'),
      updatedAt: new Date('2026-01-10T08:00:00.000Z'),
    },
    {
      id: ruleOpId,
      organizationId: orgId,
      branchId: branchSloId,
      name: 'Bono Operativo Mensual de Cumplimiento',
      description: 'Bono configurable de productividad operativa asignable por cumplimiento de meta mensual.',
      area: 'OPERATIVA',
      triggerType: 'ON_GOAL_ACHIEVED',
      calculationMode: 'GOAL_BONUS',
      ratePercentage: null,
      fixedAmount: 250000,
      minThresholdAmount: null,
      serviceId: null,
      targetEmployeeId: emp3Id,
      requiresCollectedPayment: false,
      requiresCompletedTreatment: false,
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      status: 'ACTIVE',
      createdBy: userOwnerAdminId,
      createdAt: new Date('2026-02-01T08:00:00.000Z'),
      updatedAt: new Date('2026-02-01T08:00:00.000Z'),
    },
  ];

  const comm1Id = 'e4444444-4444-4444-8444-444444444401';
  const generatedCommissions = [
    {
      id: comm1Id,
      organizationId: orgId,
      branchId: branchAsuId,
      employeeId: emp2Id,
      ruleId: ruleComId,
      settlementId: null,
      area: 'COMERCIAL',
      triggerType: 'ON_PAYMENT_COLLECTED',
      sourceType: 'PAYMENT',
      sourceId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
      dedupKey: `${ruleComId}::PAYMENT::dddddddd-dddd-4ddd-8ddd-ddddddddddd1`,
      patientId: pat1Id,
      quoteId: quote1Id,
      treatmentId: treat1Id,
      paymentId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
      serviceId: null,
      advisorSnapshotId: emp2Id,
      advisorSnapshotName: 'Sofía Belén Benítez Galeano',
      baseAmount: 180000,
      appliedRate: 10,
      commissionAmount: 18000,
      currency: 'PYG',
      periodYear: 2026,
      periodMonth: 9,
      status: 'PENDIENTE',
      concept: 'Comisión Comercial sobre Operaciones Cobradas — Gustavo Adolfo Caballero Paredes',
      notes: 'Generado sobre Recibo REC-001-001-0004120 (₲ 180.000)',
      earnedAt: new Date('2026-09-21T09:30:00.000Z'),
      createdBy: userOwnerAdminId,
      createdAt: new Date('2026-09-21T09:30:00.000Z'),
    },
  ];

  const sett1Id = 'e5555555-5555-4555-8555-555555555501';
  const payrollSettlements = [
    {
      id: sett1Id,
      organizationId: orgId,
      branchId: branchSloId,
      employeeId: emp3Id,
      settlementNumber: 'LIQ-PER-2026-0001',
      periodYear: 2026,
      periodMonth: 9,
      periodLabel: 'Septiembre 2026',
      baseSalarySnapshot: 3100000,
      commissionsTotal: 0,
      bonusesTotal: 250000,
      advancesTotal: 300000,
      deductionsTotal: 0,
      adjustmentsTotal: 0,
      grossTotal: 3350000,
      netPayable: 3050000,
      paidAmount: 1500000,
      balanceDue: 1550000,
      currency: 'PYG',
      status: 'APROBADA',
      notes: 'Liquidación mensual con anticipo descontado y bono operativo aprobado.',
      createdBy: userOwnerAdminId,
      submittedAt: new Date('2026-09-20T10:00:00.000Z'),
      approvedBy: userOwnerAdminId,
      approvedAt: new Date('2026-09-20T12:00:00.000Z'),
      annulledBy: null,
      annulledAt: null,
      annulledReason: null,
      createdAt: new Date('2026-09-20T10:00:00.000Z'),
      updatedAt: new Date('2026-09-21T09:00:00.000Z'),
    },
  ];

  const payrollSettlementItems = [
    {
      id: 'e6666666-6666-4666-8666-666666666601',
      settlementId: sett1Id,
      itemType: 'SALARIO_BASE',
      commissionId: null,
      concept: 'Salario base vigente (MENSUAL)',
      sign: 'CREDIT',
      amount: 3100000,
      notes: 'Vigente desde 2026-02-01',
      createdAt: new Date('2026-09-20T10:00:00.000Z'),
    },
    {
      id: 'e6666666-6666-4666-8666-666666666602',
      settlementId: sett1Id,
      itemType: 'BONO',
      commissionId: null,
      concept: 'Bono por cumplimiento operativo sucursal San Lorenzo',
      sign: 'CREDIT',
      amount: 250000,
      notes: 'Meta operativa cumplida',
      createdAt: new Date('2026-09-20T10:00:00.000Z'),
    },
    {
      id: 'e6666666-6666-4666-8666-666666666603',
      settlementId: sett1Id,
      itemType: 'ANTICIPO',
      commissionId: null,
      concept: 'Anticipo quincenal solicitado',
      sign: 'DEBIT',
      amount: 300000,
      notes: 'Descuento acordado',
      createdAt: new Date('2026-09-20T10:00:00.000Z'),
    },
  ];

  const staffPayments = [
    {
      id: 'e7777777-7777-4777-8777-777777777701',
      organizationId: orgId,
      branchId: branchSloId,
      settlementId: sett1Id,
      employeeId: emp3Id,
      operationNumber: 'PAG-PER-2026-0001',
      paymentDate: '2026-09-21',
      amount: 1500000,
      currency: 'PYG',
      paymentMethod: 'TRANSFERENCIA_SIPAP',
      referenceNumber: 'SIPAP-RRHH-20260921',
      overpaymentOverride: false,
      overpaymentOverrideReason: null,
      status: 'COMPLETADO',
      notes: 'Pago parcial inicial de haberes septiembre 2026',
      responsibleUserId: userOwnerAdminId,
      responsibleUserName: 'Business Analyst Administrador Principal',
      annulledBy: null,
      annulledAt: null,
      annulledReason: null,
      createdAt: new Date('2026-09-21T09:00:00.000Z'),
    },
  ];

  const rawSeed = {
    organization,
    branches,
    branchSettings,
    dentalChairs,
    roles,
    users,
    userBranches,
    services,
    branchServices,
    insurancePlans,
    planServicePrices,
    insuranceClaims: includeDemoData ? insuranceClaims : [],
    patients: includeDemoData ? patients : [],
    patientBranches: includeDemoData ? patientBranches : [],
    appointments: includeDemoData ? appointments : [],
    clinicalRecords: includeDemoData ? clinicalRecords : [],
    odontograms: includeDemoData ? odontograms : [],
    odontogramItems: includeDemoData ? odontogramItems : [],
    quotes: includeDemoData ? quotes : [],
    quoteItems: includeDemoData ? quoteItems : [],
    treatments: includeDemoData ? treatments : [],
    treatmentInstallments: [],
    cashRegisters: includeDemoData ? cashRegisters : [],
    cashMovements: includeDemoData ? cashMovements : [],
    payments: includeDemoData ? payments : [],
    auditLogs: includeDemoData ? auditLogs : [],
    employees,
    employeeSalaries: includeDemoData ? employeeSalaries : [],
    commissionRules: includeDemoData ? commissionRules : [],
    generatedCommissions: includeDemoData ? generatedCommissions : [],
    payrollSettlements: includeDemoData ? payrollSettlements : [],
    payrollSettlementItems: includeDemoData ? payrollSettlementItems : [],
    staffPayments: includeDemoData ? staffPayments : [],
  };

  return simulateEntityCodesBackfill(rawSeed).simulatedData;
}
