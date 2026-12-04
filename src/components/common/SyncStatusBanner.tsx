import React, { useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw, Trash2, Info, X, CloudUpload } from 'lucide-react';
import { dbStore, SyncStatusSummary } from '../../db/inMemoryStore.ts';

export const SyncStatusBanner: React.FC = () => {
  const [status, setStatus] = useState<SyncStatusSummary>(() => dbStore.getSyncStatus());
  const [retryingId, setRetryingId] = useState<string | null>(null);

  useEffect(() => {
    const syncState = () => setStatus(dbStore.getSyncStatus());
    syncState();
    return dbStore.subscribe(syncState);
  }, []);

  const hasFailures = status.failedChanges.length > 0;
  const hasNotice = Boolean(status.orgSwitchNotice);
  const hasPending = status.pendingCount > 0;

  if (!hasFailures && !hasNotice && !hasPending) {
    return null;
  }

  const handleRetry = async (id?: string) => {
    setRetryingId(id || '__ALL__');
    try {
      await dbStore.retryFailedSync(id);
    } finally {
      setRetryingId(null);
    }
  };

  const handleDiscard = (id?: string) => {
    dbStore.discardFailedSync(id);
  };

  return (
    <div className="mb-4 space-y-2.5">
      {hasNotice && status.orgSwitchNotice && (
        <div
          role="status"
          className="px-4 py-3 bg-amber-50 border border-amber-200 rounded-2xl text-amber-900 text-xs sm:text-sm font-medium flex items-start justify-between gap-3 shadow-2xs"
        >
          <div className="flex items-start gap-2.5">
            <Info className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{status.orgSwitchNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => dbStore.dismissOrgSwitchNotice()}
            aria-label="Cerrar aviso"
            className="p-1 text-amber-700 hover:bg-amber-100 rounded-lg transition-colors shrink-0 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {hasPending && !hasFailures && (
        <div
          role="status"
          className="px-3.5 py-2 bg-slate-100 border border-slate-200 rounded-xl text-slate-700 text-xs font-medium flex items-center gap-2"
        >
          <CloudUpload className="h-4 w-4 text-teal-600 shrink-0" aria-hidden="true" />
          <span>
            {status.isSyncing
              ? `Guardando ${status.pendingCount} cambio(s) pendiente(s)...`
              : `${status.pendingCount} cambio(s) pendiente(s) de sincronizar${
                  status.retryAttempt > 0
                    ? ` (reintento ${status.retryAttempt}/${status.maxRetries})`
                    : ''
                }.`}
          </span>
        </div>
      )}

      {hasFailures && (
        <div
          role="alert"
          className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-rose-900 shadow-2xs space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <p className="text-xs sm:text-sm font-bold text-rose-900">
                  {status.failedChanges.length === 1
                    ? '1 cambio pendiente con error de sincronización'
                    : `${status.failedChanges.length} cambios pendientes con error de sincronización`}
                </p>
                <p className="text-[11px] sm:text-xs text-rose-700">
                  Los demás cambios válidos siguen guardándose normalmente. Puede reintentar o descartar cada cambio afectado.
                </p>
              </div>
            </div>

            {status.failedChanges.length > 1 && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleRetry()}
                  disabled={retryingId !== null}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${retryingId === '__ALL__' ? 'animate-spin' : ''}`} />
                  <span>Reintentar todos</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDiscard()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-rose-100 border border-rose-300 text-rose-800 text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Descartar todos</span>
                </button>
              </div>
            )}
          </div>

          <ul className="space-y-2">
            {status.failedChanges.map((item) => (
              <li
                key={item.id}
                className="bg-white/90 border border-rose-200 rounded-xl px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                    <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 text-[11px] font-bold">
                      {item.module}
                    </span>
                    <span className="text-[11px] font-mono text-slate-500">
                      {item.code}
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm text-slate-800 font-medium break-words">
                    {item.message}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {item.retryable && (
                    <button
                      type="button"
                      onClick={() => void handleRetry(item.id)}
                      disabled={retryingId !== null}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${retryingId === item.id ? 'animate-spin' : ''}`}
                      />
                      <span>Reintentar</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleDiscard(item.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Descartar</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
