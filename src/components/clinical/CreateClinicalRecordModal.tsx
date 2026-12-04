import React, { useState, useMemo } from 'react';
import {
  X,
  Stethoscope,
  User,
  Building2,
  FileText,
  AlertTriangle,
  Pill,
  Award,
  CheckCircle2,
  Lock
} from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { getTodayAsuncionISO } from '../../config/appBrand.ts';
import { hasBackendSession, postAuthoritativeAction } from '../../services/authoritativeApi.ts';
import {
  NO_PROFESSIONALS_MESSAGE,
  PROFESSIONAL_SELECT_PLACEHOLDER,
  formatProfessionalName,
  getActiveHealthProfessionalsForScope,
  isHealthProfessional,
  resolveDefaultProfessionalId,
} from '../../utils/healthProfessional.ts';
import { SearchableCombobox } from '../ui/SearchableCombobox.tsx';
import {
  buildPatientComboboxOptions,
  buildProfessionalComboboxOptions,
  getRecentPatientIdsFromSnapshot,
} from '../../utils/comboboxSearch.ts';

interface CreateClinicalRecordModalProps {
  initialPatientId?: string;
  onClose: () => void;
}

export const CreateClinicalRecordModal: React.FC<CreateClinicalRecordModalProps> = ({
  initialPatientId,
  onClose,
}) => {
  const { session } = useAuth();
  const snapshot = dbStore.getSnapshot();

  const activePatients = snapshot.patients.filter((p) => p.status !== 'INACTIVE');
  const patients = activePatients.length > 0 ? activePatients : snapshot.patients;
  const branches = snapshot.branches;
  const initialBranchId = session?.currentBranchId || branches[0]?.id || '';

  const [patientId, setPatientId] = useState<string>(initialPatientId || patients[0]?.id || '');
  const [branchId, setBranchId] = useState<string>(initialBranchId);
  const dentists = useMemo(
    () =>
      getActiveHealthProfessionalsForScope(snapshot.users, {
        organizationId: snapshot.organization?.id,
        branchId,
        userBranches: snapshot.userBranches,
      }),
    [snapshot.users, snapshot.organization?.id, branchId, snapshot.userBranches]
  );

  const patientOptions = useMemo(() => buildPatientComboboxOptions(patients), [patients]);
  const dentistOptions = useMemo(() => buildProfessionalComboboxOptions(dentists), [dentists]);
  const recentPatientIds = useMemo(() => getRecentPatientIdsFromSnapshot(snapshot), [snapshot.patients.length]);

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
  const [recordDate, setRecordDate] = useState<string>(() => getTodayAsuncionISO());

  const [reasonForConsultation, setReasonForConsultation] = useState<string>('');
  const [diagnosis, setDiagnosis] = useState<string>('');
  const [treatmentPerformed, setTreatmentPerformed] = useState<string>('');
  const [prescriptions, setPrescriptions] = useState<string>('');
  const [recommendations, setRecommendations] = useState<string>('');
  const [internalNotes, setInternalNotes] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const selectedPatient = patients.find((p) => p.id === patientId);
  const selectedDentist = snapshot.users.find((u) => u.id === odontologistId);

  const hasAllergy =
    selectedPatient?.allergies &&
    selectedPatient.allergies.toLowerCase() !== 'ninguna' &&
    selectedPatient.allergies.toLowerCase() !== 'ninguna conocida';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage(null);

    if (!odontologistId) {
      setProfessionalError(true);
      setErrorMessage('Debe seleccionar el profesional firmante de la evolución clínica.');
      return;
    }
    if (!patientId || !branchId || !diagnosis.trim() || !treatmentPerformed.trim()) {
      setErrorMessage('Por favor ingrese el diagnóstico médico y el procedimiento realizado.');
      return;
    }

    setIsSubmitting(true);
    try {
      if (hasBackendSession()) {
        const res = await postAuthoritativeAction<{
          clinicalRecord?: any;
          appointment?: any;
          patientBranch?: any;
          auditLogs?: any[];
          stateVersion?: number;
        }>('/api/clinical-records', {
          branchId,
          patientId,
          odontologistId,
          recordDate: recordDate || getTodayAsuncionISO(),
          reasonForConsultation: reasonForConsultation.trim() || 'Consulta odontológica programada',
          diagnosis: diagnosis.trim(),
          treatmentPerformed: treatmentPerformed.trim(),
          prescriptions: prescriptions.trim(),
          recommendations: recommendations.trim(),
          internalNotes: internalNotes.trim(),
        });

        dbStore.applyAuthoritativeSync(
          {
            ...(res.clinicalRecord ? { clinicalRecords: [res.clinicalRecord] } : {}),
            ...(res.appointment ? { appointments: [res.appointment] } : {}),
            ...(res.patientBranch ? { patientBranches: [res.patientBranch] } : {}),
            ...(res.auditLogs?.length ? { auditLogs: res.auditLogs } : {}),
          },
          res.stateVersion
        );
      } else {
        dbStore.addClinicalRecord({
          branchId,
          patientId,
          odontologistId,
          recordDate: recordDate || getTodayAsuncionISO(),
          reasonForConsultation: reasonForConsultation.trim() || 'Consulta odontológica programada',
          diagnosis: diagnosis.trim(),
          treatmentPerformed: treatmentPerformed.trim(),
          prescriptions: prescriptions.trim(),
          recommendations: recommendations.trim(),
          internalNotes: internalNotes.trim(),
          actorUserId: session?.userId,
        });
      }

      onClose();
    } catch (err: any) {
      setErrorMessage(err.message || 'Error al guardar la evolución clínica.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-2xl w-full shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-2xl bg-teal-600 text-white shadow-md shadow-teal-700/20">
              <Stethoscope className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">Registrar Evolución Clínica Odontológica</h2>
              <p className="text-xs text-slate-500">
                Firma Profesional Colegiada • Registro de Expediente Sanitario Ley 1682/01
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-600 rounded-xl transition-colors"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {errorMessage && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl flex items-start gap-2.5 text-xs text-rose-800">
              <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Patient Warning Banner if has allergies */}
          {hasAllergy && (
            <div className="p-3 bg-rose-50 border border-rose-300 rounded-2xl flex items-center gap-2 text-xs text-rose-900 font-medium">
              <AlertTriangle className="h-4 w-4 text-rose-700 shrink-0" />
              <span>
                <strong>Atención Clínica (Alergias del Paciente):</strong> {selectedPatient?.allergies}
              </span>
            </div>
          )}

          {/* Patient, Branch & Doctor Selectors */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Paciente *
              </label>
              <SearchableCombobox
                value={patientId}
                onChange={(val) => setPatientId(val)}
                options={patientOptions}
                recentIds={recentPatientIds}
                placeholder="Seleccionar paciente..."
                searchPlaceholder="Buscar por nombre, C.I., ficha o teléfono..."
                emptyMessage="No se encontraron pacientes."
                ariaLabel="Paciente"
                mobileTitle="Seleccionar paciente"
                disabled={patientOptions.length === 0}
                minDropdownWidth={340}
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Sucursal de Atención *
              </label>
              <select
                value={branchId}
                onChange={(e) => {
                  const nextBranchId = e.target.value;
                  setBranchId(nextBranchId);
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
                className="w-full text-base sm:text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 font-medium focus:ring-2 focus:ring-teal-500 focus:outline-none min-h-[44px] sm:min-h-[38px]"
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
                Odontólogo Firmante *
              </label>
              <SearchableCombobox
                value={odontologistId}
                onChange={(val) => {
                  setOdontologistId(val);
                  if (val) setProfessionalError(false);
                }}
                options={dentistOptions}
                placeholder={dentists.length === 0 ? NO_PROFESSIONALS_MESSAGE : PROFESSIONAL_SELECT_PLACEHOLDER}
                searchPlaceholder="Buscar profesional por nombre o especialidad..."
                emptyMessage="No se encontraron profesionales de la salud."
                ariaLabel="Odontólogo Firmante"
                mobileTitle="Seleccionar odontólogo firmante"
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
          </div>

          {/* Fecha de atención (permite carga histórica) y Motivo de consulta */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Fecha de Atención *
              </label>
              <input
                type="date"
                value={recordDate}
                onChange={(e) => setRecordDate(e.target.value)}
                className="w-full text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 font-medium focus:ring-2 focus:ring-teal-500 focus:outline-none"
                required
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Motivo de Consulta / Anamnesis
              </label>
              <input
                type="text"
                value={reasonForConsultation}
                onChange={(e) => setReasonForConsultation(e.target.value)}
                placeholder="Ej. Paciente refiere dolor a la masticación en pieza 1.6 desde hace 3 días..."
                className="w-full text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:ring-2 focus:ring-teal-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Diagnosis & Treatment Performed */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Diagnóstico Odontológico Clínico *
              </label>
              <textarea
                rows={3}
                value={diagnosis}
                onChange={(e) => setDiagnosis(e.target.value)}
                placeholder="Ej. Pulpitis irreversible sintomática en pieza 1.6 con compromiso cameral..."
                className="w-full text-xs bg-slate-50 border border-slate-200 rounded-xl p-3 text-slate-900 focus:ring-2 focus:ring-teal-500 focus:outline-none"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Tratamiento Odontológico Realizado *
              </label>
              <textarea
                rows={3}
                value={treatmentPerformed}
                onChange={(e) => setTreatmentPerformed(e.target.value)}
                placeholder="Ej. Apertura cameral bajo anestesia infiltrativa (Mepivacaína 2%), pulpectomía de 3 conductos e irrigación profusa con NaOCl al 2.5%..."
                className="w-full text-xs bg-slate-50 border border-slate-200 rounded-xl p-3 text-slate-900 focus:ring-2 focus:ring-teal-500 focus:outline-none"
                required
              />
            </div>
          </div>

          {/* Prescriptions & Instructions */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Receta Médica / Prescripción Farmacológica
              </label>
              <textarea
                rows={2}
                value={prescriptions}
                onChange={(e) => setPrescriptions(e.target.value)}
                placeholder="Ej. Ibuprofeno 600mg cada 8 horas por 3 días si hay dolor. Amoxicilina 875mg..."
                className="w-full text-xs bg-slate-50 border border-slate-200 rounded-xl p-3 text-slate-900 focus:ring-2 focus:ring-teal-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Recomendaciones & Cuidados Pos-operatorios
              </label>
              <textarea
                rows={2}
                value={recommendations}
                onChange={(e) => setRecommendations(e.target.value)}
                placeholder="Ej. No masticar del lado intervenido por 24hs. Hielo local intermitente. Próximo control en 7 días..."
                className="w-full text-xs bg-slate-50 border border-slate-200 rounded-xl p-3 text-slate-900 focus:ring-2 focus:ring-teal-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Internal confidential notes */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              Notas Confidenciales del Profesional (Interno)
            </label>
            <input
              type="text"
              value={internalNotes}
              onChange={(e) => setInternalNotes(e.target.value)}
              placeholder="Ej. Conducto mesiovestibular estrecho, se requiere lima #10 para permeabilización en próxima cita..."
              className="w-full text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-900 focus:ring-2 focus:ring-teal-500 focus:outline-none"
            />
          </div>

          {/* Signature preview */}
          <div className="p-3 bg-teal-50/70 border border-teal-200/80 rounded-2xl flex items-center justify-between text-xs text-teal-900">
            <div className="flex items-center gap-2">
              <Award className="h-5 w-5 text-teal-700 shrink-0" />
              <div>
                <strong>Firma Digital de Registro Profesional:</strong>{' '}
                {selectedDentist ? (
                  <>
                    Asentada por {formatProfessionalName(selectedDentist)}
                    {isHealthProfessional(selectedDentist) && selectedDentist.professionalLicense
                      ? ` (${selectedDentist.professionalLicense})`
                      : ''}
                  </>
                ) : dentists.length === 0 ? (
                  NO_PROFESSIONALS_MESSAGE
                ) : (
                  'Pendiente: seleccione el profesional firmante arriba.'
                )}
              </div>
            </div>
          </div>

          {/* Modal Actions */}
          <div className="pt-4 border-t border-slate-100 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors"
            >
              Cancelar
            </button>

            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white rounded-xl text-xs font-bold shadow-md shadow-teal-700/20 transition-all flex items-center gap-1.5"
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>{isSubmitting ? 'Guardando...' : 'Guardar y Firmar Ficha'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
