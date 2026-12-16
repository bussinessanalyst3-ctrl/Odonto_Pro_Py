import React, { useEffect, useState } from 'react';
import { X, Ban, AlertTriangle, Receipt } from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { formatPYG } from '../../db/seeds/paraguay-catalogs.ts';
import { postAuthoritativeAction } from '../../services/authoritativeApi.ts';
import { formatPaymentMethodLabel } from '../../utils/cashClosureArqueo.ts';

interface AnnulCashMovementModalProps {
  isOpen: boolean;
  onClose: () => void;
  cashRegisterId: string;
  movement: any | null;
  linkedPayment?: any | null;
  onAnnulled?: () => void;
}

export const AnnulCashMovementModal: React.FC<AnnulCashMovementModalProps> = ({
  isOpen,
  onClose,
  cashRegisterId,
  movement,
  linkedPayment,
  onAnnulled,
}) => {
  const [reason, setReason] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen || !movement) return;
    setReason('');
    setErrorMsg(null);
    setIsSubmitting(false);
  }, [isOpen, movement]);

  if (!isOpen || !movement) return null;

  const isLinkedToReceipt = Boolean(linkedPayment && linkedPayment.status !== 'ANULADO');

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMsg(null);

    if (reason.trim().length < 5) {
      setErrorMsg('Debe ingresar un motivo válido de anulación (mínimo 5 caracteres).');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await postAuthoritativeAction(
        `/api/cash-registers/${cashRegisterId}/movements/${movement.id}/annul`,
        { reason: reason.trim() }
      );

      dbStore.applyAuthoritativeSync(
        {
          ...(result.cashMovement ? { cashMovements: [result.cashMovement] } : {}),
          ...(result.payment ? { payments: [result.payment] } : {}),
          ...(result.restoredTreatment ? { treatments: [result.restoredTreatment] } : {}),
          ...(result.restoredInstallments?.length
            ? { treatmentInstallments: result.restoredInstallments }
            : {}),
          ...(result.reversedCommissions?.length
            ? { generatedCommissions: result.reversedCommissions }
            : {}),
          ...(result.auditLogs?.length ? { auditLogs: result.auditLogs } : {}),
        },
        result.stateVersion
      );

      if (onAnnulled) onAnnulled();
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'No se pudo anular el movimiento de caja.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
      <div className="bg-white rounded-lg shadow-xl border border-slate-200 max-w-md w-full my-8 overflow-hidden">
        <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="p-2 bg-rose-50 text-rose-700 border border-rose-200 rounded-md shrink-0">
              <Ban className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-slate-900 truncate">
                Anular movimiento de caja
              </h2>
              <p className="text-xs text-slate-500">
                Queda visible como anulado y deja de sumar en el arqueo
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

        <form onSubmit={handleConfirm} className="p-6 space-y-4">
          {errorMsg && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-md flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Resumen del movimiento */}
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md space-y-1.5 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Concepto</span>
              <span className="font-semibold text-slate-900 text-right">{movement.concept}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-500">Tipo · Medio</span>
              <span className="font-medium text-slate-700 text-right">
                {movement.movementType} · {formatPaymentMethodLabel(movement.paymentMethod)}
              </span>
            </div>
            <div className="flex justify-between gap-2 pt-1 border-t border-slate-200">
              <span className="text-slate-500">Monto</span>
              <span className="font-bold text-slate-900 tabular-nums">
                {formatPYG(Number(movement.amount || 0))}
              </span>
            </div>
          </div>

          {isLinkedToReceipt && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-900 text-xs rounded-md flex items-start gap-2">
              <Receipt className="h-4 w-4 shrink-0 mt-0.5 text-rose-700" />
              <div>
                <p className="font-semibold">
                  Se anulará también el recibo {linkedPayment.receiptNumber}
                </p>
                <p className="text-[11px] text-rose-800 mt-0.5">
                  Si este cobro pertenece a un tratamiento o plan de ortodoncia, su saldo y cuotas volverán a su estado anterior automáticamente.
                </p>
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Motivo de anulación (obligatorio para auditoría) <span className="text-rose-600">*</span>
            </label>
            <textarea
              rows={3}
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={isSubmitting}
              placeholder="Ej.: Movimiento cargado por duplicado durante el turno."
              className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:border-rose-600"
            />
          </div>

          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-md whitespace-nowrap disabled:opacity-50"
            >
              <Ban className="h-3.5 w-3.5" />
              <span>{isSubmitting ? 'Anulando...' : 'Confirmar anulación'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
