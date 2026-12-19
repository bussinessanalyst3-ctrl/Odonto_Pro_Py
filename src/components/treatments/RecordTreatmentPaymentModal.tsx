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
  formatIsoDateShort,
  isLongTreatmentPlan,
} from '../../utils/longTreatmentsAndAppointments.ts';
import {
  allocatePaymentToInstallments,
  computeInstallmentStatus,
  hasTreatmentAgreedTotal,
  isOrthodonticsPlan,
  TreatmentInstallmentRecord,
} from '../../utils/orthodonticsPlan.ts';
import { CashClosedGuardBanner } from '../cash/CashClosedGuardBanner.tsx';
import { ReceiptConceptCombobox } from '../cash/ReceiptConceptCombobox.tsx';
import {
  buildContextualReceiptConcept,
  DEFAULT_RECEIPT_CONCEPT,
} from '../../utils/receiptConceptHelper.ts';

interface RecordTreatmentPaymentModalProps {
  treatment: any;
  isOpen: boolean;
  onClose: () => void;
  initialInstallment?: TreatmentInstallmentRecord | null;
}

export const RecordTreatmentPaymentModal: React.FC<RecordTreatmentPaymentModalProps> = ({
  treatment,
  isOpen,
  onClose,
  initialInstallment = null,
}) => {
  const { session } = useAuth();
  const [storeTick, setStoreTick] = useState<number>(0);

  useEffect(() => {
    return dbStore.subscribe(() => setStoreTick((t) => t + 1));
  }, []);

  void storeTick;
  const snapshot = dbStore.getSnapshot();

  const patient = treatment ? snapshot.patients.find((p) => p.id === treatment.patientId) : null;
  const isOrthoPlan = isOrthodonticsPlan(treatment);
  const isOrthoCuotas = isOrthoPlan && treatment?.orthodonticsPaymentMode === 'CUOTAS';
  const hasAgreedTotal = hasTreatmentAgreedTotal(treatment);
  const balance = treatment && hasAgreedTotal ? Math.max(0, Number(treatment.balanceDue || 0)) : 0;

  const planInstallments: TreatmentInstallmentRecord[] =
    isOrthoCuotas && treatment
      ? (dbStore.getTreatmentInstallments(treatment.id) as TreatmentInstallmentRecord[])
      : [];
  const unpaidInstallments = planInstallments.filter(
    (inst) => Math.round(Number(inst.expectedAmount || 0)) > Math.round(Number(inst.paidAmount || 0))
  );

  const todayIso = getTodayAsuncionISO();
  const isLongPlan = isLongTreatmentPlan(treatment);
  const installmentAmount = Math.round(Number(treatment?.installmentAmount) || 0);
  const currentSessions = Math.max(0, Number(treatment?.completedSessions || 0));
  const totalSessions = treatment?.totalSessions ? Number(treatment.totalSessions) : null;

  const linkedQuote = treatment?.quoteId
    ? (snapshot.quotes || []).find((q: any) => q.id === treatment.quoteId)
    : null;
  const clinicServices = dbStore.getServices();

  const [selectedInstallmentId, setSelectedInstallmentId] = useState<string>('');
  const [amountInput, setAmountInput] = useState<string>(() => {
    const suggested = computeSuggestedPaymentAmount(treatment);
    return suggested > 0 ? String(suggested) : '100000';
  });
  const [receiptConcept, setReceiptConcept] = useState<string>(DEFAULT_RECEIPT_CONCEPT);
  const [paymentMethod, setPaymentMethod] = useState<string>('TRANSFERENCIA_SIPAP');
  const [nextReceiptPreview, setNextReceiptPreview] = useState<string>(() =>
    dbStore.getNextReceiptNumber(treatment?.branchId)
  );
  const [externalInvoiceNumber, setExternalInvoiceNumber] = useState<string>('');
  const [observations, setObservations] = useState<string>('');
  const [paymentDate, setPaymentDate] = useState<string>(todayIso);
  const [incrementSession, setIncrementSession] = useState<boolean>(isLongPlan && !isOrthoCuotas);
  const [nextControlDate, setNextControlDate] = useState<string>(() =>
    addDaysToIsoDateSafe(todayIso, 30)
  );
  const [error, setError] = useState<string | null>(null);
  const [cashClosedError, setCashClosedError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen || !treatment) return;
    const today = getTodayAsuncionISO();
    const orthoFlag = isOrthodonticsPlan(treatment);
    const orthoCuotasFlag = orthoFlag && treatment.orthodonticsPaymentMode === 'CUOTAS';
    const agreedFlag = hasTreatmentAgreedTotal(treatment);
    const longFlag = isLongTreatmentPlan(treatment);

    if (orthoCuotasFlag) {
      const insts = dbStore.getTreatmentInstallments(treatment.id) as TreatmentInstallmentRecord[];
      const targetInst =
        (initialInstallment && insts.find((i) => i.id === initialInstallment.id)) ||
        insts.find((i) => Number(i.expectedAmount || 0) > Number(i.paidAmount || 0)) ||
        null;
      setSelectedInstallmentId(targetInst?.id || '');
      const instOwed = targetInst
        ? Math.max(0, Math.round(Number(targetInst.expectedAmount || 0)) - Math.round(Number(targetInst.paidAmount || 0)))
        : computeSuggestedPaymentAmount(treatment);
      setAmountInput(instOwed > 0 ? String(instOwed) : '0');
    } else if (!agreedFlag) {
      setSelectedInstallmentId('');
      setAmountInput('');
    } else {
      setSelectedInstallmentId('');
      const suggested = computeSuggestedPaymentAmount(treatment);
      setAmountInput(suggested > 0 ? String(suggested) : '0');
    }

    setReceiptConcept(DEFAULT_RECEIPT_CONCEPT);
    setNextReceiptPreview(dbStore.getNextReceiptNumber(treatment.branchId));
    setExternalInvoiceNumber('');
    setObservations('');
    setPaymentDate(today);
    setIncrementSession(longFlag && !orthoCuotasFlag);
    setNextControlDate(addDaysToIsoDateSafe(today, 30));
    setError(null);
    setCashClosedError(null);
    setIsSubmitting(false);
  }, [isOpen, treatment?.id, treatment?.balanceDue, treatment?.branchId, treatment?.installmentAmount, initialInstallment?.id]);

  if (!isOpen || !treatment) return null;

  const isHistoricalPayment = Boolean(paymentDate && paymentDate < todayIso);
  const openCashRegister = dbStore.getOpenCashRegisterForBranch(treatment.branchId);
  const cashRequireOpenShift = dbStore.isCashRequireOpenShiftEnabled();
  const isBlockedByClosedCash =
    !isHistoricalPayment && !openCashRegister && (cashRequireOpenShift || Boolean(cashClosedError));

  const parsedAmount = (() => {
    const num = Number(amountInput.trim());
    return Number.isFinite(num) && Number.isInteger(num) && num > 0 ? num : 0;
  })();

  const selectedInstallment =
    isOrthoCuotas && selectedInstallmentId
      ? planInstallments.find((i) => i.id === selectedInstallmentId) || null
      : null;

  const cascadePreview =
    isOrthoCuotas && parsedAmount > 0 && planInstallments.length > 0 && (!hasAgreedTotal || parsedAmount <= balance)
      ? allocatePaymentToInstallments({
          installments: planInstallments,
          amount: parsedAmount,
          targetInstallmentId: selectedInstallmentId || null,
          todayAsuncionIso: todayIso,
        })
      : null;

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

    if (hasAgreedTotal && validatedAmount > balance && balance > 0) {
      setError(`El monto no puede superar el saldo pendiente de ${formatPYG(balance)}.`);
      return;
    }

    const cleanConcept = receiptConcept.trim();
    if (!cleanConcept) {
      setError('Debe indicar un concepto para el recibo.');
      return;
    }

    const cleanExternalInvoice = externalInvoiceNumber.trim() || undefined;
    const cleanObservations = observations.trim() || null;

    setIsSubmitting(true);
    try {
      const progressPayload = isLongPlan && !isOrthoCuotas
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
          concept: cleanConcept,
          observations: cleanObservations,
          externalInvoiceNumber: cleanExternalInvoice,
          paymentDate,
          treatmentInstallmentId: isOrthoCuotas && selectedInstallmentId ? selectedInstallmentId : undefined,
          autoProgressIfPaid: hasAgreedTotal && validatedAmount >= balance && treatment.status === 'PLANIFICADO',
          ...progressPayload,
        });
        dbStore.applyAuthoritativeSync(
          {
            treatments: [result.treatment],
            ...(result.installments?.length ? { treatmentInstallments: result.installments } : {}),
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
          {
            ...(isLongPlan && !isOrthoCuotas ? progressPayload : {}),
            concept: cleanConcept,
            observations: cleanObservations,
          }
        );

        if (hasAgreedTotal && validatedAmount >= balance && treatment.status === 'PLANIFICADO') {
          dbStore.updateTreatmentStatus(treatment.id, 'EN_PROGRESO', undefined, session?.userId);
        }
      }

      onClose();
    } catch (err: any) {
      if (err?.code === 'CAJA_CERRADA') {
        setCashClosedError(
          err.message || 'Caja cerrada en esta sucursal. Abra un turno de caja para confirmar este cobro.'
        );
      } else {
        setError(err.message || 'Error al procesar el pago.');
      }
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
                {isOrthoPlan ? 'Registrar Pago de Ortodoncia' : 'Registrar Cobro de Tratamiento'}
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

        {isBlockedByClosedCash && (
          <CashClosedGuardBanner
            branchId={treatment.branchId}
            message={cashClosedError}
            onCashOpened={() => {
              setCashClosedError(null);
              setError(null);
            }}
            className="mt-4"
          />
        )}

        {error && (
          <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
            <span>{error}</span>
          </div>
        )}

        {/* Treatment Info Summary */}
        <div className="mt-4 p-3.5 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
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

          {hasAgreedTotal ? (
            <div className="flex items-center justify-between pt-2 border-t border-slate-200/60 text-[11px] tabular-nums">
              <div>Total: <span className="font-bold text-slate-800">{formatPYG(treatment.totalAmount)}</span></div>
              <div>Pagado: <span className="font-bold text-emerald-700">{formatPYG(treatment.paidAmount)}</span></div>
              <div>Saldo: <span className="font-bold text-red-600">{formatPYG(balance)}</span></div>
            </div>
          ) : (
            <div className="flex items-center justify-between pt-2 border-t border-slate-200/60 text-[11px] tabular-nums">
              <span className="text-[#525755]">Modalidad: <strong>Pagos libres (sin total fijo)</strong></span>
              <span>Pagado acumulado: <strong className="text-emerald-700">{formatPYG(treatment.paidAmount)}</strong></span>
            </div>
          )}

          {isLongPlan && !isOrthoCuotas && (
            <div className="pt-1.5 border-t border-slate-200/60 text-[11px] text-[#525755] tabular-nums">
              {totalSessions ? `Sesión/Cuota ${currentSessions} de ${totalSessions}` : `${currentSessions} controles`}
              {installmentAmount > 0 ? ` · Cuota mensual pactada: ${formatPYG(installmentAmount)}` : ''}
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {/* Selector de cuota inicial para Plan de Ortodoncia en Cuotas */}
          {isOrthoCuotas && unpaidInstallments.length > 0 && (
            <div>
              <label className="text-xs font-semibold text-slate-700 mb-1 block">
                Aplicar pago a partir de la cuota:
              </label>
              <select
                value={selectedInstallmentId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setSelectedInstallmentId(nextId);
                  const found = unpaidInstallments.find((i) => i.id === nextId);
                  if (found) {
                    const owed = Math.max(0, Math.round(Number(found.expectedAmount) - Number(found.paidAmount || 0)));
                    setAmountInput(String(owed));
                  }
                }}
                className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden tabular-nums"
              >
                {unpaidInstallments.map((inst) => {
                  const owed = Math.max(0, Math.round(Number(inst.expectedAmount) - Number(inst.paidAmount || 0)));
                  const st = computeInstallmentStatus(inst, todayIso);
                  return (
                    <option key={inst.id} value={inst.id}>
                      Cuota {inst.installmentNumber} de {planInstallments.length} · Venc. {formatIsoDateShort(inst.dueDate)} · Saldo {formatPYG(owed)} ({st})
                    </option>
                  );
                })}
              </select>
            </div>
          )}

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
              placeholder={!hasAgreedTotal ? 'Ej: 250000' : undefined}
              required
              className="w-full text-base font-extrabold text-slate-900 p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden tabular-nums min-h-[44px]"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 mt-1.5">
              <span className="text-xs text-teal-700 font-bold tabular-nums">
                {formatPYG(parsedAmount)}
                {hasAgreedTotal && parsedAmount > 0 && parsedAmount <= balance && (
                  <span className="text-[11px] font-normal text-[#6B706D] ml-1.5">
                    (Nuevo saldo: {formatPYG(Math.max(0, balance - parsedAmount))})
                  </span>
                )}
              </span>

              {isOrthoCuotas && selectedInstallment && balance > 0 ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const owed = Math.max(
                        0,
                        Math.round(Number(selectedInstallment.expectedAmount) - Number(selectedInstallment.paidAmount || 0))
                      );
                      setAmountInput(String(owed));
                    }}
                    className="px-2 py-1 text-[11px] font-semibold bg-[#ECF5F5] hover:bg-[#D5EAEA] text-[#0F5C63] border border-[#B9D9DC] rounded-md transition-colors cursor-pointer tabular-nums"
                  >
                    Saldo de cuota
                  </button>
                  <button
                    type="button"
                    onClick={() => setAmountInput(String(Math.round(balance)))}
                    className="px-2 py-1 text-[11px] font-medium bg-[#F8F7F4] hover:bg-[#F2F0EB] text-[#525755] border border-[#E6E2D9] rounded-md transition-colors cursor-pointer tabular-nums"
                  >
                    Saldo total
                  </button>
                </div>
              ) : installmentAmount > 0 && hasAgreedTotal && balance > 0 ? (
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
              ) : null}
            </div>

            {/* Vista previa de cascada automática cuando el monto supera una cuota */}
            {cascadePreview && cascadePreview.allocations.length > 1 && (
              <div className="mt-2 p-2.5 bg-[#ECF5F5] border border-[#B9D9DC] rounded-xl text-[11px] text-[#0B474D] space-y-1 tabular-nums">
                <div className="font-semibold">
                  Aplicación automática de excedente ({cascadePreview.allocations.length} cuotas):
                </div>
                <div className="flex flex-wrap gap-x-2.5 gap-y-0.5">
                  {cascadePreview.allocations.map((a) => (
                    <span key={a.installmentId}>
                      Cuota {a.installmentNumber}: <strong>{formatPYG(a.appliedAmount)}</strong>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Seguimiento de sesión / cuota y próximo control para planes largos (no cuotas ortodoncia con calendario) */}
          {isLongPlan && !isOrthoCuotas && (
            <div className="p-3 bg-[#F8F7F4] border border-[#E6E2D9] rounded-xl space-y-2.5">
              <label className="flex items-start gap-2 text-xs text-[#1C1F1E] cursor-pointer">
                <input
                  type="checkbox"
                  checked={incrementSession}
                  onChange={(e) => setIncrementSession(e.target.checked)}
                  className="mt-0.5 rounded border-[#D4CFC3] text-[#0F5C63] focus:ring-[#0F5C63]"
                />
                <span className="tabular-nums">
                  <span className="font-semibold">Sumar +1 sesión/control cumplido</span>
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

          {/* Concepto del recibo (selector híbrido) */}
          <div>
            <label className="text-xs font-semibold text-slate-700 mb-1 block">
              Concepto en el Recibo:
            </label>
            <ReceiptConceptCombobox
              value={receiptConcept}
              onChange={setReceiptConcept}
              services={clinicServices}
              contextualSuggestion={
                isOrthoCuotas && selectedInstallment
                  ? buildContextualReceiptConcept({
                      installmentNumber: selectedInstallment.installmentNumber,
                      totalInstallments: planInstallments.length || null,
                      isOrthoPlan: true,
                    })
                  : linkedQuote?.quoteNumber
                    ? buildContextualReceiptConcept({
                        quoteNumber: linkedQuote.quoteNumber,
                      })
                    : null
              }
              disabled={isSubmitting}
              placeholder="Buscar servicio o escribir concepto personalizado..."
            />
          </div>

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

          {/* Optional Receipt Observation */}
          <div>
            <label className="text-xs font-semibold text-slate-700 mb-1 block">
              Observación (opcional):
            </label>
            <textarea
              rows={2}
              maxLength={500}
              value={observations}
              onChange={(e) => setObservations(e.target.value)}
              disabled={isSubmitting}
              placeholder="Ej: Pago correspondiente a 2da cuota, ajuste de brackets, etc."
              className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden resize-none"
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
              disabled={isSubmitting || isBlockedByClosedCash}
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
