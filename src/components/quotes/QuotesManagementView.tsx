import React, { useState, useEffect, useMemo } from 'react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { hasBackendSession, postAuthoritativeAction } from '../../services/authoritativeApi.ts';
import { CreateQuoteModal } from './CreateQuoteModal.tsx';
import { QuoteDetailModal } from './QuoteDetailModal.tsx';
import { resolveOrganizationLegalName } from '../../config/appBrand.ts';
import { formatProfessionalName, getActiveHealthProfessionals } from '../../utils/healthProfessional.ts';
import {
  Calculator,
  Plus,
  CheckCircle2,
  Send,
  Eye,
  AlertCircle,
  Edit2,
  ShieldCheck,
} from 'lucide-react';
import { EmptyState, StatusLabel, UnderlineTabs } from '../ui/DesignPrimitives.tsx';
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

interface QuotesManagementViewProps {
  onNavigateToTreatments?: (patientId: string) => void;
}

export const QuotesManagementView: React.FC<QuotesManagementViewProps> = ({
  onNavigateToTreatments,
}) => {
  const { session } = useAuth();
  const [quotes, setQuotes] = useState(dbStore.getQuotes());
  const [patients, setPatients] = useState(dbStore.getPatients());
  const [branches, setBranches] = useState(dbStore.getBranches());
  const [users, setUsers] = useState(dbStore.getUsers());

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedBranchId, setSelectedBranchId] = useState<string>('ALL');
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>('ALL');
  const [selectedStatus, setSelectedStatus] = useState<string>('TODOS');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [sortBy, setSortBy] = useState<'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc' | 'number_asc'>('date_desc');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState<ListPageSize>(DEFAULT_LIST_PAGE_SIZE);

  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [quoteToEditId, setQuoteToEditId] = useState<string | null>(null);
  const [inspectQuoteId, setInspectQuoteId] = useState<string | null>(null);
  const [confirmingApproveId, setConfirmingApproveId] = useState<string | null>(null);
  const [approvingQuoteId, setApprovingQuoteId] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
    patientId?: string;
  } | null>(null);

  const reloadData = () => {
    setQuotes([...dbStore.getQuotes()]);
    setPatients([...dbStore.getPatients()]);
    setBranches([...dbStore.getBranches()]);
    setUsers([...dbStore.getUsers()]);
  };

  useEffect(() => {
    return dbStore.subscribe(reloadData);
  }, []);

  const dentists = useMemo(() => getActiveHealthProfessionals(users), [users]);
  const patientById = useMemo(() => new Map(patients.map((p) => [p.id, p])), [patients]);
  const branchById = useMemo(() => new Map(branches.map((b) => [b.id, b])), [branches]);
  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);

  const indexedQuotes = useMemo(
    () =>
      prepareSearchIndex(quotes, (q) => {
        const patient = patientById.get(q.patientId);
        const branch = branchById.get(q.branchId);
        const doc = userById.get(q.odontologistId);
        const itemNames = Array.isArray((q as any).items)
          ? (q as any).items.map((it: any) => `${it.serviceName || ''} ${it.description || ''}`).join(' ')
          : '';
        return [
          q.quoteNumber,
          q.status,
          q.planName,
          q.notes,
          itemNames,
          patient?.patientCode,
          patient?.firstName,
          patient?.lastName,
          patient?.documentNumber,
          branch?.name,
          doc ? formatProfessionalName(doc) : (q as any).historicalDoctorName,
        ];
      }),
    [quotes, patientById, branchById, userById]
  );

  // Filtered + sorted quotes
  const filteredQuotes = useMemo(() => {
    const tokens = tokenizeSearchQuery(searchTerm);
    const matched = indexedQuotes
      .filter(({ item: q, haystack }) => {
        if (selectedBranchId !== 'ALL' && q.branchId !== selectedBranchId) return false;
        if (selectedDoctorId !== 'ALL' && q.odontologistId !== selectedDoctorId) return false;
        if (selectedStatus !== 'TODOS' && q.status !== selectedStatus) return false;
        if (dateFrom || dateTo) {
          const isoDate = String(q.createdAt || '').slice(0, 10);
          if (dateFrom && isoDate < dateFrom) return false;
          if (dateTo && isoDate > dateTo) return false;
        }
        if (tokens.length > 0 && !matchesSearchTokens(haystack, tokens)) return false;
        return true;
      })
      .map((entry) => entry.item);

    return [...matched].sort((a, b) => {
      if (sortBy === 'date_asc') return toTimestampSafe(a.createdAt) - toTimestampSafe(b.createdAt);
      if (sortBy === 'amount_desc') return (Number(b.finalAmount) || 0) - (Number(a.finalAmount) || 0);
      if (sortBy === 'amount_asc') return (Number(a.finalAmount) || 0) - (Number(b.finalAmount) || 0);
      if (sortBy === 'number_asc') return compareStringsSpanish(a.quoteNumber, b.quoteNumber);
      return toTimestampSafe(b.createdAt) - toTimestampSafe(a.createdAt);
    });
  }, [
    indexedQuotes,
    searchTerm,
    selectedBranchId,
    selectedDoctorId,
    selectedStatus,
    dateFrom,
    dateTo,
    sortBy,
  ]);

  const pagination = useMemo(
    () => paginateItems(filteredQuotes, currentPage, pageSize),
    [filteredQuotes, currentPage, pageSize]
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, selectedBranchId, selectedDoctorId, selectedStatus, dateFrom, dateTo, sortBy, pageSize]);

  const hasActiveFilters = Boolean(
    searchTerm.trim() ||
      selectedBranchId !== 'ALL' ||
      selectedDoctorId !== 'ALL' ||
      selectedStatus !== 'TODOS' ||
      dateFrom ||
      dateTo ||
      sortBy !== 'date_desc'
  );

  const handleClearFilters = () => {
    setSearchTerm('');
    setSelectedBranchId('ALL');
    setSelectedDoctorId('ALL');
    setSelectedStatus('TODOS');
    setDateFrom('');
    setDateTo('');
    setSortBy('date_desc');
    setCurrentPage(1);
  };

  // KPIs
  const totalAmountQuotes = quotes.reduce((acc, q) => acc + q.finalAmount, 0);
  const approvedQuotes = quotes.filter((q) => q.status === 'APROBADO');
  const pendingQuotes = quotes.filter((q) => q.status === 'PENDIENTE');
  const conversionRate = quotes.length > 0 ? (approvedQuotes.length / quotes.length) * 100 : 0;
  const approvedTotalAmount = approvedQuotes.reduce((acc, q) => acc + q.finalAmount, 0);

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'APROBADO':
        return <StatusLabel tone="paid" label="Aprobado" />;
      case 'RECHAZADO':
        return <StatusLabel tone="danger" label="Rechazado" />;
      case 'VENCIDO':
        return <StatusLabel tone="danger" label="Vencido" />;
      default:
        return <StatusLabel tone="pending" label="Pendiente" />;
    }
  };

  const handleQuickApprove = async (qId: string) => {
    if (approvingQuoteId) return;
    setActionFeedback(null);
    setApprovingQuoteId(qId);

    try {
      let generatedPatientId: string | undefined;

      if (hasBackendSession()) {
        const res = await postAuthoritativeAction<{
          quote?: any;
          treatment?: any;
          insuranceClaim?: any;
          auditLogs?: any[];
          stateVersion?: number;
        }>(`/api/quotes/${qId}/approve`, { autoCreateTreatment: true });

        dbStore.applyAuthoritativeSync(
          {
            ...(res.quote ? { quotes: [res.quote] } : {}),
            ...(res.treatment ? { treatments: [res.treatment] } : {}),
            ...(res.insuranceClaim ? { insuranceClaims: [res.insuranceClaim] } : {}),
            ...(res.auditLogs?.length ? { auditLogs: res.auditLogs } : {}),
          },
          res.stateVersion
        );
        generatedPatientId = res.treatment?.patientId;
      } else {
        const res = dbStore.updateQuoteStatus(qId, 'APROBADO', session?.userId, true);
        generatedPatientId = res?.treatment?.patientId;
      }

      setConfirmingApproveId(null);
      reloadData();
      setActionFeedback({
        type: 'success',
        message: 'Presupuesto aprobado y Plan de Tratamiento generado con éxito.',
        patientId: generatedPatientId,
      });
    } catch (err: any) {
      setActionFeedback({
        type: 'error',
        message: err.message || 'No se pudo aprobar el presupuesto.',
      });
    } finally {
      setApprovingQuoteId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-[#1C1F1E] tracking-tight">
            Presupuestos
          </h1>
          <p className="text-xs text-[#6B706D] mt-0.5 tabular-nums">
            {quotes.length} cotizaciones en Guaraníes (₲)
          </p>
        </div>

        <button
          onClick={() => {
            setQuoteToEditId(null);
            setIsCreateModalOpen(true);
          }}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-lg text-xs font-semibold transition-colors min-h-[40px] cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          <span>Nuevo presupuesto</span>
        </button>
      </div>

      {/* Continuous KPI Strip */}
      <div className="bg-white rounded-lg border border-[#E6E2D9] grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#EFECE5]">
        <div className="px-5 py-4">
          <div className="text-[11px] font-medium text-[#6B706D]">Total cotizado</div>
          <p className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
            ₲ {totalAmountQuotes.toLocaleString('es-PY')}
          </p>
          <p className="text-[11px] text-[#6B706D] mt-0.5 tabular-nums">
            {quotes.length} emitidos
          </p>
        </div>

        <div className="px-5 py-4">
          <div className="text-[11px] font-medium text-[#6B706D]">Aprobados</div>
          <p className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
            ₲ {approvedTotalAmount.toLocaleString('es-PY')}
          </p>
          <p className="text-[11px] text-[#3F6212] font-medium mt-0.5 tabular-nums">
            {approvedQuotes.length} en ejecución
          </p>
        </div>

        <div className="px-5 py-4">
          <div className="text-[11px] font-medium text-[#6B706D]">Pendientes</div>
          <p className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
            {pendingQuotes.length}
          </p>
          <p className="text-[11px] text-[#6B706D] mt-0.5">En espera de decisión</p>
        </div>

        <div className="px-5 py-4">
          <div className="text-[11px] font-medium text-[#6B706D]">Tasa de aprobación</div>
          <p className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
            {conversionRate.toFixed(1)}%
          </p>
          <p className="text-[11px] text-[#6B706D] mt-0.5">Conversión a tratamiento</p>
        </div>
      </div>

      {/* Filters and Underline Status Tabs */}
      <div className="bg-white rounded-lg border border-[#E6E2D9]">
        <div className="px-4 sm:px-5 pt-2 border-b border-[#EFECE5]">
          <UnderlineTabs
            items={[
              { id: 'TODOS', label: 'Todos', count: quotes.length },
              { id: 'PENDIENTE', label: 'Pendientes', count: pendingQuotes.length },
              { id: 'APROBADO', label: 'Aprobados', count: approvedQuotes.length },
              { id: 'RECHAZADO', label: 'Rechazados' },
              { id: 'VENCIDO', label: 'Vencidos' },
            ]}
            activeId={selectedStatus}
            onChange={setSelectedStatus}
            className="border-b-0"
          />
        </div>

        <div className="p-3 sm:p-4">
          <ListFilterBar
            compact
            className="border-0 p-0 bg-transparent"
            searchValue={searchTerm}
            onSearchChange={setSearchTerm}
            searchPlaceholder="Buscar por código (PRE-...), paciente (PAC-...), C.I., servicio, profesional o estado..."
            filteredCount={filteredQuotes.length}
            totalCount={quotes.length}
            itemLabel="presupuestos"
            hasActiveFilters={hasActiveFilters}
            onClearFilters={handleClearFilters}
            filters={[
              {
                id: 'quotes-branch',
                label: 'Sucursal',
                value: selectedBranchId,
                onChange: setSelectedBranchId,
                options: [
                  { value: 'ALL', label: 'Todas las sucursales' },
                  ...branches.map((b) => ({ value: b.id, label: b.name })),
                ],
              },
              {
                id: 'quotes-doctor',
                label: 'Profesional',
                value: selectedDoctorId,
                onChange: setSelectedDoctorId,
                options: [
                  { value: 'ALL', label: 'Todos los profesionales' },
                  ...dentists.map((d) => ({ value: d.id, label: formatProfessionalName(d) })),
                ],
              },
            ]}
            dateRange={{
              from: dateFrom,
              to: dateTo,
              onFromChange: setDateFrom,
              onToChange: setDateTo,
            }}
            sort={{
              value: sortBy,
              onChange: (val) => setSortBy(val as any),
              options: [
                { value: 'date_desc', label: 'Más recientes' },
                { value: 'date_asc', label: 'Más antiguos' },
                { value: 'amount_desc', label: 'Mayor monto' },
                { value: 'amount_asc', label: 'Menor monto' },
                { value: 'number_asc', label: 'Número (A–Z)' },
              ],
            }}
          />
        </div>
      </div>

      {actionFeedback && (
        <div
          className={`rounded-lg p-3.5 border flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
            actionFeedback.type === 'success'
              ? 'bg-[#F4F8EA] border-[#D7E6B5] text-[#3F6212]'
              : 'bg-[#FEF2F2] border-[#F5C2C2] text-[#991B1B]'
          }`}
        >
          <div className="flex items-center gap-2 font-medium">
            {actionFeedback.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{actionFeedback.message}</span>
          </div>
          <div className="flex items-center gap-2">
            {actionFeedback.type === 'success' && actionFeedback.patientId && onNavigateToTreatments && (
              <button
                type="button"
                onClick={() => onNavigateToTreatments(actionFeedback.patientId!)}
                className="px-3 py-1.5 bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-md font-semibold transition-colors cursor-pointer"
              >
                Ir a Tratamientos
              </button>
            )}
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              className="px-2.5 py-1 text-[#525755] hover:text-[#1C1F1E] font-medium cursor-pointer"
            >
              Cerrar
            </button>
          </div>
        </div>
      )}

      {/* Quotes Table */}
      <div className="bg-white rounded-lg border border-[#E6E2D9] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#F2F0EB] border-b border-[#E6E2D9] text-[#525755] font-semibold uppercase text-[10px] tracking-wider">
              <tr>
                <th className="py-3 px-4">Presupuesto</th>
                <th className="py-3 px-4">Paciente</th>
                <th className="py-3 px-3">Sucursal y profesional</th>
                <th className="py-3 px-3 text-right">Subtotal</th>
                <th className="py-3 px-3 text-right">Descuento</th>
                <th className="py-3 px-4 text-right">Total</th>
                <th className="py-3 px-3 text-center">Estado</th>
                <th className="py-3 px-3 text-center">Validez</th>
                <th className="py-3 px-4 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFECE5]">
              {filteredQuotes.length === 0 ? (
                <tr>
                  <td colSpan={9} className="p-0">
                    <EmptyState
                      icon={Calculator}
                      title="Sin presupuestos"
                      description="No se encontraron presupuestos con los filtros seleccionados."
                      action={
                        <button
                          onClick={() => {
                            setQuoteToEditId(null);
                            setIsCreateModalOpen(true);
                          }}
                          className="px-4 py-2 bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Plus className="h-4 w-4" />
                          <span>Nuevo presupuesto</span>
                        </button>
                      }
                    />
                  </td>
                </tr>
              ) : (
                pagination.pageItems.map((q) => {
                  const patient = patientById.get(q.patientId);
                  const branch = branchById.get(q.branchId);
                  const odontologist = userById.get(q.odontologistId);

                  const cleanPhone = (patient?.whatsapp || patient?.phone || '').replace(/[^0-9]/g, '');
                  const waPhone = cleanPhone.startsWith('595')
                    ? cleanPhone
                    : cleanPhone.startsWith('0')
                    ? '595' + cleanPhone.substring(1)
                    : '595' + cleanPhone;

                  const activeOrg = dbStore.getActiveOrganization();
                  const orgLegalName = resolveOrganizationLegalName(activeOrg);
                  const waSender = orgLegalName ? ` de ${orgLegalName}` : '';
                  const waText = encodeURIComponent(
                    `Hola ${patient?.firstName || ''}! Le saludamos${waSender}. Adjuntamos su presupuesto ${q.quoteNumber} por ₲ ${q.finalAmount.toLocaleString('es-PY')}.`
                  );
                  const waUrl = `https://wa.me/${waPhone}?text=${waText}`;

                  return (
                    <tr key={q.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-4">
                        <div className="font-mono font-bold text-slate-900">{q.quoteNumber}</div>
                        <div className="text-[10px] text-slate-400">
                          {new Date(q.createdAt).toLocaleDateString('es-PY')}
                        </div>
                        {q.planName ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded border border-indigo-200 mt-1 max-w-[140px] truncate">
                            <ShieldCheck className="h-3 w-3 shrink-0" />
                            <span className="truncate">{q.planName}</span>
                          </span>
                        ) : (
                          <span className="text-[10px] text-slate-400 block mt-0.5">👤 Particular</span>
                        )}
                      </td>

                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">
                          {patient?.firstName} {patient?.lastName}
                        </div>
                        <div className="text-[11px] text-slate-500 tabular-nums">
                          {patient?.patientCode ? (
                            <span className="font-mono font-semibold text-[#0F5C63] mr-1.5">
                              {patient.patientCode}
                            </span>
                          ) : null}
                          C.I. {patient?.documentNumber}
                        </div>
                      </td>

                      <td className="py-3 px-3">
                        <div className="text-slate-800 font-medium">{branch?.name}</div>
                        <div className="text-[11px] text-teal-700">
                          {odontologist
                            ? formatProfessionalName(odontologist, { lastNameOnly: true })
                            : ((q as any).historicalDoctorName || 'General')}
                        </div>
                      </td>

                      <td className="py-3 px-3 text-right text-slate-600">
                        ₲ {q.totalAmount.toLocaleString('es-PY')}
                      </td>

                      <td className="py-3 px-3 text-right text-red-600">
                        {q.discountAmount > 0 ? `-₲ ${q.discountAmount.toLocaleString('es-PY')}` : '—'}
                      </td>

                      <td className="py-3 px-4 text-right font-black text-slate-900 text-sm">
                        ₲ {q.finalAmount.toLocaleString('es-PY')}
                      </td>

                      <td className="py-3 px-3 text-center">{getStatusBadge(q.status)}</td>

                      <td className="py-3 px-3 text-center text-slate-600 text-[11px]">
                        {q.validUntil ? q.validUntil : '30 días'}
                      </td>

                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            onClick={() => setInspectQuoteId(q.id)}
                            title="Ver e Imprimir Detalle"
                            className="p-1.5 text-slate-600 hover:text-teal-700 hover:bg-slate-100 rounded-lg transition-colors"
                          >
                            <Eye className="h-4 w-4" />
                          </button>

                          {q.status === 'PENDIENTE' && (
                            <button
                              onClick={() => {
                                setQuoteToEditId(q.id);
                                setIsCreateModalOpen(true);
                              }}
                              title="Editar Presupuesto"
                              className="p-1.5 text-slate-600 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                            >
                              <Edit2 className="h-4 w-4" />
                            </button>
                          )}

                          <a
                            href={waUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Compartir por WhatsApp"
                            className="p-1.5 text-slate-600 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                          >
                            <Send className="h-4 w-4" />
                          </a>

                          {q.status === 'PENDIENTE' && (
                            confirmingApproveId === q.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={approvingQuoteId === q.id}
                                  onClick={() => handleQuickApprove(q.id)}
                                  className="px-2.5 py-1 text-[11px] font-semibold text-white bg-[#0F5C63] hover:bg-[#0B474D] disabled:opacity-60 rounded-md transition-colors cursor-pointer"
                                >
                                  {approvingQuoteId === q.id ? '...' : 'Confirmar'}
                                </button>
                                <button
                                  type="button"
                                  disabled={approvingQuoteId === q.id}
                                  onClick={() => setConfirmingApproveId(null)}
                                  className="px-2 py-1 text-[11px] font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
                                >
                                  No
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={Boolean(approvingQuoteId)}
                                onClick={() => setConfirmingApproveId(q.id)}
                                title="Aprobar y Generar Tratamiento"
                                className="px-2 py-1 text-[11px] font-bold text-white bg-teal-600 hover:bg-teal-700 disabled:opacity-60 rounded-lg transition-colors shadow-xs"
                              >
                                Aprobar
                              </button>
                            )
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ListPagination
        currentPage={pagination.currentPage}
        totalPages={pagination.totalPages}
        totalItems={pagination.totalItems}
        pageSize={pagination.pageSize}
        startIndex={pagination.startIndex}
        endIndex={pagination.endIndex}
        onPageChange={setCurrentPage}
        onPageSizeChange={(size) => {
          setPageSize(size);
          setCurrentPage(1);
        }}
        itemLabel="presupuestos"
      />

      {/* Modals */}
      <CreateQuoteModal
        isOpen={isCreateModalOpen}
        quoteToEditId={quoteToEditId}
        onClose={() => {
          setIsCreateModalOpen(false);
          setQuoteToEditId(null);
        }}
        onQuoteCreated={(quoteId) => {
          reloadData();
          setInspectQuoteId(quoteId);
        }}
        onSaved={(message) => {
          setActionFeedback({ type: 'success', message });
        }}
      />

      <QuoteDetailModal
        quoteId={inspectQuoteId}
        onClose={() => setInspectQuoteId(null)}
        onStatusUpdated={reloadData}
      />
    </div>
  );
};
