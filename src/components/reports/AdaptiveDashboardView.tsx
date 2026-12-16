import React, { useState, useEffect } from 'react';
import { Building2, Calendar } from 'lucide-react';
import { useAuth } from '../../auth/authContext.tsx';
import { dbStore } from '../../db/inMemoryStore.ts';
import { getTodayAsuncionISO } from '../../config/appBrand.ts';
import {
  ReportPeriodFilter,
  ReportPeriodPreset,
  getAsuncionYearMonth,
  getPeriodLabel,
} from '../../utils/reportPeriod.ts';
import { formatDateDDMMYYYY } from '../../utils/patientDocumentSanitizer.ts';
import { AdminFinancialReport } from './AdminFinancialReport.tsx';
import { ReceptionOperationsReport } from './ReceptionOperationsReport.tsx';
import { ExecutiveDashboard } from './ExecutiveDashboard.tsx';
import { hasModuleAccess } from '../../security/moduleCatalog.ts';
import { UnderlineTabItem, UnderlineTabs } from '../ui/DesignPrimitives.tsx';

type DashboardPerspective = 'EXECUTIVE' | 'ADMIN' | 'RECEPTION';

const MONTH_NAMES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

const QUICK_PERIOD_OPTIONS: Array<{ id: ReportPeriodPreset; label: string }> = [
  { id: 'TODAY', label: 'Hoy' },
  { id: 'WEEK', label: 'Esta semana' },
  { id: 'MONTH', label: 'Este mes' },
  { id: 'CUSTOM_RANGE', label: 'Rango personalizado' },
];

interface AdaptiveDashboardViewProps {
  onNavigateTab?: (tab: any, payload?: any) => void;
  selectedBranchId?: string;
}

export const AdaptiveDashboardView: React.FC<AdaptiveDashboardViewProps> = ({
  onNavigateTab,
  selectedBranchId: externalBranchId,
}) => {
  const { session } = useAuth();
  const userRole = session?.role || '';

  const [, setTick] = useState(0);
  useEffect(() => {
    return dbStore.subscribe(() => setTick((t) => t + 1));
  }, []);

  const todayIso = getTodayAsuncionISO();
  const todayYm = getAsuncionYearMonth(todayIso);
  const monthStartIso = `${todayYm.year}-${String(todayYm.month).padStart(2, '0')}-01`;

  // Perspective inicial
  const [activePerspective, setActivePerspective] = useState<DashboardPerspective>('EXECUTIVE');
  const [selectedBranchId, setSelectedBranchId] = useState<string>(externalBranchId || session?.currentBranchId || '');
  const [timePeriod, setTimePeriod] = useState<ReportPeriodPreset>('MONTH');
  const [customYear, setCustomYear] = useState<number>(todayYm.year);
  const [customMonth, setCustomMonth] = useState<number>(todayYm.month);
  const [customStartDate, setCustomStartDate] = useState<string>(monthStartIso);
  const [customEndDate, setCustomEndDate] = useState<string>(todayIso);

  const roleObj = dbStore.getRoles().find((r) => r.id === userRole);
  const canViewAdminPerspective =
    hasModuleAccess(session, 'cash', roleObj) ||
    hasModuleAccess(session, 'quotes', roleObj) ||
    hasModuleAccess(session, 'staff-payroll', roleObj);
  const canViewReceptionPerspective =
    hasModuleAccess(session, 'agenda', roleObj) || hasModuleAccess(session, 'patients', roleObj);

  useEffect(() => {
    if (
      (activePerspective === 'ADMIN' && !canViewAdminPerspective) ||
      (activePerspective === 'RECEPTION' && !canViewReceptionPerspective)
    ) {
      setActivePerspective('EXECUTIVE');
    }
  }, [activePerspective, canViewAdminPerspective, canViewReceptionPerspective]);

  useEffect(() => {
    if (externalBranchId !== undefined) {
      setSelectedBranchId(externalBranchId);
    }
  }, [externalBranchId]);

  const periodFilter: ReportPeriodFilter =
    timePeriod === 'CUSTOM_MONTH'
      ? { preset: 'CUSTOM_MONTH', customYear, customMonth }
      : timePeriod === 'CUSTOM_RANGE'
        ? {
            preset: 'CUSTOM_RANGE',
            customStartDate: customStartDate || monthStartIso,
            customEndDate: customEndDate || todayIso,
          }
        : { preset: timePeriod };

  const branches = dbStore.getBranches();
  const currentQuarter = Math.floor((todayYm.month - 1) / 3) + 1;
  const availableYears: number[] = [];
  for (let y = todayYm.year; y >= 2020; y -= 1) {
    availableYears.push(y);
  }

  const tabs: UnderlineTabItem<DashboardPerspective>[] = [
    { id: 'EXECUTIVE', label: 'Resumen' },
    ...(canViewAdminPerspective ? [{ id: 'ADMIN' as const, label: 'Finanzas' }] : []),
    ...(canViewReceptionPerspective ? [{ id: 'RECEPTION' as const, label: 'Recepción' }] : []),
  ];

  const isHistoricalPreset =
    timePeriod === 'QUARTER' ||
    timePeriod === 'YEAR' ||
    timePeriod === 'CUSTOM_MONTH' ||
    timePeriod === 'ALL';

  return (
    <div className="space-y-5">
      {/* Cabecera limpia y pestañas subrayadas */}
      <div className="space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-[#1C1F1E] tracking-tight">
              Resumen
            </h1>
            <p className="text-xs text-[#6B706D] mt-0.5 tabular-nums">
              {getPeriodLabel(periodFilter, todayIso)}
            </p>
          </div>

          {/* Controles de sucursal y selector rápido de período */}
          <div className="flex flex-col sm:flex-row flex-wrap sm:items-center gap-2 text-xs">
            <div className="flex items-center gap-1.5">
              <Building2 className="h-3.5 w-3.5 text-[#6B706D] shrink-0" aria-hidden="true" />
              <select
                aria-label="Filtrar por sucursal"
                value={selectedBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                className="min-h-[38px] px-2.5 py-1.5 bg-white border border-[#E6E2D9] rounded-md text-xs font-medium text-[#1C1F1E] focus:outline-none focus:border-[#0F5C63] cursor-pointer"
              >
                <option value="">Todas las sucursales ({branches.length})</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.city})
                  </option>
                ))}
              </select>
            </div>

            {/* Selector rápido segmentado: Hoy | Esta semana | Este mes | Rango personalizado */}
            <div
              role="group"
              aria-label="Selector rápido de período"
              className="inline-flex flex-wrap items-center bg-[#F4F2EC] border border-[#E6E2D9] rounded-md p-0.5 gap-0.5"
            >
              {QUICK_PERIOD_OPTIONS.map((opt) => {
                const active = timePeriod === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setTimePeriod(opt.id)}
                    aria-pressed={active}
                    className={`min-h-[34px] px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-white text-[#0F5C63] font-semibold border border-[#D8D3C8] shadow-xs'
                        : 'text-[#525755] hover:text-[#1C1F1E]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Acceso discreto a períodos históricos */}
            <div className="flex items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5 text-[#6B706D] shrink-0" aria-hidden="true" />
              <select
                aria-label="Más períodos históricos"
                value={isHistoricalPreset ? timePeriod : ''}
                onChange={(e) => {
                  const val = e.target.value as ReportPeriodPreset | '';
                  if (val) setTimePeriod(val);
                }}
                className={`min-h-[38px] px-2.5 py-1.5 border rounded-md text-xs font-medium focus:outline-none focus:border-[#0F5C63] cursor-pointer ${
                  isHistoricalPreset
                    ? 'bg-[#ECF5F5] border-[#B9D9DC] text-[#0F5C63] font-semibold'
                    : 'bg-white border-[#E6E2D9] text-[#525755]'
                }`}
              >
                <option value="">Más períodos...</option>
                <option value="QUARTER">Trimestre {currentQuarter} ({todayYm.year})</option>
                <option value="YEAR">Año {todayYm.year}</option>
                <option value="CUSTOM_MONTH">Mes histórico...</option>
                <option value="ALL">Todo el historial (al {formatDateDDMMYYYY(todayIso)})</option>
              </select>
            </div>
          </div>
        </div>

        {/* Inputs de rango personalizado (Desde / Hasta) */}
        {timePeriod === 'CUSTOM_RANGE' && (
          <div className="flex flex-wrap items-center gap-2.5 px-3.5 py-2.5 bg-white border border-[#E6E2D9] rounded-md text-xs">
            <span className="font-semibold text-[#1C1F1E]">Rango de fechas:</span>
            <label className="inline-flex items-center gap-1.5 text-[#525755]">
              <span>Desde</span>
              <input
                type="date"
                aria-label="Fecha desde"
                value={customStartDate}
                max={customEndDate || undefined}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="min-h-[34px] px-2 py-1 bg-[#F8F7F4] border border-[#D8D3C8] rounded text-xs font-medium text-[#1C1F1E] tabular-nums focus:outline-none focus:border-[#0F5C63]"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-[#525755]">
              <span>Hasta</span>
              <input
                type="date"
                aria-label="Fecha hasta"
                value={customEndDate}
                min={customStartDate || undefined}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="min-h-[34px] px-2 py-1 bg-[#F8F7F4] border border-[#D8D3C8] rounded text-xs font-medium text-[#1C1F1E] tabular-nums focus:outline-none focus:border-[#0F5C63]"
              />
            </label>
          </div>
        )}

        {/* Inputs de mes histórico */}
        {timePeriod === 'CUSTOM_MONTH' && (
          <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5 bg-white border border-[#E6E2D9] rounded-md text-xs">
            <span className="font-semibold text-[#1C1F1E]">Mes histórico:</span>
            <select
              aria-label="Mes histórico"
              value={customMonth}
              onChange={(e) => setCustomMonth(Number(e.target.value))}
              className="min-h-[34px] px-2.5 py-1 bg-[#ECF5F5] border border-[#B9D9DC] rounded-md text-xs font-semibold text-[#0F5C63] focus:outline-none cursor-pointer"
            >
              {MONTH_NAMES.map((m, idx) => (
                <option key={idx + 1} value={idx + 1}>
                  {m}
                </option>
              ))}
            </select>
            <select
              aria-label="Año histórico"
              value={customYear}
              onChange={(e) => setCustomYear(Number(e.target.value))}
              className="min-h-[34px] px-2.5 py-1 bg-[#ECF5F5] border border-[#B9D9DC] rounded-md text-xs font-semibold text-[#0F5C63] focus:outline-none cursor-pointer"
            >
              {availableYears.map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Pestañas subrayadas */}
        {tabs.length > 1 && (
          <UnderlineTabs
            items={tabs}
            activeId={activePerspective}
            onChange={setActivePerspective}
            ariaLabel="Vistas del resumen"
          />
        )}
      </div>

      {/* Perspective Content */}
      {activePerspective === 'EXECUTIVE' && (
        <ExecutiveDashboard
          selectedBranchId={selectedBranchId}
          periodFilter={periodFilter}
          onNavigateTab={onNavigateTab || (() => {})}
        />
      )}

      {activePerspective === 'ADMIN' && canViewAdminPerspective && (
        <AdminFinancialReport
          selectedBranchId={selectedBranchId}
          periodFilter={periodFilter}
          onSelectBranch={setSelectedBranchId}
        />
      )}

      {activePerspective === 'RECEPTION' && canViewReceptionPerspective && (
        <ReceptionOperationsReport
          selectedBranchId={selectedBranchId}
          periodFilter={periodFilter}
        />
      )}
    </div>
  );
};

