import React, { useState, useEffect } from 'react';
import { X, Check, CalendarCheck2, AlertCircle, Calendar } from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { getTodayAsuncionISO } from '../../config/appBrand.ts';
import { hasBackendSession, patchAuthoritativeAction } from '../../services/authoritativeApi.ts';
import {
  addDaysToIsoDateSafe,
  formatIsoDateShort,
} from '../../utils/longTreatmentsAndAppointments.ts';

interface RecordTreatmentControlModalProps {
  treatment: any;
  isOpen: boolean;
  onClose: () => void;
}

export const RecordTreatmentControlModal: React.FC<RecordTreatmentControlModalProps> = ({
  treatment,
  isOpen,
  onClose,
}) => {
  const { session } = useAuth();
  const snapshot = dbStore.getSnapshot();
  const patient = treatment ? snapshot.patients.find((p) => p.id === treatment.patientId) : null;

  const todayIso = getTodayAsuncionISO();
  const currentSessions = Math.max(0, Number(treatment?.completedSessions || 0));
  const totalSessions = treatment?.totalSessions ? Number(treatment.totalSessions) : null;
  const suggestedNextSession = totalSessions
    ? Math.min(totalSessions, currentSessions + 1)
    : currentSessions + 1;

  const [completedSessions, setCompletedSessions] = useState<number>(suggestedNextSession);
  const [nextControlDate, setNextControlDate] = useState<string>(() => addDaysToIsoDateSafe(todayIso, 30));
  const [controlNote, setControlNote] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen || !treatment) return;
    const cur = Math.max(0, Number(treatment.completedSessions || 0));
    const tot = treatment.totalSessions ? Number(treatment.totalSessions) : null;
    setCompletedSessions(tot ? Math.min(tot, cur + 1) : cur + 1);
    setNextControlDate(addDaysToIsoDateSafe(getTodayAsuncionISO(), 30));
    setControlNote('');
    setError(null);
    setIsSubmitting(false);
  }, [isOpen, treatment?.id, treatment?.completedSessions, treatment?.totalSessions]);

  if (!isOpen || !treatment) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setError(null);

    if (!Number.isInteger(completedSessions) || completedSessions < 0 || completedSessions > 120) {
      setError('El número de sesiones cumplidas debe ser un entero entre 0 y 120.');
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = {
        completedSessions,
        nextControlDate: nextControlDate.trim() || null,
        controlNote: controlNote.trim() || undefined,
      };

      if (hasBackendSession()) {
        const res = await patchAuthoritativeAction<{
          treatment?: any;
          auditLogs?: any[];
          stateVersion?: number;
        }>(`/api/treatments/${treatment.id}/progress`, payload);

        dbStore.applyAuthoritativeSync(
          {
            ...(res.treatment ? { treatments: [res.treatment] } : {}),
            ...(res.auditLogs?.length ? { auditLogs: res.auditLogs } : {}),
          },
          res.stateVersion
        );
      } else {
        dbStore.updateTreatmentProgress(treatment.id, payload, session?.userId);
      }

      onClose();
    } catch (err: any) {
      setError(err?.message || 'No se pudo registrar el control clínico.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-md w-full p-5 sm:p-6 shadow-2xl border border-[#E6E2D9] animate-in fade-in zoom-in-95 duration-150">
        <div className="flex items-center justify-between pb-4 border-b border-[#EFECE5]">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-[#0F5C63] text-white flex items-center justify-center shrink-0">
              <CalendarCheck2 className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-[#1C1F1E]">
                Registrar control clínico
              </h3>
              <p className="text-xs text-[#6B706D]">
                Actualiza sesiones cumplidas y próxima cita sin registrar cobro
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 min-h-[40px] min-w-[40px] flex items-center justify-center text-[#6B706D] hover:text-[#1C1F1E] hover:bg-[#F2F0EB] rounded-lg transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div className="mt-4 p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
        )}

        <div className="mt-4 p-3.5 bg-[#F8F7F4] rounded-xl border border-[#E6E2D9] text-xs space-y-1">
          <div className="font-semibold text-[#1C1F1E]">{treatment.title}</div>
          <div className="text-[#6B706D]">
            Paciente:{' '}
            <span className="font-medium text-[#1C1F1E]">
              {patient ? `${patient.firstName} ${patient.lastName}` : 'Asignado'}
            </span>
          </div>
          <div className="text-[#6B706D] tabular-nums pt-1 border-t border-[#EFECE5]">
            Avance actual:{' '}
            <span className="font-semibold text-[#1C1F1E]">
              {totalSessions ? `${currentSessions} de ${totalSessions} sesiones` : `${currentSessions} controles`}
            </span>
            {treatment.nextControlDate && (
              <>
                {' · '}
                Control previo: <span className="font-medium text-[#1C1F1E]">{formatIsoDateShort(treatment.nextControlDate)}</span>
              </>
            )}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-[#1C1F1E] mb-1 block">
                Sesiones / controles cumplidos:
              </label>
              <input
                type="number"
                step="1"
                min="0"
                max={totalSessions ?? 120}
                inputMode="numeric"
                value={completedSessions}
                onChange={(e) => setCompletedSessions(Math.max(0, Math.round(Number(e.target.value) || 0)))}
                className="w-full text-base sm:text-xs font-semibold tabular-nums p-2.5 bg-[#F8F7F4] border border-[#E6E2D9] rounded-xl focus:bg-white focus:border-[#0F5C63] focus:outline-none min-h-[44px] sm:min-h-0"
              />
              {totalSessions && (
                <span className="text-[11px] text-[#6B706D] mt-0.5 block tabular-nums">
                  De {totalSessions} planificadas
                </span>
              )}
            </div>

            <div>
              <label className="text-xs font-semibold text-[#1C1F1E] mb-1 block">
                Fecha de próximo control:
              </label>
              <div className="relative">
                <input
                  type="date"
                  value={nextControlDate}
                  onChange={(e) => setNextControlDate(e.target.value)}
                  className="w-full text-base sm:text-xs tabular-nums p-2.5 bg-[#F8F7F4] border border-[#E6E2D9] rounded-xl focus:bg-white focus:border-[#0F5C63] focus:outline-none min-h-[44px] sm:min-h-0"
                />
                <Calendar className="h-4 w-4 text-[#6B706D] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none hidden sm:block" />
              </div>
              <div className="flex items-center gap-2 mt-1">
                <button
                  type="button"
                  onClick={() => setNextControlDate(addDaysToIsoDateSafe(todayIso, 30))}
                  className="text-[11px] font-medium text-[#0F5C63] hover:underline cursor-pointer"
                >
                  +30 días
                </button>
                <span className="text-[#D4CFC3]">·</span>
                <button
                  type="button"
                  onClick={() => setNextControlDate('')}
                  className="text-[11px] text-[#6B706D] hover:text-[#1C1F1E] cursor-pointer"
                >
                  Sin fecha
                </button>
              </div>
            </div>
          </div>

          <div>
            <label className="text-xs font-semibold text-[#1C1F1E] mb-1 block">
              Observación del control (opcional):
            </label>
            <textarea
              rows={2}
              maxLength={500}
              value={controlNote}
              onChange={(e) => setControlNote(e.target.value)}
              placeholder="Ej: Ajuste de arco superior, cambio de ligaduras, buena evolución..."
              className="w-full text-base sm:text-xs p-2.5 bg-[#F8F7F4] border border-[#E6E2D9] rounded-xl focus:bg-white focus:border-[#0F5C63] focus:outline-none"
            />
          </div>

          <div className="pt-4 border-t border-[#EFECE5] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 text-xs font-semibold text-[#525755] hover:bg-[#F2F0EB] rounded-lg transition-colors min-h-[44px] sm:min-h-[38px] cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-4 py-2 text-xs font-semibold bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-lg transition-colors flex items-center gap-1.5 disabled:opacity-50 min-h-[44px] sm:min-h-[38px] cursor-pointer"
            >
              <Check className="h-4 w-4" />
              <span>{isSubmitting ? 'Guardando...' : 'Guardar control'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
