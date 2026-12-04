import React, { useState, useEffect, useMemo } from 'react';
import {
  FileText,
  AlertTriangle,
  Stethoscope,
  Plus,
  ShieldCheck,
  Building2,
  Calendar,
  Lock,
  CheckCircle2,
  ChevronRight
} from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { CreateClinicalRecordModal } from './CreateClinicalRecordModal.tsx';
import { ClinicalRecordDetailModal } from './ClinicalRecordDetailModal.tsx';
import {
  formatProfessionalName,
  getActiveHealthProfessionals,
  isHealthProfessional,
} from '../../utils/healthProfessional.ts';
import { ListFilterBar } from '../ui/ListFilterBar.tsx';
import { ListPagination } from '../ui/ListPagination.tsx';
import {
  DEFAULT_LIST_PAGE_SIZE,
  ListPageSize,
  compareStringsSpanish,
  matchesSearchTokens,
  paginateItems,
  prepareSearchIndex,
  toTimestampSafe,
  tokenizeSearchQuery,
} from '../../utils/listSearch.ts';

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
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [sortBy, setSortBy] = useState<'date_desc' | 'date_asc' | 'patient_asc'>('date_desc');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<ListPageSize>(DEFAULT_LIST_PAGE_SIZE);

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

  const patientById = useMemo(
    () => new Map(patients.map((p) => [p.id, p])),
    [patients]
  );
  const userById = useMemo(
    () => new Map(snapshot.users.map((u) => [u.id, u])),
    [snapshot.users]
  );
  const branchById = useMemo(
    () => new Map(branches.map((b) => [b.id, b])),
    [branches]
  );

  const indexedRecords = useMemo(
    () =>
      prepareSearchIndex(records, (r) => {
        const patient = patientById.get(r.patientId);
        const doc = userById.get(r.odontologistId);
        const br = branchById.get(r.branchId);
        return [
          r.recordCode,
          patient?.patientCode,
          patient?.firstName,
          patient?.lastName,
          patient?.documentNumber,
          r.diagnosis,
          r.reasonForConsultation,
          r.treatmentPerformed,
          r.prescriptions,
          r.recommendations,
          doc ? formatProfessionalName(doc) : (r as any).historicalDoctorName,
          br?.name,
        ];
      }),
    [records, patientById, userById, branchById]
  );

  // Filter and sort clinical evolutions
  const filteredRecords = useMemo(() => {
    const tokens = tokenizeSearchQuery(searchTerm);
    const matched = indexedRecords
      .filter(({ item: r, haystack }) => {
        if (selectedPatientId !== 'ALL' && r.patientId !== selectedPatientId) return false;
        if (selectedBranchId !== 'ALL' && r.branchId !== selectedBranchId) return false;
        if (selectedOdontologistId !== 'ALL' && r.odontologistId !== selectedOdontologistId) return false;
        if (dateFrom || dateTo) {
          const isoDate = String(r.createdAt || '').slice(0, 10);
          if (dateFrom && isoDate < dateFrom) return false;
          if (dateTo && isoDate > dateTo) return false;
        }
        if (tokens.length > 0 && !matchesSearchTokens(haystack, tokens)) return false;
        return true;
      })
      .map((entry) => entry.item);

    return [...matched].sort((a, b) => {
      if (sortBy === 'date_asc') {
        return toTimestampSafe(a.createdAt) - toTimestampSafe(b.createdAt);
      }
      if (sortBy === 'patient_asc') {
        const pa = patientById.get(a.patientId);
        const pb = patientById.get(b.patientId);
        return compareStringsSpanish(
          `${pa?.firstName || ''} ${pa?.lastName || ''}`,
          `${pb?.firstName || ''} ${pb?.lastName || ''}`
        );
      }
      return toTimestampSafe(b.createdAt) - toTimestampSafe(a.createdAt);
    });
  }, [
    indexedRecords,
    searchTerm,
    selectedPatientId,
    selectedBranchId,
    selectedOdontologistId,
    dateFrom,
    dateTo,
    sortBy,
    patientById,
  ]);

  const pagination = useMemo(
    () => paginateItems(filteredRecords, currentPage, pageSize),
    [filteredRecords, currentPage, pageSize]
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, selectedPatientId, selectedBranchId, selectedOdontologistId, dateFrom, dateTo, sortBy, pageSize]);

  const hasActiveFilters = Boolean(
    searchTerm.trim() ||
      selectedPatientId !== 'ALL' ||
      selectedBranchId !== 'ALL' ||
      selectedOdontologistId !== 'ALL' ||
      dateFrom ||
      dateTo ||
      sortBy !== 'date_desc'
  );

  const handleClearFilters = () => {
    setSearchTerm('');
    setSelectedPatientId('ALL');
    setSelectedBranchId('ALL');
    setSelectedOdontologistId('ALL');
    setDateFrom('');
    setDateTo('');
    setSortBy('date_desc');
    setCurrentPage(1);
  };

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
        <div className="mt-5 pt-4 border-t border-[#EFECE5]">
          <ListFilterBar
            compact
            className="border-0 p-0 bg-transparent"
            searchValue={searchTerm}
            onSearchChange={setSearchTerm}
            searchPlaceholder="Buscar por código (EVO-..., PAC-...), paciente, C.I., diagnóstico, tratamiento o profesional..."
            filteredCount={filteredRecords.length}
            totalCount={records.length}
            itemLabel="evoluciones"
            hasActiveFilters={hasActiveFilters}
            onClearFilters={handleClearFilters}
            filters={[
              {
                id: 'clinical-patient',
                label: 'Paciente',
                value: selectedPatientId,
                onChange: setSelectedPatientId,
                options: [
                  { value: 'ALL', label: `Todos los pacientes (${patients.length})` },
                  ...patients.map((p) => ({
                    value: p.id,
                    label: `${p.firstName} ${p.lastName} · C.I. ${p.documentNumber}`,
                  })),
                ],
              },
              {
                id: 'clinical-branch',
                label: 'Sucursal',
                value: selectedBranchId,
                onChange: setSelectedBranchId,
                options: [
                  { value: 'ALL', label: `Todas las sucursales (${branches.length})` },
                  ...branches.map((b) => ({ value: b.id, label: `${b.name} (${b.city})` })),
                ],
              },
              {
                id: 'clinical-doctor',
                label: 'Profesional',
                value: selectedOdontologistId,
                onChange: setSelectedOdontologistId,
                options: [
                  { value: 'ALL', label: `Todos los profesionales (${dentists.length})` },
                  ...dentists.map((d) => ({ value: d.id, label: formatProfessionalName(d) })),
                ],
              },
            ]}
            dateRange={{
              from: dateFrom,
              to: dateTo,
              onFromChange: setDateFrom,
              onToChange: setDateTo,
            }}
            sort={{
              value: sortBy,
              onChange: (val) => setSortBy(val as any),
              options: [
                { value: 'date_desc', label: 'Más recientes' },
                { value: 'date_asc', label: 'Más antiguas' },
                { value: 'patient_asc', label: 'Paciente (A–Z)' },
              ],
            }}
          />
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
          {pagination.pageItems.map((rec) => {
            const patient = patientById.get(rec.patientId);
            const dentist = userById.get(rec.odontologistId);
            const branch = branchById.get(rec.branchId);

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

      <ListPagination
        currentPage={pagination.currentPage}
        totalPages={pagination.totalPages}
        totalItems={pagination.totalItems}
        pageSize={pagination.pageSize}
        startIndex={pagination.startIndex}
        endIndex={pagination.endIndex}
        onPageChange={setCurrentPage}
        onPageSizeChange={(size) => {
          setPageSize(size);
          setCurrentPage(1);
        }}
        itemLabel="evoluciones"
      />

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
