import React, { useState, useMemo, useEffect, useRef } from 'react';
import { X, Check, Stethoscope, AlertCircle, Plus, ShieldCheck, Tag, Info, Sparkles } from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { formatPYG } from '../../db/seeds/paraguay-catalogs.ts';
import { getTodayAsuncionISO } from '../../config/appBrand.ts';
import { useAuth } from '../../auth/authContext.tsx';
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
  addDaysToIsoDateSafe,
  TreatmentPlanType,
} from '../../utils/longTreatmentsAndAppointments.ts';

interface CreateTreatmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialPatientId?: string;
  initialToothNumber?: number;
}

export const CreateTreatmentModal: React.FC<CreateTreatmentModalProps> = ({
  isOpen,
  onClose,
  initialPatientId,
  initialToothNumber,
}) => {
  const { session } = useAuth();
  const [, setStoreTick] = useState(0);
  useEffect(() => dbStore.subscribe(() => setStoreTick((t) => t + 1)), []);
  const snapshot = dbStore.getSnapshot();

  const [patientId, setPatientId] = useState<string>(initialPatientId || snapshot.patients[0]?.id || '');
  const [branchId, setBranchId] = useState<string>(session?.currentBranchId || snapshot.branches[0]?.id || '');
  const [serviceId, setServiceId] = useState<string>('');
  const [title, setTitle] = useState<string>('');
  const professionals = useMemo(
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
        branchId: session?.currentBranchId || snapshot.branches[0]?.id || '',
        userBranches: snapshot.userBranches,
      }),
      currentUserId: session?.userId,
      isEditing: false,
    })
  );
  const [professionalError, setProfessionalError] = useState<boolean>(false);
  const [totalAmount, setTotalAmount] = useState<number>(0);
  const [paidAmount, setPaidAmount] = useState<number>(0);
  const [status, setStatus] = useState<'PLANIFICADO' | 'EN_PROGRESO' | 'COMPLETADO'>('PLANIFICADO');
  const [startDate, setStartDate] = useState<string>(() => getTodayAsuncionISO());
  const [toothInput, setToothInput] = useState<string>(initialToothNumber ? String(initialToothNumber) : '');
  const [notes, setNotes] = useState<string>('');

  // Modalidad de duración / cuotas (Plan estándar vs Plan largo / Ortodoncia)
  const [planMode, setPlanMode] = useState<'ESTANDAR' | 'LARGO'>('ESTANDAR');
  const [longBillingMode, setLongBillingMode] = useState<'CUOTAS' | 'SESIONES'>('CUOTAS');
  const [totalSessions, setTotalSessions] = useState<number>(24);
  const [downPaymentAmount, setDownPaymentAmount] = useState<number>(0);
  const [installmentAmount, setInstallmentAmount] = useState<number>(0);
  const [applyDownPaymentNow, setApplyDownPaymentNow] = useState<boolean>(true);
  const [nextControlDate, setNextControlDate] = useState<string>(() =>
    addDaysToIsoDateSafe(getTodayAsuncionISO(), 30)
  );

  // Control comercial de modalidad
  const [forcedModality, setForcedModality] = useState<'AUTO' | 'PARTICULAR' | 'PLAN_SEGURO'>('AUTO');
  const [forcedPlanId, setForcedPlanId] = useState<string>('');

  const [error, setError] = useState<string | null>(null);
  const toothInputRef = useRef<HTMLInputElement | null>(null);

  const recentPatientIds = useMemo(
    () => getRecentPatientIdsFromSnapshot(snapshot),
    [snapshot.patients.length, isOpen]
  );
  const recentServiceIds = useMemo(
    () => getRecentServiceIdsFromSnapshot(snapshot),
    [snapshot.services.length, isOpen]
  );

  const patientOptions = useMemo(() => {
    const planMap = new Map((snapshot.insurancePlans || []).map((ip) => [ip.id, ip.name]));
    return buildPatientComboboxOptions(snapshot.patients).map((opt) => {
      const p = snapshot.patients.find((pat) => pat.id === opt.value);
      if (!p) return opt;
      const planLabel =
        p.modality === 'PLAN_SEGURO' ? planMap.get(p.insurancePlanId) || 'Seguro' : 'Particular';
      return {
        ...opt,
        rightText: planLabel,
        searchKeywords: `${opt.searchKeywords || ''} ${planLabel}`,
      };
    });
  }, [snapshot.patients, snapshot.insurancePlans]);

  const serviceOptions = useMemo(
    () => buildServiceComboboxOptions(snapshot.services || []),
    [snapshot.services]
  );

  const professionalOptions = useMemo(
    () => buildProfessionalComboboxOptions(professionals),
    [professionals]
  );

  const duplicateTreatmentWarning = useMemo(() => {
    if (!patientId || !serviceId) return null;
    const parsedTeeth = toothInput
      .split(/[\s,]+/)
      .map((t) => parseInt(t.trim(), 10))
      .filter((n) => !isNaN(n) && n > 10 && n < 90);

    const existingSame = (snapshot.treatments || []).find((t: any) => {
      if (t.patientId !== patientId || t.serviceId !== serviceId) return false;
      if (t.status === 'CANCELADO' || t.status === 'COMPLETADO') return false;
      const existingTeeth: number[] = Array.isArray(t.toothNumbers) ? t.toothNumbers : [];
      if (parsedTeeth.length === 0 && existingTeeth.length === 0) return true;
      return parsedTeeth.some((n) => existingTeeth.includes(n));
    });
    if (!existingSame) return null;
    const toothText = parsedTeeth.length > 0 ? ` en la pieza ${parsedTeeth.join(', ')}` : '';
    return `Aviso: este paciente ya tiene un tratamiento activo (${existingSame.status}) para el mismo servicio${toothText}. Puede continuar si corresponde.`;
  }, [patientId, serviceId, toothInput, snapshot.treatments]);

  useEffect(() => {
    if (!isOpen) return;
    const latest = dbStore.getSnapshot();
    const initialBranchId = session?.currentBranchId || latest.branches[0]?.id || '';
    setPatientId(initialPatientId || latest.patients[0]?.id || '');
    setBranchId(initialBranchId);
    setServiceId('');
    setTitle('');
    const latestProfessionals = getActiveHealthProfessionalsForScope(latest.users, {
      organizationId: latest.organization?.id,
      branchId: initialBranchId,
      userBranches: latest.userBranches,
    });
    setOdontologistId(
      resolveDefaultProfessionalId({
        professionals: latestProfessionals,
        currentUserId: session?.userId,
        isEditing: false,
      })
    );
    setProfessionalError(false);
    setTotalAmount(0);
    setPaidAmount(0);
    setStatus('PLANIFICADO');
    const todayIso = getTodayAsuncionISO();
    setStartDate(todayIso);
    setToothInput(initialToothNumber ? String(initialToothNumber) : '');
    setNotes('');
    setPlanMode('ESTANDAR');
    setLongBillingMode('CUOTAS');
    setTotalSessions(24);
    setDownPaymentAmount(0);
    setInstallmentAmount(0);
    setApplyDownPaymentNow(true);
    setNextControlDate(addDaysToIsoDateSafe(todayIso, 30));
    setForcedModality('AUTO');
    setForcedPlanId('');
    setError(null);
  }, [isOpen, initialPatientId, initialToothNumber, session?.role, session?.userId, session?.currentBranchId]);

  const selectedPatient = snapshot.patients.find((p) => p.id === patientId);
  const insurancePlans = (snapshot.insurancePlans || []).filter((ip) => ip.status === 'ACTIVO' || ip.status === 'ACTIVE');

  // Resolución reactiva del precio
  const resolved = useMemo(() => {
    if (!serviceId) return null;
    return dbStore.resolveServicePrice({
      serviceId,
      patientId,
      branchId,
      forcedModality: forcedModality === 'AUTO' ? undefined : forcedModality,
      forcedPlanId: forcedPlanId || undefined,
    });
  }, [serviceId, patientId, branchId, forcedModality, forcedPlanId, snapshot.services, snapshot.branchServices]);

  // Actualiza el monto automáticamente cuando se resuelve una nueva tarifa
  useEffect(() => {
    if (resolved) {
      if (planMode === 'LARGO' && longBillingMode === 'CUOTAS' && installmentAmount > 0) {
        return;
      }
      setTotalAmount(resolved.finalPrice);
    }
  }, [resolved]);

  const recalcInstallmentPlanTotal = (
    nextDown: number,
    nextSessions: number,
    nextInstallment: number,
    syncDownToPaid: boolean
  ) => {
    const computed = Math.max(0, nextDown + nextSessions * nextInstallment);
    if (nextInstallment > 0 || nextDown > 0) {
      setTotalAmount(computed);
    }
    if (syncDownToPaid) {
      setPaidAmount(Math.min(nextDown, computed));
    }
  };

  if (!isOpen) return null;

  // When service is selected, auto-fill title and focus tooth input
  const handleServiceSelect = (sId: string) => {
    setServiceId(sId);
    if (!sId) return;

    const s = snapshot.services.find((serv) => serv.id === sId);
    if (s) {
      setTitle(s.name);
    }
    window.requestAnimationFrame(() => {
      toothInputRef.current?.focus();
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!patientId) {
      setError('Debe seleccionar un paciente.');
      return;
    }
    if (!odontologistId) {
      setProfessionalError(true);
      setError('Debe seleccionar un profesional tratante.');
      return;
    }
    if (!title.trim()) {
      setError('El título del tratamiento es obligatorio.');
      return;
    }
    if (!Number.isInteger(totalAmount) || totalAmount < 0) {
      setError('El monto total debe ser un número entero en Guaraníes (mayor o igual a ₲ 0).');
      return;
    }
    if (!Number.isInteger(paidAmount) || paidAmount < 0) {
      setError('La seña o pago inicial debe ser un número entero en Guaraníes.');
      return;
    }
    if (paidAmount > totalAmount) {
      setError('La seña o pago inicial no puede superar el monto total del tratamiento.');
      return;
    }

    const effectivePlanType: TreatmentPlanType =
      planMode === 'LARGO' ? longBillingMode : 'ESTANDAR';

    if (effectivePlanType === 'CUOTAS') {
      if (!Number.isInteger(totalSessions) || totalSessions < 1 || totalSessions > 60) {
        setError('La cantidad de cuotas mensuales debe ser un entero entre 1 y 60.');
        return;
      }
      if (!Number.isInteger(installmentAmount) || installmentAmount <= 0) {
        setError('Ingrese el valor de la cuota mensual en Guaraníes (mayor a ₲ 0).');
        return;
      }
      if (!Number.isInteger(downPaymentAmount) || downPaymentAmount < 0) {
        setError('La entrega inicial debe ser un entero mayor o igual a ₲ 0.');
        return;
      }
    } else if (effectivePlanType === 'SESIONES' && totalSessions > 0) {
      if (!Number.isInteger(totalSessions) || totalSessions > 120) {
        setError('Las sesiones estimadas deben estar entre 1 y 120.');
        return;
      }
    }

    // Parse tooth numbers
    const toothNumbers: number[] = toothInput
      .split(/[\s,]+/)
      .map((t) => parseInt(t.trim(), 10))
      .filter((n) => !isNaN(n) && n > 10 && n < 90);

    try {
      dbStore.addTreatment({
        patientId,
        branchId,
        serviceId: serviceId || undefined,
        title,
        totalAmount,
        paidAmount,
        toothNumbers,
        odontologistId,
        status,
        startDate,
        notes,
        treatmentPlanType: effectivePlanType,
        totalSessions:
          effectivePlanType === 'ESTANDAR'
            ? null
            : totalSessions > 0
            ? totalSessions
            : null,
        completedSessions: 0,
        downPaymentAmount: effectivePlanType === 'CUOTAS' ? downPaymentAmount : null,
        installmentAmount: effectivePlanType === 'CUOTAS' ? installmentAmount : null,
        nextControlDate:
          effectivePlanType === 'ESTANDAR' ? null : (nextControlDate.trim() || null),
        appliedModality: resolved?.modality || (selectedPatient?.modality === 'PLAN_SEGURO' ? 'PLAN_SEGURO' : 'PARTICULAR'),
        appliedPlanId: resolved?.planId || undefined,
        appliedPlanName: resolved?.planName || undefined,
        originalListPrice: resolved?.listPrice ?? totalAmount,
        actorUserId: session?.userId,
      });

      onClose();
    } catch (err: any) {
      setError(err.message || 'Error al guardar el tratamiento.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-xl w-full p-6 shadow-2xl border border-slate-100 animate-in fade-in zoom-in-95 duration-200">
        <div className="flex items-center justify-between pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-teal-600 text-white flex items-center justify-center shadow-xs">
              <Stethoscope className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Nuevo Plan de Tratamiento Odontológico
              </h3>
              <p className="text-xs text-slate-500">
                Vinculación a catálogo de servicios y piezas dentales FDI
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

        {error && (
          <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Patient */}
            <div>
              <label className="text-xs font-semibold text-slate-700 mb-1 block">
                Paciente:
              </label>
              <SearchableCombobox
                value={patientId}
                onChange={(val) => setPatientId(val)}
                options={patientOptions}
                recentIds={recentPatientIds}
                placeholder="Seleccionar paciente..."
                searchPlaceholder="Buscar por nombre, C.I., ficha o teléfono..."
                emptyMessage="No se encontraron pacientes. Revise la búsqueda."
                ariaLabel="Paciente"
                mobileTitle="Seleccionar paciente"
                disabled={patientOptions.length === 0}
                minDropdownWidth={360}
              />
            </div>

            {/* Branch */}
            <div>
              <label className="text-xs font-semibold text-slate-700 mb-1 block">
                Sucursal de Atención:
              </label>
              <select
                value={branchId}
                onChange={(e) => {
                  const nextBranchId = e.target.value;
                  setBranchId(nextBranchId);
                  const nextProfs = getActiveHealthProfessionalsForScope(snapshot.users, {
                    organizationId: snapshot.organization?.id,
                    branchId: nextBranchId,
                    userBranches: snapshot.userBranches,
                  });
                  if (!odontologistId || !nextProfs.some((p) => p.id === odontologistId)) {
                    setOdontologistId(
                      resolveDefaultProfessionalId({
                        professionals: nextProfs,
                        currentUserId: session?.userId,
                        isEditing: false,
                      })
                    );
                  }
                }}
                required
                className="w-full text-base sm:text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden min-h-[44px] sm:min-h-0"
              >
                {snapshot.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Tipo de plan: Estándar vs Plan largo / Ortodoncia */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold text-[#1C1F1E]">
                Duración y esquema de seguimiento:
              </label>
            </div>
            <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#F8F7F4] border border-[#E6E2D9] rounded-xl">
              <button
                type="button"
                onClick={() => setPlanMode('ESTANDAR')}
                className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors min-h-[40px] sm:min-h-[34px] cursor-pointer ${
                  planMode === 'ESTANDAR'
                    ? 'bg-[#0F5C63] text-white'
                    : 'text-[#525755] hover:text-[#1C1F1E] hover:bg-white/70'
                }`}
              >
                Tratamiento estándar
              </button>
              <button
                type="button"
                onClick={() => setPlanMode('LARGO')}
                className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors min-h-[40px] sm:min-h-[34px] cursor-pointer ${
                  planMode === 'LARGO'
                    ? 'bg-[#0F5C63] text-white'
                    : 'text-[#525755] hover:text-[#1C1F1E] hover:bg-white/70'
                }`}
              >
                Plan largo / Ortodoncia
              </button>
            </div>

            {planMode === 'LARGO' && (
              <div className="p-3.5 bg-[#F8F7F4] border border-[#E6E2D9] rounded-xl space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#1C1F1E]">
                    Modalidad de cobro del plan:
                  </span>
                  <div className="inline-flex p-0.5 bg-white border border-[#E6E2D9] rounded-lg self-start sm:self-auto">
                    <button
                      type="button"
                      onClick={() => {
                        setLongBillingMode('CUOTAS');
                        if (totalSessions <= 0) setTotalSessions(24);
                      }}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                        longBillingMode === 'CUOTAS'
                          ? 'bg-[#0F5C63] text-white'
                          : 'text-[#525755] hover:text-[#1C1F1E]'
                      }`}
                    >
                      Cuotas mensuales
                    </button>
                    <button
                      type="button"
                      onClick={() => setLongBillingMode('SESIONES')}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                        longBillingMode === 'SESIONES'
                          ? 'bg-[#0F5C63] text-white'
                          : 'text-[#525755] hover:text-[#1C1F1E]'
                      }`}
                    >
                      Pagos libres
                    </button>
                  </div>
                </div>

                {longBillingMode === 'CUOTAS' ? (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="text-[11px] font-semibold text-[#525755] mb-1 block">
                          Entrega inicial (PYG):
                        </label>
                        <input
                          type="number"
                          step="1"
                          min="0"
                          inputMode="numeric"
                          value={downPaymentAmount}
                          onChange={(e) => {
                            const val = Math.max(0, Math.round(Number(e.target.value) || 0));
                            setDownPaymentAmount(val);
                            recalcInstallmentPlanTotal(val, totalSessions, installmentAmount, applyDownPaymentNow);
                          }}
                          className="w-full text-base sm:text-xs font-semibold tabular-nums p-2 bg-white border border-[#E6E2D9] rounded-lg focus:border-[#0F5C63] focus:outline-none min-h-[44px] sm:min-h-0"
                        />
                        <span className="text-[10px] text-[#6B706D] mt-0.5 block tabular-nums">
                          {formatPYG(downPaymentAmount)}
                        </span>
                      </div>

                      <div>
                        <label className="text-[11px] font-semibold text-[#525755] mb-1 block">
                          Cuotas / meses (1–60):
                        </label>
                        <input
                          type="number"
                          step="1"
                          min="1"
                          max="60"
                          inputMode="numeric"
                          value={totalSessions}
                          onChange={(e) => {
                            const val = Math.max(1, Math.min(60, Math.round(Number(e.target.value) || 1)));
                            setTotalSessions(val);
                            recalcInstallmentPlanTotal(downPaymentAmount, val, installmentAmount, applyDownPaymentNow);
                          }}
                          className="w-full text-base sm:text-xs font-semibold tabular-nums p-2 bg-white border border-[#E6E2D9] rounded-lg focus:border-[#0F5C63] focus:outline-none min-h-[44px] sm:min-h-0"
                        />
                        <div className="flex items-center gap-1.5 mt-1 text-[10px] text-[#0F5C63]">
                          {[12, 18, 24, 36].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => {
                                setTotalSessions(preset);
                                recalcInstallmentPlanTotal(downPaymentAmount, preset, installmentAmount, applyDownPaymentNow);
                              }}
                              className={`px-1.5 py-0.5 rounded border cursor-pointer tabular-nums ${
                                totalSessions === preset
                                  ? 'bg-[#0F5C63] text-white border-[#0F5C63]'
                                  : 'bg-white border-[#E6E2D9] text-[#525755] hover:border-[#0F5C63]'
                              }`}
                            >
                              {preset}m
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="text-[11px] font-semibold text-[#525755] mb-1 block">
                          Cuota mensual (PYG):
                        </label>
                        <input
                          type="number"
                          step="1"
                          min="0"
                          inputMode="numeric"
                          value={installmentAmount}
                          onChange={(e) => {
                            const val = Math.max(0, Math.round(Number(e.target.value) || 0));
                            setInstallmentAmount(val);
                            recalcInstallmentPlanTotal(downPaymentAmount, totalSessions, val, applyDownPaymentNow);
                          }}
                          placeholder="Ej: 250000"
                          className="w-full text-base sm:text-xs font-semibold tabular-nums p-2 bg-white border border-[#E6E2D9] rounded-lg focus:border-[#0F5C63] focus:outline-none min-h-[44px] sm:min-h-0"
                        />
                        <span className="text-[10px] text-[#0F5C63] font-medium mt-0.5 block tabular-nums">
                          {formatPYG(installmentAmount)} / mes
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-[#EFECE5] text-[11px] text-[#525755] tabular-nums">
                      <span>
                        Cálculo sugerido:{' '}
                        <strong className="text-[#1C1F1E]">
                          {formatPYG(downPaymentAmount)} + {totalSessions} × {formatPYG(installmentAmount)} ={' '}
                          {formatPYG(downPaymentAmount + totalSessions * installmentAmount)}
                        </strong>
                      </span>
                      {downPaymentAmount > 0 && (
                        <label className="inline-flex items-center gap-1.5 text-[#1C1F1E] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={applyDownPaymentNow}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setApplyDownPaymentNow(checked);
                              setPaidAmount(checked ? Math.min(downPaymentAmount, totalAmount) : 0);
                            }}
                            className="rounded border-[#D4CFC3] text-[#0F5C63] focus:ring-[#0F5C63]"
                          />
                          <span>Registrar entrega como pago inicial</span>
                        </label>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                    <div>
                      <label className="text-[11px] font-semibold text-[#525755] mb-1 block">
                        Sesiones / controles estimados (opcional):
                      </label>
                      <input
                        type="number"
                        step="1"
                        min="0"
                        max="120"
                        inputMode="numeric"
                        value={totalSessions || ''}
                        onChange={(e) => {
                          const raw = e.target.value.trim();
                          setTotalSessions(raw ? Math.max(0, Math.min(120, Math.round(Number(raw) || 0))) : 0);
                        }}
                        placeholder="Ej: 24"
                        className="w-full text-base sm:text-xs font-semibold tabular-nums p-2 bg-white border border-[#E6E2D9] rounded-lg focus:border-[#0F5C63] focus:outline-none min-h-[44px] sm:min-h-0"
                      />
                    </div>
                    <p className="text-[11px] text-[#6B706D] leading-relaxed">
                      El paciente podrá realizar abonos libres a cuenta en cada visita y el sistema descontará automáticamente del saldo pendiente.
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#EFECE5] items-center">
                  <div>
                    <label className="text-[11px] font-semibold text-[#525755] mb-1 block">
                      Fecha de próximo control:
                    </label>
                    <input
                      type="date"
                      value={nextControlDate}
                      onChange={(e) => setNextControlDate(e.target.value)}
                      className="w-full text-base sm:text-xs tabular-nums p-2 bg-white border border-[#E6E2D9] rounded-lg focus:border-[#0F5C63] focus:outline-none min-h-[44px] sm:min-h-0"
                    />
                  </div>
                  <p className="text-[11px] text-[#6B706D]">
                    Podrás cobrar mes a mes descontando del saldo y actualizar el próximo control automáticamente.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Modalidad Comercial y Cobertura Banner */}
          {selectedPatient && (
            <div className={`p-3 rounded-2xl border text-xs transition-all ${
              resolved?.modality === 'PLAN_SEGURO'
                ? 'bg-indigo-50/70 border-indigo-200'
                : 'bg-slate-50 border-slate-200'
            }`}>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className={`h-4 w-4 ${resolved?.modality === 'PLAN_SEGURO' ? 'text-indigo-600' : 'text-slate-400'}`} />
                  <div>
                    <span className="font-bold text-slate-900">
                      {resolved?.modality === 'PLAN_SEGURO' ? 'Modalidad: Plan / Seguro Odontológico' : 'Modalidad: Particular (Precio Lista)'}
                    </span>
                    {resolved?.modality === 'PLAN_SEGURO' && resolved.planName && (
                      <span className="text-indigo-800 font-semibold block text-[11px]">
                        {resolved.planName} {selectedPatient.insuranceMemberNumber ? `(Carnet: ${selectedPatient.insuranceMemberNumber})` : ''}
                      </span>
                    )}
                  </div>
                </div>

                {/* Opción de forzar modalidad si el odontólogo lo requiere */}
                <div className="flex items-center gap-1.5 self-end sm:self-center">
                  <span className="text-[10px] text-slate-500 font-medium">Aplicar como:</span>
                  <select
                    value={forcedModality}
                    onChange={(e) => setForcedModality(e.target.value as any)}
                    className="text-[11px] font-bold bg-white border border-slate-200 rounded-lg px-2 py-1 text-slate-800 focus:ring-1 focus:ring-indigo-500"
                  >
                    <option value="AUTO">Automático (Según ficha)</option>
                    <option value="PLAN_SEGURO">🛡️ Plan / Seguro</option>
                    <option value="PARTICULAR">👤 Particular (Lista)</option>
                  </select>
                </div>
              </div>

              {forcedModality === 'PLAN_SEGURO' && !selectedPatient.insurancePlanId && (
                <div className="mt-2 pt-2 border-t border-indigo-100 flex items-center gap-2">
                  <label className="text-[10px] font-semibold text-indigo-900">Seleccionar Plan:</label>
                  <select
                    value={forcedPlanId}
                    onChange={(e) => setForcedPlanId(e.target.value)}
                    className="text-xs bg-white border border-indigo-200 rounded-lg px-2 py-1 text-indigo-950 font-medium"
                  >
                    {insurancePlans.map((ip) => (
                      <option key={ip.id} value={ip.id}>
                        {ip.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* Catalog Service */}
          <div>
            <label className="text-xs font-semibold text-slate-700 mb-1 block">
              Cargar desde Catálogo de Servicios (Determina automáticamente la tarifa):
            </label>
            <SearchableCombobox
              value={serviceId}
              onChange={handleServiceSelect}
              options={serviceOptions}
              recentIds={recentServiceIds}
              allowEmpty
              emptyOptionLabel="-- Seleccionar servicio del catálogo --"
              showCategoryFilter
              placeholder="Buscar servicio por código, nombre o categoría..."
              searchPlaceholder="Buscar servicio (ej. endo 3ros, corona, OP-001)..."
              emptyMessage="No se encontraron servicios. Revise la búsqueda o el filtro de categoría."
              ariaLabel="Servicio del catálogo"
              mobileTitle="Seleccionar servicio del catálogo"
              minDropdownWidth={420}
            />
          </div>

          {duplicateTreatmentWarning && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2">
              <Info className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
              <span>{duplicateTreatmentWarning}</span>
            </div>
          )}

          {/* Desglose de Tarifa Resuelta */}
          {resolved && (
            <div className={`p-3 rounded-2xl border text-xs space-y-2 animate-in fade-in duration-150 ${
              resolved.hasSpecialPrice
                ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                : 'bg-slate-50 border-slate-200 text-slate-800'
            }`}>
              <div className="flex items-center justify-between">
                <span className="font-bold uppercase tracking-wider text-[10px] text-slate-500">
                  Condición Tarifaria Calculada
                </span>
                {resolved.hasSpecialPrice && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-200 inline-flex items-center gap-1">
                    <Sparkles className="h-3 w-3 text-emerald-600" />
                    <span>Ahorro del Seguro: {formatPYG(resolved.discountAmount)} ({resolved.discountPercentage}%)</span>
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between pt-1">
                <div>
                  <span className="text-[11px] text-slate-500 block">Tarifa Oficial de Lista (Particular):</span>
                  <span className={`font-mono ${resolved.hasSpecialPrice ? 'line-through text-slate-400 text-xs' : 'font-bold text-slate-800'}`}>
                    {formatPYG(resolved.listPrice)}
                  </span>
                </div>

                <div className="text-right">
                  <span className="text-[11px] text-slate-500 block">Tarifa Aplicada a Cobrar:</span>
                  <span className="font-mono text-base font-black text-teal-800">
                    {resolved.finalPrice === 0 ? '₲ 0 (100% Cubierto)' : formatPYG(resolved.finalPrice)}
                  </span>
                </div>
              </div>

              {resolved.coverageNote && (
                <div className="text-[10px] text-slate-500 pt-1 border-t border-slate-200/60 font-mono">
                  Cobertura: {resolved.coverageNote}
                </div>
              )}
            </div>
          )}

          {/* Title */}
          <div>
            <label className="text-xs font-semibold text-slate-700 mb-1 block">
              Título / Procedimiento del Tratamiento:
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ej: Restauración con resina compuesta estética pieza 16"
              required
              className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Tooth Numbers */}
            <div>
              <label className="text-xs font-semibold text-slate-700 mb-1 block">
                Piezas FDI Vinculadas:
              </label>
              <input
                ref={toothInputRef}
                type="text"
                value={toothInput}
                onChange={(e) => setToothInput(e.target.value)}
                placeholder="Ej: 16, 26, 48"
                className="w-full text-base sm:text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden min-h-[44px] sm:min-h-0"
              />
              <span className="text-[10px] text-slate-400 mt-0.5 block">Separar por comas</span>
            </div>

            {/* Total Amount */}
            <div>
              <label className="text-xs font-semibold text-slate-700 mb-1 block">
                Monto Total (PYG):
              </label>
              <input
                type="number"
                step="1"
                min="0"
                inputMode="numeric"
                value={totalAmount}
                onChange={(e) => setTotalAmount(Math.max(0, Math.round(Number(e.target.value) || 0)))}
                required
                className="w-full text-xs font-bold text-slate-900 p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden"
              />
              <span className="text-[10px] text-teal-700 font-semibold mt-0.5 block">
                {formatPYG(totalAmount)}
              </span>
            </div>

            {/* Initial Paid Amount */}
            <div>
              <label className="text-xs font-semibold text-slate-700 mb-1 block">
                Seña / Pago Inicial (PYG):
              </label>
              <input
                type="number"
                step="1"
                min="0"
                max={totalAmount}
                inputMode="numeric"
                value={paidAmount}
                onChange={(e) => setPaidAmount(Math.max(0, Math.round(Number(e.target.value) || 0)))}
                className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden"
              />
              <span className="text-[10px] text-slate-500 mt-0.5 block">
                Saldo: {formatPYG(Math.max(0, totalAmount - paidAmount))}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Odontologist */}
            <div>
              <label className="text-xs font-semibold text-slate-700 mb-1 block">
                Odontólogo Tratante <span className="text-red-500">*</span>
              </label>
              <SearchableCombobox
                value={odontologistId}
                onChange={(val) => {
                  setOdontologistId(val);
                  if (val) setProfessionalError(false);
                }}
                options={professionalOptions}
                placeholder={professionals.length === 0 ? NO_PROFESSIONALS_MESSAGE : PROFESSIONAL_SELECT_PLACEHOLDER}
                searchPlaceholder="Buscar por nombre o especialidad..."
                emptyMessage="No se encontraron profesionales de la salud."
                ariaLabel="Odontólogo Tratante"
                mobileTitle="Seleccionar profesional"
                disabled={professionals.length === 0}
                hasError={professionalError && !odontologistId}
                minDropdownWidth={300}
              />
              {professionals.length === 0 && (
                <p className="text-[11px] text-amber-700 font-medium mt-1">
                  {NO_PROFESSIONALS_MESSAGE}
                </p>
              )}
            </div>

            {/* Status */}
            <div>
              <label className="text-xs font-semibold text-slate-700 mb-1 block">
                Estado Inicial:
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as any)}
                className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden"
              >
                <option value="PLANIFICADO">PLANIFICADO</option>
                <option value="EN_PROGRESO">EN PROGRESO</option>
                <option value="COMPLETADO">COMPLETADO</option>
              </select>
            </div>

            {/* Start Date */}
            <div>
              <label className="text-xs font-semibold text-slate-700 mb-1 block">
                Fecha de Inicio:
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden"
              />
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="text-xs font-semibold text-slate-700 mb-1 block">
              Observaciones Clínicas / Presupuestarias:
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Instrucciones clínicas, sesiones estimadas, condiciones acordadas..."
              className="w-full text-xs p-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-hidden"
            />
          </div>

          <div className="pt-4 border-t border-slate-100 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-5 py-2 text-xs font-semibold bg-teal-600 hover:bg-teal-700 text-white rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
            >
              <Check className="h-4 w-4" />
              <span>Crear Tratamiento</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
