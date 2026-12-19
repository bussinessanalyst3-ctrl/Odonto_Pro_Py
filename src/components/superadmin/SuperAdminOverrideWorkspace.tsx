import React, { useState, useEffect, useCallback } from 'react';
import {
  Calculator,
  CheckCircle2,
  Edit3,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Stethoscope,
  Trash2,
  WalletCards,
  X,
} from 'lucide-react';
import { useAuth } from '../../auth/authContext.tsx';
import { getApiBaseUrl } from '../../config/apiConfig.ts';
import { dbStore } from '../../db/inMemoryStore.ts';
import {
  CASH_PAYMENT_METHOD_OPTIONS,
  formatPaymentMethodLabel,
} from '../../utils/cashClosureArqueo.ts';
import {
  OverrideImpactConfirmModal,
  OverridePreviewPayload,
} from './OverrideImpactConfirmModal.tsx';

type EntityTab = 'cash_register' | 'payment' | 'quote' | 'treatment';

interface OrgOption {
  id: string;
  name: string;
  code: string;
}

const ENTITY_TABS: Array<{
  id: EntityTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'cash_register', label: 'Cierres de Caja', icon: WalletCards },
  { id: 'payment', label: 'Recibos (REC)', icon: Receipt },
  { id: 'quote', label: 'Presupuestos', icon: Calculator },
  { id: 'treatment', label: 'Tratamientos / Planes', icon: Stethoscope },
];

function formatPyg(n: any): string {
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  return `₲ ${Math.round(num).toLocaleString('es-PY')}`;
}

function formatAsuncionDateTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('es-PY', {
      timeZone: 'America/Asuncion',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function toDatetimeLocalInput(iso?: string | null): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (v: number) => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return '';
  }
}

export const SuperAdminOverrideWorkspace: React.FC<{ onOverrideCommitted?: () => void }> = ({
  onOverrideCommitted,
}) => {
  const { session } = useAuth();
  const [entityTab, setEntityTab] = useState<EntityTab>('cash_register');
  const [orgFilter, setOrgFilter] = useState<string>('ALL');
  const [search, setSearch] = useState<string>('');
  const [organizations, setOrganizations] = useState<OrgOption[]>([]);
  const [records, setRecords] = useState<any[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Registro seleccionado en edición o reapertura directa
  const [editingRecord, setEditingRecord] = useState<any | null>(null);
  const [pendingReopenRecord, setPendingReopenRecord] = useState<any | null>(null);
  const [draft, setDraft] = useState<Record<string, any>>({});

  // Vista previa de impacto y commit
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewPayload, setPreviewPayload] = useState<OverridePreviewPayload | null>(null);
  const [committing, setCommitting] = useState<boolean>(false);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [successBanner, setSuccessBanner] = useState<string | null>(null);

  const buildHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (session?.sessionToken && !session.sessionToken.startsWith('httpOnly_')) {
      headers.Authorization = `Bearer ${session.sessionToken}`;
    }
    return headers;
  }, [session?.sessionToken]);

  const fetchRecords = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const params = new URLSearchParams({
        entity: entityTab,
        organizationId: orgFilter,
        limit: '80',
      });
      if (search.trim()) params.set('search', search.trim());
      const res = await fetch(`${getApiBaseUrl()}/api/superadmin/records?${params.toString()}`, {
        credentials: 'include',
        headers: buildHeaders(),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Error al cargar registros (HTTP ${res.status}).`);
      }
      const data = await res.json();
      setOrganizations(data.organizations || []);
      setRecords(data.records || []);
    } catch (err: any) {
      setLoadError(err?.message || 'No se pudieron cargar los registros editables.');
    } finally {
      setLoading(false);
    }
  }, [entityTab, orgFilter, search, buildHeaders]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchRecords();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [fetchRecords]);

  const openEditorForRecord = (record: any) => {
    setPendingReopenRecord(null);
    setEditingRecord(record);
    setPreviewError(null);
    setPreviewPayload(null);
    setCommitError(null);

    if (entityTab === 'cash_register') {
      setDraft({
        status: record.status || 'ABIERTA',
        openingAmount: String(record.openingAmount ?? 0),
        closingAmountReal:
          record.closingAmountReal !== null && record.closingAmountReal !== undefined
            ? String(record.closingAmountReal)
            : '',
        openedAt: toDatetimeLocalInput(record.openedAt),
        closedAt: toDatetimeLocalInput(record.closedAt),
        observations: record.observations || '',
      });
    } else if (entityTab === 'payment') {
      setDraft({
        amount: String(record.amount ?? 0),
        paymentMethod: record.paymentMethod || 'EFECTIVO',
        status: record.status || 'ACTIVO',
        paymentDate: toDatetimeLocalInput(record.paymentDate),
        notes: record.notes || '',
      });
    } else if (entityTab === 'quote') {
      setDraft({
        status: record.status || 'BORRADOR',
        validUntil: record.validUntil ? String(record.validUntil).slice(0, 10) : '',
        discountAmount: String(record.discountAmount ?? 0),
        notes: record.notes || '',
        items: (record.items || []).map((it: any) => ({
          id: it.id,
          serviceId: it.serviceId ?? null,
          serviceName: it.serviceName || it.description || 'Servicio',
          description: it.description || it.serviceName || 'Servicio',
          toothNumber: it.toothNumber ?? null,
          quantity: String(it.quantity ?? 1),
          unitPrice: String(it.unitPrice ?? 0),
          discount: String(it.discount ?? 0),
        })),
      });
    } else if (entityTab === 'treatment') {
      setDraft({
        totalAmount: String(record.totalAmount ?? 0),
        status: record.status || 'EN_PROGRESO',
        notes: record.notes || '',
      });
    }
  };

  const buildChangesPayload = (): Record<string, any> => {
    if (entityTab === 'cash_register') {
      return {
        status: draft.status,
        openingAmount: Number(draft.openingAmount),
        closingAmountReal:
          draft.status === 'CERRADA' && draft.closingAmountReal !== ''
            ? Number(draft.closingAmountReal)
            : null,
        openedAt: draft.openedAt ? new Date(draft.openedAt).toISOString() : undefined,
        closedAt:
          draft.status === 'CERRADA' && draft.closedAt
            ? new Date(draft.closedAt).toISOString()
            : null,
        observations: String(draft.observations || '').trim() ? String(draft.observations).trim() : null,
      };
    }
    if (entityTab === 'payment') {
      return {
        amount: Number(draft.amount),
        paymentMethod: draft.paymentMethod,
        status: draft.status,
        paymentDate: draft.paymentDate ? new Date(draft.paymentDate).toISOString() : undefined,
        notes: draft.notes,
      };
    }
    if (entityTab === 'quote') {
      return {
        status: draft.status,
        validUntil: draft.validUntil,
        discountAmount: Number(draft.discountAmount || 0),
        notes: draft.notes,
        items: (draft.items || []).map((it: any) => ({
          id: it.id || undefined,
          serviceId: it.serviceId ?? null,
          serviceName: it.serviceName,
          description: it.description || it.serviceName,
          toothNumber: it.toothNumber ?? null,
          quantity: Number(it.quantity),
          unitPrice: Number(it.unitPrice),
          discount: Number(it.discount || 0),
        })),
      };
    }
    return {
      totalAmount: Number(draft.totalAmount),
      status: draft.status,
      notes: draft.notes,
    };
  };

  const handleAnalyzeImpact = async () => {
    if (!editingRecord) return;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/superadmin/override/preview`, {
        method: 'POST',
        credentials: 'include',
        headers: buildHeaders(),
        body: JSON.stringify({
          entityType: entityTab,
          entityId: editingRecord.id,
          changes: buildChangesPayload(),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || `Error al simular impacto (HTTP ${res.status}).`);
      }
      setPreviewPayload(body as OverridePreviewPayload);
    } catch (err: any) {
      setPreviewError(err?.message || 'No se pudo analizar el impacto.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleReopenCashRegister = async (record: any) => {
    setEditingRecord(null);
    setPendingReopenRecord(record);
    setPreviewLoading(true);
    setPreviewError(null);
    setCommitError(null);
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/superadmin/override/preview`, {
        method: 'POST',
        credentials: 'include',
        headers: buildHeaders(),
        body: JSON.stringify({
          entityType: 'cash_register',
          entityId: record.id,
          changes: { status: 'ABIERTA' },
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || `Error al simular reapertura (HTTP ${res.status}).`);
      }
      setPreviewPayload(body as OverridePreviewPayload);
    } catch (err: any) {
      setPendingReopenRecord(null);
      setLoadError(err?.message || 'No se pudo analizar el impacto de la reapertura.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleConfirmCommit = async (reason: string) => {
    const targetRecord = pendingReopenRecord || editingRecord;
    if (!targetRecord) return;
    const isDirectReopen = Boolean(pendingReopenRecord);
    setCommitting(true);
    setCommitError(null);
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/superadmin/override/commit`, {
        method: 'POST',
        credentials: 'include',
        headers: buildHeaders(),
        body: JSON.stringify({
          entityType: isDirectReopen ? 'cash_register' : entityTab,
          entityId: targetRecord.id,
          changes: isDirectReopen ? { status: 'ABIERTA' } : buildChangesPayload(),
          reason,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.error || `Error al confirmar cambio (HTTP ${res.status}).`);
      }

      if (body.updatedCollections) {
        dbStore.applyAuthoritativeSync(body.updatedCollections, body.stateVersion);
      }
      setSuccessBanner(
        isDirectReopen
          ? `Caja ${targetRecord.id.slice(0, 8)} reabierta con protección contra auto-cierre y registrada en Auditoría.`
          : `Cambio aplicado atómicamente sobre ${body.preview?.recordLabel || 'registro'} y registrado en Auditoría.`
      );
      setPreviewPayload(null);
      setPendingReopenRecord(null);
      setEditingRecord(null);
      await fetchRecords();
      onOverrideCommitted?.();
    } catch (err: any) {
      setCommitError(err?.message || 'Error al aplicar el cambio administrativo.');
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Banner de confirmación exitosa */}
      {successBanner && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 flex items-center justify-between gap-3 text-xs sm:text-sm text-emerald-900"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            <span className="font-medium">{successBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessBanner(null)}
            aria-label="Cerrar notificación"
            className="p-1 text-emerald-700 hover:bg-emerald-100 rounded-md cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Selector de entidad + filtros */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {ENTITY_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = entityTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setEntityTab(tab.id);
                    setEditingRecord(null);
                    setPendingReopenRecord(null);
                    setPreviewPayload(null);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white text-teal-800 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {organizations.length > 1 && (
              <select
                aria-label="Filtrar por clínica"
                value={orgFilter}
                onChange={(e) => setOrgFilter(e.target.value)}
                className="min-h-[40px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
              >
                <option value="ALL">Todas las clínicas</option>
                {organizations.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name}
                  </option>
                ))}
              </select>
            )}
            <div className="relative flex-1 sm:flex-initial min-w-[210px]">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por REC, PRE, paciente o ID..."
                className="w-full min-h-[40px] pl-9 pr-3 py-1.5 text-xs sm:text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>
            <button
              type="button"
              onClick={() => void fetchRecords()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Actualizar</span>
            </button>
          </div>
        </div>

        {loadError && (
          <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            {loadError}
          </div>
        )}

        {/* Tabla de registros editables */}
        {loading ? (
          <div className="py-10 text-center text-xs text-slate-500">Cargando registros críticos...</div>
        ) : records.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
            No se encontraron registros para los filtros seleccionados.
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-left border-collapse text-xs sm:text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-xs">
                  <th className="py-2.5 px-3 font-semibold">Registro / Referencia</th>
                  <th className="py-2.5 px-3 font-semibold">Clínica y Sucursal</th>
                  <th className="py-2.5 px-3 font-semibold">Estado</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Monto / Total</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {records.map((rec) => {
                  const isSelected = editingRecord?.id === rec.id;
                  return (
                    <tr
                      key={rec.id}
                      className={isSelected ? 'bg-teal-50/50' : 'hover:bg-slate-50/70'}
                    >
                      <td className="py-2.5 px-3">
                        {entityTab === 'cash_register' && (
                          <div>
                            <div className="font-semibold text-slate-900 font-mono">
                              Turno {rec.id.slice(0, 8)}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Apertura {formatAsuncionDateTime(rec.openedAt)} · {rec.activeMovementsCount} mov.
                            </div>
                          </div>
                        )}
                        {entityTab === 'payment' && (
                          <div>
                            <div className="font-semibold text-slate-900 font-mono">
                              {rec.receiptNumber || rec.id.slice(0, 8)}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {rec.patientName} · {formatPaymentMethodLabel(rec.paymentMethod)} · {formatAsuncionDateTime(rec.paymentDate)}
                            </div>
                          </div>
                        )}
                        {entityTab === 'quote' && (
                          <div>
                            <div className="font-semibold text-slate-900 font-mono">
                              {rec.quoteNumber || rec.id.slice(0, 8)}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {rec.patientName} · {(rec.items || []).length} ítem(s) · Vig. {rec.validUntil || '—'}
                            </div>
                          </div>
                        )}
                        {entityTab === 'treatment' && (
                          <div>
                            <div className="font-semibold text-slate-900">
                              {rec.title || rec.serviceName || rec.id.slice(0, 8)}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {rec.patientName} · {rec.activePaymentsCount} cobro(s) · Saldo {formatPyg(rec.balanceDue)}
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-slate-600">
                        <div className="font-medium text-slate-800">{rec.organizationName}</div>
                        <div className="text-[11px] text-slate-500">{rec.branchName}</div>
                      </td>
                      <td className="py-2.5 px-3 text-xs font-semibold">
                        <div className="flex flex-col items-start gap-1">
                          <span
                            className={
                              rec.status === 'ANULADO' || rec.status === 'RECHAZADO' || rec.status === 'CANCELADO'
                                ? 'text-rose-700'
                                : rec.status === 'CERRADA' || rec.status === 'APROBADO' || rec.status === 'COMPLETADO' || rec.status === 'ACTIVO'
                                  ? 'text-emerald-700'
                                  : 'text-amber-700'
                            }
                          >
                            {rec.status}
                          </span>
                          {entityTab === 'cash_register' && rec.status === 'CERRADA' && (
                            <span
                              className={`text-[10px] font-medium ${
                                rec.closureType === 'AUTOMATICO_SIN_ARQUEO'
                                  ? 'text-amber-700'
                                  : 'text-slate-500'
                              }`}
                            >
                              {rec.closureType === 'AUTOMATICO_SIN_ARQUEO'
                                ? 'Cierre automático (sin arqueo)'
                                : 'Cierre manual'}
                            </span>
                          )}
                          {entityTab === 'cash_register' && rec.status === 'ABIERTA' && rec.skipAutoClose && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-200 text-[10px] font-semibold">
                              Reabierta por SuperAdmin (sin auto-cierre)
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {entityTab === 'cash_register'
                          ? formatPyg(rec.grandConsolidatedClosureTotal)
                          : entityTab === 'payment'
                            ? formatPyg(rec.amount)
                            : entityTab === 'quote'
                              ? formatPyg(rec.finalAmount ?? rec.totalAmount)
                              : formatPyg(rec.totalAmount)}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {entityTab === 'cash_register' && rec.status === 'CERRADA' && (
                            <button
                              type="button"
                              disabled={previewLoading}
                              onClick={() => void handleReopenCashRegister(rec)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-60 text-amber-900 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              <span>Reabrir caja</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditorForRecord(rec)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] rounded-lg border border-slate-200 bg-white hover:border-teal-500 hover:text-teal-700 text-slate-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            <span>Editar seguro</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Panel estructurado de edición controlada */}
      {editingRecord && (
        <div className="bg-white border border-teal-300 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-200">
            <div>
              <p className="text-xs text-slate-500">
                Edición Administrativa Controlada · {editingRecord.organizationName} · {editingRecord.branchName}
              </p>
              <h3 className="text-base font-bold text-slate-900 mt-0.5">
                {entityTab === 'cash_register' && `Turno de Caja ${editingRecord.id.slice(0, 8)}`}
                {entityTab === 'payment' && `Recibo ${editingRecord.receiptNumber || editingRecord.id.slice(0, 8)}`}
                {entityTab === 'quote' && `Presupuesto ${editingRecord.quoteNumber || editingRecord.id.slice(0, 8)}`}
                {entityTab === 'treatment' && (editingRecord.title || editingRecord.serviceName || editingRecord.id.slice(0, 8))}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingRecord(null);
                setPreviewError(null);
              }}
              className="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg cursor-pointer"
              aria-label="Cerrar editor"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Formulario específico por entidad */}
          {entityTab === 'cash_register' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs sm:text-sm">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Estado del turno</label>
                <select
                  value={draft.status || 'ABIERTA'}
                  onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}
                  className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="ABIERTA">ABIERTA</option>
                  <option value="CERRADA">CERRADA</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Fondo inicial (₲)</label>
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={draft.openingAmount ?? ''}
                  onChange={(e) => setDraft((d) => ({ ...d, openingAmount: e.target.value }))}
                  className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Efectivo contado físico (₲)
                </label>
                <input
                  type="number"
                  min={0}
                  step={1}
                  disabled={draft.status === 'ABIERTA'}
                  value={draft.closingAmountReal ?? ''}
                  onChange={(e) => setDraft((d) => ({ ...d, closingAmountReal: e.target.value }))}
                  placeholder={draft.status === 'ABIERTA' ? 'Se limpia al reabrir' : '0'}
                  className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Fecha de apertura</label>
                <input
                  type="datetime-local"
                  value={draft.openedAt || ''}
                  onChange={(e) => setDraft((d) => ({ ...d, openedAt: e.target.value }))}
                  className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Fecha de cierre</label>
                <input
                  type="datetime-local"
                  disabled={draft.status === 'ABIERTA'}
                  value={draft.closedAt || ''}
                  onChange={(e) => setDraft((d) => ({ ...d, closedAt: e.target.value }))}
                  className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg font-mono disabled:bg-slate-100"
                />
              </div>
              {editingRecord.status === 'CERRADA' && draft.status === 'ABIERTA' && (
                <div className="sm:col-span-2 lg:col-span-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  Al reabrir este cierre se limpiarán los datos de arqueo y se activará la protección contra auto-cierre hasta que un cajero autorizado o SuperAdmin ejecute el cierre manual definitivo.
                </div>
              )}
              {editingRecord.status === 'ABIERTA' && editingRecord.skipAutoClose && (
                <div className="sm:col-span-2 lg:col-span-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  Este turno está reabierto por SuperAdmin con protección contra auto-cierre activa. Al volver a cerrarlo manualmente, la protección se desactivará.
                </div>
              )}
              <div className="sm:col-span-2 lg:col-span-3">
                <label className="block text-xs font-semibold text-slate-700 mb-1">Observaciones</label>
                <textarea
                  rows={2}
                  value={draft.observations || ''}
                  onChange={(e) => setDraft((d) => ({ ...d, observations: e.target.value }))}
                  placeholder="Opcional: notas manuales del turno..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          )}

          {entityTab === 'payment' && (
            <div className="space-y-3">
              <p className="text-xs text-slate-600">
                Dependencias vinculadas: Turno de caja{' '}
                <strong className="font-mono">{editingRecord.cashRegisterStatus || 'Sin turno (histórico)'}</strong> ·
                Tratamiento <strong>{editingRecord.treatmentTitle || 'Sin tratamiento'}</strong> ·{' '}
                <strong>{editingRecord.commissionsCount || 0}</strong> comisión(es).
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs sm:text-sm">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Importe (₲)</label>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={draft.amount ?? ''}
                    onChange={(e) => setDraft((d) => ({ ...d, amount: e.target.value }))}
                    className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Método de pago</label>
                  <select
                    value={draft.paymentMethod || 'EFECTIVO'}
                    onChange={(e) => setDraft((d) => ({ ...d, paymentMethod: e.target.value }))}
                    className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {CASH_PAYMENT_METHOD_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Estado del recibo</label>
                  <select
                    value={draft.status || 'ACTIVO'}
                    onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}
                    className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="ACTIVO">ACTIVO</option>
                    <option value="ANULADO">ANULADO</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Fecha de pago</label>
                  <input
                    type="datetime-local"
                    value={draft.paymentDate || ''}
                    onChange={(e) => setDraft((d) => ({ ...d, paymentDate: e.target.value }))}
                    className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div className="sm:col-span-2 lg:col-span-4">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Concepto / Notas</label>
                  <input
                    type="text"
                    value={draft.notes || ''}
                    onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))}
                    className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
            </div>
          )}

          {entityTab === 'quote' && (
            <div className="space-y-4">
              {editingRecord.linkedTreatmentId && (
                <p className="text-xs text-slate-600">
                  Vinculado al tratamiento <strong className="font-mono">{editingRecord.linkedTreatmentId.slice(0, 8)}</strong> · Ya cobrado:{' '}
                  <strong className="font-mono tabular-nums">{formatPyg(editingRecord.linkedTreatmentPaidAmount)}</strong> (el total final no puede quedar por debajo de lo cobrado).
                </p>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs sm:text-sm">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Estado</label>
                  <select
                    value={draft.status || 'BORRADOR'}
                    onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}
                    className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="BORRADOR">BORRADOR</option>
                    <option value="ENVIADO">ENVIADO</option>
                    <option value="APROBADO">APROBADO</option>
                    <option value="RECHAZADO">RECHAZADO</option>
                    <option value="VENCIDO">VENCIDO</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Vigencia (AAAA-MM-DD)</label>
                  <input
                    type="date"
                    value={draft.validUntil || ''}
                    onChange={(e) => setDraft((d) => ({ ...d, validUntil: e.target.value }))}
                    className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Descuento general (₲)</label>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={draft.discountAmount ?? '0'}
                    onChange={(e) => setDraft((d) => ({ ...d, discountAmount: e.target.value }))}
                    className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                  />
                </div>
              </div>

              {/* Editor de ítems del presupuesto */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">
                    Ítems del presupuesto ({(draft.items || []).length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((d) => ({
                        ...d,
                        items: [
                          ...(d.items || []),
                          {
                            serviceName: 'Nuevo procedimiento',
                            description: 'Nuevo procedimiento',
                            quantity: '1',
                            unitPrice: '0',
                            discount: '0',
                          },
                        ],
                      }))
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-teal-700 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Agregar ítem</span>
                  </button>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <th className="py-2 px-2.5 font-semibold">Descripción / Servicio</th>
                        <th className="py-2 px-2.5 font-semibold w-20 text-right">Cant.</th>
                        <th className="py-2 px-2.5 font-semibold w-32 text-right">Precio Unit. (₲)</th>
                        <th className="py-2 px-2.5 font-semibold w-28 text-right">Desc. (₲)</th>
                        <th className="py-2 px-2.5 font-semibold w-28 text-right">Subtotal</th>
                        <th className="py-2 px-2.5 w-10" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(draft.items || []).map((item: any, idx: number) => {
                        const sub = Math.max(
                          0,
                          Math.round(Number(item.quantity || 0) * Number(item.unitPrice || 0)) -
                            Math.round(Number(item.discount || 0))
                        );
                        return (
                          <tr key={item.id || `new-${idx}`}>
                            <td className="py-1.5 px-2">
                              <input
                                type="text"
                                value={item.serviceName || ''}
                                onChange={(e) => {
                                  const next = [...draft.items];
                                  next[idx] = { ...next[idx], serviceName: e.target.value, description: e.target.value };
                                  setDraft((d) => ({ ...d, items: next }));
                                }}
                                className="w-full px-2 py-1.5 border border-slate-200 rounded text-xs"
                              />
                            </td>
                            <td className="py-1.5 px-2">
                              <input
                                type="number"
                                min={1}
                                step={1}
                                value={item.quantity}
                                onChange={(e) => {
                                  const next = [...draft.items];
                                  next[idx] = { ...next[idx], quantity: e.target.value };
                                  setDraft((d) => ({ ...d, items: next }));
                                }}
                                className="w-full px-2 py-1.5 border border-slate-200 rounded text-right font-mono tabular-nums"
                              />
                            </td>
                            <td className="py-1.5 px-2">
                              <input
                                type="number"
                                min={0}
                                step={1}
                                value={item.unitPrice}
                                onChange={(e) => {
                                  const next = [...draft.items];
                                  next[idx] = { ...next[idx], unitPrice: e.target.value };
                                  setDraft((d) => ({ ...d, items: next }));
                                }}
                                className="w-full px-2 py-1.5 border border-slate-200 rounded text-right font-mono tabular-nums"
                              />
                            </td>
                            <td className="py-1.5 px-2">
                              <input
                                type="number"
                                min={0}
                                step={1}
                                value={item.discount}
                                onChange={(e) => {
                                  const next = [...draft.items];
                                  next[idx] = { ...next[idx], discount: e.target.value };
                                  setDraft((d) => ({ ...d, items: next }));
                                }}
                                className="w-full px-2 py-1.5 border border-slate-200 rounded text-right font-mono tabular-nums"
                              />
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono tabular-nums font-semibold text-slate-800">
                              {formatPyg(sub)}
                            </td>
                            <td className="py-1.5 px-2 text-center">
                              <button
                                type="button"
                                disabled={(draft.items || []).length <= 1}
                                onClick={() =>
                                  setDraft((d) => ({
                                    ...d,
                                    items: (d.items || []).filter((_: any, i: number) => i !== idx),
                                  }))
                                }
                                aria-label="Quitar ítem"
                                className="p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30 cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Notas</label>
                <textarea
                  rows={2}
                  value={draft.notes || ''}
                  onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs sm:text-sm"
                />
              </div>
            </div>
          )}

          {entityTab === 'treatment' && (
            <div className="space-y-3">
              <p className="text-xs text-slate-600">
                Ya cobrado en recibos activos:{' '}
                <strong className="font-mono tabular-nums">{formatPyg(editingRecord.paidAmount)}</strong> · Cobros activos:{' '}
                <strong>{editingRecord.activePaymentsCount || 0}</strong>.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs sm:text-sm">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Total acordado (₲)</label>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={draft.totalAmount ?? ''}
                    onChange={(e) => setDraft((d) => ({ ...d, totalAmount: e.target.value }))}
                    className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Estado</label>
                  <select
                    value={draft.status || 'EN_PROGRESO'}
                    onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}
                    className="w-full min-h-[40px] px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="PLANIFICADO">PLANIFICADO</option>
                    <option value="EN_PROGRESO">EN_PROGRESO</option>
                    <option value="COMPLETADO">COMPLETADO</option>
                    <option value="CANCELADO">CANCELADO</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Notas</label>
                  <textarea
                    rows={2}
                    value={draft.notes || ''}
                    onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
            </div>
          )}

          {previewError && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
              {previewError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setEditingRecord(null)}
              className="px-4 py-2 min-h-[42px] rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => void handleAnalyzeImpact()}
              disabled={previewLoading}
              className="inline-flex items-center gap-2 px-4 py-2 min-h-[42px] rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>{previewLoading ? 'Analizando impacto...' : 'Analizar impacto antes de guardar'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Modal de confirmación de impacto */}
      {previewPayload && (
        <OverrideImpactConfirmModal
          preview={previewPayload}
          submitting={committing}
          submitError={commitError}
          onClose={() => {
            if (!committing) {
              setPreviewPayload(null);
              setPendingReopenRecord(null);
              setCommitError(null);
            }
          }}
          onConfirm={(reason) => void handleConfirmCommit(reason)}
        />
      )}
    </div>
  );
};
