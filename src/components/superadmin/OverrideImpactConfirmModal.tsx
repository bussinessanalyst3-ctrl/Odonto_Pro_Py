import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Layers,
  ShieldAlert,
  X,
  XCircle,
} from 'lucide-react';

export interface OverrideFieldDiffView {
  field: string;
  label: string;
  before: any;
  after: any;
  format?: 'currency' | 'status' | 'date' | 'text' | 'number';
}

export interface OverrideAffectedModuleView {
  module: string;
  entity: string;
  entityId: string;
  label: string;
  summary: string;
  before: Record<string, any>;
  after: Record<string, any>;
}

export interface OverridePreviewPayload {
  canCommit: boolean;
  blockingErrors: string[];
  warnings: string[];
  entityType: 'cash_register' | 'payment' | 'quote' | 'treatment';
  entityId: string;
  organizationId: string;
  branchId: string | null;
  recordLabel: string;
  fieldDiffs: OverrideFieldDiffView[];
  affectedModules: OverrideAffectedModuleView[];
}

interface OverrideImpactConfirmModalProps {
  preview: OverridePreviewPayload;
  submitting: boolean;
  submitError: string | null;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}

function formatDiffValue(val: any, format?: OverrideFieldDiffView['format']): string {
  if (val === null || val === undefined || val === '') return '—';
  if (format === 'currency') {
    const n = Number(val);
    if (Number.isFinite(n)) return `₲ ${Math.round(n).toLocaleString('es-PY')}`;
  }
  if (format === 'date') {
    try {
      const str = String(val);
      if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
      const d = new Date(str);
      if (!Number.isNaN(d.getTime())) {
        return d.toLocaleString('es-PY', {
          timeZone: 'America/Asuncion',
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        });
      }
    } catch {
      return String(val);
    }
  }
  return String(val);
}

export const OverrideImpactConfirmModal: React.FC<OverrideImpactConfirmModalProps> = ({
  preview,
  submitting,
  submitError,
  onClose,
  onConfirm,
}) => {
  const [reason, setReason] = useState('');
  const trimmedReason = reason.trim();
  const reasonValid = trimmedReason.length >= 10;
  const canSubmit = preview.canCommit && preview.blockingErrors.length === 0 && reasonValid && !submitting;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="override-impact-title"
    >
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span>Confirmación de Impacto</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{preview.entityId.slice(0, 8)}</span>
            </div>
            <h3 id="override-impact-title" className="text-base sm:text-lg font-bold text-slate-900 mt-0.5 truncate">
              {preview.recordLabel}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Cerrar confirmación"
            className="p-2 min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* Errores bloqueantes */}
          {preview.blockingErrors.length > 0 && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-bold text-rose-800">
                <XCircle className="h-4 w-4 shrink-0" />
                <span>No es posible aplicar este cambio</span>
              </div>
              <ul className="list-disc pl-5 text-xs sm:text-sm text-rose-700 space-y-1">
                {preview.blockingErrors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Advertencias operativas */}
          {preview.warnings.length > 0 && (
            <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-4 space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-bold text-amber-900">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                <span>Advertencias de integridad</span>
              </div>
              <ul className="list-disc pl-5 text-xs sm:text-sm text-amber-800 space-y-1">
                {preview.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Tabla comparativa Valor Anterior vs Valor Nuevo */}
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
              Comparativa de cambios ({preview.fieldDiffs.length})
            </h4>
            {preview.fieldDiffs.length === 0 ? (
              <p className="text-xs text-slate-500 py-3">No hay campos modificados.</p>
            ) : (
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <table className="w-full text-left border-collapse text-xs sm:text-sm">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-xs">
                      <th className="py-2.5 px-3 font-semibold">Campo</th>
                      <th className="py-2.5 px-3 font-semibold">Valor anterior</th>
                      <th className="py-2.5 px-3 font-semibold">Valor nuevo</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {preview.fieldDiffs.map((diff) => (
                      <tr key={diff.field}>
                        <td className="py-2.5 px-3 font-medium text-slate-800">{diff.label}</td>
                        <td className="py-2.5 px-3 text-slate-500 font-mono tabular-nums break-words">
                          {formatDiffValue(diff.before, diff.format)}
                        </td>
                        <td className="py-2.5 px-3 text-teal-800 font-semibold font-mono tabular-nums break-words">
                          {formatDiffValue(diff.after, diff.format)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Módulos vinculados que se recalcularán automáticamente */}
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
              <Layers className="h-3.5 w-3.5 text-teal-600" />
              <span>Recálculo en cascada ({preview.affectedModules.length} entidad/es dependiente/s)</span>
            </div>
            {preview.affectedModules.length === 0 ? (
              <p className="text-xs text-slate-500 border border-slate-200 rounded-lg px-3 py-2.5 bg-slate-50">
                Esta edición actualiza únicamente el registro seleccionado y su entrada de auditoría.
              </p>
            ) : (
              <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                {preview.affectedModules.map((mod, idx) => (
                  <div key={`${mod.entity}-${mod.entityId}-${idx}`} className="p-3 flex flex-col gap-1">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-900">
                        {mod.module} <span className="text-slate-400 font-normal">·</span> {mod.label}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">{mod.entityId.slice(0, 8)}</span>
                    </div>
                    <p className="text-xs text-slate-700 font-mono tabular-nums">{mod.summary}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Motivo de auditoría obligatorio */}
          {preview.blockingErrors.length === 0 && (
            <div className="space-y-1.5">
              <label htmlFor="override-audit-reason" className="block text-xs font-semibold text-slate-800">
                Motivo obligatorio de auditoría inmutable *
              </label>
              <textarea
                id="override-audit-reason"
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Explique la causa operativa o contable de esta corrección (mínimo 10 caracteres)..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
              />
              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span>Se guardará snapshot JSON antes/después, usuario, fecha y motivo en audit_logs.</span>
                <span className={`font-mono tabular-nums ${reasonValid ? 'text-emerald-700 font-semibold' : 'text-amber-700'}`}>
                  {trimmedReason.length}/10 mín.
                </span>
              </div>
            </div>
          )}

          {submitError && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 shrink-0 text-rose-600" />
              <span>{submitError}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 min-h-[42px] rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => onConfirm(trimmedReason)}
            className="inline-flex items-center gap-2 px-4 py-2 min-h-[42px] rounded-lg bg-teal-600 hover:bg-teal-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <CheckCircle2 className="h-4 w-4" />
            <span>{submitting ? 'Aplicando transacción...' : 'Confirmar y aplicar cambio'}</span>
            {!submitting && <ArrowRight className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </div>
  );
};
