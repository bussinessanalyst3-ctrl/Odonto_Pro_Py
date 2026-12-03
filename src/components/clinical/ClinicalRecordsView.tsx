import React, { useState, useEffect } from 'react';
import {
  FileText,
  User,
  HeartPulse,
  AlertTriangle,
  Stethoscope,
  Plus,
  ShieldCheck,
  Building2,
  Calendar,
  Lock,
  Search,
  CheckCircle2,
  Clock,
  Sparkles,
  Award,
  ChevronRight
} from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { CreateClinicalRecordModal } from './CreateClinicalRecordModal.tsx';
import { ClinicalRecordDetailModal } from './ClinicalRecordDetailModal.tsx';
import {
  NO_PROFESSIONALS_MESSAGE,
  formatProfessionalName,
  getActiveHealthProfessionals,
  isHealthProfessional,
} from '../../utils/healthProfessional.ts';
import { SearchableCombobox } from '../ui/SearchableCombobox.tsx';
import {
  buildPatientComboboxOptions,
  buildProfessionalComboboxOptions,
  getRecentPatientIdsFromSnapshot,
} from '../../utils/comboboxSearch.ts';

export const ClinicalRecordsView: React.FC = () => {
  const { session } = useAuth();
  const [, setTick] = useState(0);

  useEffect(() => {
    return dbStore.subscribe(() => setTick((t) => t + 1));
  }, []);

  const snapshot = dbStore.getSnapshot();

  const userRole = session?.role || 'ODONTOLOGO';
  const isClinicalRole = userRole === 'SUPER_ADMIN' || userRole === 'ADMIN_SUCURSAL' || userRole === 'ODONTOLOGO';

  // Filters
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [selectedPatientId, setSelectedPatientId] = useState<string>('ALL');
  const [selectedBranchId, setSelectedBranchId] = useState<string>('ALL');
  const [selectedOdontologistId, setSelectedOdontologistId] = useState<string>('ALL');

  // Modals
  const [isCreateOpen, setIsCreateOpen] = useState<boolean>(false);
  const [selectedRecordForDetail, setSelectedRecordForDetail] = useState<any>(null);

  const handleOpenRecordDetail = (rec: any) => {
    setSelectedRecordForDetail(rec);
    const patient = patients.find((p) => p.id === rec.patientId);
    dbStore.addAuditLog({
      action: 'READ_SENSITIVE',
      entity: 'CLINICAL_RECORD',
      entityId: rec.id,
      userId: session?.userId,
      branchId: rec.branchId,
      description: `Acceso y lectura de historia clínica y evolución sensible de ${patient ? `${patient.firstName} ${patient.lastName} (CI ${patient.documentNumber})` : 'paciente'}`,
    });
  };

  const patients = snapshot.patients;
  const branches = snapshot.branches;
  const dentists = getActiveHealthProfessionals(snapshot.users);
  const records = snapshot.clinicalRecords || [];

  // Filter and sort clinical evolutions chronologically (most recent date first)
  const filteredRecords = records
    .filter((r) => {
      if (selectedPatientId !== 'ALL' && r.patientId !== selectedPatientId) return false;
      if (selectedBranchId !== 'ALL' && r.branchId !== selectedBranchId) return false;
      if (selectedOdontologistId !== 'ALL' && r.odontologistId !== selectedOdontologistId) return false;

      if (searchTerm.trim()) {
        const patient = patients.find((p) => p.id === r.patientId);
        const search = searchTerm.trim().toLowerCase();
        const patientMatch = Boolean(
          patient &&
            ((patient.patientCode || '').toLowerCase().includes(search) ||
              (patient.firstName || '').toLowerCase().includes(search) ||
              (patient.lastName || '').toLowerCase().includes(search) ||
              `${patient.firstName || ''} ${patient.lastName || ''}`.toLowerCase().includes(search) ||
              (patient.documentNumber || '').toLowerCase().includes(search))
        );
        const codeMatch = (r.recordCode || '').toLowerCase().includes(search);
        const diagMatch = (r.diagnosis || '').toLowerCase().includes(search);
        const treatMatch = (r.treatmentPerformed || '').toLowerCase().includes(search);
        return codeMatch || patientMatch || diagMatch || treatMatch;
      }

      return true;
    })
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="bg-white rounded-lg p-5 border border-[#E6E2D9]">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-[#1C1F1E]">
              Historia clínica
            </h1>
            <p className="text-xs text-[#6B706D] mt-0.5">
              Ley N° 1682/01 · Evoluciones odontológicas y registro MSPBS
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            {isClinicalRole ? (
              <button
                onClick={() => setIsCreateOpen(true)}
                className="px-4 py-2.5 min-h-[42px] bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-lg font-medium text-sm flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>Nueva evolución</span>
              </button>
            ) : (
              <div className="px-3 py-1.5 bg-[#FEF6E7] border border-[#F5D69B] rounded-md text-xs font-medium text-[#92400E] flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 text-[#92400E]" />
                <span>Solo lectura</span>
              </div>
            )}
          </div>
        </div>

        {/* Security & Access Restriction Notice */}
        {!isClinicalRole && (
          <div className="mt-4 p-3 bg-amber-50/80 border border-amber-200 rounded-2xl text-xs text-amber-900 flex items-start gap-2.5">
            <ShieldCheck className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <strong>Restricción por Rol Sanitario (Ley N° 1682/01):</strong> Los usuarios con rol
              Recepción o Caja no poseen permisos para alterar o registrar diagnósticos médicos ni
              prescripciones farmacológicas. Solamente el personal odontológico colegiado puede asentar
              evoluciones clínicas.
            </div>
          </div>
        )}

        {/* Search & Filter Toolbar */}
        <div className="mt-6 pt-5 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Quick search input */}
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Buscar en Fichas
            </label>
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Código (EVO-..., PAC-...), nombre, C.I. o diagnóstico..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full text-xs bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-3 py-2 text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>
          </div>

          {/* Patient Selector */}
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Filtrar por Paciente
            </label>
            <SearchableCombobox
              value={selectedPatientId === 'ALL' ? '' : selectedPatientId}
              onChange={(val) => setSelectedPatientId(val || 'ALL')}
              options={buildPatientComboboxOptions(patients)}
              recentIds={getRecentPatientIdsFromSnapshot(snapshot)}
              allowEmpty
              emptyOptionLabel={`Todos los Pacientes (${patients.length})`}
              placeholder={`Todos los Pacientes (${patients.length})`}
              searchPlaceholder="Buscar paciente por nombre, C.I., ficha o teléfono..."
              emptyMessage="No se encontraron pacientes."
              ariaLabel="Filtrar por Paciente"
              mobileTitle="Filtrar por paciente"
              minDropdownWidth={340}
            />
          </div>

          {/* Branch filter */}
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Sucursal de Atención
            </label>
            <select
              value={selectedBranchId}
              onChange={(e) => setSelectedBranchId(e.target.value)}
              className="w-full text-base sm:text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500 min-h-[44px] sm:min-h-[38px]"
            >
              <option value="ALL">Todas las Sucursales ({branches.length})</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.city})
                </option>
              ))}
            </select>
          </div>

          {/* Odontologist filter */}
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Odontólogo Firmante
            </label>
            <SearchableCombobox
              value={selectedOdontologistId === 'ALL' ? '' : selectedOdontologistId}
              onChange={(val) => setSelectedOdontologistId(val || 'ALL')}
              options={buildProfessionalComboboxOptions(dentists)}
              allowEmpty
              emptyOptionLabel={`Todos los Odontólogos (${dentists.length})`}
              placeholder={`Todos los Odontólogos (${dentists.length})`}
              searchPlaceholder="Buscar profesional por nombre o especialidad..."
              emptyMessage={dentists.length === 0 ? NO_PROFESSIONALS_MESSAGE : 'No se encontraron profesionales.'}
              ariaLabel="Filtrar por Odontólogo Firmante"
              mobileTitle="Filtrar por odontólogo"
              minDropdownWidth={280}
            />
          </div>
        </div>
      </div>

      {/* Clinical Records List */}
      {filteredRecords.length === 0 ? (
        <div className="bg-white rounded-3xl p-12 text-center border border-slate-200">
          <FileText className="h-12 w-12 text-slate-300 mx-auto mb-3" />
          <h3 className="text-base font-bold text-slate-800">No se encontraron evoluciones clínicas</h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto mt-1">
            No existen registros con los filtros seleccionados o aún no se han registrado notas clínicas para los pacientes.
          </p>
          {isClinicalRole && (
            <button
              onClick={() => setIsCreateOpen(true)}
              className="mt-4 px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <Plus className="h-4 w-4" />
              <span>Registrar Primera Evolución</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {filteredRecords.map((rec) => {
            const patient = patients.find((p) => p.id === rec.patientId);
            const dentist = snapshot.users.find((u) => u.id === rec.odontologistId);
            const branch = branches.find((b) => b.id === rec.branchId);

            const hasAllergy =
              patient?.allergies &&
              patient.allergies.toLowerCase() !== 'ninguna' &&
              patient.allergies.toLowerCase() !== 'ninguna conocida';

            const recordDate = new Date(rec.createdAt).toLocaleDateString('es-PY', {
              timeZone: 'America/Asuncion',
              year: 'numeric',
              month: 'long',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            });

            return (
              <div
                key={rec.id}
                className="bg-white rounded-3xl p-6 border border-slate-200 shadow-xs hover:border-slate-300 transition-all space-y-4"
              >
                {/* Header: Date, Patient, Branch & Doctor */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                  <div className="flex items-center gap-3.5">
                    <div className="h-11 w-11 rounded-2xl bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center font-bold text-sm shrink-0">
                      {patient ? `${patient.firstName.charAt(0)}${patient.lastName.charAt(0)}` : 'PX'}
                    </div>

                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        {rec.recordCode && (
                          <span className="font-mono text-[11px] font-semibold text-[#0F5C63] bg-[#ECF5F5] border border-[#B9D9DC] px-1.5 py-0.5 rounded tabular-nums">
                            {rec.recordCode}
                          </span>
                        )}
                        <span className="font-bold text-slate-900 text-base">
                          {patient ? `${patient.firstName} ${patient.lastName}` : 'Paciente No Identificado'}
                        </span>
                        {patient?.patientCode && (
                          <span className="font-mono text-xs font-semibold text-[#525755] tabular-nums">
                            {patient.patientCode}
                          </span>
                        )}
                        {patient && (
                          <span className="px-2 py-0.5 rounded-full text-xs font-mono font-bold bg-slate-100 text-slate-700">
                            C.I. {patient.documentNumber}
                          </span>
                        )}
                        {hasAllergy && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200 flex items-center gap-1">
                            <AlertTriangle className="h-3 w-3" />
                            Alergia: {patient.allergies}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-3 text-xs text-slate-500 mt-0.5">
                        <span className="flex items-center gap-1">
                          <Calendar className="h-3.5 w-3.5 text-slate-400" />
                          {recordDate}
                        </span>
                        <span>•</span>
                        <span className="flex items-center gap-1">
                          <Building2 className="h-3.5 w-3.5 text-slate-400" />
                          {branch?.name || 'Clínica Principal'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="text-right">
                      <div className="text-xs font-bold text-slate-900 flex items-center justify-end gap-1.5">
                        <Stethoscope className="h-3.5 w-3.5 text-teal-600" />
                        <span>{dentist ? formatProfessionalName(dentist) : ((rec as any).historicalDoctorName || 'Odontólogo Tratante')}</span>
                      </div>
                      {((rec as any).odontologistLicenseSnapshot || (dentist && isHealthProfessional(dentist) && dentist.professionalLicense)) && (
                        <div className="text-[11px] text-teal-700 font-semibold">
                          Reg. Profesional: {(rec as any).odontologistLicenseSnapshot || dentist?.professionalLicense}
                        </div>
                      )}
                    </div>

                    <button
                      onClick={() => handleOpenRecordDetail(rec)}
                      className="px-3 py-1.5 text-xs font-semibold text-teal-700 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-xl transition-colors inline-flex items-center gap-1"
                    >
                      <span>Ver Ficha Completa</span>
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Clinical Content Summary */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  {/* Diagnosis */}
                  <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-100 space-y-1">
                    <div className="font-bold text-slate-900 uppercase tracking-wider text-[11px] text-teal-900 flex items-center gap-1.5">
                      <FileText className="h-3.5 w-3.5 text-teal-700" />
                      <span>Diagnóstico Clínico / Motivo</span>
                    </div>
                    <p className="text-slate-700 font-medium">{rec.diagnosis}</p>
                    {rec.reasonForConsultation && (
                      <p className="text-slate-500 italic">"{rec.reasonForConsultation}"</p>
                    )}
                  </div>

                  {/* Treatment Performed */}
                  <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-100 space-y-1">
                    <div className="font-bold text-slate-900 uppercase tracking-wider text-[11px] text-teal-900 flex items-center gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 text-teal-700" />
                      <span>Tratamiento Realizado en Sesión</span>
                    </div>
                    <p className="text-slate-700 font-medium">{rec.treatmentPerformed}</p>
                  </div>
                </div>

                {/* Prescriptions & Instructions if available */}
                {(rec.prescriptions || rec.recommendations) && (
                  <div className="p-3 bg-teal-50/50 rounded-2xl border border-teal-100/70 text-xs text-slate-700 space-y-1">
                    {rec.prescriptions && (
                      <div>
                        <strong className="text-teal-900 font-semibold">Receta Odontológica / Fármacos: </strong>
                        <span>{rec.prescriptions}</span>
                      </div>
                    )}
                    {rec.recommendations && (
                      <div>
                        <strong className="text-teal-900 font-semibold">Indicaciones Pos-operatorias: </strong>
                        <span>{rec.recommendations}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Create Record Modal */}
      {isCreateOpen && (
        <CreateClinicalRecordModal onClose={() => setIsCreateOpen(false)} />
      )}

      {/* Detail Record Modal */}
      {selectedRecordForDetail && (
        <ClinicalRecordDetailModal
          record={selectedRecordForDetail}
          onClose={() => setSelectedRecordForDetail(null)}
        />
      )}
    </div>
  );
};
