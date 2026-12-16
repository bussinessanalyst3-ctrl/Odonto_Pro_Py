import { getTodayAsuncionISO } from '../config/appBrand.ts';
import { formatPaymentMethodLabel } from './numberToWordsPYG.ts';
import {
  buildPatientQuoteDTO,
  buildPatientReceiptDTO,
  buildWhatsAppUrl,
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYYHHMM,
  normalizeDoctorDisplayName,
  sanitizeReceiptConceptForPatient,
  stripInternalCodesFromText,
} from './patientDocumentSanitizer.ts';
import {
  ReportPeriodFilter,
  collectUniqueRevenueEntries,
  isDateInReportPeriod,
  toAsuncionDateISO,
} from './reportPeriod.ts';
import { isHealthProfessional } from './healthProfessional.ts';
import { hasTreatmentAgreedTotal } from './orthodonticsPlan.ts';

export type ExecutiveKpiType = 'INCOME' | 'EXPENSES' | 'ATTENDED' | 'QUOTES_RECEIVABLES';

export interface DashboardIncomeRow {
  id: string;
  source: 'PAYMENT' | 'CASH_MOVEMENT';
  paymentId: string | null;
  receiptNumber: string | null;
  timestampMs: number;
  timeLabel: string;
  dateLabel: string;
  patientName: string;
  concept: string;
  paymentMethod: string;
  paymentMethodLabel: string;
  amount: number;
  whatsappUrl: string | null;
}

export interface DashboardExpenseRow {
  id: string;
  timestampMs: number;
  timeLabel: string;
  dateLabel: string;
  category: string;
  description: string;
  paymentMethodLabel: string;
  amount: number;
}

export interface DashboardAttendedRow {
  id: string;
  appointmentDate: string;
  dateLabel: string;
  timeLabel: string;
  patientId: string;
  patientName: string;
  doctorName: string;
  reason: string;
  billingStatus: 'COBRADO' | 'SALDO_PENDIENTE' | 'SIN_COBRO';
}

export interface DashboardPendingQuoteRow {
  id: string;
  quoteNumber: string;
  dateLabel: string;
  validUntilLabel: string;
  patientName: string;
  doctorName: string;
  finalAmount: number;
  whatsappUrl: string;
}

export interface DashboardReceivableRow {
  id: string;
  patientId: string;
  patientName: string;
  title: string;
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
  status: string;
}

export interface ExecutiveDashboardMetrics {
  income: {
    total: number;
    count: number;
    byMethod: {
      efectivo: number;
      transferencia: number;
      tarjeta: number;
      otros: number;
    };
    entries: DashboardIncomeRow[];
  };
  expenses: {
    total: number;
    netBalance: number;
    count: number;
    entries: DashboardExpenseRow[];
  };
  attended: {
    completedCount: number;
    scheduledCount: number;
    entries: DashboardAttendedRow[];
  };
  quotesAndReceivables: {
    pendingQuotesCount: number;
    pendingQuotesTotal: number;
    receivablesCount: number;
    receivablesTotal: number;
    pendingQuotes: DashboardPendingQuoteRow[];
    receivables: DashboardReceivableRow[];
  };
}

function extractTimeHHMM(raw: Date | string | null | undefined): string {
  if (!raw) return '--:--';
  const formatted = formatDateTimeDDMMYYYYHHMM(raw);
  const parts = formatted.split(' ');
  return parts[1] || '--:--';
}

function classifyMethodBucket(method?: string | null): 'efectivo' | 'transferencia' | 'tarjeta' | 'otros' {
  const key = String(method || '').trim().toUpperCase();
  if (key === 'EFECTIVO' || key === '') return 'efectivo';
  if (key === 'TRANSFERENCIA_SIPAP' || key === 'TRANSFERENCIA' || key === 'QR_BANCARIO' || key === 'QR') {
    return 'transferencia';
  }
  if (key === 'TARJETA_CREDITO' || key === 'TARJETA_DEBITO' || key === 'TARJETA') {
    return 'tarjeta';
  }
  return 'otros';
}

function inferExpenseCategory(mov: any): string {
  const explicit = String(mov?.category || mov?.expenseCategory || '').trim();
  if (explicit) return explicit;
  const concept = String(mov?.concept || '').toLowerCase();
  if (concept.includes('insumo') || concept.includes('material') || concept.includes('laboratorio')) {
    return 'Insumos / Lab.';
  }
  if (concept.includes('retiro') || concept.includes('deposito') || concept.includes('depósito')) {
    return 'Retiro de Caja';
  }
  if (concept.includes('sueldo') || concept.includes('comisi') || concept.includes('honorario')) {
    return 'Personal / Honorarios';
  }
  if (concept.includes('alquiler') || concept.includes('luz') || concept.includes('agua') || concept.includes('internet')) {
    return 'Servicios / Gastos Fijos';
  }
  return 'Gasto Operativo';
}

/**
 * Fuente Única de Verdad para el Dashboard Ejecutivo y el Drawer de Detalle en 1 Click.
 * Cada tarjeta KPI y la lista que se abre en el Drawer consumen exactamente estos arreglos
 * y totales (excluyendo registros anulados y respetando sucursal + período en hora Paraguay).
 */
export function computeExecutiveDashboardMetrics(params: {
  snapshot: any;
  selectedBranchId?: string;
  periodFilter: ReportPeriodFilter;
  todayIso?: string;
}): ExecutiveDashboardMetrics {
  const { snapshot, selectedBranchId, periodFilter } = params;
  const todayIso = params.todayIso || getTodayAsuncionISO();
  const branchId = selectedBranchId || undefined;

  const patientsMap = new Map<string, any>();
  for (const p of snapshot?.patients || []) {
    if (p?.id) patientsMap.set(p.id, p);
  }
  const branchesMap = new Map<string, any>();
  for (const b of snapshot?.branches || []) {
    if (b?.id) branchesMap.set(b.id, b);
  }
  const usersMap = new Map<string, any>();
  for (const u of snapshot?.users || []) {
    if (u?.id) usersMap.set(u.id, u);
  }
  const treatmentsMap = new Map<string, any>();
  for (const t of snapshot?.treatments || []) {
    if (t?.id) treatmentsMap.set(t.id, t);
  }
  const paymentsMap = new Map<string, any>();
  for (const pay of snapshot?.payments || []) {
    if (pay?.id) paymentsMap.set(pay.id, pay);
  }
  const cashMovementsMap = new Map<string, any>();
  for (const mov of snapshot?.cashMovements || []) {
    if (mov?.id) cashMovementsMap.set(mov.id, mov);
  }
  const registerBranchMap = new Map<string, string>();
  for (const cr of snapshot?.cashRegisters || []) {
    if (cr?.id && cr?.branchId) registerBranchMap.set(cr.id, cr.branchId);
  }
  const organization = snapshot?.organization || null;

  // --------------------------------------------------------------------------
  // 1. INGRESOS DEL PERÍODO (Fuente Única: collectUniqueRevenueEntries)
  // --------------------------------------------------------------------------
  const uniqueRevenue = collectUniqueRevenueEntries({
    payments: snapshot?.payments || [],
    cashMovements: snapshot?.cashMovements || [],
    cashRegisters: snapshot?.cashRegisters || [],
    branchId,
    period: periodFilter,
    todayIso,
  });

  const incomeByMethod = { efectivo: 0, transferencia: 0, tarjeta: 0, otros: 0 };
  const incomeEntries: DashboardIncomeRow[] = uniqueRevenue.map((entry) => {
    const bucket = classifyMethodBucket(entry.paymentMethod);
    incomeByMethod[bucket] += entry.amount;

    if (entry.source === 'PAYMENT') {
      const payment = paymentsMap.get(entry.id);
      const patient = payment?.patientId ? patientsMap.get(payment.patientId) : null;
      const branch = payment?.branchId ? branchesMap.get(payment.branchId) : null;
      const treatment = payment?.treatmentId ? treatmentsMap.get(payment.treatmentId) : null;

      const receiptDTO = payment
        ? buildPatientReceiptDTO({
            payment,
            patient,
            branch,
            organization,
            treatment,
            hasAgreedTreatmentTotal: treatment ? hasTreatmentAgreedTotal(treatment) : false,
          })
        : null;

      const rawTs = payment?.createdAt || payment?.paymentDate || entry.dateIso;
      const tsMs = new Date(rawTs).getTime();

      return {
        id: entry.id,
        source: 'PAYMENT',
        paymentId: payment?.id || entry.id,
        receiptNumber: payment?.receiptNumber || null,
        timestampMs: Number.isFinite(tsMs) ? tsMs : 0,
        timeLabel: extractTimeHHMM(rawTs),
        dateLabel: formatDateDDMMYYYY(rawTs) || formatDateDDMMYYYY(entry.dateIso),
        patientName: receiptDTO?.patientName || 'Paciente',
        concept: receiptDTO?.concept || 'Pago de servicios odontológicos',
        paymentMethod: entry.paymentMethod,
        paymentMethodLabel: formatPaymentMethodLabel(entry.paymentMethod),
        amount: entry.amount,
        whatsappUrl: receiptDTO ? buildWhatsAppUrl(receiptDTO) : null,
      };
    }

    // Ingreso directo en caja sin recibo de tratamiento
    const mov = cashMovementsMap.get(entry.id);
    const rawTs = mov?.createdAt || entry.dateIso;
    const tsMs = new Date(rawTs).getTime();
    return {
      id: entry.id,
      source: 'CASH_MOVEMENT',
      paymentId: null,
      receiptNumber: mov?.referenceNumber || null,
      timestampMs: Number.isFinite(tsMs) ? tsMs : 0,
      timeLabel: extractTimeHHMM(rawTs),
      dateLabel: formatDateDDMMYYYY(rawTs) || formatDateDDMMYYYY(entry.dateIso),
      patientName: 'Ingreso directo de caja',
      concept: sanitizeReceiptConceptForPatient({ notes: mov?.concept || 'Ingreso en caja' }),
      paymentMethod: entry.paymentMethod,
      paymentMethodLabel: formatPaymentMethodLabel(entry.paymentMethod),
      amount: entry.amount,
      whatsappUrl: null,
    };
  });

  incomeEntries.sort((a, b) => b.timestampMs - a.timestampMs);
  const totalIncome = incomeEntries.reduce((sum, r) => sum + r.amount, 0);

  // --------------------------------------------------------------------------
  // 2. EGRESOS DEL PERÍODO (Movimientos EGRESO activos en caja)
  // --------------------------------------------------------------------------
  const expenseEntries: DashboardExpenseRow[] = [];
  for (const mov of snapshot?.cashMovements || []) {
    if (!mov) continue;
    if (String(mov.movementType || '').toUpperCase() !== 'EGRESO') continue;
    if (String(mov.status || '').toUpperCase() === 'ANULADO') continue;
    const amt = Math.round(Number(mov.amount || 0));
    if (amt <= 0) continue;
    const movBranchId = mov.branchId || registerBranchMap.get(mov.cashRegisterId) || '';
    if (branchId && movBranchId !== branchId) continue;
    const dateIso = toAsuncionDateISO(mov.createdAt);
    if (!isDateInReportPeriod(dateIso, periodFilter, todayIso)) continue;
    const tsMs = new Date(mov.createdAt || dateIso).getTime();

    expenseEntries.push({
      id: mov.id,
      timestampMs: Number.isFinite(tsMs) ? tsMs : 0,
      timeLabel: extractTimeHHMM(mov.createdAt),
      dateLabel: formatDateDDMMYYYY(mov.createdAt) || formatDateDDMMYYYY(dateIso),
      category: inferExpenseCategory(mov),
      description: stripInternalCodesFromText(mov.concept || '') || 'Egreso de caja',
      paymentMethodLabel: formatPaymentMethodLabel(mov.paymentMethod),
      amount: amt,
    });
  }
  expenseEntries.sort((a, b) => b.timestampMs - a.timestampMs);
  const totalExpenses = expenseEntries.reduce((sum, e) => sum + e.amount, 0);

  // --------------------------------------------------------------------------
  // 3. PACIENTES ATENDIDOS (Completados vs. Agendados excluyendo cancelados/ausentes)
  // --------------------------------------------------------------------------
  const activePaymentsByPatientDate = new Set<string>();
  const activePaymentsByPatient = new Set<string>();
  for (const p of snapshot?.payments || []) {
    if (!p || p.status === 'ANULADO') continue;
    if (branchId && p.branchId !== branchId) continue;
    if (p.patientId) {
      activePaymentsByPatient.add(p.patientId);
      const pDate = toAsuncionDateISO(p.createdAt || p.paymentDate);
      if (pDate) activePaymentsByPatientDate.add(`${p.patientId}::${pDate}`);
    }
  }
  const patientsWithPendingBalance = new Set<string>();
  for (const t of snapshot?.treatments || []) {
    if (!t || t.status === 'CANCELADO') continue;
    if (branchId && t.branchId !== branchId) continue;
    if (Math.round(Number(t.balanceDue || 0)) > 0 && t.patientId) {
      patientsWithPendingBalance.add(t.patientId);
    }
  }

  const excludedApptStatuses = new Set(['CANCELADA', 'AUSENTE', 'NO_ASISTIO']);
  const periodValidAppointments = (snapshot?.appointments || []).filter((a: any) => {
    if (!a) return false;
    if (branchId && a.branchId !== branchId) return false;
    if (!isDateInReportPeriod(a.appointmentDate, periodFilter, todayIso)) return false;
    const st = String(a.status || '').toUpperCase();
    return !excludedApptStatuses.has(st);
  });

  const completedAppointments = periodValidAppointments
    .filter((a: any) => String(a.status || '').toUpperCase() === 'FINALIZADA')
    .sort((a: any, b: any) => {
      const dCmp = String(b.appointmentDate || '').localeCompare(String(a.appointmentDate || ''));
      if (dCmp !== 0) return dCmp;
      return String(b.startTime || '').localeCompare(String(a.startTime || ''));
    });

  const attendedEntries: DashboardAttendedRow[] = completedAppointments.map((app: any) => {
    const patient = app.patientId ? patientsMap.get(app.patientId) : null;
    const doctor = app.odontologistId ? usersMap.get(app.odontologistId) : null;
    const rawDocName = doctor
      ? `${doctor.firstName || ''} ${doctor.lastName || ''}`.trim()
      : String(app.historicalDoctorName || '').trim();
    const doctorName = normalizeDoctorDisplayName(rawDocName, {
      isHealthProfessional: doctor ? isHealthProfessional(doctor) : true,
      fallback: 'Profesional',
    });

    const paidSameDay = activePaymentsByPatientDate.has(`${app.patientId}::${app.appointmentDate}`);
    const hasDebt = patientsWithPendingBalance.has(app.patientId);
    const billingStatus: DashboardAttendedRow['billingStatus'] = paidSameDay
      ? 'COBRADO'
      : hasDebt
        ? 'SALDO_PENDIENTE'
        : activePaymentsByPatient.has(app.patientId)
          ? 'COBRADO'
          : 'SIN_COBRO';

    return {
      id: app.id,
      appointmentDate: String(app.appointmentDate || ''),
      dateLabel: formatDateDDMMYYYY(app.appointmentDate),
      timeLabel: String(app.startTime || '').slice(0, 5) || '--:--',
      patientId: app.patientId || '',
      patientName: patient ? `${patient.firstName || ''} ${patient.lastName || ''}`.trim() : 'Paciente',
      doctorName,
      reason: stripInternalCodesFromText(app.reason || '') || 'Consulta odontológica',
      billingStatus,
    };
  });

  // --------------------------------------------------------------------------
  // 4. PRESUPUESTOS PENDIENTES Y SALDOS POR COBRAR
  // --------------------------------------------------------------------------
  const quoteItemsByQuoteId = new Map<string, any[]>();
  for (const qi of snapshot?.quoteItems || []) {
    if (!qi?.quoteId) continue;
    const arr = quoteItemsByQuoteId.get(qi.quoteId) || [];
    arr.push(qi);
    quoteItemsByQuoteId.set(qi.quoteId, arr);
  }

  const pendingQuotes: DashboardPendingQuoteRow[] = (snapshot?.quotes || [])
    .filter((q: any) => {
      if (!q) return false;
      if (branchId && q.branchId !== branchId) return false;
      return String(q.status || '').toUpperCase() === 'PENDIENTE';
    })
    .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
    .map((q: any) => {
      const patient = q.patientId ? patientsMap.get(q.patientId) : null;
      const branch = q.branchId ? branchesMap.get(q.branchId) : null;
      const doctor = q.odontologistId ? usersMap.get(q.odontologistId) : null;
      const dto = buildPatientQuoteDTO({
        quote: q,
        items: quoteItemsByQuoteId.get(q.id) || [],
        patient,
        branch,
        organization,
        odontologist: doctor,
      });
      return {
        id: q.id,
        quoteNumber: dto.quoteNumber,
        dateLabel: dto.dateLabel,
        validUntilLabel: dto.validUntilLabel,
        patientName: dto.patientName,
        doctorName: dto.doctorName,
        finalAmount: dto.finalAmount,
        whatsappUrl: buildWhatsAppUrl(dto),
      };
    });

  const pendingQuotesTotal = pendingQuotes.reduce((sum, q) => sum + q.finalAmount, 0);

  const receivables: DashboardReceivableRow[] = (snapshot?.treatments || [])
    .filter((t: any) => {
      if (!t || t.status === 'CANCELADO') return false;
      if (branchId && t.branchId !== branchId) return false;
      return Math.round(Number(t.balanceDue || 0)) > 0;
    })
    .sort((a: any, b: any) => Math.round(Number(b.balanceDue || 0)) - Math.round(Number(a.balanceDue || 0)))
    .map((t: any) => {
      const patient = t.patientId ? patientsMap.get(t.patientId) : null;
      return {
        id: t.id,
        patientId: t.patientId || '',
        patientName: patient ? `${patient.firstName || ''} ${patient.lastName || ''}`.trim() : 'Paciente',
        title: stripInternalCodesFromText(t.title || '') || 'Plan de tratamiento',
        totalAmount: Math.max(0, Math.round(Number(t.totalAmount || 0))),
        paidAmount: Math.max(0, Math.round(Number(t.paidAmount || 0))),
        balanceDue: Math.max(0, Math.round(Number(t.balanceDue || 0))),
        status: String(t.status || 'EN_PROGRESO'),
      };
    });

  const receivablesTotal = receivables.reduce((sum, r) => sum + r.balanceDue, 0);

  return {
    income: {
      total: totalIncome,
      count: incomeEntries.length,
      byMethod: incomeByMethod,
      entries: incomeEntries,
    },
    expenses: {
      total: totalExpenses,
      netBalance: totalIncome - totalExpenses,
      count: expenseEntries.length,
      entries: expenseEntries,
    },
    attended: {
      completedCount: attendedEntries.length,
      scheduledCount: periodValidAppointments.length,
      entries: attendedEntries,
    },
    quotesAndReceivables: {
      pendingQuotesCount: pendingQuotes.length,
      pendingQuotesTotal,
      receivablesCount: receivables.length,
      receivablesTotal,
      pendingQuotes,
      receivables,
    },
  };
}
