import React, { useState, useEffect, useMemo } from 'react';
import {
  Calendar,
  Plus,
  Calculator,
  ChevronRight,
  CreditCard,
  ArrowUpRight,
  Receipt,
} from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { formatPYG } from '../../db/seeds/paraguay-catalogs.ts';
import { TabType } from '../Header.tsx';
import { getTodayAsuncionISO } from '../../config/appBrand.ts';
import {
  ReportPeriodFilter,
  getPeriodLabel,
  isDateInReportPeriod,
} from '../../utils/reportPeriod.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { formatProfessionalName } from '../../utils/healthProfessional.ts';
import { hasModuleAccess } from '../../security/moduleCatalog.ts';
import {
  getAppointmentStatusMeta,
  getProfessionalColor,
} from '../../utils/visualIdentity.ts';
import {
  EmptyState,
  PatientAvatar,
  StatusLabel,
} from '../ui/DesignPrimitives.tsx';
import {
  ExecutiveKpiType,
  computeExecutiveDashboardMetrics,
} from '../../utils/executiveDashboardMetrics.ts';
import {
  formatDateDDMMYYYY,
  formatPYGAmount,
} from '../../utils/patientDocumentSanitizer.ts';
import { formatPaymentMethodLabel } from '../../utils/numberToWordsPYG.ts';
import { ExecutiveKpiDrawer } from './ExecutiveKpiDrawer.tsx';
import { CashReceiptModal } from '../cash/CashReceiptModal.tsx';
import { QuoteDetailModal } from '../quotes/QuoteDetailModal.tsx';

interface ExecutiveDashboardProps {
  onNavigateTab: (tab: TabType, payload?: any) => void;
  selectedBranchId: string;
  periodFilter?: ReportPeriodFilter;
}

export const ExecutiveDashboard: React.FC<ExecutiveDashboardProps> = ({
  onNavigateTab,
  selectedBranchId,
  periodFilter,
}) => {
  const { session } = useAuth();
  const [tick, setTick] = useState(0);
  const [activeDrawerKpi, setActiveDrawerKpi] = useState<ExecutiveKpiType | null>(null);
  const [inspectPaymentId, setInspectPaymentId] = useState<string | null>(null);
  const [inspectQuoteId, setInspectQuoteId] = useState<string | null>(null);

  useEffect(() => {
    return dbStore.subscribe(() => setTick((t) => t + 1));
  }, []);

  const roleObj = dbStore.getRoles().find((r) => r.id === session?.role);
  const canPatients = hasModuleAccess(session, 'patients', roleObj);
  const canAgenda = hasModuleAccess(session, 'agenda', roleObj);
  const canQuotes = hasModuleAccess(session, 'quotes', roleObj);
  const canCash = hasModuleAccess(session, 'cash', roleObj);
  const canTreatments = hasModuleAccess(session, 'treatments', roleObj);
  const hasAnyQuickAction = canPatients || canAgenda || canQuotes;

  const snapshot = dbStore.getSnapshot();
  const todayStr = getTodayAsuncionISO();
  const activePeriod: ReportPeriodFilter = periodFilter || { preset: 'TODAY' };
  const isTodayMode = activePeriod.preset === 'TODAY';
  const periodLabel = getPeriodLabel(activePeriod, todayStr);

  // Fuente Única de Verdad para KPIs + Drawer de Detalle en 1 Click
  const metrics = useMemo(
    () =>
      computeExecutiveDashboardMetrics({
        snapshot,
        selectedBranchId,
        periodFilter: activePeriod,
        todayIso: todayStr,
      }),
    [snapshot, selectedBranchId, activePeriod, todayStr, tick]
  );

  // Listados secundarios del panel (respetando sucursal + período)
  const appointments = (snapshot.appointments || []).filter((a) =>
    selectedBranchId ? a.branchId === selectedBranchId : true
  );
  const periodAppointments = appointments
    .filter((a) => isDateInReportPeriod(a.appointmentDate, activePeriod, todayStr))
    .sort((a, b) => {
      const dateCmp = String(b.appointmentDate || '').localeCompare(String(a.appointmentDate || ''));
      if (dateCmp !== 0) return dateCmp;
      return String(a.startTime || '').localeCompare(String(b.startTime || ''));
    });

  const validPayments = (snapshot.payments || []).filter((p) => {
    if (p.status === 'ANULADO') return false;
    if (selectedBranchId && p.branchId !== selectedBranchId) return false;
    return true;
  });

  const periodPayments = validPayments
    .filter((p) => isDateInReportPeriod(p.createdAt || p.paymentDate, activePeriod, todayStr))
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

  const treatments = (snapshot.treatments || []).filter((t) =>
    selectedBranchId ? t.branchId === selectedBranchId : true
  );
  const activeTreatments = treatments.filter((t) => t.status === 'EN_PROGRESO');
  const activeTreatmentsCount = activeTreatments.length;

  const orderedDoctorIds = Array.from(
    new Set(periodAppointments.map((a) => a.odontologistId).filter(Boolean))
  );

  // 4 Tarjetas KPI clicables que abren el Drawer de detalle sin salir del Dashboard
  const kpiCards: Array<{
    id: ExecutiveKpiType;
    label: string;
    value: string;
    primaryNote: string;
    secondaryNote?: string;
    valueClassName?: string;
  }> = [];

  if (canCash) {
    const { efectivo, transferencia, tarjeta, otros } = metrics.income.byMethod;
    const methodParts = [
      `Ef. ₲ ${formatPYGAmount(efectivo)}`,
      `Transf./QR ₲ ${formatPYGAmount(transferencia)}`,
      `Tarj. ₲ ${formatPYGAmount(tarjeta)}`,
    ];
    if (otros > 0) {
      methodParts.push(`Otros ₲ ${formatPYGAmount(otros)}`);
    }
    kpiCards.push({
      id: 'INCOME',
      label: isTodayMode ? 'Ingresos de hoy' : 'Ingresos del período',
      value: `₲ ${formatPYGAmount(metrics.income.total)}`,
      primaryNote: methodParts.join(' · '),
      secondaryNote:
        metrics.income.count === 1
          ? '1 cobro activo'
          : `${metrics.income.count} cobros activos`,
    });

    kpiCards.push({
      id: 'EXPENSES',
      label: isTodayMode ? 'Egresos de hoy' : 'Egresos del período',
      value: `₲ ${formatPYGAmount(metrics.expenses.total)}`,
      primaryNote: `Balance neto: ₲ ${formatPYGAmount(metrics.expenses.netBalance)}`,
      secondaryNote:
        metrics.expenses.count === 1
          ? '1 egreso registrado'
          : `${metrics.expenses.count} egresos registrados`,
      valueClassName: metrics.expenses.netBalance < 0 ? 'text-[#A63A3A]' : 'text-[#1C1F1E]',
    });
  }

  if (canAgenda) {
    kpiCards.push({
      id: 'ATTENDED',
      label: 'Pacientes atendidos',
      value: `${metrics.attended.completedCount} / ${metrics.attended.scheduledCount}`,
      primaryNote: `${metrics.attended.completedCount} concluidos de ${metrics.attended.scheduledCount} agendados`,
      secondaryNote: 'Excluye citas canceladas y ausentes',
    });
  }

  if (canCash || canTreatments || canQuotes) {
    kpiCards.push({
      id: 'QUOTES_RECEIVABLES',
      label: 'Presupuestos y Saldo por cobrar',
      value: `₲ ${formatPYGAmount(metrics.quotesAndReceivables.receivablesTotal)}`,
      primaryNote: `${metrics.quotesAndReceivables.pendingQuotesCount} ${
        metrics.quotesAndReceivables.pendingQuotesCount === 1
          ? 'presupuesto pendiente'
          : 'presupuestos pendientes'
      } (₲ ${formatPYGAmount(metrics.quotesAndReceivables.pendingQuotesTotal)})`,
      secondaryNote: `${metrics.quotesAndReceivables.receivablesCount} ${
        metrics.quotesAndReceivables.receivablesCount === 1
          ? 'cuenta con saldo pendiente'
          : 'cuentas con saldo pendiente'
      }`,
    });
  }

  return (
    <div className="space-y-5">
      {/* Nivel 1: 4 tarjetas KPI clicables con apertura inmediata de Drawer en 1 click */}
      {kpiCards.length > 0 && (
        <section
          aria-label="Indicadores principales del período"
          className="bg-white rounded-lg border border-[#E6E2D9] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 divide-[#EFECE5] lg:divide-x overflow-hidden"
        >
          {kpiCards.map((card, idx) => {
            const isSelected = activeDrawerKpi === card.id;
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => setActiveDrawerKpi(card.id)}
                className={`group text-left p-4 sm:p-5 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0F5C63] ${
                  idx % 2 === 1 ? 'sm:border-l border-[#EFECE5] lg:border-l-0' : ''
                } ${idx >= 2 ? 'sm:border-t border-[#EFECE5] lg:border-t-0' : ''} ${
                  isSelected ? 'bg-[#F3F8F8]' : 'hover:bg-[#FAF9F6]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-[#525755] group-hover:text-[#0F5C63] transition-colors">
                    {card.label}
                  </p>
                  <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[#0F5C63] opacity-75 group-hover:opacity-100 shrink-0">
                    <span>Detalle</span>
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                </div>
                <p
                  className={`mt-1.5 text-xl sm:text-2xl font-bold tabular-nums tracking-tight ${
                    card.valueClassName || 'text-[#1C1F1E]'
                  }`}
                >
                  {card.value}
                </p>
                <p className="mt-1.5 text-[11px] font-medium text-[#464B49] tabular-nums leading-snug">
                  {card.primaryNote}
                </p>
                {card.secondaryNote && (
                  <p className="mt-0.5 text-[11px] text-[#6B706D] tabular-nums">
                    {card.secondaryNote}
                  </p>
                )}
              </button>
            );
          })}
        </section>
      )}

      {/* Nivel 2: Accesos rápidos discretos */}
      {hasAnyQuickAction && (
        <div className="flex flex-wrap items-center gap-2">
          {canAgenda && (
            <button
              type="button"
              onClick={() => onNavigateTab('agenda')}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[44px] bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-md text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Nueva cita</span>
            </button>
          )}

          {canPatients && (
            <button
              type="button"
              onClick={() => onNavigateTab('patients')}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[44px] bg-white hover:bg-[#F2F0EB] text-[#1C1F1E] border border-[#E6E2D9] rounded-md text-xs sm:text-sm font-medium transition-colors cursor-pointer"
            >
              <Plus className="h-4 w-4 text-[#0F5C63]" aria-hidden="true" />
              <span>Nuevo paciente</span>
            </button>
          )}

          {canQuotes && (
            <button
              type="button"
              onClick={() => onNavigateTab('quotes')}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[44px] bg-white hover:bg-[#F2F0EB] text-[#1C1F1E] border border-[#E6E2D9] rounded-md text-xs sm:text-sm font-medium transition-colors cursor-pointer"
            >
              <Calculator className="h-4 w-4 text-[#0F5C63]" aria-hidden="true" />
              <span>Nuevo presupuesto</span>
            </button>
          )}
        </div>
      )}

      {/* Nivel 3: Próximas citas + Últimos cobros y tratamientos activos */}
      {(canAgenda || canCash || canTreatments) && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Columna Izquierda (2/3): Próximas citas */}
          {canAgenda && (
            <section
              className={`${
                canCash || canTreatments ? 'lg:col-span-2' : 'lg:col-span-3'
              } bg-white rounded-lg border border-[#E6E2D9] overflow-hidden`}
            >
              <div className="px-4 sm:px-5 py-3.5 border-b border-[#EFECE5] flex items-center justify-between gap-2">
                <h2 className="text-sm sm:text-base font-semibold text-[#1C1F1E]">
                  Próximas citas · <span className="font-normal text-[#6B706D]">{periodLabel}</span>
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigateTab('agenda')}
                  className="text-xs font-semibold text-[#0F5C63] hover:text-[#0B474D] inline-flex items-center gap-1 cursor-pointer min-h-[36px]"
                >
                  <span>Ver agenda</span>
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              {periodAppointments.length === 0 ? (
                <div className="p-5">
                  <EmptyState
                    icon={<Calendar className="h-6 w-6" aria-hidden="true" />}
                    message="No hay citas registradas en este período."
                    actionLabel="Ir a agenda"
                    onAction={() => onNavigateTab('agenda')}
                  />
                </div>
              ) : (
                <div className="divide-y divide-[#EFECE5]">
                  {periodAppointments.slice(0, 12).map((app) => {
                    const patient = snapshot.patients.find((p) => p.id === app.patientId);
                    const dentist = snapshot.users.find((u) => u.id === app.odontologistId);
                    const chair = (snapshot.dentalChairs || []).find((c) => c.id === app.dentalChairId);
                    const docColor = getProfessionalColor(app.odontologistId, orderedDoctorIds);
                    const statusMeta = getAppointmentStatusMeta(app.status);

                    return (
                      <div
                        key={app.id}
                        className="px-4 sm:px-5 py-3 hover:bg-[#F8F7F4] transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-16 shrink-0 text-left tabular-nums">
                            <div className="text-sm font-semibold text-[#1C1F1E]">
                              {String(app.startTime || '').slice(0, 5)}
                            </div>
                            {!isTodayMode && (
                              <div className="text-[11px] text-[#6B706D]">
                                {formatDateDDMMYYYY(app.appointmentDate)}
                              </div>
                            )}
                          </div>

                          <PatientAvatar
                            firstName={patient?.firstName}
                            lastName={patient?.lastName}
                            seed={patient?.id || app.patientId}
                            size="sm"
                          />

                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[#1C1F1E] truncate">
                              {patient ? `${patient.firstName} ${patient.lastName}` : 'Paciente'}
                            </p>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#525755]">
                              <span className="inline-flex items-center gap-1.5">
                                <span
                                  className={docColor.dotClass}
                                  style={{ backgroundColor: docColor.hex }}
                                  aria-hidden="true"
                                />
                                <span>
                                  {dentist
                                    ? formatProfessionalName(dentist)
                                    : ((app as any).historicalDoctorName || 'Odontólogo')}
                                </span>
                              </span>
                              <span className="text-[#D5D0C5]" aria-hidden="true">·</span>
                              <span className="truncate">{app.reason || 'Consulta'}</span>
                              {chair?.name && (
                                <>
                                  <span className="text-[#D5D0C5]" aria-hidden="true">·</span>
                                  <span className="text-[#6B706D]">{chair.name}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center justify-end sm:justify-start shrink-0 pl-16 sm:pl-0">
                          <StatusLabel tone={statusMeta.tone} label={statusMeta.label} compact />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Columna Derecha (1/3): Últimos cobros y tratamientos activos */}
          {(canCash || canTreatments) && (
            <div
              className={`${
                canAgenda ? 'space-y-5' : 'lg:col-span-3 grid grid-cols-1 md:grid-cols-2 gap-5'
              }`}
            >
              {/* Últimos cobros */}
              {canCash && (
                <section className="bg-white rounded-lg border border-[#E6E2D9] overflow-hidden">
                  <div className="px-4 sm:px-5 py-3.5 border-b border-[#EFECE5] flex items-center justify-between gap-2">
                    <h2 className="text-sm sm:text-base font-semibold text-[#1C1F1E]">
                      Últimos cobros
                    </h2>
                    <button
                      type="button"
                      onClick={() => setActiveDrawerKpi('INCOME')}
                      className="text-xs font-semibold text-[#0F5C63] hover:text-[#0B474D] cursor-pointer min-h-[36px]"
                    >
                      Ver todos
                    </button>
                  </div>

                  {periodPayments.length === 0 ? (
                    <div className="p-4">
                      <EmptyState
                        icon={<CreditCard className="h-5 w-5" aria-hidden="true" />}
                        message="Aún no hay cobros en este período."
                        actionLabel="Abrir caja"
                        onAction={() => onNavigateTab('cash')}
                      />
                    </div>
                  ) : (
                    <div className="divide-y divide-[#EFECE5]">
                      {periodPayments.slice(0, 5).map((p) => {
                        const pat = snapshot.patients.find((pt) => pt.id === p.patientId);
                        return (
                          <div
                            key={p.id}
                            className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3 text-xs hover:bg-[#FAF9F6] transition-colors"
                          >
                            <div className="min-w-0">
                              <p className="font-semibold text-[#1C1F1E] truncate">
                                {pat ? `${pat.firstName} ${pat.lastName}` : 'Paciente'}
                              </p>
                              <p className="text-[11px] text-[#6B706D] tabular-nums truncate">
                                {formatDateDDMMYYYY(p.createdAt || p.paymentDate)} ·{' '}
                                {formatPaymentMethodLabel(p.paymentMethod)}
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="font-semibold text-[#1C1F1E] tabular-nums">
                                {formatPYG(p.amount)}
                              </span>
                              <button
                                type="button"
                                onClick={() => setInspectPaymentId(p.id)}
                                title="Ver recibo"
                                aria-label={`Ver recibo de ${pat ? `${pat.firstName} ${pat.lastName}` : 'Paciente'}`}
                                className="p-1.5 rounded border border-[#E6E2D9] text-[#0F5C63] hover:bg-[#ECF5F5] transition-colors cursor-pointer"
                              >
                                <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}

              {/* Tratamientos activos */}
              {canTreatments && (
                <section className="bg-white rounded-lg border border-[#E6E2D9] overflow-hidden">
                  <div className="px-4 sm:px-5 py-3.5 border-b border-[#EFECE5] flex items-center justify-between gap-2">
                    <h2 className="text-sm sm:text-base font-semibold text-[#1C1F1E]">
                      Tratamientos activos{' '}
                      <span className="font-normal text-[#6B706D] tabular-nums">
                        ({activeTreatmentsCount})
                      </span>
                    </h2>
                    <button
                      type="button"
                      onClick={() => onNavigateTab('treatments')}
                      className="text-xs font-semibold text-[#0F5C63] hover:text-[#0B474D] cursor-pointer min-h-[36px]"
                    >
                      Ver todos
                    </button>
                  </div>

                  {activeTreatments.length === 0 ? (
                    <div className="p-4">
                      <EmptyState
                        message="No hay tratamientos en progreso."
                        actionLabel="Ver tratamientos"
                        onAction={() => onNavigateTab('treatments')}
                      />
                    </div>
                  ) : (
                    <div className="divide-y divide-[#EFECE5]">
                      {activeTreatments.slice(0, 4).map((t) => {
                        const pat = snapshot.patients.find((pt) => pt.id === t.patientId);
                        return (
                          <div
                            key={t.id}
                            className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3 text-xs"
                          >
                            <div className="min-w-0">
                              <p className="font-semibold text-[#1C1F1E] truncate">{t.title}</p>
                              <p className="text-[11px] text-[#6B706D] truncate">
                                {pat ? `${pat.firstName} ${pat.lastName}` : 'Paciente'}
                              </p>
                            </div>
                            <span className="font-semibold text-[#1C1F1E] tabular-nums shrink-0">
                              {formatPYG(t.totalAmount)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}
        </div>
      )}

      {/* Drawer de detalle en 1 Click sin salir del Dashboard */}
      <ExecutiveKpiDrawer
        activeKpi={activeDrawerKpi}
        periodLabel={periodLabel}
        metrics={metrics}
        onClose={() => setActiveDrawerKpi(null)}
        onOpenReceipt={(paymentId) => setInspectPaymentId(paymentId)}
        onOpenQuote={(quoteId) => setInspectQuoteId(quoteId)}
        onNavigateTab={(tab, payload) => {
          setActiveDrawerKpi(null);
          onNavigateTab(tab, payload);
        }}
      />

      {/* Modales de vista previa en sitio (Recibo y Presupuesto) */}
      <CashReceiptModal
        paymentId={inspectPaymentId}
        onClose={() => setInspectPaymentId(null)}
      />

      <QuoteDetailModal
        quoteId={inspectQuoteId}
        onClose={() => setInspectQuoteId(null)}
        onStatusUpdated={() => setTick((t) => t + 1)}
      />
    </div>
  );
};

