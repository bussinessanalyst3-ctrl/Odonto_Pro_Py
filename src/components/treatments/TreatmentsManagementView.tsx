import React, { useState, useMemo, useEffect } from 'react';
import {
  Stethoscope,
  Plus,
  CreditCard,
  Calendar,
  CheckCircle2,
  AlertCircle,
  Edit2,
  ShieldCheck,
  FileSpreadsheet,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { formatPYG, validatePygPrice } from '../../db/seeds/paraguay-catalogs.ts';
import { CreateTreatmentModal } from './CreateTreatmentModal.tsx';
import { RecordTreatmentPaymentModal } from './RecordTreatmentPaymentModal.tsx';
import { RecordTreatmentControlModal } from './RecordTreatmentControlModal.tsx';
import { OrthodonticsInstallmentsPanel } from './OrthodonticsInstallmentsPanel.tsx';
import {
  computeInstallmentStatus,
  hasTreatmentAgreedTotal,
  isInstallmentOverdue,
  isOrthodonticsPlan,
  TreatmentInstallmentRecord,
} from '../../utils/orthodonticsPlan.ts';
import { CreateServiceModal } from './CreateServiceModal.tsx';
import { ImportServicesCatalogModal } from './ImportServicesCatalogModal.tsx';
import { InsurancePlansTab } from './InsurancePlansTab.tsx';
import { InsuranceClaimsTab } from './InsuranceClaimsTab.tsx';
import { HistoricalImportModal } from '../shared/HistoricalImportModal.tsx';
import { useAuth } from '../../auth/authContext.tsx';
import { isSuperAdminRole } from '../../security/rbacHierarchy.ts';
import { hasBackendSession, patchAuthoritativeAction } from '../../services/authoritativeApi.ts';
import { formatProfessionalName, getActiveHealthProfessionals } from '../../utils/healthProfessional.ts';
import { EmptyState, StatusLabel, UnderlineTabs } from '../ui/DesignPrimitives.tsx';
import { getTodayAsuncionISO } from '../../config/appBrand.ts';
import {
  formatIsoDateShort,
  getNextControlDateStatus,
  isLongTreatmentPlan,
  normalizeTreatmentPlanType,
} from '../../utils/longTreatmentsAndAppointments.ts';
import { ListFilterBar } from '../ui/ListFilterBar.tsx';
import { ListPagination } from '../ui/ListPagination.tsx';
import {
  DEFAULT_LIST_PAGE_SIZE,
  ListPageSize,
  compareStringsSpanish,
  matchesSearchTokens,
  paginateItems,
  prepareSearchIndex,
  toTimestampSafe,
  tokenizeSearchQuery,
} from '../../utils/listSearch.ts';

interface TreatmentsManagementViewProps {
  initialPatientId?: string;
  initialToothNumber?: number;
}

export const TreatmentsManagementView: React.FC<TreatmentsManagementViewProps> = ({
  initialPatientId,
  initialToothNumber,
}) => {
  const { session } = useAuth();
  const [storeTick, setStoreTick] = useState(0);

  useEffect(() => {
    return dbStore.subscribe(() => setStoreTick((t) => t + 1));
  }, []);

  const snapshot = dbStore.getSnapshot();

  const [activeTab, setActiveTab] = useState<'treatments' | 'catalog' | 'branch_pricing' | 'insurance_plans' | 'insurance_claims'>('treatments');

  // Filters for treatments
  const [treatmentStatusFilter, setTreatmentStatusFilter] = useState<string>('TODOS');
  const [treatmentModalityFilter, setTreatmentModalityFilter] = useState<string>('TODAS');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState<string>('TODAS');
  const [selectedDoctorFilter, setSelectedDoctorFilter] = useState<string>('TODOS');
  const [planTypeFilter, setPlanTypeFilter] = useState<string>('TODOS');
  const [treatmentSortBy, setTreatmentSortBy] = useState<'recent' | 'balance_desc' | 'total_desc' | 'title_asc' | 'patient_asc'>('recent');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Catalog filters & pagination
  const [catalogCategoryFilter, setCatalogCategoryFilter] = useState<string>('TODAS');
  const [catalogSearch, setCatalogSearch] = useState<string>('');
  const [catalogStatusFilter, setCatalogStatusFilter] = useState<'ACTIVE' | 'ALL' | 'INACTIVE'>('ACTIVE');
  const [catalogSortBy, setCatalogSortBy] = useState<'code_asc' | 'name_asc' | 'price_asc' | 'price_desc'>('code_asc');
  const [catalogPage, setCatalogPage] = useState(1);
  const [catalogPageSize, setCatalogPageSize] = useState<ListPageSize>(DEFAULT_LIST_PAGE_SIZE);

  // Branch pricing filters & pagination
  const [branchPricingSearch, setBranchPricingSearch] = useState<string>('');
  const [branchPricingCategory, setBranchPricingCategory] = useState<string>('TODAS');
  const [branchPricingSort, setBranchPricingSort] = useState<'name_asc' | 'code_asc' | 'price_desc'>('name_asc');
  const [branchPricingPage, setBranchPricingPage] = useState(1);
  const [branchPricingPageSize, setBranchPricingPageSize] = useState<ListPageSize>(DEFAULT_LIST_PAGE_SIZE);

  const canImportCatalog =
    isSuperAdminRole(session?.role || '') ||
    String(session?.role || '').toUpperCase() === 'ADMIN_ORGANIZACION';

  // Modals & pagination
  const [isCreateTreatmentOpen, setIsCreateTreatmentOpen] = useState(!!initialPatientId);
  const [isHistoricalImportOpen, setIsHistoricalImportOpen] = useState(false);
  const [isCatalogImportOpen, setIsCatalogImportOpen] = useState(false);
  const [treatmentsPage, setTreatmentsPage] = useState(1);
  const [treatmentsPageSize, setTreatmentsPageSize] = useState<ListPageSize>(DEFAULT_LIST_PAGE_SIZE);
  const [selectedTreatmentForPayment, setSelectedTreatmentForPayment] = useState<any>(null);
  const [selectedInstallmentForPayment, setSelectedInstallmentForPayment] = useState<TreatmentInstallmentRecord | null>(null);
  const [expandedInstallmentsId, setExpandedInstallmentsId] = useState<string | null>(null);
  const [selectedTreatmentForControl, setSelectedTreatmentForControl] = useState<any>(null);
  const [serviceModalOpen, setServiceModalOpen] = useState(false);
  const [serviceToEdit, setServiceToEdit] = useState<any>(null);

  // Branch pricing editing state
  const [editingBranchService, setEditingBranchService] = useState<{
    branchId: string;
    serviceId: string;
    priceInput: string;
  } | null>(null);
  const [isSavingBranchPrice, setIsSavingBranchPrice] = useState<boolean>(false);
  const [updatingTreatmentId, setUpdatingTreatmentId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const dentists = useMemo(
    () => getActiveHealthProfessionals(snapshot.users),
    [storeTick, snapshot.users]
  );
  const patientById = useMemo(
    () => new Map((snapshot.patients || []).map((p) => [p.id, p])),
    [storeTick, snapshot.patients]
  );
  const userById = useMemo(
    () => new Map((snapshot.users || []).map((u) => [u.id, u])),
    [storeTick, snapshot.users]
  );
  const branchById = useMemo(
    () => new Map((snapshot.branches || []).map((b) => [b.id, b])),
    [storeTick, snapshot.branches]
  );
  const serviceById = useMemo(
    () => new Map((snapshot.services || []).map((s) => [s.id, s])),
    [storeTick, snapshot.services]
  );

  // Pre-normalized treatments search index
  const indexedTreatments = useMemo(
    () =>
      prepareSearchIndex(snapshot.treatments || [], (t) => {
        const p = patientById.get(t.patientId);
        const doc = userById.get(t.odontologistId);
        const br = branchById.get(t.branchId);
        const svc = t.serviceId ? serviceById.get(t.serviceId) : undefined;
        return [
          t.treatmentCode,
          t.title,
          t.status,
          t.appliedPlanName,
          t.notes,
          svc?.name,
          svc?.code,
          p?.patientCode,
          p?.firstName,
          p?.lastName,
          p?.documentNumber,
          p?.nationalId,
          doc ? formatProfessionalName(doc) : (t as any).historicalDoctorName,
          br?.name,
        ];
      }),
    [storeTick, snapshot.treatments, patientById, userById, branchById, serviceById]
  );

  // Filtered + sorted treatments
  const filteredTreatments = useMemo(() => {
    const tokens = tokenizeSearchQuery(searchQuery);
    const matched = indexedTreatments
      .filter(({ item: t, haystack }) => {
        if (treatmentStatusFilter !== 'TODOS' && t.status !== treatmentStatusFilter) return false;
        if (selectedBranchFilter !== 'TODAS' && t.branchId !== selectedBranchFilter) return false;
        if (selectedDoctorFilter !== 'TODOS' && t.odontologistId !== selectedDoctorFilter) return false;

        if (treatmentModalityFilter !== 'TODAS') {
          if (treatmentModalityFilter === 'PLAN_SEGURO' && t.appliedModality !== 'PLAN_SEGURO') return false;
          if (treatmentModalityFilter === 'PARTICULAR' && t.appliedModality === 'PLAN_SEGURO') return false;
        }

        if (planTypeFilter !== 'TODOS') {
          const isOrtho = isOrthodonticsPlan(t);
          const isLong = isLongTreatmentPlan(t);
          if (planTypeFilter === 'ORTODONCIA' && !isOrtho) return false;
          if (planTypeFilter === 'GENERAL' && isOrtho) return false;
          if (planTypeFilter === 'LARGO' && !isLong) return false;
          if (planTypeFilter === 'ESTANDAR' && isLong) return false;
        }

        if (tokens.length > 0 && !matchesSearchTokens(haystack, tokens)) return false;

        return true;
      })
      .map((entry) => entry.item);

    return [...matched].sort((a, b) => {
      if (treatmentSortBy === 'balance_desc') {
        return (Number(b.balanceDue) || 0) - (Number(a.balanceDue) || 0);
      }
      if (treatmentSortBy === 'total_desc') {
        return (Number(b.totalAmount) || 0) - (Number(a.totalAmount) || 0);
      }
      if (treatmentSortBy === 'title_asc') {
        return compareStringsSpanish(a.title, b.title);
      }
      if (treatmentSortBy === 'patient_asc') {
        const pa = patientById.get(a.patientId);
        const pb = patientById.get(b.patientId);
        return compareStringsSpanish(
          `${pa?.firstName || ''} ${pa?.lastName || ''}`,
          `${pb?.firstName || ''} ${pb?.lastName || ''}`
        );
      }
      return toTimestampSafe(b.createdAt) - toTimestampSafe(a.createdAt);
    });
  }, [
    indexedTreatments,
    treatmentStatusFilter,
    treatmentModalityFilter,
    selectedBranchFilter,
    selectedDoctorFilter,
    planTypeFilter,
    searchQuery,
    treatmentSortBy,
    patientById,
  ]);

  const treatmentsPagination = useMemo(
    () => paginateItems(filteredTreatments, treatmentsPage, treatmentsPageSize),
    [filteredTreatments, treatmentsPage, treatmentsPageSize]
  );

  useEffect(() => {
    setTreatmentsPage(1);
  }, [
    treatmentStatusFilter,
    treatmentModalityFilter,
    selectedBranchFilter,
    selectedDoctorFilter,
    planTypeFilter,
    searchQuery,
    treatmentSortBy,
    treatmentsPageSize,
  ]);

  const hasActiveTreatmentFilters = Boolean(
    searchQuery.trim() ||
      treatmentStatusFilter !== 'TODOS' ||
      treatmentModalityFilter !== 'TODAS' ||
      selectedBranchFilter !== 'TODAS' ||
      selectedDoctorFilter !== 'TODOS' ||
      planTypeFilter !== 'TODOS' ||
      treatmentSortBy !== 'recent'
  );

  const handleClearTreatmentFilters = () => {
    setSearchQuery('');
    setTreatmentStatusFilter('TODOS');
    setTreatmentModalityFilter('TODAS');
    setSelectedBranchFilter('TODAS');
    setSelectedDoctorFilter('TODOS');
    setPlanTypeFilter('TODOS');
    setTreatmentSortBy('recent');
    setTreatmentsPage(1);
  };

  // Treatments Financial Metrics (excluye tratamientos cancelados)
  const metrics = useMemo(() => {
    const activeList = (snapshot.treatments || []).filter((t) => t.status !== 'CANCELADO');
    const totalAmount = activeList.reduce((sum, t) => sum + (t.totalAmount || 0), 0);
    const paidAmount = activeList.reduce((sum, t) => sum + (t.paidAmount || 0), 0);
    const balanceDue = activeList.reduce((sum, t) => sum + (t.balanceDue || 0), 0);
    const inProgressCount = activeList.filter((t) => t.status === 'EN_PROGRESO').length;

    return { totalAmount, paidAmount, balanceDue, inProgressCount, totalCount: activeList.length };
  }, [storeTick, snapshot.treatments]);

  const allNonDeletedServices = useMemo(
    () => (snapshot.services || []).filter((s) => !s.deletedAt),
    [storeTick, snapshot.services]
  );

  const activeServices = useMemo(() => {
    return allNonDeletedServices.filter(
      (s) => String(s.status || 'ACTIVE').toUpperCase() !== 'INACTIVE'
    );
  }, [allNonDeletedServices]);

  const inactiveServicesCount = useMemo(() => {
    return allNonDeletedServices.filter(
      (s) => String(s.status || 'ACTIVE').toUpperCase() === 'INACTIVE'
    ).length;
  }, [allNonDeletedServices]);

  const catalogBaseServices = useMemo(() => {
    if (catalogStatusFilter === 'ALL') return allNonDeletedServices;
    if (catalogStatusFilter === 'INACTIVE') {
      return allNonDeletedServices.filter(
        (s) => String(s.status || 'ACTIVE').toUpperCase() === 'INACTIVE'
      );
    }
    return activeServices;
  }, [catalogStatusFilter, allNonDeletedServices, activeServices]);

  const indexedCatalogServices = useMemo(
    () =>
      prepareSearchIndex(catalogBaseServices, (s) => [
        s.code,
        s.name,
        s.category,
        s.description,
      ]),
    [catalogBaseServices]
  );

  // Catalog services filtered + sorted
  const filteredServices = useMemo(() => {
    const tokens = tokenizeSearchQuery(catalogSearch);
    const matched = indexedCatalogServices
      .filter(({ item: s, haystack }) => {
        if (catalogCategoryFilter !== 'TODAS' && s.category !== catalogCategoryFilter) return false;
        if (tokens.length > 0 && !matchesSearchTokens(haystack, tokens)) return false;
        return true;
      })
      .map((entry) => entry.item);

    return [...matched].sort((a, b) => {
      if (catalogSortBy === 'name_asc') return compareStringsSpanish(a.name, b.name);
      if (catalogSortBy === 'price_asc') return (Number(a.basePrice) || 0) - (Number(b.basePrice) || 0);
      if (catalogSortBy === 'price_desc') return (Number(b.basePrice) || 0) - (Number(a.basePrice) || 0);
      return compareStringsSpanish(a.code || a.name, b.code || b.name);
    });
  }, [indexedCatalogServices, catalogCategoryFilter, catalogSearch, catalogSortBy]);

  const catalogPagination = useMemo(
    () => paginateItems(filteredServices, catalogPage, catalogPageSize),
    [filteredServices, catalogPage, catalogPageSize]
  );

  useEffect(() => {
    setCatalogPage(1);
  }, [catalogCategoryFilter, catalogSearch, catalogStatusFilter, catalogSortBy, catalogPageSize]);

  const hasActiveCatalogFilters = Boolean(
    catalogSearch.trim() ||
      catalogCategoryFilter !== 'TODAS' ||
      catalogStatusFilter !== 'ACTIVE' ||
      catalogSortBy !== 'code_asc'
  );

  const handleClearCatalogFilters = () => {
    setCatalogSearch('');
    setCatalogCategoryFilter('TODAS');
    setCatalogStatusFilter('ACTIVE');
    setCatalogSortBy('code_asc');
    setCatalogPage(1);
  };

  // Branch pricing services indexed + filtered + sorted
  const indexedBranchServices = useMemo(
    () =>
      prepareSearchIndex(activeServices, (s) => [
        s.code,
        s.name,
        s.category,
        s.description,
      ]),
    [activeServices]
  );

  const filteredBranchServices = useMemo(() => {
    const tokens = tokenizeSearchQuery(branchPricingSearch);
    const matched = indexedBranchServices
      .filter(({ item: s, haystack }) => {
        if (branchPricingCategory !== 'TODAS' && s.category !== branchPricingCategory) return false;
        if (tokens.length > 0 && !matchesSearchTokens(haystack, tokens)) return false;
        return true;
      })
      .map((entry) => entry.item);

    return [...matched].sort((a, b) => {
      if (branchPricingSort === 'code_asc') return compareStringsSpanish(a.code || a.name, b.code || b.name);
      if (branchPricingSort === 'price_desc') return (Number(b.basePrice) || 0) - (Number(a.basePrice) || 0);
      return compareStringsSpanish(a.name, b.name);
    });
  }, [indexedBranchServices, branchPricingSearch, branchPricingCategory, branchPricingSort]);

  const branchPricingPagination = useMemo(
    () => paginateItems(filteredBranchServices, branchPricingPage, branchPricingPageSize),
    [filteredBranchServices, branchPricingPage, branchPricingPageSize]
  );

  useEffect(() => {
    setBranchPricingPage(1);
  }, [branchPricingSearch, branchPricingCategory, branchPricingSort, branchPricingPageSize]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    allNonDeletedServices.forEach((s) => {
      if (s.category) set.add(s.category);
    });
    return Array.from(set).sort(compareStringsSpanish);
  }, [allNonDeletedServices]);

  const handleStatusChange = async (treatmentId: string, newStatus: any) => {
    if (updatingTreatmentId) return;
    setActionError(null);
    setUpdatingTreatmentId(treatmentId);

    try {
      if (hasBackendSession()) {
        const res = await patchAuthoritativeAction<{
          treatment?: any;
          generatedCommissions?: any[];
          auditLogs?: any[];
          stateVersion?: number;
        }>(`/api/treatments/${treatmentId}/status`, { status: newStatus });

        dbStore.applyAuthoritativeSync(
          {
            ...(res.treatment ? { treatments: [res.treatment] } : {}),
            ...(res.generatedCommissions?.length
              ? { generatedCommissions: res.generatedCommissions }
              : {}),
            ...(res.auditLogs?.length ? { auditLogs: res.auditLogs } : {}),
          },
          res.stateVersion
        );
      } else {
        dbStore.updateTreatmentStatus(treatmentId, newStatus, undefined, session?.userId);
      }
    } catch (err: any) {
      setActionError(err.message || 'No se pudo actualizar el estado del tratamiento.');
    } finally {
      setUpdatingTreatmentId(null);
    }
  };

  const handleSaveBranchPrice = async (branchId: string, serviceId: string, priceInput: string) => {
    if (isSavingBranchPrice) return;
    setActionError(null);
    setSuccessMessage(null);

    const trimmed = priceInput.trim();
    if (!trimmed) {
      setActionError('Debe ingresar un precio válido en Guaraníes (PYG).');
      return;
    }

    let validatedPrice: number;
    try {
      validatedPrice = validatePygPrice(Number(trimmed), 'El precio por sucursal');
    } catch (validationErr: any) {
      setActionError(validationErr.message || 'El precio ingresado no es válido.');
      return;
    }

    setIsSavingBranchPrice(true);
    try {
      dbStore.setBranchServicePrice(branchId, serviceId, validatedPrice, true, session?.userId);
      await dbStore.flushPendingSyncStrict();
      setEditingBranchService(null);
      setSuccessMessage(
        'Precio actualizado. Se aplicará a los nuevos tratamientos; los ya registrados no cambian.'
      );
    } catch (err: any) {
      setActionError(
        err?.message || 'No se pudo guardar el precio por sucursal en el servidor.'
      );
    } finally {
      setIsSavingBranchPrice(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-[#1C1F1E] tracking-tight">
            Tratamientos
          </h1>
          <p className="text-xs text-[#6B706D] mt-0.5 tabular-nums">
            {snapshot.treatments?.length || 0} planes · {activeServices.length} aranceles activos en Guaraníes
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {activeTab === 'treatments' && (
            <>
              <button
                type="button"
                onClick={() => setIsHistoricalImportOpen(true)}
                className="px-3.5 py-2 bg-white hover:bg-[#F2F0EB] text-[#1C1F1E] border border-[#E6E2D9] rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors min-h-[40px] cursor-pointer"
              >
                <FileSpreadsheet className="h-4 w-4 text-[#525755]" />
                <span>Importar CSV</span>
              </button>
              <button
                onClick={() => setIsCreateTreatmentOpen(true)}
                className="px-4 py-2 bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors min-h-[40px] cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>Nuevo tratamiento</span>
              </button>
            </>
          )}

          {activeTab === 'catalog' && (
            <>
              {canImportCatalog && (
                <button
                  type="button"
                  onClick={() => setIsCatalogImportOpen(true)}
                  className="px-3.5 py-2 bg-white hover:bg-[#F2F0EB] text-[#1C1F1E] border border-[#E6E2D9] rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors min-h-[40px] cursor-pointer"
                >
                  <FileSpreadsheet className="h-4 w-4 text-[#0F5C63]" />
                  <span>Importar CSV</span>
                </button>
              )}
              <button
                onClick={() => {
                  setServiceToEdit(null);
                  setServiceModalOpen(true);
                }}
                className="px-4 py-2 bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors min-h-[40px] cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>Nuevo servicio</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Navigation Tabs */}
      <UnderlineTabs
        items={[
          { id: 'treatments', label: 'Planes', count: snapshot.treatments?.length || 0 },
          { id: 'catalog', label: 'Catálogo', count: activeServices.length },
          { id: 'branch_pricing', label: 'Precios por sucursal' },
          { id: 'insurance_plans', label: 'Planes y seguros', count: snapshot.insurancePlans?.length || 0 },
          { id: 'insurance_claims', label: 'Liquidaciones', count: snapshot.insuranceClaims?.length || 0 },
        ]}
        activeId={activeTab}
        onChange={(id) => setActiveTab(id as typeof activeTab)}
      />

      {successMessage && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-center justify-between gap-2 text-xs text-emerald-900 shadow-xs">
          <div className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>{successMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMessage(null)}
            className="font-bold text-emerald-700 hover:text-emerald-950"
          >
            Cerrar
          </button>
        </div>
      )}

      {actionError && activeTab !== 'treatments' && (
        <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-2xl flex items-center justify-between gap-2 text-xs text-rose-800">
          <div className="flex items-center gap-2 font-medium">
            <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="font-semibold text-rose-700 hover:text-rose-900"
          >
            Cerrar
          </button>
        </div>
      )}

      {/* TAB 1: TRATAMIENTOS DE PACIENTES */}
      {activeTab === 'treatments' && (
        <>
          {/* Continuous Financial KPI Strip */}
          <div className="bg-white rounded-lg border border-[#E6E2D9] grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#EFECE5]">
            <div className="px-5 py-4">
              <div className="text-[11px] font-medium text-[#6B706D]">Presupuestado</div>
              <div className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
                {formatPYG(metrics.totalAmount)}
              </div>
              <div className="text-[11px] text-[#6B706D] mt-0.5 tabular-nums">
                {metrics.totalCount} planes activos
              </div>
            </div>

            <div className="px-5 py-4">
              <div className="text-[11px] font-medium text-[#6B706D]">Cobrado</div>
              <div className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
                {formatPYG(metrics.paidAmount)}
              </div>
              <div className="text-[11px] text-[#3F6212] font-medium mt-0.5 tabular-nums">
                {metrics.totalAmount > 0
                  ? `${Math.round((metrics.paidAmount / metrics.totalAmount) * 100)}% recuperado`
                  : '0% recuperado'}
              </div>
            </div>

            <div className="px-5 py-4">
              <div className="text-[11px] font-medium text-[#6B706D]">Saldo pendiente</div>
              <div className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
                {formatPYG(metrics.balanceDue)}
              </div>
              <div className="text-[11px] text-[#6B706D] mt-0.5">Por percibir en caja</div>
            </div>

            <div className="px-5 py-4">
              <div className="text-[11px] font-medium text-[#6B706D]">En progreso</div>
              <div className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
                {metrics.inProgressCount}
              </div>
              <div className="text-[11px] text-[#6B706D] mt-0.5">Intervenciones activas</div>
            </div>
          </div>

          {/* Filters Bar */}
          <ListFilterBar
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="Buscar por código (TRA-0001, PAC-0001), paciente, C.I., servicio, profesional o estado..."
            filteredCount={filteredTreatments.length}
            totalCount={(snapshot.treatments || []).length}
            itemLabel="tratamientos"
            hasActiveFilters={hasActiveTreatmentFilters}
            onClearFilters={handleClearTreatmentFilters}
            filters={[
              {
                id: 'treatments-status',
                label: 'Estado',
                value: treatmentStatusFilter,
                allValue: 'TODOS',
                onChange: setTreatmentStatusFilter,
                options: [
                  { value: 'TODOS', label: 'Todos los estados' },
                  { value: 'PLANIFICADO', label: 'Planificados' },
                  { value: 'EN_PROGRESO', label: 'En progreso' },
                  { value: 'COMPLETADO', label: 'Completados' },
                  { value: 'SUSPENDIDO', label: 'Suspendidos' },
                  { value: 'CANCELADO', label: 'Cancelados' },
                ],
              },
              {
                id: 'treatments-branch',
                label: 'Sucursal',
                value: selectedBranchFilter,
                allValue: 'TODAS',
                onChange: setSelectedBranchFilter,
                options: [
                  { value: 'TODAS', label: 'Todas las sucursales' },
                  ...snapshot.branches.map((b) => ({ value: b.id, label: b.name })),
                ],
              },
              {
                id: 'treatments-doctor',
                label: 'Profesional',
                value: selectedDoctorFilter,
                allValue: 'TODOS',
                onChange: setSelectedDoctorFilter,
                options: [
                  { value: 'TODOS', label: 'Todos los profesionales' },
                  ...dentists.map((d) => ({ value: d.id, label: formatProfessionalName(d) })),
                ],
              },
              {
                id: 'treatments-modality',
                label: 'Modalidad',
                value: treatmentModalityFilter,
                allValue: 'TODAS',
                onChange: setTreatmentModalityFilter,
                options: [
                  { value: 'TODAS', label: 'Todas las modalidades' },
                  { value: 'PARTICULAR', label: 'Particular (Lista)' },
                  { value: 'PLAN_SEGURO', label: 'Con Seguro / Plan' },
                ],
              },
              {
                id: 'treatments-plan-type',
                label: 'Tipo de plan',
                value: planTypeFilter,
                allValue: 'TODOS',
                onChange: setPlanTypeFilter,
                options: [
                  { value: 'TODOS', label: 'Todos los tipos' },
                  { value: 'GENERAL', label: 'Plan general' },
                  { value: 'ORTODONCIA', label: 'Plan de ortodoncia' },
                  { value: 'ESTANDAR', label: 'General estándar' },
                  { value: 'LARGO', label: 'Largo / Cuotas / Sesiones' },
                ],
              },
            ]}
            sort={{
              value: treatmentSortBy,
              onChange: (val) => setTreatmentSortBy(val as any),
              options: [
                { value: 'recent', label: 'Más recientes' },
                { value: 'balance_desc', label: 'Mayor saldo pendiente' },
                { value: 'total_desc', label: 'Mayor monto total' },
                { value: 'patient_asc', label: 'Paciente (A–Z)' },
                { value: 'title_asc', label: 'Tratamiento (A–Z)' },
              ],
            }}
          />

          {actionError && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl flex items-center justify-between gap-2 text-xs text-rose-800">
              <div className="flex items-center gap-2 font-medium">
                <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                <span>{actionError}</span>
              </div>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="font-semibold text-rose-700 hover:text-rose-900"
              >
                Cerrar
              </button>
            </div>
          )}

          {/* Treatments List */}
          <div className="space-y-3">
            {filteredTreatments.length === 0 ? (
              <div className="bg-white rounded-lg border border-[#E6E2D9]">
                <EmptyState
                  icon={Stethoscope}
                  title="Sin tratamientos registrados"
                  description="No se encontraron planes con los filtros actuales."
                  action={
                    <button
                      onClick={() => setIsCreateTreatmentOpen(true)}
                      className="px-4 py-2 bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Plus className="h-4 w-4" />
                      <span>Nuevo tratamiento</span>
                    </button>
                  }
                />
              </div>
            ) : (
              treatmentsPagination.pageItems.map((t) => {
                const pat = patientById.get(t.patientId);
                const branch = branchById.get(t.branchId);
                const doc = userById.get(t.odontologistId);
                const percentPaid =
                  t.totalAmount > 0 ? Math.min(100, Math.round((t.paidAmount / t.totalAmount) * 100)) : 0;

                const statusTone =
                  t.status === 'COMPLETADO'
                    ? 'paid'
                    : t.status === 'EN_PROGRESO'
                    ? 'active'
                    : t.status === 'SUSPENDIDO' || t.status === 'CANCELADO'
                    ? 'danger'
                    : 'pending';
                const statusText =
                  t.status === 'COMPLETADO'
                    ? 'Completado'
                    : t.status === 'EN_PROGRESO'
                    ? 'En progreso'
                    : t.status === 'SUSPENDIDO'
                    ? 'Suspendido'
                    : t.status === 'CANCELADO'
                    ? 'Cancelado'
                    : 'Planificado';

                const todayIso = getTodayAsuncionISO();
                const isOrtho = isOrthodonticsPlan(t);
                const isOrthoCuotas = isOrtho && (t as any).orthodonticsPaymentMode === 'CUOTAS';
                const hasAgreedTotal = hasTreatmentAgreedTotal(t);
                const planInstallments: TreatmentInstallmentRecord[] = isOrthoCuotas
                  ? (dbStore.getTreatmentInstallments(t.id) as TreatmentInstallmentRecord[])
                  : [];
                const paidInstallmentsCount = planInstallments.filter(
                  (i) => computeInstallmentStatus(i, todayIso) === 'PAGADA'
                ).length;
                const overdueInstallmentsCount = planInstallments.filter((i) =>
                  isInstallmentOverdue(i, todayIso)
                ).length;
                const nextPendingInstallment = planInstallments.find(
                  (i) => Math.round(Number(i.expectedAmount || 0)) > Math.round(Number(i.paidAmount || 0))
                );
                const isInstallmentsExpanded = expandedInstallmentsId === t.id;

                const isLongPlan = isLongTreatmentPlan(t);
                const planType = normalizeTreatmentPlanType((t as any).treatmentPlanType);
                const completedSessions = Math.max(0, Number((t as any).completedSessions || 0));
                const totalSessions = (t as any).totalSessions ? Number((t as any).totalSessions) : null;
                const installmentAmount = (t as any).installmentAmount ? Number((t as any).installmentAmount) : null;
                const nextControlDate = (t as any).nextControlDate ? String((t as any).nextControlDate) : null;
                const controlStatus = getNextControlDateStatus(nextControlDate, todayIso);
                const percentSessions =
                  totalSessions && totalSessions > 0
                    ? Math.min(100, Math.round((completedSessions / totalSessions) * 100))
                    : 0;
                const canRecordPayment =
                  t.status !== 'CANCELADO' &&
                  (hasAgreedTotal ? Number(t.balanceDue || 0) > 0 : t.status !== 'COMPLETADO');

                return (
                  <div
                    key={t.id}
                    className="bg-white rounded-lg p-5 border border-[#E6E2D9] hover:border-[#D4CFC3] transition-colors space-y-3"
                  >
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 border-b border-[#EFECE5] pb-3">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          {t.treatmentCode && (
                            <span className="font-mono text-xs font-semibold text-[#0F5C63] bg-[#ECF5F5] border border-[#B9D9DC] px-1.5 py-0.5 rounded tabular-nums">
                              {t.treatmentCode}
                            </span>
                          )}
                          <span className="text-sm font-semibold text-[#1C1F1E]">{t.title}</span>
                          {isOrtho && (
                            <span className="text-[11px] font-semibold text-[#0F5C63] bg-[#ECF5F5] border border-[#B9D9DC] px-2 py-0.5 rounded">
                              Ortodoncia · {isOrthoCuotas ? 'Cuotas' : 'Pagos libres'}
                            </span>
                          )}
                          <StatusLabel tone={statusTone} label={isOrtho && t.status === 'EN_PROGRESO' ? 'Activo' : isOrtho && t.status === 'COMPLETADO' ? 'Finalizado' : statusText} />
                          {!isOrtho && (
                            t.appliedModality === 'PLAN_SEGURO' ? (
                              <span className="text-xs font-medium text-[#0F5C63] inline-flex items-center gap-1">
                                <ShieldCheck className="h-3.5 w-3.5" />
                                <span>{t.appliedPlanName || 'Seguro dental'}</span>
                              </span>
                            ) : (
                              <span className="text-xs text-[#6B706D]">Particular</span>
                            )
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B706D] mt-1">
                          <span>
                            <span className="font-medium text-[#1C1F1E]">
                              {pat?.firstName} {pat?.lastName}
                            </span>{' '}
                            {pat?.patientCode && (
                              <span className="font-mono font-medium text-[#0F5C63] tabular-nums mr-1">
                                {pat.patientCode}
                              </span>
                            )}
                            <span className="tabular-nums">(C.I. {pat?.documentNumber || pat?.nationalId})</span>
                          </span>
                          <span>·</span>
                          <span>{branch?.name}</span>
                          <span>·</span>
                          <span>{doc ? formatProfessionalName(doc, { lastNameOnly: true }) : ((t as any).historicalDoctorName || 'Asignado')}</span>
                        </div>

                        {isOrtho ? (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#525755] mt-1.5 tabular-nums">
                            {(t as any).orthodonticsAppliance && (
                              <span className="font-medium text-[#1C1F1E]">
                                {(t as any).orthodonticsAppliance}
                              </span>
                            )}
                            {isOrthoCuotas && planInstallments.length > 0 && (
                              <>
                                {(t as any).orthodonticsAppliance && <span>·</span>}
                                <span className="font-medium text-[#0F5C63]">
                                  {paidInstallmentsCount} de {planInstallments.length} cuotas pagadas
                                </span>
                                {overdueInstallmentsCount > 0 && (
                                  <>
                                    <span>·</span>
                                    <span className="font-semibold text-[#B91C1C]">
                                      {overdueInstallmentsCount} {overdueInstallmentsCount === 1 ? 'vencida' : 'vencidas'}
                                    </span>
                                  </>
                                )}
                                {nextPendingInstallment && (
                                  <>
                                    <span>·</span>
                                    <span>
                                      Próxima cuota #{nextPendingInstallment.installmentNumber}: {formatIsoDateShort(nextPendingInstallment.dueDate)}
                                    </span>
                                  </>
                                )}
                              </>
                            )}
                            {!isOrthoCuotas && (
                              <>
                                {(t as any).orthodonticsAppliance && <span>·</span>}
                                <span>
                                  {hasAgreedTotal ? 'Pagos libres con total acordado' : 'Pagos libres sin total fijo'}
                                </span>
                              </>
                            )}
                            {nextControlDate && (
                              <>
                                <span>·</span>
                                <span
                                  className={
                                    controlStatus === 'overdue'
                                      ? 'text-[#B45309] font-semibold'
                                      : controlStatus === 'today'
                                      ? 'text-[#0F5C63] font-semibold'
                                      : 'text-[#525755]'
                                  }
                                >
                                  Próximo control: {formatIsoDateShort(nextControlDate)}
                                </span>
                              </>
                            )}
                          </div>
                        ) : isLongPlan ? (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#525755] mt-1.5 tabular-nums">
                            <span className="font-medium text-[#0F5C63]">
                              {planType === 'CUOTAS' ? 'Plan en cuotas' : 'Plan por sesiones'}
                            </span>
                            <span>·</span>
                            <span>
                              {totalSessions
                                ? `Sesión/Cuota ${completedSessions} de ${totalSessions}`
                                : `${completedSessions} controles registrados`}
                            </span>
                            {installmentAmount && installmentAmount > 0 && (
                              <>
                                <span>·</span>
                                <span>Cuota {formatPYG(installmentAmount)}</span>
                              </>
                            )}
                            {nextControlDate && (
                              <>
                                <span>·</span>
                                <span
                                  className={
                                    controlStatus === 'overdue'
                                      ? 'text-[#B45309] font-semibold'
                                      : controlStatus === 'today'
                                      ? 'text-[#0F5C63] font-semibold'
                                      : 'text-[#525755]'
                                  }
                                >
                                  Próximo control: {formatIsoDateShort(nextControlDate)}
                                  {controlStatus === 'overdue' ? ' (Control vencido)' : ''}
                                  {controlStatus === 'today' ? ' (Hoy)' : ''}
                                </span>
                              </>
                            )}
                          </div>
                        ) : null}
                      </div>

                      {/* Financial Figures */}
                      <div className="text-left md:text-right">
                        {hasAgreedTotal ? (
                          <>
                            <div className="text-sm font-semibold text-[#1C1F1E] tabular-nums">
                              {formatPYG(t.totalAmount)}
                            </div>
                            {t.originalListPrice && t.originalListPrice > t.totalAmount && (
                              <div className="text-[11px] text-[#3F6212] font-medium tabular-nums">
                                <span className="line-through text-[#6B706D] mr-1">{formatPYG(t.originalListPrice)}</span>
                                <span>Ahorro: {formatPYG(t.originalListPrice - t.totalAmount)}</span>
                              </div>
                            )}
                            <div className="text-[11px] text-[#6B706D] tabular-nums">
                              Cobrado: <span className="font-medium text-[#1C1F1E]">{formatPYG(t.paidAmount)}</span> ·
                              Saldo: <span className={`font-medium ${t.balanceDue > 0 ? 'text-[#B91C1C]' : 'text-[#1C1F1E]'}`}>{formatPYG(t.balanceDue)}</span>
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="text-sm font-semibold text-[#1C1F1E] tabular-nums">
                              Cobrado: {formatPYG(t.paidAmount)}
                            </div>
                            <div className="text-[11px] text-[#6B706D]">
                              Pagos libres (sin total fijo)
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Progress Bars & Teeth */}
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
                      <div className="md:col-span-4 space-y-2">
                        {hasAgreedTotal ? (
                          <div>
                            <div className="flex items-center justify-between text-[11px] text-[#6B706D] mb-1 tabular-nums">
                              <span>Progreso de pago</span>
                              <span className="font-semibold text-[#1C1F1E]">{percentPaid}%</span>
                            </div>
                            <div className="w-full bg-[#EFECE5] h-2 rounded-full overflow-hidden">
                              <div
                                className={`h-full transition-all ${
                                  percentPaid === 100 ? 'bg-emerald-600' : 'bg-[#0F5C63]'
                                }`}
                                style={{ width: `${percentPaid}%` }}
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="text-[11px] text-[#6B706D] tabular-nums">
                            Controles registrados: <strong className="text-[#1C1F1E]">{completedSessions}</strong>
                          </div>
                        )}

                        {!isOrthoCuotas && totalSessions && totalSessions > 0 && (
                          <div>
                            <div className="flex items-center justify-between text-[11px] text-[#6B706D] mb-1 tabular-nums">
                              <span>Avance clínico / cuotas</span>
                              <span className="font-semibold text-[#1C1F1E]">
                                {completedSessions} / {totalSessions}
                              </span>
                            </div>
                            <div className="w-full bg-[#EFECE5] h-1.5 rounded-full overflow-hidden">
                              <div
                                className="h-full transition-all bg-[#52796F]"
                                style={{ width: `${percentSessions}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Tooth numbers linked / Appliance info */}
                      <div className="md:col-span-3 flex items-center gap-1.5 flex-wrap">
                        {isOrtho ? (
                          <span className="text-[11px] text-[#6B706D]">
                            {isOrthoCuotas
                              ? `Vencimiento día ${(t as any).orthodonticsDueDay || 10} · sin servicio catálogo`
                              : 'Plan ortodoncia sin servicio catálogo'}
                          </span>
                        ) : (
                          <>
                            <span className="text-[11px] text-[#6B706D] font-medium">Piezas FDI:</span>
                            {t.toothNumbers && t.toothNumbers.length > 0 ? (
                              t.toothNumbers.map((num: number) => (
                                <span
                                  key={num}
                                  className="px-1.5 py-0.5 bg-[#F8F7F4] border border-[#E6E2D9] text-[#1C1F1E] rounded text-[11px] font-mono font-semibold tabular-nums"
                                >
                                  #{num}
                                </span>
                              ))
                            ) : (
                              <span className="text-[11px] text-[#6B706D]">Tratamiento general</span>
                            )}
                          </>
                        )}
                      </div>

                      {/* Action Buttons */}
                      <div className="md:col-span-5 flex flex-wrap items-center justify-start md:justify-end gap-2">
                        {isOrthoCuotas && planInstallments.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedInstallmentsId(isInstallmentsExpanded ? null : t.id)
                            }
                            className="px-3 py-1.5 min-h-[38px] bg-white hover:bg-[#F2F0EB] text-[#1C1F1E] border border-[#E6E2D9] rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer tabular-nums"
                          >
                            {isInstallmentsExpanded ? (
                              <ChevronUp className="h-3.5 w-3.5 text-[#0F5C63]" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 text-[#0F5C63]" />
                            )}
                            <span>Cuotas ({planInstallments.length})</span>
                          </button>
                        )}

                        {isLongPlan && t.status !== 'COMPLETADO' && t.status !== 'CANCELADO' && (
                          <button
                            type="button"
                            onClick={() => setSelectedTreatmentForControl(t)}
                            className="px-3 py-1.5 min-h-[38px] bg-[#F8F7F4] hover:bg-[#F2F0EB] text-[#1C1F1E] border border-[#E6E2D9] rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                            title="Registra avance de control mensual sin generar cobro"
                          >
                            <Calendar className="h-3.5 w-3.5 text-[#0F5C63]" />
                            <span>Registrar control</span>
                          </button>
                        )}

                        {canRecordPayment && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedInstallmentForPayment(nextPendingInstallment || null);
                              setSelectedTreatmentForPayment(t);
                            }}
                            className="px-3 py-1.5 min-h-[38px] bg-[#ECF5F5] hover:bg-[#D5EAEA] text-[#0F5C63] border border-[#B9D9DC] rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <CreditCard className="h-3.5 w-3.5" />
                            <span>{isOrtho ? 'Registrar pago' : 'Cobrar cuota'}</span>
                          </button>
                        )}

                        <select
                          value={t.status}
                          disabled={updatingTreatmentId === t.id}
                          onChange={(e) => handleStatusChange(t.id, e.target.value)}
                          className="text-xs px-2.5 py-1.5 min-h-[38px] bg-[#F8F7F4] border border-[#E6E2D9] rounded-lg font-medium text-[#1C1F1E] focus:border-[#0F5C63] focus:outline-none disabled:opacity-60"
                        >
                          <option value="PLANIFICADO">PLANIFICADO</option>
                          <option value="EN_PROGRESO">{isOrtho ? 'ACTIVO' : 'EN PROGRESO'}</option>
                          <option value="COMPLETADO">{isOrtho ? 'FINALIZADO' : 'COMPLETADO'}</option>
                          <option value="SUSPENDIDO">SUSPENDIDO</option>
                          <option value="CANCELADO">CANCELADO</option>
                        </select>
                      </div>
                    </div>

                    {/* Panel expandible de cuotas de ortodoncia */}
                    {isOrthoCuotas && isInstallmentsExpanded && (
                      <div className="pt-2">
                        <OrthodonticsInstallmentsPanel
                          treatment={t}
                          installments={planInstallments}
                          onPayInstallment={(inst) => {
                            setSelectedInstallmentForPayment(inst);
                            setSelectedTreatmentForPayment(t);
                          }}
                        />
                      </div>
                    )}
                  </div>
                );
              })
            )}

            <ListPagination
              currentPage={treatmentsPagination.currentPage}
              totalPages={treatmentsPagination.totalPages}
              totalItems={treatmentsPagination.totalItems}
              pageSize={treatmentsPagination.pageSize}
              startIndex={treatmentsPagination.startIndex}
              endIndex={treatmentsPagination.endIndex}
              onPageChange={setTreatmentsPage}
              onPageSizeChange={(size) => {
                setTreatmentsPageSize(size);
                setTreatmentsPage(1);
              }}
              itemLabel="tratamientos"
            />
          </div>
        </>
      )}

      {/* TAB 2: CATÁLOGO DE SERVICIOS ODONTOLÓGICOS */}
      {activeTab === 'catalog' && (
        <>
          <ListFilterBar
            searchValue={catalogSearch}
            onSearchChange={setCatalogSearch}
            searchPlaceholder="Buscar servicio por código, nombre, categoría o descripción..."
            filteredCount={filteredServices.length}
            totalCount={catalogBaseServices.length}
            itemLabel="servicios"
            hasActiveFilters={hasActiveCatalogFilters}
            onClearFilters={handleClearCatalogFilters}
            filters={[
              {
                id: 'catalog-category',
                label: 'Categoría',
                value: catalogCategoryFilter,
                allValue: 'TODAS',
                onChange: setCatalogCategoryFilter,
                options: [
                  { value: 'TODAS', label: `Todas las categorías (${categories.length})` },
                  ...categories.map((cat) => ({ value: cat, label: cat })),
                ],
              },
              ...(inactiveServicesCount > 0
                ? [
                    {
                      id: 'catalog-status',
                      label: 'Estado',
                      value: catalogStatusFilter,
                      allValue: 'ACTIVE',
                      onChange: (val: string) => setCatalogStatusFilter(val as any),
                      options: [
                        { value: 'ACTIVE', label: `Solo activos (${activeServices.length})` },
                        { value: 'ALL', label: `Activos e inactivos (${allNonDeletedServices.length})` },
                        { value: 'INACTIVE', label: `Solo inactivos (${inactiveServicesCount})` },
                      ],
                    },
                  ]
                : []),
            ]}
            sort={{
              value: catalogSortBy,
              onChange: (val) => setCatalogSortBy(val as any),
              options: [
                { value: 'code_asc', label: 'Código (A–Z)' },
                { value: 'name_asc', label: 'Nombre (A–Z)' },
                { value: 'price_asc', label: 'Precio (menor → mayor)' },
                { value: 'price_desc', label: 'Precio (mayor → menor)' },
              ],
            }}
          />

          {/* Services Table */}
          <div className="bg-white rounded-3xl border border-slate-200/80 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50/80 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                  <tr>
                    <th className="py-3 px-4">Código</th>
                    <th className="py-3 px-4">Servicio / Procedimiento</th>
                    <th className="py-3 px-4">Categoría</th>
                    <th className="py-3 px-4">Duración Est.</th>
                    <th className="py-3 px-4 text-right">Precio Base (PYG)</th>
                    <th className="py-3 px-4 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {catalogPagination.pageItems.map((s) => {
                    const isInactive = String(s.status || 'ACTIVE').toUpperCase() === 'INACTIVE';
                    return (
                    <tr key={s.id} className={`transition-colors ${isInactive ? 'bg-slate-50/80 opacity-65' : 'hover:bg-slate-50/60'}`}>
                      <td className="py-3 px-4 font-mono font-bold text-teal-800">
                        {s.code || 'N/A'}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900 flex items-center gap-2">
                          <span>{s.name}</span>
                          {isInactive && (
                            <span className="text-[10px] font-semibold text-amber-800 bg-amber-100 px-2 py-0.5 rounded-md">
                              Inactivo
                            </span>
                          )}
                        </div>
                        {s.description && (
                          <div className="text-[11px] text-slate-500 line-clamp-1">{s.description}</div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <span className="px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-medium">
                          {s.category}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-600 font-medium">
                        {s.defaultDurationMin} min
                      </td>
                      <td className="py-3 px-4 text-right font-black text-slate-900 text-sm">
                        {formatPYG(s.basePrice)}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1">
                          {canImportCatalog && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const nextStatus = isInactive ? 'ACTIVE' : 'INACTIVE';
                                  dbStore.updateService(s.id, { status: nextStatus }, session?.userId);
                                  await dbStore.flushPendingSyncStrict();
                                  setSuccessMessage(
                                    nextStatus === 'ACTIVE'
                                      ? `Servicio "${s.name}" reactivado en el catálogo.`
                                      : `Servicio "${s.name}" marcado como inactivo (historial preservado).`
                                  );
                                } catch (err: any) {
                                  setActionError(err?.message || 'No se pudo actualizar el estado del servicio.');
                                }
                              }}
                              className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-teal-800 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                            >
                              {isInactive ? 'Reactivar' : 'Desactivar'}
                            </button>
                          )}
                          <button
                            onClick={() => {
                              setServiceToEdit(s);
                              setServiceModalOpen(true);
                            }}
                            className="p-1.5 hover:bg-slate-100 text-slate-500 hover:text-teal-700 rounded-lg transition-colors"
                            title="Editar Servicio"
                          >
                            <Edit2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <ListPagination
            currentPage={catalogPagination.currentPage}
            totalPages={catalogPagination.totalPages}
            totalItems={catalogPagination.totalItems}
            pageSize={catalogPagination.pageSize}
            startIndex={catalogPagination.startIndex}
            endIndex={catalogPagination.endIndex}
            onPageChange={setCatalogPage}
            onPageSizeChange={(size) => {
              setCatalogPageSize(size);
              setCatalogPage(1);
            }}
            itemLabel="servicios"
          />
        </>
      )}

      {/* TAB 3: PRECIOS DIFERENCIADOS POR SUCURSAL */}
      {activeTab === 'branch_pricing' && (
        <div className="space-y-4">
          <div className="p-4 bg-teal-50/80 rounded-2xl border border-teal-200 text-xs text-teal-900">
            <span className="font-bold">Política de Precios Multi-Sucursal (Guaraníes): </span>
            Permite a la clínica establecer aranceles diferenciados en sucursales según infraestructura o zona. Si no se define precio personalizado, rige el precio base del catálogo. Los cambios solo afectan a nuevos tratamientos y presupuestos.
          </div>

          <ListFilterBar
            searchValue={branchPricingSearch}
            onSearchChange={setBranchPricingSearch}
            searchPlaceholder="Buscar servicio por código, nombre o categoría..."
            filteredCount={filteredBranchServices.length}
            totalCount={activeServices.length}
            itemLabel="servicios activos"
            hasActiveFilters={Boolean(
              branchPricingSearch.trim() ||
                branchPricingCategory !== 'TODAS' ||
                branchPricingSort !== 'name_asc'
            )}
            onClearFilters={() => {
              setBranchPricingSearch('');
              setBranchPricingCategory('TODAS');
              setBranchPricingSort('name_asc');
              setBranchPricingPage(1);
            }}
            filters={[
              {
                id: 'branch-pricing-category',
                label: 'Categoría',
                value: branchPricingCategory,
                allValue: 'TODAS',
                onChange: setBranchPricingCategory,
                options: [
                  { value: 'TODAS', label: 'Todas las categorías' },
                  ...categories.map((cat) => ({ value: cat, label: cat })),
                ],
              },
            ]}
            sort={{
              value: branchPricingSort,
              onChange: (val) => setBranchPricingSort(val as any),
              options: [
                { value: 'name_asc', label: 'Nombre (A–Z)' },
                { value: 'code_asc', label: 'Código (A–Z)' },
                { value: 'price_desc', label: 'Mayor precio base' },
              ],
            }}
          />

          <div className="bg-white rounded-3xl border border-slate-200/80 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50/80 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider">
                  <tr>
                    <th className="py-3.5 px-4">Servicio</th>
                    <th className="py-3.5 px-4 text-right">Precio Base</th>
                    {snapshot.branches.map((b) => (
                      <th key={b.id} className="py-3.5 px-4 text-right">
                        {b.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {branchPricingPagination.pageItems.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-3 px-4">
                        <span className="font-bold text-slate-900">{s.name}</span>
                        <span className="text-[10px] text-slate-400 block font-mono">{s.code}</span>
                      </td>
                      <td className="py-3 px-4 text-right font-black text-slate-700">
                        {formatPYG(s.basePrice)}
                      </td>
                      {snapshot.branches.map((b) => {
                        const custom = (snapshot.branchServices || []).find(
                          (bs) => bs.branchId === b.id && bs.serviceId === s.id
                        );
                        const isEditing =
                          editingBranchService?.branchId === b.id &&
                          editingBranchService?.serviceId === s.id &&
                          editingBranchService !== null;

                        return (
                          <td key={b.id} className="py-3 px-4 text-right">
                            {isEditing && editingBranchService ? (
                              <div className="flex items-center justify-end gap-1">
                                <input
                                  type="number"
                                  step="1"
                                  min="1"
                                  inputMode="numeric"
                                  disabled={isSavingBranchPrice}
                                  className="w-28 p-1 text-xs font-bold border border-teal-500 rounded-md text-right"
                                  value={editingBranchService.priceInput}
                                  onChange={(e) =>
                                    setEditingBranchService({
                                      branchId: b.id,
                                      serviceId: s.id,
                                      priceInput: e.target.value,
                                    })
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      handleSaveBranchPrice(b.id, s.id, editingBranchService.priceInput);
                                    } else if (e.key === 'Escape') {
                                      setEditingBranchService(null);
                                    }
                                  }}
                                />
                                <button
                                  type="button"
                                  disabled={isSavingBranchPrice}
                                  onClick={() =>
                                    handleSaveBranchPrice(b.id, s.id, editingBranchService.priceInput)
                                  }
                                  className="px-1.5 py-1 text-emerald-700 hover:bg-emerald-50 rounded-sm font-bold disabled:opacity-50"
                                  title="Guardar precio"
                                >
                                  ✓
                                </button>
                                <button
                                  type="button"
                                  disabled={isSavingBranchPrice}
                                  onClick={() => setEditingBranchService(null)}
                                  className="px-1.5 py-1 text-slate-500 hover:bg-slate-100 rounded-sm font-bold disabled:opacity-50"
                                  title="Cancelar"
                                >
                                  ✕
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setActionError(null);
                                  setEditingBranchService({
                                    branchId: b.id,
                                    serviceId: s.id,
                                    priceInput: String(
                                      Math.round(Number(custom?.customPrice ?? s.basePrice) || 0)
                                    ),
                                  });
                                }}
                                className={`px-2 py-1 rounded-lg font-bold transition-all text-xs ${
                                  custom && Number(custom.customPrice) !== Number(s.basePrice)
                                    ? 'bg-teal-50 text-teal-800 border border-teal-200 hover:bg-teal-100'
                                    : 'text-slate-600 hover:bg-slate-100'
                                }`}
                                title="Click para personalizar precio en esta sucursal"
                              >
                                {custom ? formatPYG(custom.customPrice) : formatPYG(s.basePrice)}
                              </button>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <ListPagination
            currentPage={branchPricingPagination.currentPage}
            totalPages={branchPricingPagination.totalPages}
            totalItems={branchPricingPagination.totalItems}
            pageSize={branchPricingPagination.pageSize}
            startIndex={branchPricingPagination.startIndex}
            endIndex={branchPricingPagination.endIndex}
            onPageChange={setBranchPricingPage}
            onPageSizeChange={(size) => {
              setBranchPricingPageSize(size);
              setBranchPricingPage(1);
            }}
            itemLabel="servicios"
          />
        </div>
      )}

      {/* TAB 4: PLANES & SEGUROS ODONTOLÓGICOS (MODALIDAD DE COBERTURA) */}
      {activeTab === 'insurance_plans' && <InsurancePlansTab />}

      {/* TAB 5: LIQUIDACIONES DE SEGUROS Y RECLAMOS DE COBERTURA */}
      {activeTab === 'insurance_claims' && <InsuranceClaimsTab />}

      {/* Modals */}
      <CreateTreatmentModal
        isOpen={isCreateTreatmentOpen}
        onClose={() => setIsCreateTreatmentOpen(false)}
        initialPatientId={initialPatientId}
        initialToothNumber={initialToothNumber}
      />

      <RecordTreatmentPaymentModal
        treatment={selectedTreatmentForPayment}
        initialInstallment={selectedInstallmentForPayment}
        isOpen={selectedTreatmentForPayment !== null}
        onClose={() => {
          setSelectedTreatmentForPayment(null);
          setSelectedInstallmentForPayment(null);
        }}
      />

      <RecordTreatmentControlModal
        treatment={selectedTreatmentForControl}
        isOpen={selectedTreatmentForControl !== null}
        onClose={() => setSelectedTreatmentForControl(null)}
      />

      <CreateServiceModal
        isOpen={serviceModalOpen}
        onClose={() => {
          setServiceModalOpen(false);
          setServiceToEdit(null);
        }}
        serviceToEdit={serviceToEdit}
        onSaved={(msg) => {
          setActionError(null);
          setSuccessMessage(msg);
        }}
      />

      <HistoricalImportModal
        isOpen={isHistoricalImportOpen}
        onClose={() => setIsHistoricalImportOpen(false)}
        defaultEntity="treatments"
        onImportCompleted={(msg) => {
          setActionError(null);
          setSuccessMessage(msg);
        }}
      />

      <ImportServicesCatalogModal
        isOpen={isCatalogImportOpen}
        onClose={() => setIsCatalogImportOpen(false)}
        onImported={(msg) => {
          setActionError(null);
          setCatalogCategoryFilter('TODAS');
          setSuccessMessage(msg);
        }}
      />
    </div>
  );
};
