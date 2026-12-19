import React, { useState, useEffect, useMemo } from 'react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { hasBackendSession, postAuthoritativeAction } from '../../services/authoritativeApi.ts';
import { formatPYG, validatePygPrice } from '../../db/seeds/paraguay-catalogs.ts';
import { SearchableCombobox } from '../ui/SearchableCombobox.tsx';
import {
  buildPatientComboboxOptions,
  getRecentPatientIdsFromSnapshot,
} from '../../utils/comboboxSearch.ts';
import {
  X,
  ArrowUpRight,
  ArrowDownLeft,
  CreditCard,
  QrCode,
  Banknote,
  Send,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { CashClosedGuardBanner } from './CashClosedGuardBanner.tsx';
import { ReceiptConceptCombobox } from './ReceiptConceptCombobox.tsx';
import {
  buildContextualReceiptConcept,
  DEFAULT_RECEIPT_CONCEPT,
} from '../../utils/receiptConceptHelper.ts';

interface RecordCashMovementModalProps {
  isOpen: boolean;
  onClose: () => void;
  cashRegisterId: string;
  onMovementAdded?: (movementId: string) => void;
}

export const RecordCashMovementModal: React.FC<RecordCashMovementModalProps> = ({
  isOpen,
  onClose,
  cashRegisterId,
  onMovementAdded,
}) => {
  const { session } = useAuth();
  const [patients, setPatients] = useState(() => dbStore.getPatients());

  const [movementType, setMovementType] = useState<'INGRESO' | 'EGRESO'>('INGRESO');
  const [amountInput, setAmountInput] = useState<string>('200000');
  const [paymentMethod, setPaymentMethod] = useState<string>('EFECTIVO');
  const [concept, setConcept] = useState<string>(DEFAULT_RECEIPT_CONCEPT);
  const [referenceNumber, setReferenceNumber] = useState<string>('');
  const [externalInvoiceNumber, setExternalInvoiceNumber] = useState<string>('');
  const [observations, setObservations] = useState<string>('');
  const [patientId, setPatientId] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cashClosedMsg, setCashClosedMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const registerRecord = dbStore.getCashRegisters().find((cr) => cr.id === cashRegisterId);
  const effectiveBranchId = registerRecord?.branchId || session?.currentBranchId || '';

  useEffect(() => {
    if (!isOpen) return;
    setPatients([...dbStore.getPatients()]);
    setMovementType('INGRESO');
    setAmountInput('200000');
    setPaymentMethod('EFECTIVO');
    setConcept(DEFAULT_RECEIPT_CONCEPT);
    setReferenceNumber('');
    setExternalInvoiceNumber('');
    setObservations('');
    setPatientId('');
    setErrorMsg(null);
    setCashClosedMsg(null);
    setIsSubmitting(false);
  }, [isOpen, cashRegisterId]);

  const services = useMemo(() => dbStore.getServices(), [isOpen]);
  const patientOptions = useMemo(() => buildPatientComboboxOptions(patients), [patients]);
  const recentPatientIds = useMemo(
    () => getRecentPatientIdsFromSnapshot(dbStore.getSnapshot()),
    [patients.length, isOpen]
  );

  // Sugerencia contextual opcional solo para presupuestos aprobados (nunca precarga títulos crudos de tratamientos)
  const contextualConceptSuggestion = useMemo(() => {
    if (movementType !== 'INGRESO' || !patientId) return null;
    const approvedQuote = dbStore
      .getQuotes()
      .filter((q: any) => q.patientId === patientId && q.status === 'APROBADO')
      .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())[0];
    if (approvedQuote) {
      return buildContextualReceiptConcept({ quoteNumber: approvedQuote.quoteNumber });
    }
    return null;
  }, [movementType, patientId, isOpen]);

  if (!isOpen) return null;

  const parsedAmount = (() => {
    const n = Number(amountInput.trim());
    return Number.isFinite(n) && Number.isInteger(n) && n > 0 ? n : 0;
  })();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMsg(null);

    let validatedAmount: number;
    try {
      validatedAmount = validatePygPrice(Number(amountInput.trim()), 'El monto del movimiento');
    } catch (validationErr: any) {
      setErrorMsg(validationErr.message || 'El monto debe ser un entero mayor a ₲ 0 (sin decimales).');
      return;
    }

    const cleanConcept = concept.trim();
    if (!cleanConcept) {
      setErrorMsg(
        movementType === 'INGRESO'
          ? 'Debe indicar un concepto para el recibo.'
          : 'Debe indicar un concepto o motivo para el movimiento.'
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const cleanExternalInvoice =
        movementType === 'INGRESO' && patientId && externalInvoiceNumber.trim()
          ? externalInvoiceNumber.trim()
          : undefined;
      const cleanObservations =
        movementType === 'INGRESO' && observations.trim()
          ? observations.trim()
          : null;

      let movementId: string;
      if (hasBackendSession()) {
        // El servidor asigna el correlativo interno por sucursal de forma atómica cuando existe paciente vinculado
        const result = await postAuthoritativeAction(`/api/cash-registers/${cashRegisterId}/movements`, {
          movementType,
          amount: validatedAmount,
          paymentMethod,
          concept: cleanConcept,
          referenceNumber: referenceNumber.trim() || undefined,
          externalInvoiceNumber: cleanExternalInvoice,
          observations: cleanObservations,
          patientId: patientId || undefined,
        });
        dbStore.applyAuthoritativeSync(
          {
            cashMovements: [result.cashMovement],
            ...(result.payment ? { payments: [result.payment] } : {}),
            ...(result.generatedCommissions?.length ? { generatedCommissions: result.generatedCommissions } : {}),
            ...(result.auditLogs?.length ? { auditLogs: result.auditLogs } : {}),
          },
          result.stateVersion
        );
        movementId = result.cashMovement.id;
      } else {
        const mov = dbStore.addCashMovement({
          cashRegisterId,
          movementType,
          amount: validatedAmount,
          paymentMethod,
          concept: cleanConcept,
          referenceNumber: referenceNumber.trim() || undefined,
          externalInvoiceNumber: cleanExternalInvoice || null,
          observations: cleanObservations,
          patientId: patientId || undefined,
          actorUserId: session?.userId || dbStore.getUsers()[0]?.id,
        });
        movementId = mov.id;
      }

      if (onMovementAdded) onMovementAdded(movementId);
      onClose();
    } catch (err: any) {
      if (err?.code === 'CAJA_CERRADA') {
        setCashClosedMsg(
          err.message || 'Caja cerrada en esta sucursal. Abra un nuevo turno para asentar este movimiento.'
        );
      } else {
        setErrorMsg(err.message || 'Error al asentar movimiento.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-lg w-full my-8 overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span
              className={`p-2 rounded-xl ${
                movementType === 'INGRESO'
                  ? 'bg-emerald-500/20 text-emerald-400'
                  : 'bg-red-500/20 text-red-400'
              }`}
            >
              {movementType === 'INGRESO' ? (
                <ArrowDownLeft className="h-5 w-5" />
              ) : (
                <ArrowUpRight className="h-5 w-5" />
              )}
            </span>
            <div>
              <h2 className="text-base font-bold text-white">
                {movementType === 'INGRESO' ? 'Registrar Cobro / Ingreso' : 'Registrar Gasto / Egreso'}
              </h2>
              <p className="text-xs text-slate-400">Asiento contable de caja diaria</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {cashClosedMsg && (
          <CashClosedGuardBanner
            branchId={effectiveBranchId}
            message={cashClosedMsg}
            onCashOpened={() => {
              setCashClosedMsg(null);
              setErrorMsg(null);
            }}
            className="m-6 mb-0"
          />
        )}

        {errorMsg && (
          <div className="m-6 mb-0 p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {/* Movement Type Selector Tabs */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Tipo de Movimiento
            </label>
            <div className="grid grid-cols-2 gap-2 bg-slate-100 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => {
                  setMovementType('INGRESO');
                  setConcept(contextualConceptSuggestion || 'Consulta y diagnóstico');
                }}
                className={`py-2 text-xs font-bold rounded-lg transition-colors flex items-center justify-center gap-1.5 ${
                  movementType === 'INGRESO'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ArrowDownLeft className="h-4 w-4" />
                Ingreso / Cobro
              </button>
              <button
                type="button"
                onClick={() => {
                  setMovementType('EGRESO');
                  setConcept('Compra insumos urgentes / Caja chica');
                }}
                className={`py-2 text-xs font-bold rounded-lg transition-colors flex items-center justify-center gap-1.5 ${
                  movementType === 'EGRESO'
                    ? 'bg-red-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ArrowUpRight className="h-4 w-4" />
                Egreso / Gasto
              </button>
            </div>
          </div>

          {/* Amount in PYG */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Monto en Guaraníes (PYG) <span className="text-red-500">*</span>
            </label>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500 font-bold text-sm">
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
                className="w-full pl-9 pr-3 py-2.5 text-base font-bold text-slate-900 bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-none"
              />
            </div>
            <p className="text-[11px] font-bold text-teal-700 mt-1">
              {formatPYG(parsedAmount)}
            </p>
          </div>

          {/* Payment Method */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Medio de Cobro / Pago
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {[
                { id: 'EFECTIVO', label: 'Efectivo', icon: Banknote },
                { id: 'TRANSFERENCIA_SIPAP', label: 'SIPAP', icon: Send },
                { id: 'QR_BANCARIO', label: 'QR Bancario', icon: QrCode },
                { id: 'TARJETA_DEBITO', label: 'Débito POS', icon: CreditCard },
                { id: 'TARJETA_CREDITO', label: 'Crédito POS', icon: CreditCard },
              ].map((m) => {
                const Icon = m.icon;
                const isSelected = paymentMethod === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setPaymentMethod(m.id)}
                    className={`p-2.5 rounded-xl border text-xs font-semibold flex items-center gap-2 transition-all ${
                      isSelected
                        ? 'border-teal-600 bg-teal-50 text-teal-800 ring-1 ring-teal-500'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0 text-slate-500" />
                    <span>{m.label}</span>
                  </button>
                );
              })}
            </div>
            {paymentMethod === 'EFECTIVO' ? (
              <p className="text-[11px] text-emerald-700 font-medium mt-1">
                * Afecta directamente el saldo físico de billetes en el cajón de dinero.
              </p>
            ) : (
              <p className="text-[11px] text-blue-700 font-medium mt-1">
                * Pago bancario/electrónico. No altera el conteo físico de billetes en arqueo.
              </p>
            )}
          </div>

          {/* Concept description */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Concepto / Motivo <span className="text-red-500">*</span>
            </label>
            {movementType === 'INGRESO' ? (
              <ReceiptConceptCombobox
                value={concept}
                onChange={setConcept}
                services={services}
                contextualSuggestion={contextualConceptSuggestion}
                disabled={isSubmitting}
                placeholder="Buscar servicio del catálogo o escribir concepto libre..."
              />
            ) : (
              <input
                type="text"
                required
                value={concept}
                onChange={(e) => setConcept(e.target.value)}
                placeholder="Ej: Compra insumos urgentes, pago de servicios, caja chica..."
                className="w-full text-xs p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-none"
              />
            )}
          </div>

          {/* Patient link (optional) */}
          {movementType === 'INGRESO' && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Paciente Vinculado (Opcional)
              </label>
              <SearchableCombobox
                value={patientId}
                onChange={(val) => setPatientId(val)}
                options={patientOptions}
                recentIds={recentPatientIds}
                allowEmpty
                emptyOptionLabel="-- Sin vincular a paciente específico --"
                placeholder="-- Sin vincular a paciente específico --"
                searchPlaceholder="Buscar paciente por nombre, C.I., ficha o teléfono..."
                emptyMessage="No se encontraron pacientes. Revise la búsqueda."
                ariaLabel="Paciente Vinculado"
                mobileTitle="Vincular paciente al ingreso"
                minDropdownWidth={360}
              />
              <p className="text-[11px] text-slate-500 mt-1">
                Si vincula un paciente, se emitirá un recibo de pago interno a su nombre; si lo deja vacío, se asienta solo en caja.
              </p>
            </div>
          )}

          {movementType === 'INGRESO' && patientId && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Factura externa (opcional)
              </label>
              <input
                type="text"
                maxLength={60}
                value={externalInvoiceNumber}
                onChange={(e) => setExternalInvoiceNumber(e.target.value)}
                placeholder="Ej: 001-001-0001234 (si se emitió fuera del sistema)"
                className="w-full text-xs font-mono p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-none"
              />
            </div>
          )}

          {/* Reference / Voucher number */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Nro de Referencia / Comprobante / Voucher
            </label>
            <input
              type="text"
              value={referenceNumber}
              onChange={(e) => setReferenceNumber(e.target.value)}
              placeholder="Ej: SIPAP-948301, POS-VOUCHER-5542..."
              className="w-full text-xs p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-none"
            />
          </div>

          {movementType === 'INGRESO' && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Observación (opcional)
              </label>
              <textarea
                rows={2}
                maxLength={500}
                value={observations}
                onChange={(e) => setObservations(e.target.value)}
                disabled={isSubmitting}
                placeholder="Ej: Pago correspondiente a 2da cuota, ajuste de brackets, etc."
                className="w-full text-xs p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-none resize-none"
              />
            </div>
          )}

          {/* Actions */}
          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-800 bg-white border border-slate-200 rounded-xl disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white rounded-xl transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed ${
                movementType === 'INGRESO'
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : 'bg-red-600 hover:bg-red-700'
              }`}
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>{isSubmitting ? 'Guardando...' : `Guardar ${movementType === 'INGRESO' ? 'Ingreso' : 'Egreso'}`}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
