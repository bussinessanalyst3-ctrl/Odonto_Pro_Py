import React, { useState, useEffect, useMemo } from 'react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { hasBackendSession, postAuthoritativeAction } from '../../services/authoritativeApi.ts';
import { formatPYG } from '../../db/seeds/paraguay-catalogs.ts';
import {
  findPreviousBranchCarryover,
  getCashRegisterClosureLabel,
} from '../../utils/cashClosureArqueo.ts';
import {
  X,
  DollarSign,
  AlertCircle,
  CheckCircle2,
  SlidersHorizontal,
  History,
  Undo2,
} from 'lucide-react';

interface OpenCashRegisterModalProps {
  isOpen: boolean;
  onClose: () => void;
  branchId: string;
  onOpened?: () => void;
  zIndexClass?: string;
}

export const OpenCashRegisterModal: React.FC<OpenCashRegisterModalProps> = ({
  isOpen,
  onClose,
  branchId: initialBranchId,
  onOpened,
  zIndexClass = 'z-50',
}) => {
  const { session } = useAuth();
  const [branches, setBranches] = useState(() => dbStore.getBranches());
  const [cashRegisters, setCashRegisters] = useState(() => dbStore.getCashRegisters());

  const [branchId, setBranchId] = useState<string>(
    initialBranchId || session?.currentBranchId || branches[0]?.id || ''
  );
  const [openingAmountInput, setOpeningAmountInput] = useState<string>('0');
  const [isAdjustingOpening, setIsAdjustingOpening] = useState<boolean>(false);
  const [adjustmentReason, setAdjustmentReason] = useState<string>('');
  const [observations, setObservations] = useState<string>('Apertura de turno.');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const carryover = useMemo(
    () => findPreviousBranchCarryover(cashRegisters, branchId),
    [cashRegisters, branchId]
  );

  useEffect(() => {
    if (!isOpen) return;
    const freshBranches = [...dbStore.getBranches()];
    const freshRegisters = [...dbStore.getCashRegisters()];
    const targetBranch =
      initialBranchId || session?.currentBranchId || freshBranches[0]?.id || '';
    const initialCarry = findPreviousBranchCarryover(freshRegisters, targetBranch);

    setBranches(freshBranches);
    setCashRegisters(freshRegisters);
    setBranchId(targetBranch);
    setOpeningAmountInput(String(initialCarry.hasPreviousClosure ? initialCarry.amount : 0));
    setIsAdjustingOpening(false);
    setAdjustmentReason('');
    setObservations(
      initialCarry.hasPreviousClosure && initialCarry.closedDateLabel
        ? `Apertura con saldo arrastrado del cierre del ${initialCarry.closedDateLabel}.`
        : 'Apertura de turno.'
    );
    setErrorMsg(null);
    setIsSubmitting(false);
  }, [isOpen, initialBranchId, session?.currentBranchId]);

  // Si el usuario cambia de sucursal dentro del modal, recalcular arrastre de esa sucursal
  const handleBranchChange = (nextBranchId: string) => {
    setBranchId(nextBranchId);
    const nextCarry = findPreviousBranchCarryover(cashRegisters, nextBranchId);
    setOpeningAmountInput(String(nextCarry.hasPreviousClosure ? nextCarry.amount : 0));
    setIsAdjustingOpening(false);
    setAdjustmentReason('');
    setObservations(
      nextCarry.hasPreviousClosure && nextCarry.closedDateLabel
        ? `Apertura con saldo arrastrado del cierre del ${nextCarry.closedDateLabel}.`
        : 'Apertura de turno.'
    );
    setErrorMsg(null);
  };

  if (!isOpen) return null;

  const parsedOpeningAmount = (() => {
    const trimmed = openingAmountInput.trim();
    if (trimmed === '') return 0;
    const n = Number(trimmed);
    return Number.isFinite(n) && Number.isInteger(n) && n >= 0 ? n : 0;
  })();

  const effectiveAmount =
    carryover.hasPreviousClosure && !isAdjustingOpening
      ? carryover.amount
      : parsedOpeningAmount;

  const amountActuallyChanged =
    carryover.hasPreviousClosure && isAdjustingOpening && effectiveAmount !== carryover.amount;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMsg(null);

    if (carryover.hasPreviousClosure && isAdjustingOpening) {
      const trimmed = openingAmountInput.trim();
      const numericAmount = Number(trimmed);
      if (
        trimmed === '' ||
        !Number.isFinite(numericAmount) ||
        !Number.isInteger(numericAmount) ||
        numericAmount < 0
      ) {
        setErrorMsg(
          'El fondo de apertura debe ser un número entero mayor o igual a ₲ 0 (sin decimales).'
        );
        return;
      }
      if (amountActuallyChanged && adjustmentReason.trim().length < 5) {
        setErrorMsg(
          'Debe ingresar un motivo de al menos 5 caracteres para auditar el ajuste del saldo inicial.'
        );
        return;
      }
    } else if (!carryover.hasPreviousClosure) {
      const trimmed = openingAmountInput.trim();
      const numericAmount = Number(trimmed);
      if (
        trimmed === '' ||
        !Number.isFinite(numericAmount) ||
        !Number.isInteger(numericAmount) ||
        numericAmount < 0
      ) {
        setErrorMsg(
          'El fondo de apertura debe ser un número entero mayor o igual a ₲ 0 (sin decimales).'
        );
        return;
      }
    }

    setIsSubmitting(true);

    try {
      const payload = {
        branchId,
        openingAmount: effectiveAmount,
        observations: observations.trim() || 'Apertura de turno.',
        openingAdjusted: amountActuallyChanged,
        openingAdjustmentReason: amountActuallyChanged ? adjustmentReason.trim() : undefined,
      };

      if (hasBackendSession()) {
        const result = await postAuthoritativeAction('/api/cash-registers/open', payload);
        const registersToSync = [
          ...(Array.isArray(result.autoClosedRegisters) ? result.autoClosedRegisters : []),
          result.cashRegister,
        ].filter(Boolean);
        dbStore.applyAuthoritativeSync(
          {
            cashRegisters: registersToSync,
            ...(result.auditLogs?.length ? { auditLogs: result.auditLogs } : {}),
          },
          result.stateVersion
        );
      } else {
        dbStore.openCashRegister({
          ...payload,
          actorUserId: session?.userId || dbStore.getUsers()[0]?.id,
        });
      }

      if (onOpened) onOpened();
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'Error al abrir la caja.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className={`fixed inset-0 ${zIndexClass} flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 overflow-y-auto`}
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full my-8 overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="p-2 bg-emerald-500/20 text-emerald-400 rounded-xl">
              <DollarSign className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-bold text-white">Apertura de Caja Diaria</h2>
              <p className="text-xs text-slate-400">
                Inicio rápido de turno con arrastre automático de saldo
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {errorMsg && (
          <div className="m-6 mb-0 p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Sucursal de Operación <span className="text-red-500">*</span>
            </label>
            <select
              value={branchId}
              onChange={(e) => handleBranchChange(e.target.value)}
              required
              className="w-full text-xs p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none"
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.city})
                </option>
              ))}
            </select>
          </div>

          {/* Bloque de Saldo Inicial con Arrastre Automático */}
          {carryover.hasPreviousClosure && !isAdjustingOpening ? (
            <div className="p-4 rounded-xl bg-[#F4F8EA] border border-[#D7E6B5] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#3F6212]">
                  Saldo Inicial en Cajón (PYG)
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#3F6212]">
                  <History className="h-3.5 w-3.5" />
                  Automático
                </span>
              </div>

              <div className="text-2xl font-bold text-[#1C1F1E] tabular-nums">
                {formatPYG(carryover.amount)}
              </div>

              <div className="text-[11px] text-[#525755] space-y-0.5">
                <p className="font-medium text-[#1C1F1E]">
                  Arrastrado del cierre del {carryover.closedDateLabel || 'turno anterior'}
                </p>
                {carryover.closureType === 'AUTOMATICO_SIN_ARQUEO' ? (
                  <p className="text-[#9A5B13]">
                    Origen: {getCashRegisterClosureLabel({ status: 'CERRADA', closureType: carryover.closureType })} (efectivo teórico esperado).
                  </p>
                ) : carryover.withdrawalAmount > 0 && carryover.closingAmountReal !== null ? (
                  <p className="tabular-nums">
                    Cierre real: {formatPYG(carryover.closingAmountReal)} · Retiro: -{formatPYG(carryover.withdrawalAmount)}
                  </p>
                ) : (
                  <p>Efectivo físico remanente confirmado al cierre anterior.</p>
                )}
              </div>

              <div className="pt-1 border-t border-[#D7E6B5]/80 flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setOpeningAmountInput(String(carryover.amount));
                    setIsAdjustingOpening(true);
                    setErrorMsg(null);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-[#525755] hover:text-[#1C1F1E] underline underline-offset-2 cursor-pointer"
                >
                  <SlidersHorizontal className="h-3 w-3" />
                  <span>Ajustar saldo inicial</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    Fondo de Cambio Inicial en Guaraníes (PYG) <span className="text-red-500">*</span>
                  </label>
                  {carryover.hasPreviousClosure && isAdjustingOpening && (
                    <button
                      type="button"
                      onClick={() => {
                        setOpeningAmountInput(String(carryover.amount));
                        setIsAdjustingOpening(false);
                        setAdjustmentReason('');
                        setErrorMsg(null);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0F5C63] hover:underline cursor-pointer"
                    >
                      <Undo2 className="h-3 w-3" />
                      <span>Usar saldo arrastrado ({formatPYG(carryover.amount)})</span>
                    </button>
                  )}
                </div>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 font-bold text-xs">
                    ₲
                  </span>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    inputMode="numeric"
                    required
                    value={openingAmountInput}
                    onChange={(e) => setOpeningAmountInput(e.target.value)}
                    className="w-full pl-8 pr-3 py-2.5 text-base font-bold text-slate-900 tabular-nums bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                  />
                </div>
                <p className="text-[11px] font-semibold text-emerald-700 mt-1 tabular-nums">
                  {formatPYG(parsedOpeningAmount)}
                  {carryover.hasPreviousClosure
                    ? ` (Saldo arrastrado sugerido: ${formatPYG(carryover.amount)})`
                    : ' — Monto físico en efectivo disponible en cajón al abrir.'}
                </p>
              </div>

              {amountActuallyChanged && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-1.5">
                  <label className="block text-xs font-semibold text-amber-900">
                    Motivo del ajuste de saldo inicial (Obligatorio para auditoría){' '}
                    <span className="text-red-600">*</span>
                  </label>
                  <textarea
                    rows={2}
                    required
                    value={adjustmentReason}
                    onChange={(e) => setAdjustmentReason(e.target.value)}
                    placeholder="Ej: Retiro de efectivo por gerencia antes de abrir, reposición de sencillo para vueltos..."
                    className="w-full text-xs p-2 bg-white border border-amber-300 rounded-lg focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Observaciones de Apertura (Opcional)
            </label>
            <textarea
              rows={2}
              value={observations}
              onChange={(e) => setObservations(e.target.value)}
              placeholder="Notas de entrega de turno..."
              className="w-full text-xs p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:outline-none"
            />
          </div>

          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-800 bg-white border border-slate-200 rounded-xl disabled:opacity-50 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>{isSubmitting ? 'Abriendo...' : 'Confirmar y Abrir Caja'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
