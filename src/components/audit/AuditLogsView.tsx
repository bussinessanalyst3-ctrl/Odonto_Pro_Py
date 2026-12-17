import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ShieldAlert,
  Download,
  Printer,
  Globe,
  Lock,
  FileText,
  CheckCircle2,
  RefreshCw,
  Eye,
  Stethoscope,
} from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { getApiBaseUrl } from '../../config/apiConfig.ts';
import { getTodayAsuncionISO } from '../../config/appBrand.ts';
import { toAsuncionDateISO } from '../../utils/reportPeriod.ts';
import { buildCleanPrintDocumentTitle, printCleanDocument } from '../../utils/cleanPrint.ts';
import { AuditLogDetailModal } from './AuditLogDetailModal.tsx';
import { ListFilterBar } from '../ui/ListFilterBar.tsx';
import { ListPagination } from '../ui/ListPagination.tsx';
import {
  DEFAULT_LIST_PAGE_SIZE,
  ListPageSize,
  filterPreparedItems,
  prepareSearchIndex,
} from '../../utils/listSearch.ts';

export const AuditLogsView: React.FC = () => {
  const [, setStoreTick] = useState(0);
  useEffect(() => dbStore.subscribe(() => setStoreTick((t) => t + 1)), []);

  const snapshot = dbStore.getSnapshot();
  const localLogs = snapshot.auditLogs || [];
  const users = snapshot.users || [];
  const branches = snapshot.branches || [];

  const [searchTerm, setSearchTerm] = useState<string>('');
  const [selectedAction, setSelectedAction] = useState<string>('ALL');
  const [selectedEntity, setSelectedEntity] = useState<string>('ALL');
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [selectedUserId] = useState<string>('');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [selectedLogForDetail, setSelectedLogForDetail] = useState<any>(null);
  const [offset, setOffset] = useState<number>(0);
  const [pageSize, setPageSize] = useState<ListPageSize>(DEFAULT_LIST_PAGE_SIZE);

  const [serverLogs, setServerLogs] = useState<any[] | null>(null);
  const [serverTotal, setServerTotal] = useState<number | null>(null);
  const [serverStats, setServerStats] = useState<{
    sensitiveAccessesCount: number;
    financialOperationsCount: number;
    uniqueIpsCount: number;
  } | null>(null);
  const [isLoadingServer, setIsLoadingServer] = useState<boolean>(false);
  const [isExportingCsv, setIsExportingCsv] = useState<boolean>(false);

  const fetchAuditPage = useCallback(async () => {
    const token = dbStore.getSessionToken();
    const actor = dbStore.getBackendActorContext();
    if (typeof fetch === 'undefined' || (!token && !actor)) {
      setServerLogs(null);
      setServerTotal(null);
      setServerStats(null);
      return;
    }

    setIsLoadingServer(true);
    try {
      const activeOrgId = dbStore.getSnapshot().organization?.id || '';
      const params = new URLSearchParams({
        limit: String(pageSize),
        offset: String(offset),
      });
      if (activeOrgId) params.set('organizationId', activeOrgId);
      if (selectedAction !== 'ALL') params.set('action', selectedAction);
      if (selectedEntity !== 'ALL') params.set('entity', selectedEntity);
      if (selectedBranchId) params.set('branchId', selectedBranchId);
      if (selectedUserId) params.set('userId', selectedUserId);
      if (dateFrom) params.set('dateFrom', dateFrom);
      if (dateTo) params.set('dateTo', dateTo);
      if (searchTerm.trim()) params.set('search', searchTerm.trim());

      const headers: Record<string, string> = {};
      if (token && !token.startsWith('httpOnly_')) {
        headers.Authorization = `Bearer ${token}`;
      }
      const res = await fetch(`${getApiBaseUrl()}/api/audit-logs?${params.toString()}`, {
        method: 'GET',
        credentials: 'include',
        headers,
      });
      if (res.ok) {
        const payload = await res.json();
        if (Array.isArray(payload?.logs)) {
          setServerLogs(payload.logs);
          setServerTotal(typeof payload.total === 'number' ? payload.total : payload.logs.length);
          setServerStats(payload.stats || null);
          return;
        }
      }
      setServerLogs(null);
      setServerTotal(null);
      setServerStats(null);
    } catch {
      setServerLogs(null);
      setServerTotal(null);
      setServerStats(null);
    } finally {
      setIsLoadingServer(false);
    }
  }, [offset, pageSize, selectedAction, selectedEntity, selectedBranchId, selectedUserId, dateFrom, dateTo, searchTerm]);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchAuditPage();
    }, 120);
    return () => clearTimeout(timer);
  }, [fetchAuditPage, localLogs.length]);

  useEffect(() => {
    setOffset(0);
  }, [searchTerm, selectedAction, selectedEntity, selectedBranchId, selectedUserId, dateFrom, dateTo, pageSize]);

  // Índice local pre-normalizado sin tildes ni mayúsculas (multi-palabra)
  const indexedLocalLogs = useMemo(
    () =>
      prepareSearchIndex(localLogs, (log: any) => {
        const user = users.find((u) => u.id === log.userId);
        const branch = branches.find((b) => b.id === log.branchId);
        return [
          log.action,
          log.entity,
          log.description,
          log.ipAddress,
          user ? `${user.firstName || ''} ${user.lastName || ''}` : '',
          (user as any)?.documentNumber,
          user?.email,
          user?.roleId,
          (log as any).historicalUserName,
          branch?.name,
        ];
      }),
    [localLogs, users, branches]
  );

  // Local fallback filtering
  const localFilteredLogs = useMemo(() => {
    return filterPreparedItems(indexedLocalLogs, searchTerm).filter((log: any) => {
      if (selectedAction !== 'ALL' && log.action !== selectedAction) return false;
      if (selectedEntity !== 'ALL' && log.entity !== selectedEntity) return false;
      if (selectedBranchId && log.branchId !== selectedBranchId) return false;
      if (selectedUserId && log.userId !== selectedUserId) return false;
      if (dateFrom || dateTo) {
        const logDateIso = toAsuncionDateISO(log.createdAt);
        if (!logDateIso) return false;
        if (dateFrom && logDateIso < dateFrom) return false;
        if (dateTo && logDateIso > dateTo) return false;
      }
      return true;
    });
  }, [indexedLocalLogs, searchTerm, selectedAction, selectedEntity, selectedBranchId, selectedUserId, dateFrom, dateTo]);

  const isServerPaginated = serverLogs !== null && serverTotal !== null;
  const totalMatching = isServerPaginated ? serverTotal! : localFilteredLogs.length;
  const displayedLogs = isServerPaginated
    ? serverLogs!
    : localFilteredLogs.slice(offset, offset + pageSize);
  const currentPage = Math.floor(offset / pageSize) + 1;
  const totalPages = Math.max(1, Math.ceil(totalMatching / pageSize));
  const startIndex = totalMatching === 0 ? 0 : offset + 1;
  const endIndex = Math.min(offset + displayedLogs.length, totalMatching);

  // Tally stats
  const sensitiveAccessesCount =
    serverStats?.sensitiveAccessesCount ??
    localFilteredLogs.filter((l) => l.action === 'READ_SENSITIVE' || l.entity === 'CLINICAL_RECORD').length;
  const financialOperationsCount =
    serverStats?.financialOperationsCount ??
    localFilteredLogs.filter(
      (l) =>
        l.action === 'CASH_MOVEMENT' ||
        l.action === 'CLOSE_CASH_REGISTER' ||
        l.action === 'PAYMENT_ANNUL' ||
        l.entity === 'PAYMENT'
    ).length;
  const uniqueIpsCount =
    serverStats?.uniqueIpsCount ?? new Set(localFilteredLogs.map((l) => l.ipAddress).filter(Boolean)).size;

  const hasActiveFilters = Boolean(
    searchTerm.trim() || selectedAction !== 'ALL' || selectedEntity !== 'ALL' || selectedBranchId || dateFrom || dateTo
  );

  const handleClearFilters = () => {
    setSearchTerm('');
    setSelectedAction('ALL');
    setSelectedEntity('ALL');
    setSelectedBranchId('');
    setDateFrom('');
    setDateTo('');
  };

  // Export CSV (en modo servidor solicita hasta 500 registros filtrados reales, no solo la página actual)
  const handleExportCSV = async () => {
    setIsExportingCsv(true);
    try {
      let exportSource = isServerPaginated ? displayedLogs : localFilteredLogs;

      if (isServerPaginated && totalMatching > displayedLogs.length && typeof fetch !== 'undefined') {
        try {
          const token = dbStore.getSessionToken();
          const activeOrgId = dbStore.getSnapshot().organization?.id || '';
          const params = new URLSearchParams({
            limit: String(Math.min(totalMatching, 500)),
            offset: '0',
          });
          if (activeOrgId) params.set('organizationId', activeOrgId);
          if (selectedAction !== 'ALL') params.set('action', selectedAction);
          if (selectedEntity !== 'ALL') params.set('entity', selectedEntity);
          if (selectedBranchId) params.set('branchId', selectedBranchId);
          if (selectedUserId) params.set('userId', selectedUserId);
          if (dateFrom) params.set('dateFrom', dateFrom);
          if (dateTo) params.set('dateTo', dateTo);
          if (searchTerm.trim()) params.set('search', searchTerm.trim());

          const headers: Record<string, string> = {};
          if (token && !token.startsWith('httpOnly_')) {
            headers.Authorization = `Bearer ${token}`;
          }
          const res = await fetch(`${getApiBaseUrl()}/api/audit-logs?${params.toString()}`, {
            method: 'GET',
            credentials: 'include',
            headers,
          });
          if (res.ok) {
            const payload = await res.json();
            if (Array.isArray(payload?.logs)) {
              exportSource = payload.logs;
            }
          }
        } catch {
          // Fallback silencioso a los registros visibles
        }
      }

      const headers = ['Fecha_Hora_PY', 'Accion', 'Entidad', 'Descripcion', 'Operador', 'Rol', 'Sucursal', 'IP_Address'];
      const rows = exportSource.map((l) => {
        const u = users.find((usr) => usr.id === l.userId);
        const b = branches.find((br) => br.id === l.branchId);
        const formattedPy = new Date(l.createdAt).toLocaleString('es-PY', {
          timeZone: 'America/Asuncion',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        const operatorName = u
          ? `${u.firstName} ${u.lastName}`
          : (l as any).historicalUserName || 'Sistema';
        return [
          `"${formattedPy}"`,
          l.action,
          l.entity,
          `"${(l.description || '').replace(/"/g, '""')}"`,
          `"${operatorName}"`,
          u?.roleId || 'SISTEMA',
          `"${b?.name || 'Central'}"`,
          l.ipAddress || 'No registrada',
        ];
      });

      const csvContent = '\uFEFF' + [headers.join(';'), ...rows.map((r) => r.join(';'))].join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `Libro_Auditoria_ODONTOPRO_${getTodayAsuncionISO()}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } finally {
      setIsExportingCsv(false);
    }
  };

  // Get action color styling
  const getActionBadge = (action: string) => {
    switch (action) {
      case 'READ_SENSITIVE':
        return 'bg-purple-100 text-purple-800 border-purple-300';
      case 'CREATE':
        return 'bg-emerald-100 text-emerald-800 border-emerald-300';
      case 'UPDATE':
      case 'UPDATE_SETTINGS':
      case 'UPDATE_CHAIRS':
      case 'STATUS_CHANGE':
        return 'bg-amber-100 text-amber-800 border-amber-300';
      case 'DELETE':
      case 'PAYMENT_ANNUL':
        return 'bg-rose-100 text-rose-800 border-rose-300';
      case 'LOGIN':
        return 'bg-blue-100 text-blue-800 border-blue-300';
      case 'CASH_MOVEMENT':
      case 'CLOSE_CASH_REGISTER':
        return 'bg-indigo-100 text-indigo-800 border-indigo-300';
      default:
        return 'bg-slate-100 text-slate-800 border-slate-300';
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="bg-white rounded-3xl p-6 border border-slate-200 shadow-xs space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="h-12 w-12 rounded-2xl bg-slate-900 text-white flex items-center justify-center font-bold shadow-sm">
              <ShieldAlert className="h-6 w-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900 tracking-tight">
                  Auditoría, Trazabilidad & Compliance Sanitario
                </h2>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-purple-100 text-purple-800 border border-purple-300">
                  Ley N° 1682/01 MSPBS
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Libro inmutable de eventos, trazabilidad de datos médicos sensibles, IPs paraguayas y control de cambios
              </p>
            </div>
          </div>

          <div className="flex items-center flex-wrap gap-2">
            <button
              onClick={handleExportCSV}
              disabled={isExportingCsv}
              className="px-3 py-2 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 border border-slate-200 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{isExportingCsv ? 'Exportando...' : 'Exportar Libro CSV'}</span>
            </button>

            <button
              onClick={() =>
                printCleanDocument({
                  title: buildCleanPrintDocumentTitle('Registro_Auditoria', getTodayAsuncionISO()),
                  pageSize: 'auto',
                })
              }
              className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors shadow-xs"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>Imprimir Registro</span>
            </button>
          </div>
        </div>

        {/* Legal Regulatory Compliance Banner */}
        <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl text-xs text-slate-700 flex items-start gap-3">
          <Lock className="h-4 w-4 text-slate-600 shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            <strong className="text-slate-900">Custodia de Historias Clínicas (Resolución MSPBS N° 845):</strong> Toda consulta o modificación a fichas médicas, odontogramas y recetas odontológicas queda asentada de forma permanente con identificación del profesional colegiado, dirección IP de origen, estampilla de tiempo y detalle antes/después.
          </div>
        </div>

        {/* Barra unificada de búsqueda, filtros y rango de fechas */}
        <ListFilterBar
          searchValue={searchTerm}
          onSearchChange={setSearchTerm}
          searchPlaceholder="Buscar por IP, usuario, cédula, acción, entidad o descripción..."
          filters={[
            {
              id: 'audit-action',
              label: 'Acción',
              value: selectedAction,
              onChange: setSelectedAction,
              options: [
                { value: 'ALL', label: `Todas las acciones (${totalMatching})` },
                { value: 'READ_SENSITIVE', label: 'Lectura Sensible (MSPBS)' },
                { value: 'CREATE', label: 'Creación (CREATE)' },
                { value: 'UPDATE', label: 'Modificación (UPDATE)' },
                { value: 'DELETE', label: 'Eliminación / Baja (DELETE)' },
                { value: 'PAYMENT_ANNUL', label: 'Anulación de Cobro' },
                { value: 'STATUS_CHANGE', label: 'Cambio de Estado' },
                { value: 'LOGIN', label: 'Acceso / Login (LOGIN)' },
                { value: 'CASH_MOVEMENT', label: 'Movimiento de Caja' },
                { value: 'CLOSE_CASH_REGISTER', label: 'Cierre de Caja' },
                { value: 'UPDATE_CHAIRS', label: 'Sillones Odontológicos' },
                { value: 'UPDATE_SETTINGS', label: 'Parámetros de Sucursal' },
              ],
            },
            {
              id: 'audit-entity',
              label: 'Entidad',
              value: selectedEntity,
              onChange: setSelectedEntity,
              options: [
                { value: 'ALL', label: 'Todas las entidades' },
                { value: 'SERVICE', label: 'Catálogo de Servicios' },
                { value: 'TREATMENT', label: 'Tratamientos' },
                { value: 'CLINICAL_RECORD', label: 'Fichas Clínicas' },
                { value: 'ODONTOGRAM', label: 'Odontogramas' },
                { value: 'PATIENT', label: 'Pacientes' },
                { value: 'QUOTE', label: 'Presupuestos' },
                { value: 'PAYMENT', label: 'Pagos / Recibos' },
                { value: 'CASH_REGISTER', label: 'Caja Diaria' },
                { value: 'APPOINTMENT', label: 'Citas / Agenda' },
                { value: 'EMPLOYEE', label: 'Personal / Nómina' },
                { value: 'PAYROLL_SETTLEMENT', label: 'Liquidaciones' },
                { value: 'STAFF_PAYMENT', label: 'Pagos al Personal' },
                { value: 'BRANCH', label: 'Sucursales' },
                { value: 'ORGANIZATION', label: 'Organización' },
                { value: 'USER', label: 'Usuarios / Roles' },
              ],
            },
            {
              id: 'audit-branch',
              label: 'Sucursal',
              value: selectedBranchId,
              allValue: '',
              onChange: setSelectedBranchId,
              options: [
                { value: '', label: 'Todas las sucursales' },
                ...branches.map((b) => ({ value: b.id, label: b.name })),
              ],
            },
          ]}
          dateRange={{
            from: dateFrom,
            to: dateTo,
            onFromChange: setDateFrom,
            onToChange: setDateTo,
          }}
          filteredCount={totalMatching}
          totalCount={isServerPaginated ? Math.max(totalMatching, localLogs.length) : localLogs.length}
          itemLabel="eventos"
          hasActiveFilters={hasActiveFilters}
          onClearFilters={handleClearFilters}
        />
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-medium">Total de Eventos Auditados</span>
            <div className="p-2 rounded-xl bg-slate-100 text-slate-700">
              <FileText className="h-4 w-4" />
            </div>
          </div>
          <div className="text-2xl font-bold text-slate-900">{totalMatching}</div>
          <div className="text-[11px] text-slate-500 mt-1">Registro inmutable con fecha y hora (PY)</div>
        </div>

        <div className="bg-white rounded-3xl p-5 border border-purple-200 bg-purple-50/40 shadow-xs">
          <div className="flex items-center justify-between text-purple-700 mb-2">
            <span className="text-xs font-bold">Accesos Médicos Sensibles</span>
            <div className="p-2 rounded-xl bg-purple-600 text-white">
              <Stethoscope className="h-4 w-4" />
            </div>
          </div>
          <div className="text-2xl font-black text-purple-900">{sensitiveAccessesCount}</div>
          <div className="text-[11px] text-purple-700 font-medium mt-1">
            Lectura de historias y antecedentes
          </div>
        </div>

        <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-medium">Operaciones Financieras / Caja</span>
            <div className="p-2 rounded-xl bg-emerald-50 text-emerald-600">
              <CheckCircle2 className="h-4 w-4" />
            </div>
          </div>
          <div className="text-2xl font-bold text-emerald-700">{financialOperationsCount}</div>
          <div className="text-[11px] text-emerald-600 font-medium mt-1">
            Cobros, arqueos y comprobantes
          </div>
        </div>

        <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-medium">Direcciones IP Monitoreadas</span>
            <div className="p-2 rounded-xl bg-blue-50 text-blue-600">
              <Globe className="h-4 w-4" />
            </div>
          </div>
          <div className="text-2xl font-bold text-slate-900">{uniqueIpsCount} IPs</div>
          <div className="text-[11px] text-slate-500 mt-1">Red local y proveedores PY</div>
        </div>
      </div>

      {/* Audit Logs Table */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-4 sm:p-6 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-bold text-slate-900">
              Libro Cronológico de Auditoría
            </h4>
            <p className="text-xs text-slate-500 mt-0.5">
              Mostrando {displayedLogs.length} de {totalMatching} registros
              {isServerPaginated ? ' (consulta paginada en servidor)' : ''}
            </p>
          </div>
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <button
              onClick={fetchAuditPage}
              disabled={isLoadingServer}
              className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition-colors"
              title="Actualizar registros desde el servidor"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoadingServer ? 'animate-spin' : ''}`} />
              <span>Actualizar</span>
            </button>
            <span className="px-3 py-1 bg-slate-100 text-slate-700 rounded-full text-xs font-semibold">
              {selectedAction === 'ALL' ? 'Todos los tipos' : selectedAction}
            </span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50/80 text-slate-600 font-semibold border-b border-slate-200">
                <th className="py-3.5 px-4">Fecha & Hora (PY)</th>
                <th className="py-3.5 px-4">Acción</th>
                <th className="py-3.5 px-4">Entidad</th>
                <th className="py-3.5 px-4">Descripción del Evento</th>
                <th className="py-3.5 px-4">Operador / Rol</th>
                <th className="py-3.5 px-4">IP & Sucursal</th>
                <th className="py-3.5 px-4 text-center">Trazabilidad</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {displayedLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    No se encontraron registros de auditoría que coincidan con los filtros aplicados.
                  </td>
                </tr>
              ) : (
                displayedLogs.map((log) => {
                  const user = users.find((u) => u.id === log.userId);
                  const branch = branches.find((b) => b.id === log.branchId);
                  const isSensitive = log.action === 'READ_SENSITIVE' || log.entity === 'CLINICAL_RECORD';

                  return (
                    <tr
                      key={log.id}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        isSensitive ? 'bg-purple-50/30' : ''
                      }`}
                    >
                      <td className="py-3.5 px-4 text-slate-500 whitespace-nowrap">
                        <div className="font-medium text-slate-900">
                          {new Date(log.createdAt).toLocaleDateString('es-PY', {
                            timeZone: 'America/Asuncion',
                            day: '2-digit',
                            month: '2-digit',
                            year: 'numeric',
                          })}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono">
                          {new Date(log.createdAt).toLocaleTimeString('es-PY', {
                            timeZone: 'America/Asuncion',
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-1 rounded-full text-[10px] font-bold border ${getActionBadge(
                            log.action
                          )}`}
                        >
                          {log.action}
                        </span>
                      </td>

                      <td className="py-3.5 px-4 text-slate-700 font-semibold whitespace-nowrap">
                        {log.entity}
                      </td>

                      <td className="py-3.5 px-4 text-slate-800 font-medium max-w-md">
                        <p className="line-clamp-2">{log.description}</p>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="font-semibold text-slate-900">
                          {user
                            ? `${user.firstName} ${user.lastName}`
                            : (log as any).historicalUserName || 'Sistema Central'}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {user ? `Rol: ${user.roleId}` : 'Tarea Automática'}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap text-slate-500">
                        <div className="font-mono text-[11px] text-slate-800">{log.ipAddress || 'No registrada'}</div>
                        <div className="text-[11px] text-slate-400">{branch?.name || 'Sede Central'}</div>
                      </td>

                      <td className="py-3.5 px-4 text-center whitespace-nowrap">
                        <button
                          onClick={() => setSelectedLogForDetail(log)}
                          className="px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition-colors shadow-2xs"
                        >
                          <Eye className="h-3.5 w-3.5 text-teal-600" />
                          <span>Inspeccionar</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Controls (25 / 50 por vista) */}
        {totalMatching > 0 && (
          <div className="p-3 border-t border-slate-100">
            <ListPagination
              currentPage={currentPage}
              totalPages={totalPages}
              totalItems={totalMatching}
              pageSize={pageSize}
              startIndex={startIndex}
              endIndex={endIndex}
              onPageChange={(nextPage) => setOffset((nextPage - 1) * pageSize)}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setOffset(0);
              }}
              itemLabel="eventos"
            />
          </div>
        )}
      </div>

      {/* Inspector Detail Modal */}
      {selectedLogForDetail && (
        <AuditLogDetailModal
          log={selectedLogForDetail}
          onClose={() => setSelectedLogForDetail(null)}
        />
      )}
    </div>
  );
};
