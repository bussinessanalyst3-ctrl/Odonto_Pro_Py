import React, { useState } from 'react';
import { Calendar, Check, CreditCard, Edit2, Lock, X, AlertCircle } from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { formatPYG, validatePygPrice } from '../../db/seeds/paraguay-catalogs.ts';
import { getTodayAsuncionISO } from '../../config/appBrand.ts';
import { formatIsoDateShort } from '../../utils/longTreatmentsAndAppointments.ts';
import {
  computeInstallmentStatus,
  isInstallmentEditable,
  isInstallmentOverdue,
  TreatmentInstallmentRecord,
} from '../../utils/orthodonticsPlan.ts';
import { hasBackendSession, patchAuthoritativeAction } from '../../services/authoritativeApi.ts';
import { StatusLabel } from '../ui/DesignPrimitives.tsx';

interface OrthodonticsInstallmentsPanelProps {
  treatment: any;
  installments: TreatmentInstallmentRecord[];
  onPayInstallment?: (installment: TreatmentInstallmentRecord) => void;
  compact?: boolean;
}

export const OrthodonticsInstallmentsPanel: React.FC<OrthodonticsInstallmentsPanelProps> = ({
  treatment,
  installments,
  onPayInstallment,
  compact = false,
}) => {
  const todayIso = getTodayAsuncionISO();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState<string>('');
  const [editDueDate, setEditDueDate] = useState<string>('');
  const [editNotes, setEditNotes] = useState<string>('');
  const [editError, setEditError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);

  const sorted = [...installments].sort((a, b) => a.installmentNumber - b.installmentNumber);
  const paidCount = sorted.filter((i) => computeInstallmentStatus(i, todayIso) === 'PAGADA').length;
  const overdueCount = sorted.filter((i) => isInstallmentOverdue(i, todayIso)).length;

  const startEdit = (inst: TreatmentInstallmentRecord) => {
    setEditingId(inst.id);
    setEditAmount(String(Math.round(Number(inst.expectedAmount) || 0)));
    setEditDueDate(inst.dueDate || todayIso);
    setEditNotes(String(inst.notes || ''));
    setEditError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditError(null);
    setIsSaving(false);
  };

  const handleSaveEdit = async (inst: TreatmentInstallmentRecord) => {
    if (isSaving) return;
    setEditError(null);

    let validatedAmount: number;
    try {
      validatedAmount = validatePygPrice(Number(editAmount.trim()), 'El monto de la cuota');
    } catch (err: any) {
      setEditError(err?.message || 'Ingrese un monto válido en Guaraníes enteros mayor a ₲ 0.');
      return;
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(editDueDate.trim())) {
      setEditError('Ingrese una fecha de vencimiento válida.');
      return;
    }

    setIsSaving(true);
    try {
      if (hasBackendSession()) {
        const res = await patchAuthoritativeAction<{
          installment?: any;
          treatment?: any;
          auditLogs?: any[];
          stateVersion?: number;
        }>(`/api/treatments/${treatment.id}/installments/${inst.id}`, {
          expectedAmount: validatedAmount,
          dueDate: editDueDate.trim(),
          notes: editNotes.trim() || null,
        });
        dbStore.applyAuthoritativeSync(
          {
            ...(res.treatment ? { treatments: [res.treatment] } : {}),
            ...(res.installment ? { treatmentInstallments: [res.installment] } : {}),
            ...(res.auditLogs?.length ? { auditLogs: res.auditLogs } : {}),
          },
          res.stateVersion
        );
      } else {
        const snap = dbStore.getSnapshot() as any;
        const localInst = (snap.treatmentInstallments || []).find((x: any) => x.id === inst.id);
        if (localInst) {
          const delta = validatedAmount - Number(localInst.expectedAmount || 0);
          localInst.expectedAmount = validatedAmount;
          localInst.dueDate = editDueDate.trim();
          localInst.notes = editNotes.trim() || null;
          localInst.status = computeInstallmentStatus(localInst, todayIso);
          if (delta !== 0) {
            treatment.totalAmount = Math.max(0, Number(treatment.totalAmount || 0) + delta);
            treatment.balanceDue = Math.max(0, treatment.totalAmount - Number(treatment.paidAmount || 0));
          }
          dbStore.applyAuthoritativeSync({
            treatments: [treatment],
            treatmentInstallments: [localInst],
          });
        }
      }
      setEditingId(null);
    } catch (err: any) {
      setEditError(err?.message || 'No se pudo actualizar la cuota.');
    } finally {
      setIsSaving(false);
    }
  };

  if (sorted.length === 0) {
    return (
      <div className="p-3 bg-[#F8F7F4] border border-[#E6E2D9] rounded-lg text-xs text-[#6B706D]">
        Este plan no tiene calendario de cuotas generado.
      </div>
    );
  }

  return (
    <div className="bg-[#FAF9F6] border border-[#E6E2D9] rounded-lg overflow-hidden">
      <div className="px-3.5 py-2.5 bg-[#F4F2EC] border-b border-[#E6E2D9] flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-[#1C1F1E]">
          <Calendar className="h-3.5 w-3.5 text-[#0F5C63]" />
          <span>Calendario de cuotas</span>
          <span className="text-[11px] font-normal text-[#525755] tabular-nums">
            ({paidCount} de {sorted.length} pagadas)
          </span>
        </div>
        {overdueCount > 0 && (
          <span className="text-[11px] font-semibold text-[#B91C1C] tabular-nums">
            {overdueCount} {overdueCount === 1 ? 'cuota vencida' : 'cuotas vencidas'}
          </span>
        )}
      </div>

      {editError && (
        <div className="mx-3 mt-2.5 p-2.5 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800 flex items-center gap-2">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-600" />
          <span>{editError}</span>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs border-collapse">
          <thead>
            <tr className="border-b border-[#E6E2D9] text-[11px] text-[#6B706D] bg-white/70">
              <th className="py-2 px-3 font-medium">Cuota</th>
              <th className="py-2 px-3 font-medium">Vencimiento</th>
              <th className="py-2 px-3 font-medium text-right">Monto</th>
              {!compact && <th className="py-2 px-3 font-medium text-right">Pagado</th>}
              <th className="py-2 px-3 font-medium text-right">Saldo</th>
              <th className="py-2 px-3 font-medium text-center">Estado</th>
              <th className="py-2 px-3 font-medium text-right">Acciones</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EFECE5] bg-white">
            {sorted.map((inst) => {
              const liveStatus = computeInstallmentStatus(inst, todayIso);
              const overdue = isInstallmentOverdue(inst, todayIso);
              const owed = Math.max(0, Math.round(Number(inst.expectedAmount || 0)) - Math.round(Number(inst.paidAmount || 0)));
              const editable = isInstallmentEditable(inst, treatment.status);
              const canPay = owed > 0 && treatment.status !== 'CANCELADO' && Boolean(onPayInstallment);
              const isEditing = editingId === inst.id;

              const statusTone =
                liveStatus === 'PAGADA'
                  ? 'paid'
                  : liveStatus === 'PARCIAL'
                  ? 'warn'
                  : liveStatus === 'VENCIDA'
                  ? 'danger'
                  : 'pending';
              const statusLabel =
                liveStatus === 'PAGADA'
                  ? 'Pagada'
                  : liveStatus === 'PARCIAL'
                  ? overdue
                    ? 'Parcial · Vencida'
                    : 'Parcial'
                  : liveStatus === 'VENCIDA'
                  ? 'Vencida'
                  : 'Pendiente';

              if (isEditing) {
                return (
                  <tr key={inst.id} className="bg-[#ECF5F5]/50">
                    <td className="py-2.5 px-3 font-semibold text-[#1C1F1E] tabular-nums">
                      Cuota {inst.installmentNumber}
                    </td>
                    <td className="py-2.5 px-3">
                      <input
                        type="date"
                        value={editDueDate}
                        onChange={(e) => setEditDueDate(e.target.value)}
                        className="text-xs p-1.5 bg-white border border-[#B9D9DC] rounded-md tabular-nums"
                      />
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <input
                        type="number"
                        step="1"
                        min="1"
                        inputMode="numeric"
                        value={editAmount}
                        onChange={(e) => setEditAmount(e.target.value)}
                        className="w-28 text-right text-xs font-semibold p-1.5 bg-white border border-[#B9D9DC] rounded-md tabular-nums"
                      />
                    </td>
                    {!compact && (
                      <td className="py-2.5 px-3">
                        <input
                          type="text"
                          maxLength={120}
                          value={editNotes}
                          onChange={(e) => setEditNotes(e.target.value)}
                          placeholder="Nota opcional..."
                          className="w-full text-xs p-1.5 bg-white border border-[#E6E2D9] rounded-md"
                        />
                      </td>
                    )}
                    <td className="py-2.5 px-3 text-right tabular-nums text-[#6B706D]">
                      {formatPYG(Number(editAmount) || 0)}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <span className="text-[11px] font-medium text-[#0F5C63]">Editando</span>
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={() => handleSaveEdit(inst)}
                          className="px-2.5 py-1.5 text-[11px] font-semibold bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <Check className="h-3 w-3" />
                          <span>Guardar</span>
                        </button>
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={cancelEdit}
                          className="p-1.5 text-[#525755] hover:bg-[#EFECE5] rounded-md cursor-pointer"
                          title="Cancelar edición"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              }

              return (
                <tr key={inst.id} className="hover:bg-[#FAF9F6] transition-colors">
                  <td className="py-2 px-3 font-medium text-[#1C1F1E] tabular-nums whitespace-nowrap">
                    Cuota {inst.installmentNumber} de {sorted.length}
                    {inst.notes && (
                      <span className="block text-[10px] text-[#6B706D] font-normal truncate max-w-[160px]">
                        {inst.notes}
                      </span>
                    )}
                  </td>
                  <td className={`py-2 px-3 tabular-nums whitespace-nowrap ${overdue ? 'text-[#B91C1C] font-semibold' : 'text-[#525755]'}`}>
                    {formatIsoDateShort(inst.dueDate)}
                  </td>
                  <td className="py-2 px-3 text-right font-medium text-[#1C1F1E] tabular-nums whitespace-nowrap">
                    {formatPYG(inst.expectedAmount)}
                  </td>
                  {!compact && (
                    <td className="py-2 px-3 text-right text-[#3F6212] tabular-nums whitespace-nowrap">
                      {formatPYG(inst.paidAmount)}
                    </td>
                  )}
                  <td className={`py-2 px-3 text-right font-semibold tabular-nums whitespace-nowrap ${owed > 0 ? 'text-[#1C1F1E]' : 'text-[#6B706D]'}`}>
                    {formatPYG(owed)}
                  </td>
                  <td className="py-2 px-3 text-center whitespace-nowrap">
                    <StatusLabel tone={statusTone} label={statusLabel} />
                  </td>
                  <td className="py-2 px-3 text-right whitespace-nowrap">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      {canPay && (
                        <button
                          type="button"
                          onClick={() => onPayInstallment?.(inst)}
                          className="px-2.5 py-1.5 min-h-[32px] bg-[#ECF5F5] hover:bg-[#D5EAEA] text-[#0F5C63] border border-[#B9D9DC] rounded-md text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <CreditCard className="h-3 w-3" />
                          <span>Registrar pago</span>
                        </button>
                      )}
                      {editable ? (
                        <button
                          type="button"
                          onClick={() => startEdit(inst)}
                          className="p-1.5 min-h-[32px] min-w-[32px] inline-flex items-center justify-center text-[#525755] hover:text-[#1C1F1E] hover:bg-[#EFECE5] rounded-md transition-colors cursor-pointer"
                          title="Editar cuota pendiente"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </button>
                      ) : Number(inst.paidAmount || 0) > 0 ? (
                        <span
                          className="p-1.5 inline-flex items-center justify-center text-[#9CA3AF]"
                          title="Cuota con pagos registrados (no editable)"
                        >
                          <Lock className="h-3 w-3" />
                        </span>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
