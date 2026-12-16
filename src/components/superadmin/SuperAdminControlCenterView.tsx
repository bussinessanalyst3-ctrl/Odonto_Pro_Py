import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  FileSearch,
  RefreshCw,
  Search,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../../auth/authContext.tsx';
import { getApiBaseUrl } from '../../config/apiConfig.ts';
import { SuperAdminOverrideWorkspace } from './SuperAdminOverrideWorkspace.tsx';

type ControlTab = 'monitoring' | 'override' | 'audit';

interface SuperAdminControlCenterViewProps {
  onBackToApp?: () => void;
  embedded?: boolean;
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
      second: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatUptime(secs: number): string {
  const s = Math.max(0, Math.floor(secs || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

function sourceLabel(src: string): string {
  switch (src) {
    case 'chunk':
      return 'Chunk JS/Deploy';
    case 'frontend':
      return 'UI Frontend';
    case 'backend':
      return 'API Backend';
    case 'database':
      return 'Base de Datos';
    case 'conflict':
      return 'Conflicto 409/422';
    default:
      return src;
  }
}

export const SuperAdminControlCenterView: React.FC<SuperAdminControlCenterViewProps> = ({
  onBackToApp,
  embedded = false,
}) => {
  const { session } = useAuth();
  const [activeTab, setActiveTab] = useState<ControlTab>('monitoring');

  // Monitoreo general
  const [monitoring, setMonitoring] = useState<any | null>(null);
  const [monitoringLoading, setMonitoringLoading] = useState<boolean>(true);
  const [monitoringError, setMonitoringError] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [moduleFilter, setModuleFilter] = useState<string>('all');
  const [errorSearch, setErrorSearch] = useState<string>('');
  const [expandedErrorId, setExpandedErrorId] = useState<string | null>(null);

  // Auditoría inmutable
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditOrgs, setAuditOrgs] = useState<Array<{ id: string; name: string }>>([]);
  const [auditOnlyOverrides, setAuditOnlyOverrides] = useState<boolean>(true);
  const [auditOrgFilter, setAuditOrgFilter] = useState<string>('ALL');
  const [auditSearch, setAuditSearch] = useState<string>('');
  const [auditLoading, setAuditLoading] = useState<boolean>(false);
  const [expandedAuditId, setExpandedAuditId] = useState<string | null>(null);

  const buildHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = {};
    if (session?.sessionToken && !session.sessionToken.startsWith('httpOnly_')) {
      headers.Authorization = `Bearer ${session.sessionToken}`;
    }
    return headers;
  }, [session?.sessionToken]);

  const fetchMonitoring = useCallback(
    async (fresh: boolean) => {
      setMonitoringLoading(true);
      setMonitoringError(null);
      try {
        const params = new URLSearchParams({
          source: sourceFilter,
          module: moduleFilter,
          limit: '120',
        });
        if (fresh) params.set('fresh', '1');
        if (errorSearch.trim()) params.set('search', errorSearch.trim());

        const res = await fetch(`${getApiBaseUrl()}/api/superadmin/monitoring?${params.toString()}`, {
          credentials: 'include',
          headers: buildHeaders(),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(body.error || `Error al consultar monitoreo (HTTP ${res.status}).`);
        }
        setMonitoring(body);
      } catch (err: any) {
        setMonitoringError(err?.message || 'No se pudo cargar el monitoreo del sistema.');
      } finally {
        setMonitoringLoading(false);
      }
    },
    [sourceFilter, moduleFilter, errorSearch, buildHeaders]
  );

  const fetchAudit = useCallback(async () => {
    setAuditLoading(true);
    try {
      const params = new URLSearchParams({
        onlyOverrides: auditOnlyOverrides ? '1' : '0',
        organizationId: auditOrgFilter,
        limit: '120',
      });
      if (auditSearch.trim()) params.set('search', auditSearch.trim());
      const res = await fetch(`${getApiBaseUrl()}/api/superadmin/audit?${params.toString()}`, {
        credentials: 'include',
        headers: buildHeaders(),
      });
      if (!res.ok) return;
      const body = await res.json();
      setAuditLogs(body.auditLogs || []);
      setAuditOrgs(body.organizations || []);
    } finally {
      setAuditLoading(false);
    }
  }, [auditOnlyOverrides, auditOrgFilter, auditSearch, buildHeaders]);

  useEffect(() => {
    if (activeTab === 'monitoring') {
      const t = window.setTimeout(() => void fetchMonitoring(false), 120);
      return () => window.clearTimeout(t);
    }
  }, [activeTab, fetchMonitoring]);

  useEffect(() => {
    if (activeTab === 'audit') {
      const t = window.setTimeout(() => void fetchAudit(), 120);
      return () => window.clearTimeout(t);
    }
  }, [activeTab, fetchAudit]);

  const health = monitoring?.health;

  return (
    <div className={embedded ? 'space-y-6' : 'min-h-screen bg-slate-50 text-slate-800'}>
      {/* Barra superior limpia cuando se abre en vista completa */}
      {!embedded && (
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="h-9 w-9 rounded-lg bg-teal-600 text-white flex items-center justify-center shrink-0">
                <ShieldCheck className="h-5 w-5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h1 className="text-sm sm:text-base font-bold text-slate-900 truncate">
                  Centro de Control SuperAdmin
                </h1>
                <p className="text-xs text-slate-500 truncate">
                  Monitoreo general, edición administrativa segura y auditoría inmutable
                </p>
              </div>
            </div>

            {onBackToApp && (
              <button
                type="button"
                onClick={onBackToApp}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ArrowLeft className="h-4 w-4" />
                <span>Volver a la clínica</span>
              </button>
            )}
          </div>
        </header>
      )}

      <div className={embedded ? 'space-y-5' : 'max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6'}>
        {/* Navegación segmentada de 3 secciones */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
            <button
              type="button"
              onClick={() => setActiveTab('monitoring')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-md text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'monitoring'
                  ? 'bg-white text-teal-800 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Activity className="h-4 w-4" />
              <span>Salud y Errores</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('override')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-md text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'override'
                  ? 'bg-white text-teal-800 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <SlidersHorizontal className="h-4 w-4" />
              <span>Edición Segura</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('audit')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-md text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'audit'
                  ? 'bg-white text-teal-800 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileSearch className="h-4 w-4" />
              <span>Auditoría Inmutable</span>
            </button>
          </div>

          {activeTab === 'monitoring' && (
            <button
              type="button"
              onClick={() => void fetchMonitoring(true)}
              disabled={monitoringLoading}
              className="inline-flex items-center gap-2 px-4 py-2 min-h-[40px] rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
            >
              <RefreshCw className={`h-4 w-4 ${monitoringLoading ? 'animate-spin' : ''}`} />
              <span>Actualizar estado</span>
            </button>
          )}
        </div>

        {/* ================================================================= */}
        {/* TAB 1: MONITOREO GENERAL Y REGISTRO CENTRALIZADO DE ERRORES        */}
        {/* ================================================================= */}
        {activeTab === 'monitoring' && (
          <div className="space-y-6">
            {monitoringError && (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs sm:text-sm text-rose-800 flex items-center gap-2">
                <XCircle className="h-4 w-4 shrink-0 text-rose-600" />
                <span>{monitoringError}</span>
              </div>
            )}

            {/* Indicadores clave de salud del sistema */}
            {health && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                      <Server className="h-4 w-4 text-teal-600" />
                      <span>Servidor de Aplicación</span>
                    </div>
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Operativo
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs pt-2 border-t border-slate-100">
                    <div>
                      <div className="text-slate-500">Uptime</div>
                      <div className="font-mono tabular-nums font-semibold text-slate-900">
                        {formatUptime(health.server.uptimeSec)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Memoria RSS</div>
                      <div className="font-mono tabular-nums font-semibold text-slate-900">
                        {health.server.memory.rssMb} MB
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Versión</div>
                      <div className="font-mono text-slate-700 truncate">{health.server.version || 'local'}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">Almacenamiento</div>
                      <div className="font-medium text-slate-800">
                        {monitoring?.storageMode === 'postgres+memory' ? 'Supabase + RAM' : 'Memoria'}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                      <Database className="h-4 w-4 text-teal-600" />
                      <span>Base de Datos</span>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-semibold ${
                        health.database.status === 'red'
                          ? 'text-rose-700'
                          : health.database.status === 'yellow'
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                      }`}
                    >
                      {health.database.status === 'red' ? (
                        <XCircle className="h-3.5 w-3.5" />
                      ) : health.database.status === 'yellow' ? (
                        <AlertTriangle className="h-3.5 w-3.5" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      {health.database.status === 'green'
                        ? 'Conectada'
                        : health.database.status === 'yellow'
                          ? health.database.mode === 'local-fallback'
                            ? 'Modo local'
                            : 'Lenta'
                          : 'Sin conexión'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs pt-2 border-t border-slate-100">
                    <div>
                      <div className="text-slate-500">Latencia SELECT 1</div>
                      <div className="font-mono tabular-nums font-semibold text-slate-900">
                        {health.database.latencyMs !== null ? `${health.database.latencyMs} ms` : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Motor</div>
                      <div className="font-semibold text-slate-800">
                        {health.database.mode === 'postgres' ? 'PostgreSQL' : 'Local fallback'}
                      </div>
                    </div>
                    <div className="col-span-2 text-[11px] text-slate-500 truncate">
                      {health.database.errorMessage || 'Consulta de salud completada correctamente.'}
                    </div>
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                      <Activity className="h-4 w-4 text-teal-600" />
                      <span>Errores y Overrides</span>
                    </div>
                    <span className="text-xs font-mono tabular-nums font-semibold text-slate-700">
                      24 h: {health.summary.totalErrors24h} error(es)
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs pt-2 border-t border-slate-100">
                    <div>
                      <div className="text-slate-500">Errores registrados</div>
                      <div className="font-mono tabular-nums font-semibold text-slate-900">
                        {monitoring?.stats?.totalPersistedErrors ?? 0}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Errores de Chunks</div>
                      <div className="font-mono tabular-nums font-semibold text-amber-700">
                        {monitoring?.stats?.totalChunkErrors ?? 0}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Overrides aplicados</div>
                      <div className="font-mono tabular-nums font-semibold text-teal-700">
                        {monitoring?.stats?.totalOverrides ?? 0}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Clínicas activas</div>
                      <div className="font-mono tabular-nums font-semibold text-slate-900">
                        {monitoring?.stats?.organizationsCount ?? 1}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Registro centralizado de errores */}
            <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                <div>
                  <h2 className="text-sm sm:text-base font-bold text-slate-900">
                    Registro Centralizado de Errores ({(monitoring?.errors || []).length})
                  </h2>
                  <p className="text-xs text-slate-500">
                    Captura fallos de chunks JS, errores de UI, excepciones HTTP 5xx y caídas de BD con stack trace sanitizado.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Filtrar por origen"
                    value={sourceFilter}
                    onChange={(e) => setSourceFilter(e.target.value)}
                    className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg"
                  >
                    <option value="all">Todos los orígenes</option>
                    <option value="chunk">Chunks JS / Deploy</option>
                    <option value="frontend">UI Frontend</option>
                    <option value="backend">API Backend (5xx)</option>
                    <option value="database">Base de Datos</option>
                    <option value="conflict">Conflictos 409/422</option>
                  </select>

                  <select
                    aria-label="Filtrar por módulo"
                    value={moduleFilter}
                    onChange={(e) => setModuleFilter(e.target.value)}
                    className="min-h-[38px] px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg"
                  >
                    <option value="all">Todos los módulos</option>
                    {(health?.modules || []).map((m: any) => (
                      <option key={m.id} value={m.id}>
                        {m.label} ({m.errors24h})
                      </option>
                    ))}
                  </select>

                  <div className="relative min-w-[180px]">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={errorSearch}
                      onChange={(e) => setErrorSearch(e.target.value)}
                      placeholder="Buscar mensaje o ruta..."
                      className="w-full min-h-[38px] pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>
              </div>

              {(monitoring?.errors || []).length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
                  Sin errores registrados para los filtros actuales.
                </div>
              ) : (
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-[460px] overflow-y-auto">
                  {(monitoring?.errors || []).map((ev: any) => {
                    const isOpen = expandedErrorId === ev.id;
                    return (
                      <div key={ev.id} className="p-3.5 text-xs space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span
                              className={`font-semibold ${
                                ev.source === 'conflict'
                                  ? 'text-amber-700'
                                  : ev.source === 'chunk'
                                    ? 'text-teal-700'
                                    : 'text-rose-700'
                              }`}
                            >
                              {sourceLabel(ev.source)}
                            </span>
                            <span className="text-slate-300" aria-hidden="true">·</span>
                            <span className="font-semibold text-slate-800">{ev.module}</span>
                            <span className="text-slate-300" aria-hidden="true">·</span>
                            <span className="font-mono text-slate-600">
                              {ev.method} {ev.route} ({ev.statusCode})
                            </span>
                            {ev.userName && (
                              <>
                                <span className="text-slate-300" aria-hidden="true">·</span>
                                <span className="text-slate-600">Usuario: {ev.userName}</span>
                              </>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="font-mono tabular-nums text-[11px] text-slate-500">
                              {formatAsuncionDateTime(ev.timestamp)}
                            </span>
                            {ev.stackTrace && (
                              <button
                                type="button"
                                onClick={() => setExpandedErrorId(isOpen ? null : ev.id)}
                                className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 hover:underline cursor-pointer"
                              >
                                <span>{isOpen ? 'Ocultar traza' : 'Ver stack'}</span>
                                {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="text-slate-900 font-medium break-words">{ev.message}</p>
                        {isOpen && ev.stackTrace && (
                          <pre className="mt-2 p-3 rounded-lg bg-slate-950 text-slate-100 text-[11px] font-mono overflow-x-auto whitespace-pre-wrap">
                            {ev.stackTrace}
                          </pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {health?.summary?.retentionNote && (
                <p className="text-[11px] text-slate-500">{health.summary.retentionNote}</p>
              )}
            </section>

            {/* Actividad crítica reciente del sistema */}
            <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3">
              <div>
                <h2 className="text-sm sm:text-base font-bold text-slate-900">
                  Actividad Crítica Global ({(monitoring?.recentCriticalActivity || []).length})
                </h2>
                <p className="text-xs text-slate-500">
                  Aperturas/cierres de caja, anulaciones, bloqueos por caja cerrada y overrides administrativos recientes.
                </p>
              </div>
              {(monitoring?.recentCriticalActivity || []).length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
                  Aún no se registran eventos críticos en auditoría.
                </div>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <th className="py-2 px-3 font-semibold">Fecha (PY)</th>
                        <th className="py-2 px-3 font-semibold">Acción</th>
                        <th className="py-2 px-3 font-semibold">Clínica / Usuario</th>
                        <th className="py-2 px-3 font-semibold">Detalle / Motivo</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(monitoring?.recentCriticalActivity || []).slice(0, 20).map((act: any) => (
                        <tr key={act.id} className="hover:bg-slate-50/70">
                          <td className="py-2 px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                            {formatAsuncionDateTime(act.createdAt)}
                          </td>
                          <td className="py-2 px-3 font-mono font-semibold text-slate-800 whitespace-nowrap">
                            {act.action}
                          </td>
                          <td className="py-2 px-3 text-slate-600">
                            {act.organizationName} · {act.userName}
                          </td>
                          <td className="py-2 px-3 text-slate-700 break-words max-w-md">
                            {act.reason || `${act.entity} ${String(act.entityId || '').slice(0, 8)}`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 2: EDICIÓN ADMINISTRATIVA SEGURA ("OVERRIDE CONTROLADO")       */}
        {/* ================================================================= */}
        {activeTab === 'override' && (
          <SuperAdminOverrideWorkspace
            onOverrideCommitted={() => {
              void fetchMonitoring(false);
              void fetchAudit();
            }}
          />
        )}

        {/* ================================================================= */}
        {/* TAB 3: AUDITORÍA INMUTABLE CON SNAPSHOTS ANTES / DESPUÉS           */}
        {/* ================================================================= */}
        {activeTab === 'audit' && (
          <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <div>
                <h2 className="text-sm sm:text-base font-bold text-slate-900">
                  Auditoría Inmutable de Cambios ({auditLogs.length})
                </h2>
                <p className="text-xs text-slate-500">
                  Cada override registra usuario administrador, fecha exacta, motivo obligatorio y snapshot JSON antes/después.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-2 px-3 py-2 min-h-[38px] rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={auditOnlyOverrides}
                    onChange={(e) => setAuditOnlyOverrides(e.target.checked)}
                    className="accent-teal-600"
                  />
                  <span>Solo Overrides SuperAdmin</span>
                </label>
                {auditOrgs.length > 1 && (
                  <select
                    aria-label="Filtrar auditoría por clínica"
                    value={auditOrgFilter}
                    onChange={(e) => setAuditOrgFilter(e.target.value)}
                    className="min-h-[38px] px-3 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg"
                  >
                    <option value="ALL">Todas las clínicas</option>
                    {auditOrgs.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                )}
                <div className="relative min-w-[190px]">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={auditSearch}
                    onChange={(e) => setAuditSearch(e.target.value)}
                    placeholder="Buscar motivo, ID o usuario..."
                    className="w-full min-h-[38px] pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
            </div>

            {auditLoading ? (
              <div className="py-8 text-center text-xs text-slate-500">Consultando auditoría...</div>
            ) : auditLogs.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
                No hay registros de auditoría para este filtro.
              </div>
            ) : (
              <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                {auditLogs.map((log) => {
                  const expanded = expandedAuditId === log.id;
                  return (
                    <div key={log.id} className="p-3.5 text-xs space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-mono font-bold text-teal-800">{log.action}</span>
                          <span className="text-slate-300" aria-hidden="true">·</span>
                          <span className="font-semibold text-slate-800">{log.entity}</span>
                          <span className="font-mono text-slate-500">{String(log.entityId || '').slice(0, 8)}</span>
                          <span className="text-slate-300" aria-hidden="true">·</span>
                          <span className="text-slate-600">{log.organizationName}</span>
                          <span className="text-slate-300" aria-hidden="true">·</span>
                          <span className="text-slate-700 font-medium">{log.userName}</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono tabular-nums text-[11px] text-slate-500">
                            {formatAsuncionDateTime(log.createdAt)}
                          </span>
                          <button
                            type="button"
                            onClick={() => setExpandedAuditId(expanded ? null : log.id)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 hover:underline cursor-pointer"
                          >
                            <span>{expanded ? 'Ocultar snapshot' : 'Ver snapshot JSON'}</span>
                            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                          </button>
                        </div>
                      </div>

                      {log.reason && (
                        <p className="text-slate-800">
                          <span className="text-slate-500 font-medium">Motivo:</span> {log.reason}
                        </p>
                      )}

                      {expanded && (
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-2">
                          <div>
                            <div className="text-[11px] font-semibold text-slate-500 mb-1">Estado anterior (oldValues)</div>
                            <pre className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[11px] font-mono overflow-x-auto max-h-64">
                              {JSON.stringify(log.oldValues ?? null, null, 2)}
                            </pre>
                          </div>
                          <div>
                            <div className="text-[11px] font-semibold text-slate-500 mb-1">Estado nuevo y cascada (newValues)</div>
                            <pre className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[11px] font-mono overflow-x-auto max-h-64">
                              {JSON.stringify(log.newValues ?? null, null, 2)}
                            </pre>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
};
