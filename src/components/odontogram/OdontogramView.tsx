import React, { useState, useMemo, useEffect } from 'react';
import {
  Plus,
  Save,
  Printer,
  AlertCircle,
  Check,
} from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { ToothSVG, ToothData } from './ToothSVG.tsx';
import { ToothClinicalDrawer, CONDITIONS_CATALOG } from './ToothClinicalDrawer.tsx';
import { useAuth } from '../../auth/authContext.tsx';
import { hasBackendSession, postAuthoritativeAction } from '../../services/authoritativeApi.ts';
import { buildCleanPrintDocumentTitle, printCleanDocument } from '../../utils/cleanPrint.ts';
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

interface OdontogramViewProps {
  initialPatientId?: string;
  onNavigateToTreatments?: (patientId: string, toothNumber?: number) => void;
  onNavigateToQuotes?: (patientId: string, toothNumber?: number) => void;
}

export const OdontogramView: React.FC<OdontogramViewProps> = ({
  initialPatientId,
  onNavigateToTreatments,
  onNavigateToQuotes,
}) => {
  const { session } = useAuth();
  const [, setTick] = useState(0);

  useEffect(() => {
    return dbStore.subscribe(() => setTick((t) => t + 1));
  }, []);

  const snapshot = dbStore.getSnapshot();

  // Selected patient
  const [selectedPatientId, setSelectedPatientId] = useState<string>(
    initialPatientId || snapshot.patients[0]?.id || ''
  );
  const [patientSearch, setPatientSearch] = useState<string>('');
  const [syncError, setSyncError] = useState<string | null>(null);

  useEffect(() => {
    if (initialPatientId) {
      setSelectedPatientId(initialPatientId);
      setSelectedOdontogramId(null);
    } else if (!selectedPatientId && snapshot.patients.length > 0) {
      setSelectedPatientId(snapshot.patients[0].id);
    }
  }, [initialPatientId, snapshot.patients.length]);

  // Dentition type: ADULTO (32 teeth) vs PEDIATRICO (20 teeth)
  const [dentitionType, setDentitionType] = useState<'ADULTO' | 'PEDIATRICO'>('ADULTO');

  // Selected active odontogram version
  const [selectedOdontogramId, setSelectedOdontogramId] = useState<string | null>(null);

  // Selected tooth for detailed modal
  const [modalToothNumber, setModalToothNumber] = useState<number | null>(null);

  // Quick Action Tool (direct paint on click)
  const [quickTool, setQuickTool] = useState<string | null>(null);

  // New version form state
  const [isCreatingVersion, setIsCreatingVersion] = useState(false);
  const [newVersionNotes, setNewVersionNotes] = useState('');

  const patient = snapshot.patients.find((p) => p.id === selectedPatientId);
  const activeBranchId = patient?.primaryBranchId || session?.currentBranchId || snapshot.branches[0]?.id || '';
  const scopedDentists = useMemo(
    () =>
      getActiveHealthProfessionalsForScope(snapshot.users, {
        organizationId: snapshot.organization?.id,
        branchId: activeBranchId,
        userBranches: snapshot.userBranches,
      }),
    [snapshot.users, snapshot.organization?.id, activeBranchId, snapshot.userBranches]
  );
  const dentistOptions = useMemo(
    () => buildProfessionalComboboxOptions(scopedDentists),
    [scopedDentists]
  );
  const [selectedProfessionalId, setSelectedProfessionalId] = useState<string>(() =>
    resolveDefaultProfessionalId({
      professionals: getActiveHealthProfessionalsForScope(snapshot.users, {
        organizationId: snapshot.organization?.id,
        branchId: session?.currentBranchId || snapshot.branches[0]?.id || '',
        userBranches: snapshot.userBranches,
      }),
      currentUserId: session?.userId,
      isEditing: false,
    })
  );

  useEffect(() => {
    if (!selectedProfessionalId || !scopedDentists.some((d) => d.id === selectedProfessionalId)) {
      const nextDefault = resolveDefaultProfessionalId({
        professionals: scopedDentists,
        currentUserId: session?.userId,
        isEditing: false,
      });
      if (nextDefault !== selectedProfessionalId) {
        setSelectedProfessionalId(nextDefault);
      }
    }
  }, [scopedDentists, session?.userId]);

  // Filter patient odontograms
  const patientOdontograms = useMemo(() => {
    return (snapshot.odontograms || [])
      .filter((o) => o.patientId === selectedPatientId && o.odontogramType === dentitionType)
      .sort((a, b) => (b.version || 1) - (a.version || 1));
  }, [snapshot.odontograms, selectedPatientId, dentitionType]);

  // Current active odontogram
  const activeOdontogram = useMemo(() => {
    if (selectedOdontogramId) {
      const found = patientOdontograms.find((o) => o.id === selectedOdontogramId);
      if (found) return found;
    }
    return patientOdontograms[0] || null;
  }, [selectedOdontogramId, patientOdontograms]);

  // Get items for current active odontogram
  const activeItems = useMemo(() => {
    if (!activeOdontogram) return [];
    return (snapshot.odontogramItems || []).filter((it) => it.odontogramId === activeOdontogram.id);
  }, [activeOdontogram, snapshot.odontogramItems]);

  // Build teeth dictionary for fast rendering
  const teethDataMap = useMemo(() => {
    const map: Record<number, ToothData> = {};
    activeItems.forEach((it) => {
      if (!map[it.toothNumber]) {
        map[it.toothNumber] = {
          toothNumber: it.toothNumber,
          surfaces: {},
        };
      }
      map[it.toothNumber].surfaces[it.surface as keyof ToothData['surfaces']] = {
        condition: it.condition,
        colorCode: it.colorCode,
        material: it.material,
        notes: it.notes,
      };
    });
    return map;
  }, [activeItems]);

  // Statistical calculations (CPO-D indicator)
  const stats = useMemo(() => {
    let cariesCount = 0;
    let obturacionesCount = 0;
    let ausentesCount = 0;
    let coronasCount = 0;
    let implantesCount = 0;
    let endodonciasCount = 0;

    const affectedTeeth = new Set<number>();

    activeItems.forEach((it) => {
      affectedTeeth.add(it.toothNumber);
      if (it.condition === 'CARIES') cariesCount++;
      if (it.condition === 'OBTURACION') obturacionesCount++;
      if (it.condition === 'AUSENTE' || it.condition === 'EXTRACCION') ausentesCount++;
      if (it.condition === 'CORONA') coronasCount++;
      if (it.condition === 'IMPLANTE') implantesCount++;
      if (it.condition === 'ENDODONCIA') endodonciasCount++;
    });

    const cpodIndex = cariesCount + obturacionesCount + ausentesCount;

    return {
      totalItems: activeItems.length,
      affectedTeethCount: affectedTeeth.size,
      cariesCount,
      obturacionesCount,
      ausentesCount,
      coronasCount,
      implantesCount,
      endodonciasCount,
      cpodIndex,
    };
  }, [activeItems]);

  const resolveDentistId = () => {
    if (selectedProfessionalId && scopedDentists.some((d) => d.id === selectedProfessionalId)) {
      return selectedProfessionalId;
    }
    return resolveDefaultProfessionalId({
      professionals: scopedDentists,
      currentUserId: session?.userId,
      isEditing: false,
    });
  };

  const flushOdontogramSync = () => {
    if (!hasBackendSession()) return;
    setSyncError(null);
    void dbStore.flushPendingSyncStrict().catch((err: any) => {
      setSyncError(err?.message || 'No se pudo confirmar el guardado del odontograma en el servidor.');
    });
  };

  const handleCreateFirstVersion = () => {
    if (!selectedPatientId || !patient) {
      setSyncError('Debe registrar y seleccionar un paciente antes de inicializar el odontograma.');
      return null;
    }
    const dentistId = resolveDentistId();
    if (!dentistId) {
      setSyncError('Seleccione un profesional tratante arriba antes de inicializar el odontograma.');
      return null;
    }

    setSyncError(null);
    const created = dbStore.createOdontogramVersion({
      patientId: selectedPatientId,
      odontologistId: dentistId,
      odontogramType: dentitionType,
      generalObservations: 'Odontograma inicial de admisión diagnóstica.',
      actorUserId: session?.userId,
    });
    setSelectedOdontogramId(created.id);
    flushOdontogramSync();
    return created;
  };

  // Handle surface click (either apply quick tool or open modal)
  const handleSurfaceClick = (toothNumber: number, surface: string) => {
    let targetOdontogram = activeOdontogram;
    if (!targetOdontogram) {
      targetOdontogram = handleCreateFirstVersion();
      if (!targetOdontogram) return;
    }

    if (quickTool) {
      const condObj = CONDITIONS_CATALOG.find((c) => c.id === quickTool);
      dbStore.updateToothCondition({
        odontogramId: targetOdontogram.id,
        toothNumber,
        surface,
        condition: quickTool,
        colorCode: condObj?.color || '#EF4444',
        actorUserId: session?.userId,
      });
      flushOdontogramSync();
    } else {
      setModalToothNumber(toothNumber);
    }
  };

  const handleSaveNewVersion = () => {
    if (!patient || !selectedPatientId) {
      setSyncError('Debe seleccionar un paciente válido para guardar una nueva versión.');
      return;
    }
    const dentistId = resolveDentistId();
    if (!dentistId) {
      setSyncError('Seleccione un profesional tratante antes de guardar la nueva evolución.');
      return;
    }

    // Clone current items into new version
    const clonedItems = activeItems.map((it) => ({
      toothNumber: it.toothNumber,
      surface: it.surface,
      condition: it.condition,
      material: it.material,
      notes: it.notes,
      colorCode: it.colorCode,
    }));

    setSyncError(null);
    const created = dbStore.createOdontogramVersion({
      patientId: selectedPatientId,
      odontologistId: dentistId,
      odontogramType: dentitionType,
      generalObservations: newVersionNotes || 'Evolución clínica del odontograma.',
      items: clonedItems,
      actorUserId: session?.userId,
    });

    setSelectedOdontogramId(created.id);
    setIsCreatingVersion(false);
    setNewVersionNotes('');
    flushOdontogramSync();
  };

  // Filtered patients for dropdown
  const filteredPatients = snapshot.patients.filter((p) => {
    const q = patientSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      (p.firstName || '').toLowerCase().includes(q) ||
      (p.lastName || '').toLowerCase().includes(q) ||
      (p.documentNumber || '').toLowerCase().includes(q)
    );
  });

  // Teeth numbers according to FDI:
  // ADULT:
  // Upper Right (18 to 11), Upper Left (21 to 28)
  // Lower Right (48 to 41), Lower Left (31 to 38)
  const adultUpperRight = [18, 17, 16, 15, 14, 13, 12, 11];
  const adultUpperLeft = [21, 22, 23, 24, 25, 26, 27, 28];
  const adultLowerRight = [48, 47, 46, 45, 44, 43, 42, 41];
  const adultLowerLeft = [31, 32, 33, 34, 35, 36, 37, 38];

  // PEDIATRIC:
  // Upper Right (55 to 51), Upper Left (61 to 65)
  // Lower Right (85 to 81), Lower Left (71 to 75)
  const pedUpperRight = [55, 54, 53, 52, 51];
  const pedUpperLeft = [61, 62, 63, 64, 65];
  const pedLowerRight = [85, 84, 83, 82, 81];
  const pedLowerLeft = [71, 72, 73, 74, 75];

  const upperRightTeeth = dentitionType === 'ADULTO' ? adultUpperRight : pedUpperRight;
  const upperLeftTeeth = dentitionType === 'ADULTO' ? adultUpperLeft : pedUpperLeft;
  const lowerRightTeeth = dentitionType === 'ADULTO' ? adultLowerRight : pedLowerRight;
  const lowerLeftTeeth = dentitionType === 'ADULTO' ? adultLowerLeft : pedLowerLeft;

  const currentOdontologist = activeOdontogram
    ? snapshot.users.find((u) => u.id === activeOdontogram.odontologistId)
    : null;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-[#1C1F1E] tracking-tight">
            Odontograma
          </h1>
          <p className="text-xs text-[#6B706D] mt-0.5">
            Nomenclatura FDI · {dentitionType === 'ADULTO' ? 'Dentición permanente (32 piezas)' : 'Dentición temporal (20 piezas)'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeOdontogram ? (
            <button
              onClick={() => setIsCreatingVersion(true)}
              className="px-4 py-2 bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors min-h-[40px] cursor-pointer"
            >
              <Save className="h-4 w-4" />
              <span>Guardar evolución (v{(activeOdontogram.version || 1) + 1})</span>
            </button>
          ) : (
            <button
              onClick={handleCreateFirstVersion}
              className="px-4 py-2 bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors min-h-[40px] cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              <span>Inicializar odontograma</span>
            </button>
          )}

          <button
            onClick={() =>
              printCleanDocument({
                title: buildCleanPrintDocumentTitle('Odontograma', selectedPatientId?.slice(0, 8)),
                pageSize: 'auto',
              })
            }
            className="px-3.5 py-2 bg-white hover:bg-[#F2F0EB] text-[#1C1F1E] border border-[#E6E2D9] rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors min-h-[40px] cursor-pointer"
            title="Imprimir Odontograma"
          >
            <Printer className="h-4 w-4 text-[#525755]" />
            <span className="hidden sm:inline">Imprimir</span>
          </button>
        </div>
      </div>

      {/* Filters Card: Patient Selector, Type and Versions */}
      <div className="bg-white rounded-lg p-4 sm:p-5 border border-[#E6E2D9]">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
          {/* Patient Selector */}
          <div className="md:col-span-4">
            <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
              Paciente Seleccionado:
            </label>
            <SearchableCombobox
              value={selectedPatientId}
              onChange={(val) => {
                setSelectedPatientId(val);
                setSelectedOdontogramId(null);
              }}
              options={buildPatientComboboxOptions(filteredPatients)}
              recentIds={getRecentPatientIdsFromSnapshot(snapshot)}
              placeholder="Seleccionar paciente..."
              searchPlaceholder="Buscar paciente por nombre, C.I., ficha o teléfono..."
              emptyMessage="No se encontraron pacientes registrados."
              ariaLabel="Paciente Seleccionado"
              mobileTitle="Seleccionar paciente para odontograma"
              disabled={snapshot.patients.length === 0}
              minDropdownWidth={360}
            />
          </div>

          {/* Professional Selector */}
          <div className="md:col-span-3">
            <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
              Profesional:
            </label>
            <SearchableCombobox
              value={selectedProfessionalId}
              onChange={(val) => {
                setSelectedProfessionalId(val);
                setSyncError(null);
              }}
              options={dentistOptions}
              placeholder={scopedDentists.length === 0 ? NO_PROFESSIONALS_MESSAGE : PROFESSIONAL_SELECT_PLACEHOLDER}
              searchPlaceholder="Buscar profesional por nombre o matrícula..."
              emptyMessage="No se encontraron profesionales de la salud."
              ariaLabel="Profesional del odontograma"
              mobileTitle="Seleccionar profesional"
              disabled={scopedDentists.length === 0}
              minDropdownWidth={300}
            />
          </div>

          {/* Dentition Type (Adulto / Pediátrico) */}
          <div className="md:col-span-2">
            <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
              Dentición:
            </label>
            <div className="flex bg-slate-100 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => {
                  setDentitionType('ADULTO');
                  setSelectedOdontogramId(null);
                }}
                className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all ${
                  dentitionType === 'ADULTO'
                    ? 'bg-white text-teal-800 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                Permanente
              </button>
              <button
                type="button"
                onClick={() => {
                  setDentitionType('PEDIATRICO');
                  setSelectedOdontogramId(null);
                }}
                className={`flex-1 py-1.5 text-xs font-bold rounded-lg transition-all ${
                  dentitionType === 'PEDIATRICO'
                    ? 'bg-white text-teal-800 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                Temporal
              </button>
            </div>
          </div>

          {/* Version Selector */}
          <div className="md:col-span-3">
            <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
              Historial de Evoluciones:
            </label>
            <div className="flex items-center gap-2">
              <select
                value={activeOdontogram?.id || ''}
                onChange={(e) => setSelectedOdontogramId(e.target.value)}
                disabled={patientOdontograms.length === 0}
                className="w-full text-xs font-medium p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-slate-800 focus:ring-2 focus:ring-teal-500 focus:outline-hidden disabled:opacity-50"
              >
                {patientOdontograms.length === 0 ? (
                  <option value="">Sin versiones registradas</option>
                ) : (
                  patientOdontograms.map((o) => {
                    const doc = snapshot.users.find((u) => u.id === o.odontologistId);
                    const d = new Date(o.createdAt).toLocaleDateString('es-PY', {
                      timeZone: 'America/Asuncion',
                      day: '2-digit',
                      month: 'short',
                      year: 'numeric',
                    });
                    return (
                      <option key={o.id} value={o.id}>
                        Versión {o.version} • {d} ({doc ? formatProfessionalName(doc, { lastNameOnly: true }) : ((o as any).historicalDoctorName || 'Tratante')})
                      </option>
                    );
                  })
                )}
              </select>
            </div>
          </div>
        </div>

        {syncError && (
          <div className="mt-4 p-3 bg-rose-50 border border-rose-200 rounded-2xl text-xs font-medium text-rose-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
              <span>{syncError}</span>
            </div>
            <button
              type="button"
              onClick={() => setSyncError(null)}
              className="text-rose-700 font-bold px-2 py-0.5 rounded-lg hover:bg-rose-100"
            >
              Cerrar
            </button>
          </div>
        )}
      </div>

      {/* Quick Tool Palette Bar */}
      <div className="bg-white rounded-lg p-4 border border-[#E6E2D9]">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#EFECE5]">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold text-[#1C1F1E]">
              Marcado rápido
            </span>
            {quickTool ? (
              <span className="text-xs font-medium px-2 py-0.5 rounded bg-[#ECF5F5] text-[#0F5C63] border border-[#B9D9DC]">
                Pincel: {CONDITIONS_CATALOG.find((c) => c.id === quickTool)?.label}
              </span>
            ) : (
              <span className="text-xs text-[#6B706D]">
                Selecciona una condición para pintar superficies al hacer clic
              </span>
            )}
          </div>
          {quickTool && (
            <button
              onClick={() => setQuickTool(null)}
              className="text-xs text-[#525755] hover:text-[#1C1F1E] underline font-medium self-start sm:self-auto cursor-pointer"
            >
              Desactivar pincel
            </button>
          )}
        </div>

        {/* Tool Chips */}
        <div className="flex items-center gap-1.5 overflow-x-auto pt-3 pb-1">
          {CONDITIONS_CATALOG.map((tool) => {
            const isSelected = quickTool === tool.id;
            return (
              <button
                key={tool.id}
                onClick={() => setQuickTool(isSelected ? null : tool.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors flex items-center gap-2 whitespace-nowrap border cursor-pointer ${
                  isSelected
                    ? 'bg-[#ECF5F5] text-[#0F5C63] border-[#0F5C63]'
                    : 'bg-[#FAF9F7] text-[#525755] border-[#E6E2D9] hover:bg-[#F2F0EB]'
                }`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: tool.color }}
                />
                <span>{tool.label}</span>
                {isSelected && <Check className="h-3.5 w-3.5 text-[#0F5C63]" />}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main FDI Chart Canvas */}
      <div className="bg-white rounded-lg p-5 sm:p-6 border border-[#E6E2D9] relative">
        {/* Orientation Labels */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-1 sm:gap-2 text-[11px] font-medium text-[#6B706D] mb-4 px-1 text-center">
          <span className="truncate">Derecha del paciente (Cuad. 1 y 4)</span>
          <span className="text-[#0F5C63] font-semibold">
            {dentitionType === 'ADULTO' ? 'Arcada permanente' : 'Arcada temporal'}
          </span>
          <span className="truncate">Izquierda del paciente (Cuad. 2 y 3)</span>
        </div>

        {/* UPPER ARCH (Maxilar Superior) */}
        <div className="p-3 sm:p-4 bg-[#FAF9F7] rounded-lg border border-[#EFECE5] mb-5 overflow-x-auto">
          <div className="text-center text-[11px] font-medium text-[#6B706D] mb-3">
            Arcada superior · Vestibular arriba / Palatina abajo
          </div>

          <div className="flex items-center justify-start md:justify-center gap-1 sm:gap-2 min-w-max py-2 px-1">
            {/* Upper Right Quadrant (1 or 5) */}
            <div className="flex items-center gap-1 sm:gap-1.5">
              {upperRightTeeth.map((num) => (
                <ToothSVG
                  key={num}
                  toothNumber={num}
                  data={teethDataMap[num]}
                  isUpper={true}
                  isRight={true}
                  isSelected={modalToothNumber === num}
                  onSelectTooth={(n) => setModalToothNumber(n)}
                  onSurfaceClick={handleSurfaceClick}
                />
              ))}
            </div>

            {/* Midline Divider */}
            <div className="h-16 w-0.5 bg-teal-500/50 mx-1 sm:mx-2 rounded-full flex flex-col justify-between items-center py-1 shrink-0">
              <span className="text-[9px] font-black text-teal-700 bg-teal-50 px-1 rounded-sm">V</span>
              <span className="text-[9px] font-black text-teal-700 bg-teal-50 px-1 rounded-sm">P</span>
            </div>

            {/* Upper Left Quadrant (2 or 6) */}
            <div className="flex items-center gap-1 sm:gap-1.5">
              {upperLeftTeeth.map((num) => (
                <ToothSVG
                  key={num}
                  toothNumber={num}
                  data={teethDataMap[num]}
                  isUpper={true}
                  isRight={false}
                  isSelected={modalToothNumber === num}
                  onSelectTooth={(n) => setModalToothNumber(n)}
                  onSurfaceClick={handleSurfaceClick}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Dental Midline Horizontal Divider */}
        <div className="relative my-4">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-dashed border-slate-300" />
          </div>
          <div className="relative flex justify-center">
            <span className="bg-white px-3 sm:px-4 text-[11px] sm:text-xs font-semibold text-slate-400">
              Plano de Oclusión Dental
            </span>
          </div>
        </div>

        {/* LOWER ARCH (Mandíbula Inferior) */}
        <div className="p-3 sm:p-4 bg-slate-50/70 rounded-2xl border border-slate-200/60 mt-4 overflow-x-auto">
          <div className="text-center text-[10px] sm:text-[11px] font-bold text-slate-500 uppercase tracking-widest mb-3">
            ▼ Arcada Inferior (Lingual Arriba / Vestibular Abajo)
          </div>

          <div className="flex items-center justify-start md:justify-center gap-1 sm:gap-2 min-w-max py-2 px-1">
            {/* Lower Right Quadrant (4 or 8) */}
            <div className="flex items-center gap-1 sm:gap-1.5">
              {lowerRightTeeth.map((num) => (
                <ToothSVG
                  key={num}
                  toothNumber={num}
                  data={teethDataMap[num]}
                  isUpper={false}
                  isRight={true}
                  isSelected={modalToothNumber === num}
                  onSelectTooth={(n) => setModalToothNumber(n)}
                  onSurfaceClick={handleSurfaceClick}
                />
              ))}
            </div>

            {/* Midline Divider */}
            <div className="h-16 w-0.5 bg-teal-500/50 mx-1 sm:mx-2 rounded-full flex flex-col justify-between items-center py-1">
              <span className="text-[9px] font-black text-teal-700 bg-teal-50 px-1 rounded-sm">L</span>
              <span className="text-[9px] font-black text-teal-700 bg-teal-50 px-1 rounded-sm">V</span>
            </div>

            {/* Lower Left Quadrant (3 or 7) */}
            <div className="flex items-center gap-1 sm:gap-1.5">
              {lowerLeftTeeth.map((num) => (
                <ToothSVG
                  key={num}
                  toothNumber={num}
                  data={teethDataMap[num]}
                  isUpper={false}
                  isRight={false}
                  isSelected={modalToothNumber === num}
                  onSelectTooth={(n) => setModalToothNumber(n)}
                  onSurfaceClick={handleSurfaceClick}
                />
              ))}
            </div>
          </div>

          <div className="text-center text-[11px] font-bold text-slate-500 uppercase tracking-widest mt-3">
            ▼ Arcada Inferior (Lingual Arriba / Vestibular Abajo)
          </div>
        </div>

        {/* Odontogram Meta / Professional Seal */}
        {activeOdontogram && (
          <div className="mt-6 pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-500">
            <div>
              <span className="font-semibold text-slate-700">Responsable Clínico: </span>
              <span className="text-teal-800 font-bold">
                {currentOdontologist
                  ? formatProfessionalName(currentOdontologist)
                  : ((activeOdontogram as any).historicalDoctorName || 'Tratante')}
              </span>
              {currentOdontologist && isHealthProfessional(currentOdontologist) && currentOdontologist.professionalLicense && (
                <span className="text-slate-400 ml-1">
                  (Reg. MSPBS: {currentOdontologist.professionalLicense})
                </span>
              )}
            </div>
            <div>
              <span className="font-semibold text-slate-700">Última Actualización: </span>
              <span>
                {new Date(activeOdontogram.updatedAt).toLocaleDateString('es-PY', {
                  timeZone: 'America/Asuncion',
                  day: '2-digit',
                  month: 'long',
                  year: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Epidemiological Summary Strip */}
      <div className="bg-white rounded-lg border border-[#E6E2D9] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-[#EFECE5]">
        <div className="p-4">
          <div className="text-[11px] font-medium text-[#6B706D]">Caries activas</div>
          <div className={`text-xl font-semibold tabular-nums mt-1 ${stats.cariesCount > 0 ? 'text-[#B91C1C]' : 'text-[#1C1F1E]'}`}>
            {stats.cariesCount}
          </div>
          <div className="text-[11px] text-[#6B706D] mt-0.5">Con intervención</div>
        </div>

        <div className="p-4">
          <div className="text-[11px] font-medium text-[#6B706D]">Obturaciones</div>
          <div className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">{stats.obturacionesCount}</div>
          <div className="text-[11px] text-[#6B706D] mt-0.5">Restauradas</div>
        </div>

        <div className="p-4">
          <div className="text-[11px] font-medium text-[#6B706D]">Ausentes / exod.</div>
          <div className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">{stats.ausentesCount}</div>
          <div className="text-[11px] text-[#6B706D] mt-0.5">Piezas perdidas</div>
        </div>

        <div className="p-4">
          <div className="text-[11px] font-medium text-[#6B706D]">Endodoncias</div>
          <div className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">{stats.endodonciasCount}</div>
          <div className="text-[11px] text-[#6B706D] mt-0.5">Conductos</div>
        </div>

        <div className="p-4">
          <div className="text-[11px] font-medium text-[#6B706D]">Implantes / coronas</div>
          <div className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
            {stats.implantesCount + stats.coronasCount}
          </div>
          <div className="text-[11px] text-[#6B706D] mt-0.5">Rehabilitación</div>
        </div>

        <div className="p-4 bg-[#FAF9F7]">
          <div className="text-[11px] font-medium text-[#0F5C63]">Índice CPO-D</div>
          <div className="text-xl font-semibold text-[#0F5C63] tabular-nums mt-1">{stats.cpodIndex}</div>
          <div className="text-[11px] text-[#6B706D] mt-0.5">Caries + perd. + obt.</div>
        </div>
      </div>

      {/* Drawer for Deep Tooth Inspection and Clinical History */}
      <ToothClinicalDrawer
        toothNumber={modalToothNumber}
        toothData={modalToothNumber ? teethDataMap[modalToothNumber] : undefined}
        isUpper={modalToothNumber ? (modalToothNumber < 30 || (modalToothNumber >= 50 && modalToothNumber < 70)) : true}
        isOpen={modalToothNumber !== null}
        patientId={selectedPatientId}
        onClose={() => setModalToothNumber(null)}
        onSave={(num, surf, cond, mat, notes, col) => {
          let targetOdontogram = activeOdontogram;
          if (!targetOdontogram) {
            targetOdontogram = handleCreateFirstVersion();
          }
          if (!targetOdontogram) return;
          dbStore.updateToothCondition({
            odontogramId: targetOdontogram.id,
            toothNumber: num,
            surface: surf,
            condition: cond,
            material: mat,
            notes,
            colorCode: col,
            actorUserId: session?.userId,
          });
          flushOdontogramSync();
        }}
        onCreateTreatment={(toothNum, cond) => {
          if (onNavigateToTreatments) {
            onNavigateToTreatments(selectedPatientId, toothNum);
          }
        }}
        onCreateBudget={async (toothNum, cond, surf) => {
          const branchId = patient?.primaryBranchId || snapshot.branches[0]?.id;
          if (!branchId || !selectedPatientId) {
            setSyncError('No se pudo determinar la sucursal o el paciente para generar el presupuesto.');
            return;
          }

          const keywordMap: Record<string, string[]> = {
            CARIES: ['resina', 'restaurac', 'obturac'],
            ENDODONCIA: ['endodoncia', 'conducto'],
            CORONA: ['corona'],
            EXTRACCION: ['extracc', 'exodoncia'],
            IMPLANTE: ['implante'],
            PROTESIS: ['protesis', 'prótesis'],
          };
          const keywords = keywordMap[cond] || [];
          const matchedService = (snapshot.services || []).find(
            (s) =>
              s.status !== 'INACTIVE' &&
              keywords.some((kw) => String(s.name || '').toLowerCase().includes(kw))
          );

          const fallbackPrice =
            cond === 'CARIES' ? 250000 : cond === 'ENDODONCIA' ? 550000 : cond === 'CORONA' ? 1200000 : 350000;
          const servicePrice = matchedService?.basePrice && Number(matchedService.basePrice) > 0
            ? Math.round(Number(matchedService.basePrice))
            : fallbackPrice;
          const baseName = matchedService?.name || (cond === 'CARIES' ? 'Restauración Estética con Resina' : cond);
          const serviceDesc = `${baseName} (Pieza ${toothNum} Cara ${surf})`;

          const resolvedBudgetDentistId = resolveDentistId() || activeOdontogram?.odontologistId || '';
          if (!resolvedBudgetDentistId) {
            setSyncError('Seleccione un profesional tratante arriba antes de generar un presupuesto desde el odontograma.');
            return;
          }

          const quotePayload = {
            branchId,
            patientId: selectedPatientId,
            odontologistId: resolvedBudgetDentistId,
            items: [
              {
                serviceId: matchedService?.id || undefined,
                toothNumber: toothNum,
                description: serviceDesc,
                quantity: 1,
                unitPrice: servicePrice,
                subtotal: servicePrice,
              },
            ],
            notes: `Generado desde Odontograma FDI - Diagnóstico Pieza ${toothNum}`,
          };

          try {
            setSyncError(null);
            if (hasBackendSession()) {
              const res = await postAuthoritativeAction<{
                quote?: any;
                quoteItems?: any[];
                auditLogs?: any[];
                stateVersion?: number;
              }>('/api/quotes', quotePayload);
              dbStore.applyAuthoritativeSync(
                {
                  ...(res.quote ? { quotes: [res.quote] } : {}),
                  ...(res.quoteItems?.length ? { quoteItems: res.quoteItems } : {}),
                  ...(res.auditLogs?.length ? { auditLogs: res.auditLogs } : {}),
                },
                res.stateVersion
              );
            } else {
              dbStore.createQuote({
                ...quotePayload,
                actorUserId: session?.userId,
              });
            }

            if (onNavigateToQuotes) {
              onNavigateToQuotes(selectedPatientId, toothNum);
            }
          } catch (err: any) {
            setSyncError(err?.message || 'No se pudo generar el presupuesto desde el odontograma.');
          }
        }}
      />

      {/* Save New Version Modal */}
      {isCreatingVersion && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100">
            <h3 className="text-base font-bold text-slate-900">
              Guardar Nueva Versión de Evolución del Odontograma
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              Se creará la versión v{(activeOdontogram?.version || 1) + 1} para{' '}
              <span className="font-semibold text-slate-800">
                {patient?.firstName} {patient?.lastName}
              </span>
              , conservando intacto el historial anterior.
            </p>

            <div className="mt-4">
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                Motivo / Observaciones de la Evolución:
              </label>
              <textarea
                rows={3}
                value={newVersionNotes}
                onChange={(e) => setNewVersionNotes(e.target.value)}
                placeholder="Ej: Control semestral. Obturación resina pieza 16 en buen estado. Se detecta nueva lesión cariosa incipiente..."
                className="w-full text-xs p-3 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden"
              />
            </div>

            <div className="mt-6 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsCreatingVersion(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSaveNewVersion}
                className="px-5 py-2 text-xs font-semibold bg-teal-600 hover:bg-teal-700 text-white rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
              >
                <Save className="h-4 w-4" />
                <span>Confirmar y Guardar v{(activeOdontogram?.version || 1) + 1}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
