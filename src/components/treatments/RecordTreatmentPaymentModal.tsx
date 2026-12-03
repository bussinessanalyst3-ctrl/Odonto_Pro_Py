import React, { useState, useEffect } from 'react';
import { X, Check, CreditCard, Receipt, AlertCircle, ShieldCheck, Calendar } from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { formatPYG, validatePygPrice } from '../../db/seeds/paraguay-catalogs.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { hasBackendSession, postAuthoritativeAction } from '../../services/authoritativeApi.ts';
import { getTodayAsuncionISO } from '../../config/appBrand.ts';
import {
  addDaysToIsoDateSafe,
  computeSuggestedPaymentAmount,
  isLongTreatmentPlan,
} from '../../utils/longTreatmentsAndAppointments.ts';

interface RecordTreatmentPaymentModalProps {
  treatment: any;
  isOpen: boolean;
  onClose: () => void;
}

export const RecordTreatmentPaymentModal: React.FC<RecordTreatmentPaymentModalProps> = ({
  treatment,
  isOpen,
  onClose,
}) => {
  const { session } = useAuth();
  const snapshot = dbStore.getSnapshot();

  const patient = treatment ? snapshot.patients.find((p) => p.id === treatment.patientId) : null;
  const balance = treatment ? treatment.balanceDue : 0;

  const todayIso = getTodayAsuncionISO();
  const isLongPlan = isLongTreatmentPlan(treatment);
  const installmentAmount = Math.round(Number(treatment?.installmentAmount) || 0);
  const currentSessions = Math.max(0, Number(treatment?.completedSessions || 0));
  const totalSessions = treatment?.totalSessions ? Number(treatment.totalSessions) : null;

  const [amountInput, setAmountInput] = useState<string>(() => {
    const suggested = computeSuggestedPaymentAmount(treatment);
    return suggested > 0 ? String(suggested) : '100000';
  });
  const [paymentMethod, setPaymentMethod] = useState<string>('TRANSFERENCIA_SIPAP');
  const [nextReceiptPreview, setNextReceiptPreview] = useState<string>(() =>
    dbStore.getNextReceiptNumber(treatment?.branchId)
  );
  const [externalInvoiceNumber, setExternalInvoiceNumber] = useState<string>('');
  const [paymentDate, setPaymentDate] = useState<string>(todayIso);
  const [incrementSession, setIncrementSession] = useState<boolean>(isLongPlan);
  const [nextControlDate, setNextControlDate] = useState<string>(() =>
    addDaysToIsoDateSafe(todayIso, 30)
  );
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen || !treatment) return;
    const suggested = computeSuggestedPaymentAmount(treatment);
    const today = getTodayAsuncionISO();
    const longFlag = isLongTreatmentPlan(treatment);
    setAmountInput(suggested > 0 ? String(suggested) : '0');
    setNextReceiptPreview(dbStore.getNextReceiptNumber(treatment.branchId));
    setExternalInvoiceNumber('');
    setPaymentDate(today);
    setIncrementSession(longFlag);
    setNextControlDate(addDaysToIsoDateSafe(today, 30));
    setError(null);
    setIsSubmitting(false);
  }, [isOpen, treatment?.id, treatment?.balanceDue, treatment?.branchId, treatment?.installmentAmount]);

  if (!isOpen || !treatment) return null;

  const isHistoricalPayment = Boolean(paymentDate && paymentDate < todayIso);

  const parsedAmount = (() => {
    const num = Number(amountInput.trim());
    return Number.isFinite(num) && Number.isInteger(num) && num > 0 ? num : 0;
  })();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setError(null);

    let validatedAmount: number;
    try {
      validatedAmount = validatePygPrice(Number(amountInput.trim()), 'El monto a cobrar');
    } catch (validationErr: any) {
      setError(validationErr.message || 'El monto a abonar debe ser un entero mayor a ₲ 0.');
      return;
    }

    if (validatedAmount > treatment.balanceDue && treatment.balanceDue > 0) {
      setError(`El monto no puede superar el saldo pendiente de ${formatPYG(treatment.balanceDue)}.`);
      return;
    }

    const cleanExternalInvoice = externalInvoiceNumber.trim() || undefined;

    setIsSubmitting(true);
    try {
      const progressPayload = isLongPlan
        ? {
            incrementSession,
            nextControlDate: incrementSession ? (nextControlDate.trim() || null) : undefined,
          }
        : {};

      if (hasBackendSession()) {
        // No enviamos receiptNumber precalculado para que el servidor asigne el correlativo atómico por sucursal
        const result = await postAuthoritativeAction(`/api/treatments/${treatment.id}/payments`, {
          amount: validatedAmount,
          paymentMethod,
          externalInvoiceNumber: cleanExternalInvoice,
          paymentDate,
          autoProgressIfPaid: validatedAmount >= treatment.balanceDue && treatment.status === 'PLANIFICADO',
          ...progressPayload,
        });
        dbStore.applyAuthoritativeSync(
          {
            treatments: [result.treatment],
            payments: [result.payment],
            ...(result.cashMovement ? { cashMovements: [result.cashMovement] } : {}),
            ...(result.generatedCommissions?.length ? { generatedCommissions: result.generatedCommissions } : {}),
            ...(result.auditLogs?.length ? { auditLogs: result.auditLogs } : {}),
          },
          result.stateVersion
        );
      } else {
        dbStore.recordTreatmentPayment(
          treatment.id,
          validatedAmount,
          paymentMethod,
          '',
          session?.userId,
          paymentDate,
          cleanExternalInvoice || null,
          isLongPlan ? progressPayload : undefined
        );

        if (validatedAmount >= treatment.balanceDue && treatment.status === 'PLANIFICADO') {
          dbStore.updateTreatmentStatus(treatment.id, 'EN_PROGRESO', undefined, session?.userId);
        }
      }

      onClose();
    } catch (err: any) {
      setError(err.message || 'Error al procesar el pago.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 animate-in fade-in zoom-in-95 duration-200">
        <div className="flex items-center justify-between pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-teal-600 text-white flex items-center justify-center shadow-xs">
              <CreditCard className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Registrar Cobro de Tratamiento
              </h3>
              <p className="text-xs text-slate-500">
                Emisión de Recibo de Pago en Guaraníes (PYG)
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-xl transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
            <span>{error}</span>
          </div>
        )}

        {/* Treatment Info Summary */}
        <div className="mt-4 p-3.5 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <div className="font-bold text-slate-900">{treatment.title}</div>
            {treatment.appliedModality === 'PLAN_SEGURO' && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-900 border border-indigo-200 inline-flex items-center gap-1">
                <ShieldCheck className="h-3 w-3 text-indigo-600" />
                <span>{treatment.appliedPlanName || 'Seguro Dental'}</span>
              </span>
            )}
          </div>
          <div className="text-slate-600 flex items-center justify-between">
            <span>
              Paciente: <span className="font-semibold">{patient?.firstName} {patient?.lastName}</span>
            </span>
            {patient?.insuranceMemberNumber && (
              <span className="text-[11px] font-mono text-indigo-700 font-semibold">
                Carnet: {patient.insuranceMemberNumber}
              </span>
            )}
          </div>

          {treatment.appliedModality === 'PLAN_SEGURO' && treatment.originalListPrice && treatment.originalListPrice > treatment.totalAmount && (
            <div className="p-2 bg-indigo-50/70 rounded-xl border border-indigo-100 text-[11px] text-indigo-900 flex items-center justify-between">
              <div>
                Arancel: <span className="line-through text-slate-400">{formatPYG(treatment.originalListPrice)}</span>
                {' • '}
                Cobertura: <span className="font-bold text-indigo-700">{formatPYG(treatment.originalListPrice - treatment.totalAmount)}</span>
              </div>
              <div className="font-bold">
                Copago: {formatPYG(treatment.totalAmount)}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between pt-2 border-t border-slate-200/60 text-[11px] tabular-nums">
            <div>Total: <span className="font-bold text-slate-800">{formatPYG(treatment.totalAmount)}</span></div>
            <div>Pagado: <span className="font-bold text-emerald-700">{formatPYG(treatment.paidAmount)}</span></div>
            <div>Saldo: <span className="font-bold text-red-600">{formatPYG(treatment.balanceDue)}</span></div>
          </div>

          {isLongPlan && (
            <div className="pt-1.5 border-t border-slate-200/60 text-[11px] text-[#525755] tabular-nums">
              {totalSessions ? `Sesión/Cuota ${currentSessions} de ${totalSessions}` : `${currentSessions} controles`}
              {installmentAmount > 0 ? ` · Cuota mensual pactada: ${formatPYG(installmentAmount)}` : ''}
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {/* Payment Amount */}
          <div>
            <label className="text-xs font-semibold text-slate-700 mb-1 block">
              Monto a Cobrar en Guaraníes (PYG):
            </label>
            <input
              type="number"
              step="1"
              min="1"
              inputMode="numeric"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              required
              className="w-full text-base font-extrabold text-slate-900 p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden tabular-nums min-h-[44px]"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 mt-1.5">
              <span className="text-xs text-teal-700 font-bold tabular-nums">
                {formatPYG(parsedAmount)}
                {parsedAmount > 0 && parsedAmount <= balance && (
                  <span className="text-[11px] font-normal text-[#6B706D] ml-1.5">
                    (Nuevo saldo: {formatPYG(Math.max(0, balance - parsedAmount))})
                  </span>
                )}
              </span>

              {installmentAmount > 0 && balance > 0 && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAmountInput(String(Math.min(installmentAmount, balance)))}
                    className="px-2 py-1 text-[11px] font-semibold bg-[#ECF5F5] hover:bg-[#D5EAEA] text-[#0F5C63] border border-[#B9D9DC] rounded-md transition-colors cursor-pointer tabular-nums"
                  >
                    Cuota mensual
                  </button>
                  {balance > installmentAmount && (
                    <button
                      type="button"
                      onClick={() => setAmountInput(String(Math.round(balance)))}
                      className="px-2 py-1 text-[11px] font-medium bg-[#F8F7F4] hover:bg-[#F2F0EB] text-[#525755] border border-[#E6E2D9] rounded-md transition-colors cursor-pointer tabular-nums"
                    >
                      Saldo total
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Seguimiento de sesión / cuota y próximo control para planes largos */}
          {isLongPlan && (
            <div className="p-3 bg-[#F8F7F4] border border-[#E6E2D9] rounded-xl space-y-2.5">
              <label className="flex items-start gap-2 text-xs text-[#1C1F1E] cursor-pointer">
                <input
                  type="checkbox"
                  checked={incrementSession}
                  onChange={(e) => setIncrementSession(e.target.checked)}
                  className="mt-0.5 rounded border-[#D4CFC3] text-[#0F5C63] focus:ring-[#0F5C63]"
                />
                <span className="tabular-nums">
                  <span className="font-semibold">Sumar +1 sesión/cuota cumplida</span>
                  <span className="text-[#6B706D] block text-[11px]">
                    Avanza a{' '}
                    {totalSessions
                      ? `${Math.min(totalSessions, currentSessions + 1)} de ${totalSessions}`
                      : `${currentSessions + 1} controles`}
                  </span>
                </span>
              </label>

              {incrementSession && (
                <div className="pt-2 border-t border-[#EFECE5]">
                  <label className="text-[11px] font-semibold text-[#525755] mb-1 block">
                    Próximo control (sugerido +30 días):
                  </label>
                  <input
                    type="date"
                    value={nextControlDate}
                    onChange={(e) => setNextControlDate(e.target.value)}
                    className="w-full text-base sm:text-xs tabular-nums p-2 bg-white border border-[#E6E2D9] rounded-lg focus:border-[#0F5C63] focus:outline-none min-h-[44px] sm:min-h-0"
                  />
                </div>
              )}
            </div>
          )}

          {/* Payment Method */}
          <div>
            <label className="text-xs font-semibold text-slate-700 mb-1 block">
              Forma de Cobro:
            </label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden"
            >
              <option value="EFECTIVO">Efectivo en Caja</option>
              <option value="TRANSFERENCIA_SIPAP">Transferencia Bancaria SIPAP</option>
              <option value="QR_BANCARIO">Cobro QR Bancard / Bancario</option>
              <option value="TARJETA_DEBITO">Tarjeta de Débito (POS)</option>
              <option value="TARJETA_CREDITO">Tarjeta de Crédito (POS)</option>
            </select>
          </div>

          {/* Payment Date (permite carga histórica) */}
          <div>
            <label className="text-xs font-semibold text-slate-700 mb-1 block">
              Fecha de Cobro:
            </label>
            <div className="relative">
              <input
                type="date"
                max={todayIso}
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                required
                className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden"
              />
              <Calendar className="h-4 w-4 text-slate-400 absolute right-3 top-3 pointer-events-none" />
            </div>
            {isHistoricalPayment && (
              <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-1.5">
                Cobro con fecha histórica ({paymentDate}): actualizará el saldo del tratamiento sin alterar la caja abierta de hoy.
              </p>
            )}
          </div>

          {/* Receipt Number (Auto-assigned correlative per branch) */}
          <div>
            <label className="text-xs font-semibold text-slate-700 mb-1 block">
              N° de Recibo Interno (correlativo automático):
            </label>
            <div className="relative">
              <input
                type="text"
                value={nextReceiptPreview}
                readOnly
                className="w-full text-xs font-mono p-2.5 bg-slate-100 text-slate-700 border border-slate-200 rounded-xl cursor-default"
              />
              <Receipt className="h-4 w-4 text-slate-400 absolute right-3 top-3 pointer-events-none" />
            </div>
          </div>

          {/* Optional External Invoice Reference */}
          <div>
            <label className="text-xs font-semibold text-slate-700 mb-1 block">
              Factura externa (opcional):
            </label>
            <input
              type="text"
              maxLength={60}
              value={externalInvoiceNumber}
              onChange={(e) => setExternalInvoiceNumber(e.target.value)}
              placeholder="Ej: 001-001-0001234 (si se emitió fuera del sistema)"
              className="w-full text-xs font-mono p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden"
            />
          </div>

          <div className="pt-4 border-t border-slate-100 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2 text-xs font-semibold bg-teal-600 hover:bg-teal-700 text-white rounded-xl shadow-xs transition-colors flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Check className="h-4 w-4" />
              <span>{isSubmitting ? 'Procesando...' : 'Confirmar Cobro'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
