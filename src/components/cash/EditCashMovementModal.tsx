import React, { useEffect, useState } from 'react';
import { X, Pencil, AlertTriangle, Receipt } from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { formatPYG } from '../../db/seeds/paraguay-catalogs.ts';
import { patchAuthoritativeAction } from '../../services/authoritativeApi.ts';
import { CASH_PAYMENT_METHOD_OPTIONS } from '../../utils/cashClosureArqueo.ts';

interface EditCashMovementModalProps {
  isOpen: boolean;
  onClose: () => void;
  cashRegisterId: string;
  movement: any | null;
  linkedPayment?: any | null;
  onSaved?: () => void;
}

export const EditCashMovementModal: React.FC<EditCashMovementModalProps> = ({
  isOpen,
  onClose,
  cashRegisterId,
  movement,
  linkedPayment,
  onSaved,
}) => {
  const [movementType, setMovementType] = useState<'INGRESO' | 'EGRESO' | 'AJUSTE'>('INGRESO');
  const [amountInput, setAmountInput] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('EFECTIVO');
  const [concept, setConcept] = useState<string>('');
  const [referenceNumber, setReferenceNumber] = useState<string>('');
  const [reason, setReason] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen || !movement) return;
    setMovementType((movement.movementType as 'INGRESO' | 'EGRESO' | 'AJUSTE') || 'INGRESO');
    setAmountInput(String(Math.round(Number(movement.amount || 0))));
    setPaymentMethod(String(movement.paymentMethod || 'EFECTIVO'));
    setConcept(String(movement.concept || ''));
    setReferenceNumber(movement.referenceNumber ? String(movement.referenceNumber) : '');
    setReason('');
    setErrorMsg(null);
    setIsSubmitting(false);
  }, [isOpen, movement]);

  if (!isOpen || !movement) return null;

  const isLinkedToReceipt = Boolean(linkedPayment && linkedPayment.status !== 'ANULADO');
  const parsedAmount = (() => {
    const trimmed = amountInput.trim();
    if (!trimmed) return 0;
    const n = Number(trimmed);
    return Number.isFinite(n) && Number.isInteger(n) && n > 0 ? n : 0;
  })();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMsg(null);

    const trimmedAmount = amountInput.trim();
    const numericAmount = Number(trimmedAmount);
    if (!trimmedAmount || !Number.isFinite(numericAmount) || !Number.isInteger(numericAmount) || numericAmount <= 0) {
      setErrorMsg('El monto debe ser un número entero en Guaraníes mayor a ₲ 0.');
      return;
    }
    if (!concept.trim()) {
      setErrorMsg('El concepto del movimiento es obligatorio.');
      return;
    }
    if (reason.trim().length < 5) {
      setErrorMsg('Indique un motivo válido para la edición (mínimo 5 caracteres).');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await patchAuthoritativeAction(
        `/api/cash-registers/${cashRegisterId}/movements/${movement.id}`,
        {
          movementType: isLinkedToReceipt ? movement.movementType : movementType,
          amount: numericAmount,
          paymentMethod,
          concept: concept.trim(),
          referenceNumber: referenceNumber.trim() || null,
          reason: reason.trim(),
        }
      );

      dbStore.applyAuthoritativeSync(
        {
          ...(result.cashMovement ? { cashMovements: [result.cashMovement] } : {}),
          ...(result.payment ? { payments: [result.payment] } : {}),
          ...(result.treatment ? { treatments: [result.treatment] } : {}),
          ...(result.installments?.length ? { treatmentInstallments: result.installments } : {}),
          ...(result.generatedCommissions?.length
            ? { generatedCommissions: result.generatedCommissions }
            : {}),
          ...(result.auditLogs?.length ? { auditLogs: result.auditLogs } : {}),
        },
        result.stateVersion
      );

      if (onSaved) onSaved();
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'No se pudo actualizar el movimiento de caja.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
      <div className="bg-white rounded-lg shadow-xl border border-slate-200 max-w-lg w-full my-8 overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-white border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="p-2 bg-teal-50 text-teal-700 border border-teal-200 rounded-md shrink-0">
              <Pencil className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-slate-900 truncate">
                Editar movimiento de caja
              </h2>
              <p className="text-xs text-slate-500">
                Corrección auditada exclusiva de administración · Turno abierto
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

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {errorMsg && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-md flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
              <span>{errorMsg}</span>
            </div>
          )}

          {isLinkedToReceipt && (
            <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-md flex items-start gap-2">
              <Receipt className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
              <div>
                <p className="font-semibold">
                  Vinculado al recibo {linkedPayment.receiptNumber}
                </p>
                <p className="text-[11px] text-amber-800 mt-0.5">
                  Los cambios en el monto, medio de pago o concepto se sincronizarán automáticamente con el recibo y el saldo del tratamiento asociado.
                </p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Tipo de movimiento
              </label>
              <select
                value={movementType}
                onChange={(e) => setMovementType(e.target.value as 'INGRESO' | 'EGRESO' | 'AJUSTE')}
                disabled={isLinkedToReceipt || isSubmitting}
                className="w-full px-3 py-2 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:border-teal-600 disabled:bg-slate-100 disabled:text-slate-500"
              >
                <option value="INGRESO">Ingreso</option>
                <option value="EGRESO">Egreso</option>
                <option value="AJUSTE">Ajuste</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Medio de pago <span className="text-rose-600">*</span>
              </label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                disabled={isSubmitting}
                className="w-full px-3 py-2 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:border-teal-600"
              >
                {CASH_PAYMENT_METHOD_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Monto en Guaraníes (PYG) <span className="text-rose-600">*</span>
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 font-semibold text-xs">
                  ₲
                </span>
                <input
                  type="number"
                  step="1"
                  min="1"
                  inputMode="numeric"
                  required
                  value={amountInput}
                  onChange={(e) => setAmountInput(e.target.value)}
                  disabled={isSubmitting}
                  className="w-full pl-8 pr-3 py-2 text-sm font-semibold text-slate-900 tabular-nums bg-white border border-slate-300 rounded-md focus:outline-none focus:border-teal-600"
                />
              </div>
              <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                Valor actual: {formatPYG(parsedAmount)}
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                N° Referencia / Comprobante
              </label>
              <input
                type="text"
                maxLength={100}
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                disabled={isSubmitting}
                placeholder="Opcional (ej. SIPAP-4821, Voucher POS)"
                className="w-full px-3 py-2 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:border-teal-600"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Concepto <span className="text-rose-600">*</span>
            </label>
            <input
              type="text"
              maxLength={255}
              required
              value={concept}
              onChange={(e) => setConcept(e.target.value)}
              disabled={isSubmitting}
              className="w-full px-3 py-2 text-xs text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:border-teal-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Motivo de la corrección (auditoría obligatoria) <span className="text-rose-600">*</span>
            </label>
            <textarea
              rows={2}
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={isSubmitting}
              placeholder="Ej.: Error al seleccionar medio de pago (se abonó por transferencia SIPAP, no efectivo)."
              className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:border-teal-600"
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
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 rounded-md whitespace-nowrap disabled:opacity-50"
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>{isSubmitting ? 'Guardando...' : 'Guardar corrección'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
