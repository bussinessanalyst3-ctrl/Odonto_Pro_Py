import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  Calendar,
  Clock,
  User,
  Stethoscope,
  Building2,
  Armchair,
  AlertTriangle,
  CheckCircle2,
  FileText
} from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { getTodayAsuncionISO } from '../../config/appBrand.ts';
import { hasBackendSession, postAuthoritativeAction } from '../../services/authoritativeApi.ts';
import {
  NO_PROFESSIONALS_MESSAGE,
  PROFESSIONAL_SELECT_PLACEHOLDER,
  getActiveHealthProfessionalsForScope,
  resolveDefaultProfessionalId,
} from '../../utils/healthProfessional.ts';
import { SearchableCombobox } from '../ui/SearchableCombobox.tsx';
import {
  buildPatientComboboxOptions,
  buildProfessionalComboboxOptions,
  buildServiceComboboxOptions,
  getRecentPatientIdsFromSnapshot,
  getRecentServiceIdsFromSnapshot,
} from '../../utils/comboboxSearch.ts';
import {
  APPOINTMENT_TYPE_META,
  AppointmentType,
  isLongTreatmentPlan,
  VALID_APPOINTMENT_TYPES,
} from '../../utils/longTreatmentsAndAppointments.ts';

interface CreateAppointmentModalProps {
  initialDate?: string;
  onClose: () => void;
}

export const CreateAppointmentModal: React.FC<CreateAppointmentModalProps> = ({
  initialDate,
  onClose,
}) => {
  const { session } = useAuth();
  const [, setStoreTick] = useState(0);
  useEffect(() => dbStore.subscribe(() => setStoreTick((t) => t + 1)), []);
  const snapshot = dbStore.getSnapshot();

  const branches = snapshot.branches;
  const activePatients = snapshot.patients.filter((p) => p.status !== 'INACTIVE');
  const patients = activePatients.length > 0 ? activePatients : snapshot.patients;
  const services = (snapshot.services || []).filter(
    (s) => !s.deletedAt && String(s.status || 'ACTIVE').toUpperCase() !== 'INACTIVE'
  );

  const initialBranchId = session?.currentBranchId || branches[0]?.id || '';
  const [branchId, setBranchId] = useState<string>(initialBranchId);
  const [patientId, setPatientId] = useState<string>(patients[0]?.id || '');
  const dentists = useMemo(
    () =>
      getActiveHealthProfessionalsForScope(snapshot.users, {
        organizationId: snapshot.organization?.id,
        branchId,
        userBranches: snapshot.userBranches,
      }),
    [snapshot.users, snapshot.organization?.id, branchId, snapshot.userBranches]
  );
  const [odontologistId, setOdontologistId] = useState<string>(() =>
    resolveDefaultProfessionalId({
      professionals: getActiveHealthProfessionalsForScope(snapshot.users, {
        organizationId: snapshot.organization?.id,
        branchId: initialBranchId,
        userBranches: snapshot.userBranches,
      }),
      currentUserId: session?.userId,
      isEditing: false,
    })
  );
  const [professionalError, setProfessionalError] = useState<boolean>(false);
  const [dentalChairId, setDentalChairId] = useState<string>('');
  const [appointmentType, setAppointmentType] = useState<AppointmentType>('PRIMERA_CONSULTA');
  const [serviceId, setServiceId] = useState<string>('');
  const [linkedTreatmentId, setLinkedTreatmentId] = useState<string>('');
  const [appointmentDate, setAppointmentDate] = useState<string>(initialDate || getTodayAsuncionISO());
  const [startTime, setStartTime] = useState<string>('09:00');
  const [durationMin, setDurationMin] = useState<number>(30);
  const [reason, setReason] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  // Available chairs for chosen branch
  const availableChairs = (snapshot.dentalChairs || []).filter(
    (c) => c.branchId === branchId && c.status !== 'INACTIVE'
  );

  const recentPatientIds = useMemo(
    () => getRecentPatientIdsFromSnapshot(snapshot),
    [snapshot.appointments.length, snapshot.patients.length]
  );
  const recentServiceIds = useMemo(
    () => getRecentServiceIdsFromSnapshot(snapshot),
    [snapshot.appointments.length, snapshot.services.length]
  );
  const patientOptions = useMemo(() => buildPatientComboboxOptions(patients), [patients]);
  const dentistOptions = useMemo(() => buildProfessionalComboboxOptions(dentists), [dentists]);
  const serviceOptions = useMemo(() => buildServiceComboboxOptions(services), [services]);

  const patientActiveLongTreatments = useMemo(() => {
    if (!patientId) return [];
    return (snapshot.treatments || []).filter(
      (t: any) =>
        t.patientId === patientId &&
        t.status !== 'COMPLETADO' &&
        t.status !== 'CANCELADO' &&
        isLongTreatmentPlan(t)
    );
  }, [patientId, snapshot.treatments]);

  const handleAppointmentTypeChange = (nextType: AppointmentType) => {
    setAppointmentType(nextType);
    setErrorMessage(null);
    const meta = APPOINTMENT_TYPE_META[nextType];
    if (nextType !== 'SERVICIO') {
      setServiceId('');
      setDurationMin(meta.defaultDurationMin);
    } else if (serviceId) {
      const svc = services.find((s) => s.id === serviceId);
      if (svc?.defaultDurationMin) setDurationMin(svc.defaultDurationMin);
    } else {
      setDurationMin(meta.defaultDurationMin);
    }
    if (nextType !== 'CONTROL') {
      setLinkedTreatmentId('');
    }
  };

  // Automatically update duration when service changes
  const handleServiceChange = (sId: string) => {
    setServiceId(sId);
    const svc = services.find((s) => s.id === sId);
    if (svc && svc.defaultDurationMin) {
      setDurationMin(svc.defaultDurationMin);
    }
  };

  // Compute end time based on start time + duration
  const computeEndTime = (startStr: string, dur: number): string | null => {
    const [h, m] = startStr.split(':').map(Number);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    const totalMin = h * 60 + m + dur;
    if (totalMin > 23 * 60 + 59) return null;
    const endH = Math.floor(totalMin / 60);
    const endM = totalMin % 60;
    return `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}:00`;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage(null);

    if (!patientId || !branchId) {
      setErrorMessage('Por favor seleccione paciente y sucursal.');
      return;
    }
    if (!odontologistId) {
      setProfessionalError(true);
      setErrorMessage('Debe seleccionar un profesional tratante para agendar la cita.');
      return;
    }
    if (appointmentType === 'SERVICIO' && !serviceId) {
      setErrorMessage('Debe seleccionar un servicio del catálogo o elegir otro tipo de turno (Primera consulta, Control o Urgencia).');
      return;
    }

    const calculatedEndTime = computeEndTime(startTime, durationMin);
    if (!calculatedEndTime) {
      setErrorMessage('El horario supera el cierre del día (23:59). Ajuste la hora de inicio o la duración.');
      return;
    }

    setIsSubmitting(true);

    try {
      const defaultReason = APPOINTMENT_TYPE_META[appointmentType].defaultReason;
      const payload = {
        branchId,
        dentalChairId: dentalChairId || undefined,
        patientId,
        odontologistId,
        appointmentType,
        serviceId: appointmentType === 'SERVICIO' ? serviceId : null,
        appointmentDate,
        startTime: `${startTime}:00`,
        endTime: calculatedEndTime,
        durationMin,
        reason: reason.trim() || defaultReason,
        notes,
      };

      if (hasBackendSession()) {
        const result = await postAuthoritativeAction('/api/appointments', payload);
        dbStore.applyAuthoritativeSync(
          {
            appointments: [result.appointment],
            ...(result.patientBranch ? { patientBranches: [result.patientBranch] } : {}),
            ...(result.auditLogs?.length ? { auditLogs: result.auditLogs } : {}),
          },
          result.stateVersion
        );
      } else {
        // Offline mode: find first free chair automatically if not explicitly chosen
        let resolvedChairId = dentalChairId || undefined;
        if (!resolvedChairId && availableChairs.length > 0) {
          const freeChair = availableChairs.find((ch) => {
            const check = dbStore.checkDoubleBooking({
              branchId,
              appointmentDate,
              startTime: `${startTime}:00`,
              endTime: calculatedEndTime,
              dentalChairId: ch.id,
            });
            return !check.hasConflict;
          });
          resolvedChairId = freeChair ? freeChair.id : availableChairs[0].id;
        }
        dbStore.addAppointment({
          ...payload,
          dentalChairId: resolvedChairId,
          actorUserId: session?.userId,
        });
      }

      onClose();
    } catch (err: any) {
      setErrorMessage(err.message || 'Error al validar conflicto de reserva.');
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-2.5 md:p-4">
      <div className="bg-white rounded-2xl md:rounded-3xl max-w-xl w-full shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150 max-h-[92dvh] flex flex-col">
        {/* Modal Header */}
        <div className="p-3.5 md:p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/70 shrink-0 gap-2">
          <div className="flex items-center gap-2.5 md:gap-3 min-w-0">
            <div className="p-2 md:p-2.5 rounded-xl md:rounded-2xl bg-teal-600 text-white shadow-md shadow-teal-700/20 shrink-0">
              <Calendar className="h-4 w-4 md:h-5 md:w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base md:text-lg font-bold text-slate-900 truncate">Agendar Cita Odontológica</h2>
              <p className="text-[11px] md:text-xs text-slate-500 truncate">
                Validación activa de horario con prevención de Double Booking
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 md:p-1.5 min-h-[44px] min-w-[44px] md:min-h-0 md:min-w-0 flex items-center justify-center text-slate-400 hover:text-slate-600 rounded-xl transition-colors shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Modal Form */}
        <form onSubmit={handleSubmit} className="p-3.5 md:p-6 space-y-3 md:space-y-4 overflow-y-auto">
          {errorMessage && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl flex items-start gap-2.5 text-xs text-rose-800">
              <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <strong className="font-semibold block">Conflicto de Reserva Detectado:</strong>
                <span>{errorMessage}</span>
              </div>
            </div>
          )}

          {/* Patient Selection */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              Paciente (Ficha Médica) *
            </label>
            <SearchableCombobox
              value={patientId}
              onChange={(val) => setPatientId(val)}
              options={patientOptions}
              recentIds={recentPatientIds}
              placeholder="Seleccionar paciente..."
              searchPlaceholder="Buscar por nombre, C.I., ficha o teléfono..."
              emptyMessage="No se encontraron pacientes. Revise el nombre, C.I. o teléfono."
              ariaLabel="Paciente (Ficha Médica)"
              mobileTitle="Seleccionar paciente"
              disabled={patientOptions.length === 0}
              minDropdownWidth={360}
            />
          </div>

          {/* Branch & Dental Chair */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Sucursal *
              </label>
              <select
                value={branchId}
                onChange={(e) => {
                  const nextBranchId = e.target.value;
                  setBranchId(nextBranchId);
                  setDentalChairId('');
                  const nextDentists = getActiveHealthProfessionalsForScope(snapshot.users, {
                    organizationId: snapshot.organization?.id,
                    branchId: nextBranchId,
                    userBranches: snapshot.userBranches,
                  });
                  if (!odontologistId || !nextDentists.some((d) => d.id === odontologistId)) {
                    setOdontologistId(
                      resolveDefaultProfessionalId({
                        professionals: nextDentists,
                        currentUserId: session?.userId,
                        isEditing: false,
                      })
                    );
                  }
                }}
                className="w-full text-base md:text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-slate-900 font-medium focus:ring-2 focus:ring-teal-500 focus:outline-none min-h-[44px] md:min-h-0"
                required
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.city})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Sillón Dental (Box Clínico) *
              </label>
              <select
                value={dentalChairId}
                onChange={(e) => setDentalChairId(e.target.value)}
                className="w-full text-base md:text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-slate-900 font-medium focus:ring-2 focus:ring-teal-500 focus:outline-none min-h-[44px] md:min-h-0"
              >
                <option value="">Automático (Primer sillón libre)</option>
                {availableChairs.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.room || 'Consultorio'})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Tipo de Turno (Sin arancel obligatorio vs Servicio del catálogo) */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-[#1C1F1E]">
              Tipo de Turno *
            </label>
            <div
              role="radiogroup"
              aria-label="Tipo de turno"
              className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 bg-[#F8F7F4] border border-[#E6E2D9] rounded-xl"
            >
              {VALID_APPOINTMENT_TYPES.map((typeKey) => {
                const meta = APPOINTMENT_TYPE_META[typeKey];
                const isActive = appointmentType === typeKey;
                return (
                  <button
                    key={typeKey}
                    type="button"
                    role="radio"
                    aria-checked={isActive}
                    onClick={() => handleAppointmentTypeChange(typeKey)}
                    className={`px-2.5 py-2 rounded-lg text-xs font-semibold transition-colors min-h-[44px] sm:min-h-[36px] whitespace-nowrap cursor-pointer ${
                      isActive
                        ? 'bg-[#0F5C63] text-white'
                        : 'text-[#525755] hover:text-[#1C1F1E] hover:bg-white/80'
                    }`}
                  >
                    {meta.shortLabel}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-[#6B706D]">
              {APPOINTMENT_TYPE_META[appointmentType].helperText}
            </p>
          </div>

          {/* Vinculación rápida a plan largo activo cuando el turno es de Control */}
          {appointmentType === 'CONTROL' && patientActiveLongTreatments.length > 0 && (
            <div className="p-3 bg-[#F8F7F4] border border-[#E6E2D9] rounded-xl space-y-1.5">
              <label className="block text-[11px] font-semibold text-[#1C1F1E]">
                Referencia de plan activo del paciente (opcional):
              </label>
              <select
                value={linkedTreatmentId}
                onChange={(e) => {
                  const tId = e.target.value;
                  setLinkedTreatmentId(tId);
                  const chosen = patientActiveLongTreatments.find((t: any) => t.id === tId);
                  if (chosen) {
                    const nextNum = Number(chosen.completedSessions || 0) + 1;
                    const suffix = chosen.totalSessions
                      ? ` (Sesión ${Math.min(Number(chosen.totalSessions), nextNum)}/${chosen.totalSessions})`
                      : '';
                    setReason(`Control de ${chosen.title}${suffix}`);
                  }
                }}
                className="w-full text-base md:text-xs bg-white border border-[#E6E2D9] rounded-lg px-3 py-2 text-[#1C1F1E] focus:border-[#0F5C63] focus:outline-none min-h-[44px] md:min-h-0"
              >
                <option value="">Sin vincular a un plan específico</option>
                {patientActiveLongTreatments.map((t: any) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                    {t.totalSessions ? ` (${t.completedSessions || 0}/${t.totalSessions})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Odontologist & Optional Service */}
          <div className={`grid grid-cols-1 ${appointmentType === 'SERVICIO' ? 'sm:grid-cols-2' : ''} gap-3`}>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Odontólogo Tratante *
              </label>
              <SearchableCombobox
                value={odontologistId}
                onChange={(val) => {
                  setOdontologistId(val);
                  if (val) setProfessionalError(false);
                }}
                options={dentistOptions}
                placeholder={dentists.length === 0 ? NO_PROFESSIONALS_MESSAGE : PROFESSIONAL_SELECT_PLACEHOLDER}
                searchPlaceholder="Buscar por nombre o especialidad..."
                emptyMessage="No se encontraron profesionales de la salud."
                ariaLabel="Odontólogo Tratante"
                mobileTitle="Seleccionar profesional"
                disabled={dentists.length === 0}
                hasError={professionalError && !odontologistId}
                minDropdownWidth={300}
              />
              {dentists.length === 0 && (
                <p className="text-[11px] text-amber-700 font-medium mt-1">
                  {NO_PROFESSIONALS_MESSAGE}
                </p>
              )}
            </div>

            {appointmentType === 'SERVICIO' && (
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Servicio del Catálogo *
                </label>
                <SearchableCombobox
                  value={serviceId}
                  onChange={(val) => handleServiceChange(val)}
                  options={serviceOptions}
                  recentIds={recentServiceIds}
                  showCategoryFilter
                  placeholder="Seleccionar servicio..."
                  searchPlaceholder="Buscar servicio por código, nombre o categoría..."
                  emptyMessage="No se encontraron servicios. Revise la búsqueda o el filtro de categoría."
                  ariaLabel="Servicio / Prestación"
                  mobileTitle="Seleccionar servicio"
                  disabled={serviceOptions.length === 0}
                  minDropdownWidth={400}
                />
              </div>
            )}
          </div>

          {/* Date, Time & Duration */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Fecha de la Cita *
              </label>
              <input
                type="date"
                value={appointmentDate}
                onChange={(e) => setAppointmentDate(e.target.value)}
                className="w-full text-base md:text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-slate-900 font-medium focus:ring-2 focus:ring-teal-500 focus:outline-none min-h-[44px] md:min-h-0"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Hora de Inicio (24h) *
              </label>
              <input
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                step="900"
                className="w-full text-base md:text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-slate-900 font-medium focus:ring-2 focus:ring-teal-500 focus:outline-none min-h-[44px] md:min-h-0"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Duración (Minutos) *
              </label>
              <select
                value={durationMin}
                onChange={(e) => setDurationMin(Number(e.target.value))}
                className="w-full text-base md:text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-slate-900 font-medium focus:ring-2 focus:ring-teal-500 focus:outline-none min-h-[44px] md:min-h-0"
              >
                <option value={15}>15 minutos</option>
                <option value={20}>20 minutos</option>
                <option value={30}>30 minutos</option>
                <option value={45}>45 minutos</option>
                <option value={60}>60 minutos (1 hora)</option>
                <option value={90}>90 minutos (1.5 horas)</option>
                <option value={120}>120 minutos (2 horas)</option>
              </select>
            </div>
          </div>

          {/* Reason & Clinical Notes */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              Motivo de la Cita / Observaciones
            </label>
            <textarea
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ej. Dolor agudo en molar superior derecho, requiere evaluación y radiografía periapical..."
              className="w-full text-base md:text-xs bg-slate-50 border border-slate-200 rounded-xl p-3 text-slate-900 focus:ring-2 focus:ring-teal-500 focus:outline-none"
            />
          </div>

          {/* Footer actions */}
          <div className="pt-3 md:pt-4 border-t border-slate-100 flex items-center justify-end gap-2.5">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors disabled:opacity-50 min-h-[44px] md:min-h-0"
            >
              Cancelar
            </button>

            <button
              type="submit"
              disabled={isSubmitting}
              className="px-4 md:px-5 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold shadow-md shadow-teal-700/20 transition-all flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed min-h-[44px] md:min-h-0"
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>{isSubmitting ? 'Validando...' : 'Confirmar y Agendar'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
