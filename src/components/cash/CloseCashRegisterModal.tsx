import React, { useEffect, useMemo, useState } from 'react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { hasBackendSession, postAuthoritativeAction } from '../../services/authoritativeApi.ts';
import { formatPYG } from '../../db/seeds/paraguay-catalogs.ts';
import { computeCashRegisterArqueo } from '../../utils/cashClosureArqueo.ts';
import {
  X,
  Lock,
  CheckCircle2,
  AlertTriangle,
  FileText,
} from 'lucide-react';

interface CloseCashRegisterModalProps {
  isOpen: boolean;
  onClose: () => void;
  cashRegisterId: string;
  onClosed?: (closedRegisterId: string, openReport: boolean) => void;
}

export const CloseCashRegisterModal: React.FC<CloseCashRegisterModalProps> = ({
  isOpen,
  onClose,
  cashRegisterId,
  onClosed,
}) => {
  const { session } = useAuth();
  const register = dbStore.getCashRegisters().find((cr) => cr.id === cashRegisterId);
  const movements = register ? dbStore.getCashMovements(cashRegisterId) : [];

  const baseArqueo = useMemo(() => {
    return computeCashRegisterArqueo({
      openingAmount: register ? Number(register.openingAmount || 0) : 0,
      movements,
    });
  }, [register, movements]);

  const expectedCash = baseArqueo.expectedCashInDrawer;

  const [realCashCountInput, setRealCashCountInput] = useState<string>(
    String(Math.max(0, Math.round(expectedCash)))
  );
  const [closingNotes, setClosingNotes] = useState<string>(
    'Arqueo conforme. Efectivo y comprobantes conciliados al cierre de turno.'
  );
  const [openPdfAfterClose, setOpenPdfAfterClose] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen || !register) return;
    setRealCashCountInput(String(Math.max(0, Math.round(expectedCash))));
    setClosingNotes('Arqueo conforme. Efectivo y comprobantes conciliados al cierre de turno.');
    setOpenPdfAfterClose(true);
    setErrorMsg(null);
    setIsSubmitting(false);
  }, [isOpen, cashRegisterId, expectedCash, register]);

  if (!isOpen || !register) return null;

  const parsedRealCash = (() => {
    const trimmed = realCashCountInput.trim();
    if (trimmed === '') return 0;
    const n = Number(trimmed);
    return Number.isFinite(n) && Number.isInteger(n) && n >= 0 ? n : 0;
  })();

  const difference = parsedRealCash - expectedCash;
  const visibleMethodRows = baseArqueo.methods.filter((r) => r.key !== 'OTROS' || r.count > 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMsg(null);

    const trimmed = realCashCountInput.trim();
    const numericVal = Number(trimmed);
    if (trimmed === '' || !Number.isFinite(numericVal) || !Number.isInteger(numericVal) || numericVal < 0) {
      setErrorMsg('El conteo físico debe ser un número entero mayor o igual a ₲ 0 (sin decimales).');
      return;
    }

    setIsSubmitting(true);
    try {
      if (hasBackendSession()) {
        const result = await postAuthoritativeAction(`/api/cash-registers/${cashRegisterId}/close`, {
          closingAmountReal: numericVal,
          observations: closingNotes,
        });
        dbStore.applyAuthoritativeSync(
          {
            cashRegisters: [result.cashRegister],
            ...(result.auditLogs?.length ? { auditLogs: result.auditLogs } : {}),
          },
          result.stateVersion
        );
      } else {
        dbStore.closeCashRegister({
          cashRegisterId,
          closingAmountReal: numericVal,
          observations: closingNotes,
          actorUserId: session?.userId || dbStore.getUsers()[0]?.id,
        });
      }

      if (onClosed) onClosed(cashRegisterId, openPdfAfterClose);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error al cerrar la caja.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 overflow-y-auto">
      <div className="bg-white rounded-lg shadow-2xl border border-slate-200 max-w-2xl w-full my-6 overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="p-2 bg-teal-50 text-teal-700 border border-teal-200 rounded-md shrink-0">
              <Lock className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-slate-900">
                Arqueo Profesional y Cierre de Caja
              </h2>
              <p className="text-xs text-slate-500">
                Conciliación consolidada por medio de pago y conteo físico de efectivo
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
            aria-label="Cerrar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {errorMsg && (
          <div className="mx-6 mt-4 p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-md flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            <span>{errorMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="p-6 space-y-5 max-h-[82vh] overflow-y-auto">
          {/* Bloque A: Resumen Consolidado por Medio de Pago */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                1. Resumen Consolidado por Medio de Pago
              </h3>
              {baseArqueo.annulledCount > 0 && (
                <span className="text-[11px] text-rose-700 font-medium tabular-nums">
                  {baseArqueo.annulledCount} anulado{baseArqueo.annulledCount === 1 ? '' : 's'} excluidos
                </span>
              )}
            </div>

            <div className="border border-slate-200 rounded-md overflow-hidden">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2 px-3 text-left font-semibold">Medio de pago</th>
                    <th className="py-2 px-2.5 text-right font-semibold">Cant.</th>
                    <th className="py-2 px-3 text-right font-semibold">Ingresos</th>
                    <th className="py-2 px-3 text-right font-semibold">Egresos</th>
                    <th className="py-2 px-3 text-right font-semibold">Neto</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleMethodRows.map((row) => (
                    <tr key={row.key}>
                      <td className="py-2 px-3 font-medium text-slate-900">{row.label}</td>
                      <td className="py-2 px-2.5 text-right text-slate-500 tabular-nums">{row.count}</td>
                      <td className="py-2 px-3 text-right text-slate-700 tabular-nums">
                        {formatPYG(row.ingresos)}
                      </td>
                      <td className="py-2 px-3 text-right text-rose-700 tabular-nums">
                        {row.egresos > 0 ? `-${formatPYG(row.egresos)}` : formatPYG(0)}
                      </td>
                      <td className="py-2 px-3 text-right font-semibold text-slate-900 tabular-nums">
                        {row.neto < 0 ? `-${formatPYG(Math.abs(row.neto))}` : formatPYG(row.neto)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t border-slate-300 bg-slate-50 text-slate-900">
                  <tr>
                    <td className="py-2 px-3 font-semibold">Total recaudado neto del turno</td>
                    <td className="py-2 px-2.5 text-right font-semibold tabular-nums">
                      {baseArqueo.activeCount}
                    </td>
                    <td className="py-2 px-3 text-right font-semibold tabular-nums">
                      {formatPYG(baseArqueo.totalIngresosAllMethods)}
                    </td>
                    <td className="py-2 px-3 text-right font-semibold text-rose-700 tabular-nums">
                      {baseArqueo.totalEgresosAllMethods > 0
                        ? `-${formatPYG(baseArqueo.totalEgresosAllMethods)}`
                        : formatPYG(0)}
                    </td>
                    <td className="py-2 px-3 text-right font-bold tabular-nums">
                      {baseArqueo.totalNetoRecaudado < 0
                        ? `-${formatPYG(Math.abs(baseArqueo.totalNetoRecaudado))}`
                        : formatPYG(baseArqueo.totalNetoRecaudado)}
                    </td>
                  </tr>
                  <tr className="border-t border-slate-200 bg-white">
                    <td colSpan={4} className="py-2 px-3 text-slate-600">
                      (+) Fondo inicial de apertura
                    </td>
                    <td className="py-2 px-3 text-right font-semibold text-slate-900 tabular-nums">
                      {formatPYG(baseArqueo.openingAmount)}
                    </td>
                  </tr>
                  <tr className="border-t border-slate-300 bg-teal-50">
                    <td colSpan={4} className="py-2.5 px-3 font-bold text-teal-900">
                      Total General Consolidado del Cierre (Todos los medios + fondo)
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-teal-900 text-sm tabular-nums">
                      {formatPYG(baseArqueo.totalGeneralConsolidado)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          {/* Bloque B: Arqueo Físico de Efectivo en Cajón */}
          <div className="space-y-3 pt-1">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
              2. Arqueo Físico de Efectivo en Cajón
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-1.5 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>Fondo inicial:</span>
                  <span className="font-medium text-slate-900 tabular-nums">
                    {formatPYG(baseArqueo.openingAmount)}
                  </span>
                </div>
                <div className="flex justify-between text-emerald-700">
                  <span>(+) Ingresos en efectivo:</span>
                  <span className="font-medium tabular-nums">+{formatPYG(baseArqueo.cashIngresos)}</span>
                </div>
                <div className="flex justify-between text-rose-700">
                  <span>(-) Egresos en efectivo:</span>
                  <span className="font-medium tabular-nums">-{formatPYG(baseArqueo.cashEgresos)}</span>
                </div>
                <div className="pt-2 border-t border-slate-200 flex justify-between items-center">
                  <span className="font-semibold text-slate-900">Esperado en cajón:</span>
                  <span className="text-sm font-bold text-slate-900 tabular-nums">
                    {formatPYG(expectedCash)}
                  </span>
                </div>
              </div>

              <div className="space-y-2.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Efectivo físico contado (PYG) <span className="text-rose-600">*</span>
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 font-semibold text-sm">
                      ₲
                    </span>
                    <input
                      type="number"
                      step="1"
                      min="0"
                      inputMode="numeric"
                      required
                      value={realCashCountInput}
                      onChange={(e) => setRealCashCountInput(e.target.value)}
                      disabled={isSubmitting}
                      className="w-full pl-8 pr-3 py-2 text-base font-bold text-slate-900 tabular-nums bg-white border border-slate-300 rounded-md focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    Contado: {formatPYG(parsedRealCash)}
                  </p>
                </div>

                {/* Difference indicator */}
                <div
                  className={`p-3 rounded-md border text-xs flex items-center justify-between gap-2 ${
                    difference === 0
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : difference > 0
                        ? 'bg-amber-50 border-amber-200 text-amber-800'
                        : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {difference === 0 ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                    )}
                    <span className="font-semibold">
                      {difference === 0
                        ? 'Caja cuadrada'
                        : difference > 0
                          ? 'Sobrante en cajón'
                          : 'Faltante en cajón'}
                    </span>
                  </div>
                  <span className="font-bold tabular-nums whitespace-nowrap">
                    {difference > 0 ? '+' : ''}
                    {formatPYG(difference)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Observations */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Observaciones del cierre de caja
            </label>
            <textarea
              rows={2}
              value={closingNotes}
              onChange={(e) => setClosingNotes(e.target.value)}
              disabled={isSubmitting}
              placeholder="Justificación de diferencias o notas de conciliación..."
              className="w-full text-xs p-2.5 bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:border-teal-600"
            />
          </div>

          {/* Option to open PDF immediately */}
          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={openPdfAfterClose}
              onChange={(e) => setOpenPdfAfterClose(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-600"
            />
            <FileText className="h-3.5 w-3.5 text-teal-700 shrink-0" />
            <span>Abrir automáticamente el comprobante de arqueo (PDF / Listado) al confirmar el cierre</span>
          </label>

          {/* Actions */}
          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 rounded-md whitespace-nowrap disabled:opacity-50"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>{isSubmitting ? 'Cerrando turno...' : 'Confirmar cierre de turno'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
