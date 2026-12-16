import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { getTodayAsuncionISO } from '../../config/appBrand.ts';
import {
  NO_PROFESSIONALS_MESSAGE,
  PROFESSIONAL_SELECT_PLACEHOLDER,
  formatProfessionalName,
  formatProfessionalOptionLabel,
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
  formatDateDDMMYYYY,
  formatPYGAmount,
  formatPYGInput,
  parsePYGInput,
  syncValidityInNotes,
  validateOptionalFdiToothNumber,
} from '../../utils/patientDocumentSanitizer.ts';
import {
  X,
  Plus,
  Trash2,
  Calculator,
  Calendar,
  User,
  FileText,
  CheckCircle2,
  ShieldCheck,
  Sparkles,
  AlertCircle,
  Info,
  Tag,
  Building2,
  Stethoscope,
} from 'lucide-react';

function addDaysToIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export interface CreateQuoteModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialPatientId?: string;
  quoteToEditId?: string | null;
  onQuoteCreated?: (quoteId: string) => void;
  onSaved?: (message: string) => void;
}

export interface QuoteItemInput {
  serviceId?: string;
  toothNumber?: number;
  toothRaw?: string;
  description: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  appliedModality?: 'PARTICULAR' | 'PLAN_SEGURO';
  appliedPlanId?: string | null;
  appliedPlanName?: string | null;
  originalListPrice?: number;
  hasSpecialPrice?: boolean;
}

export const CreateQuoteModal: React.FC<CreateQuoteModalProps> = ({
  isOpen,
  onClose,
  initialPatientId,
  quoteToEditId,
  onQuoteCreated,
  onSaved,
}) => {
  const { session } = useAuth();

  // Almacén reactivo de datos
  const [patients, setPatients] = useState(() => dbStore.getPatients());
  const [branches, setBranches] = useState(() => dbStore.getBranches());
  const [services, setServices] = useState(() => dbStore.getServices());
  const [users, setUsers] = useState(() => dbStore.getUsers());
  const [insurancePlans, setInsurancePlans] = useState(() => dbStore.getInsurancePlans(false));

  // Recarga reactiva de catálogos
  const reloadStoreData = useCallback(() => {
    setPatients([...dbStore.getPatients()]);
    setBranches([...dbStore.getBranches()]);
    setServices([...dbStore.getServices()]);
    setUsers([...dbStore.getUsers()]);
    setInsurancePlans([...dbStore.getInsurancePlans(false)]);
  }, []);

  useEffect(() => {
    return dbStore.subscribe(reloadStoreData);
  }, [reloadStoreData]);

  // Estado del formulario
  const [patientId, setPatientId] = useState<string>('');
  const [branchId, setBranchId] = useState<string>('');
  const [odontologistId, setOdontologistId] = useState<string>('');
  const [editingHadProfessional, setEditingHadProfessional] = useState<boolean>(false);
  const [professionalError, setProfessionalError] = useState<boolean>(false);
  const [selectedPlanId, setSelectedPlanId] = useState<string>(''); // '' = PARTICULAR
  const [validDays, setValidDays] = useState<number>(30);
  const [notes, setNotes] = useState<string>(
    'Validez de 30 días. Financiación hasta en 3 cuotas sin intereses con entrega inicial del 40%.'
  );
  const [discountAmount, setDiscountAmount] = useState<number>(0);
  const [items, setItems] = useState<QuoteItemInput[]>([]);
  const [existingValidUntil, setExistingValidUntil] = useState<string | null>(null);
  const [validUntilTouched, setValidUntilTouched] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const toothInputRefs = useRef<Record<number, HTMLInputElement | null>>({});

  const snapshotForRecents = dbStore.getSnapshot();
  const dentists = useMemo(() => {
    return getActiveHealthProfessionalsForScope(users, {
      organizationId: snapshotForRecents.organization?.id,
      branchId,
      userBranches: snapshotForRecents.userBranches,
    });
  }, [users, snapshotForRecents.organization?.id, branchId, snapshotForRecents.userBranches]);
  const recentPatientIds = useMemo(
    () => getRecentPatientIdsFromSnapshot(snapshotForRecents),
    [patients.length, isOpen]
  );
  const recentServiceIds = useMemo(
    () => getRecentServiceIdsFromSnapshot(snapshotForRecents),
    [services.length, isOpen]
  );

  const patientComboboxOptions = useMemo(() => {
    const planMap = new Map(insurancePlans.map((ip) => [ip.id, ip.name]));
    return buildPatientComboboxOptions(patients).map((opt) => {
      const p = patients.find((pat) => pat.id === opt.value);
      if (!p) return opt;
      const planLabel =
        p.modality === 'PLAN_SEGURO' ? planMap.get(p.insurancePlanId) || 'Seguro' : 'Particular';
      return {
        ...opt,
        rightText: planLabel,
        searchKeywords: `${opt.searchKeywords || ''} ${planLabel}`,
      };
    });
  }, [patients, insurancePlans]);

  const professionalComboboxOptions = useMemo(() => {
    const base = buildProfessionalComboboxOptions(dentists);
    const historicalAssigned =
      quoteToEditId && odontologistId && !dentists.some((d) => d.id === odontologistId)
        ? users.find((u) => u.id === odontologistId)
        : null;
    if (historicalAssigned) {
      return [
        {
          value: historicalAssigned.id,
          label: `${formatProfessionalName(historicalAssigned)} (Registro histórico)`,
          secondaryText: 'Asignación histórica conservada',
        },
        ...base,
      ];
    }
    return base;
  }, [dentists, users, quoteToEditId, odontologistId]);

  const duplicateServiceToothWarnings = useMemo(() => {
    const seen = new Map<string, number[]>();
    items.forEach((it, idx) => {
      if (!it.serviceId) return;
      const key = `${it.serviceId}::${it.toothNumber ?? 'GENERAL'}`;
      const list = seen.get(key) || [];
      list.push(idx);
      seen.set(key, list);
    });
    const duplicatedRows = new Set<number>();
    const messages: string[] = [];
    seen.forEach((indices, key) => {
      if (indices.length > 1) {
        indices.forEach((i) => duplicatedRows.add(i));
        const [srvId, tooth] = key.split('::');
        const srv = services.find((s) => s.id === srvId);
        const srvLabel = srv?.name || 'Servicio';
        messages.push(
          tooth === 'GENERAL'
            ? `"${srvLabel}" aparece ${indices.length} veces sin pieza dental.`
            : `"${srvLabel}" aparece ${indices.length} veces para la pieza ${tooth}.`
        );
      }
    });
    return { duplicatedRows, messages };
  }, [items, services]);

  // Helper para resolver precio unitario según servicio y plan seleccionado
  const calculateItemPrice = useCallback(
    (sId: string, pId: string, bId: string, planIdToApply: string) => {
      const s = services.find((srv) => srv.id === sId);
      if (!s) {
        return {
          unitPrice: 0,
          listPrice: 0,
          modality: (planIdToApply ? 'PLAN_SEGURO' : 'PARTICULAR') as 'PARTICULAR' | 'PLAN_SEGURO',
          planId: planIdToApply || null,
          planName: planIdToApply ? (insurancePlans.find((ip) => ip.id === planIdToApply)?.name || null) : null,
          hasSpecialPrice: false,
        };
      }

      const resolved = dbStore.resolveServicePrice({
        serviceId: sId,
        patientId: pId,
        branchId: bId,
        forcedModality: planIdToApply ? 'PLAN_SEGURO' : 'PARTICULAR',
        forcedPlanId: planIdToApply || undefined,
      });

      return {
        unitPrice: resolved.finalPrice,
        listPrice: resolved.listPrice,
        modality: resolved.modality,
        planId: resolved.planId,
        planName: resolved.planName,
        hasSpecialPrice: resolved.hasSpecialPrice,
      };
    },
    [services, insurancePlans]
  );

  // Inicialización o reapertura del modal
  useEffect(() => {
    if (!isOpen) return;

    // Refrescar catálogos frescos al abrir
    reloadStoreData();
    const latestSnap = dbStore.getSnapshot();
    const currentPatients = dbStore.getPatients();
    const currentBranches = dbStore.getBranches();
    const currentServices = dbStore.getServices();
    const currentUsers = dbStore.getUsers();
    const currentPlans = dbStore.getInsurancePlans(false);

    setFormError(null);
    setProfessionalError(false);
    setIsSaving(false);
    setValidUntilTouched(false);

    // Caso A: Modo Edición de un presupuesto existente (respeta siempre el profesional guardado)
    if (quoteToEditId) {
      const existingQuote = dbStore.getQuotes().find((q) => q.id === quoteToEditId);
      if (existingQuote) {
        setPatientId(existingQuote.patientId);
        setBranchId(existingQuote.branchId);
        setOdontologistId(
          resolveDefaultProfessionalId({
            professionals: [],
            existingProfessionalId: existingQuote.odontologistId || '',
            isEditing: true,
          })
        );
        setEditingHadProfessional(Boolean(existingQuote.odontologistId));
        setSelectedPlanId(existingQuote.planId || '');
        setDiscountAmount(existingQuote.discountAmount || 0);
        setNotes(existingQuote.notes || '');
        setExistingValidUntil(existingQuote.validUntil || null);

        const existingItems = dbStore.getQuoteItems(quoteToEditId);
        if (existingItems && existingItems.length > 0) {
          setItems(
            existingItems.map((qi) => ({
              serviceId: qi.serviceId || undefined,
              toothNumber: qi.toothNumber || undefined,
              toothRaw: qi.toothNumber ? String(qi.toothNumber) : '',
              description: qi.description,
              quantity: qi.quantity,
              unitPrice: qi.unitPrice,
              subtotal: qi.subtotal,
              appliedModality: (qi.appliedModality as any) || 'PARTICULAR',
              appliedPlanId: qi.appliedPlanId || null,
              appliedPlanName: qi.appliedPlanName || null,
              originalListPrice: qi.originalListPrice ?? qi.unitPrice,
              hasSpecialPrice: qi.appliedModality === 'PLAN_SEGURO' && (qi.originalListPrice ?? 0) > qi.unitPrice,
            }))
          );
        }
        return;
      }
    }

    // Caso B: Modo Nuevo Presupuesto
    const defaultPatientId = initialPatientId || currentPatients[0]?.id || '';
    const defaultBranchId = session?.currentBranchId || currentBranches[0]?.id || '';
    const scopedDentists = getActiveHealthProfessionalsForScope(currentUsers, {
      organizationId: latestSnap.organization?.id,
      branchId: defaultBranchId,
      userBranches: latestSnap.userBranches,
    });
    const defaultDentistId = resolveDefaultProfessionalId({
      professionals: scopedDentists,
      currentUserId: session?.userId,
      isEditing: false,
    });

    setPatientId(defaultPatientId);
    setBranchId(defaultBranchId);
    setOdontologistId(defaultDentistId);
    setEditingHadProfessional(false);
    setDiscountAmount(0);
    setValidDays(30);
    setExistingValidUntil(null);
    setNotes('Validez de 30 días. Financiación hasta en 3 cuotas sin intereses con entrega inicial del 40%.');

    // Determinar plan por defecto (si el paciente tiene plan asignado, pre-seleccionarlo)
    const pat = currentPatients.find((p) => p.id === defaultPatientId);
    const initialPlanId = pat?.insurancePlanId && currentPlans.some((cp) => cp.id === pat.insurancePlanId)
      ? pat.insurancePlanId
      : '';
    setSelectedPlanId(initialPlanId);

    // Inicializar ítem por defecto (solo servicios activos)
    const activeCurrentServices = currentServices.filter(
      (s) => !s.deletedAt && String(s.status || 'ACTIVE').toUpperCase() !== 'INACTIVE'
    );
    const firstService = activeCurrentServices[0];
    if (firstService) {
      const resolved = dbStore.resolveServicePrice({
        serviceId: firstService.id,
        patientId: defaultPatientId,
        branchId: defaultBranchId,
        forcedModality: initialPlanId ? 'PLAN_SEGURO' : 'PARTICULAR',
        forcedPlanId: initialPlanId || undefined,
      });

      setItems([
        {
          serviceId: firstService.id,
          toothNumber: undefined,
          description: firstService.name,
          quantity: 1,
          unitPrice: resolved.finalPrice,
          subtotal: resolved.finalPrice,
          originalListPrice: resolved.listPrice,
          appliedModality: resolved.modality,
          appliedPlanId: resolved.planId,
          appliedPlanName: resolved.planName,
          hasSpecialPrice: resolved.hasSpecialPrice,
        },
      ]);
    } else {
      // Catálogo libre si aún no se han registrado servicios específicos
      setItems([
        {
          serviceId: '',
          toothNumber: undefined,
          description: 'Consulta y Diagnóstico Odontológico',
          quantity: 1,
          unitPrice: 120000,
          subtotal: 120000,
          originalListPrice: 120000,
          appliedModality: 'PARTICULAR',
          appliedPlanId: null,
          appliedPlanName: null,
          hasSpecialPrice: false,
        },
      ]);
    }
  }, [isOpen, quoteToEditId, initialPatientId, session?.currentBranchId, session?.userId, reloadStoreData]);

  // Recalcular ítems SOLO ante un cambio explícito del usuario (plan, sucursal o paciente en presupuesto nuevo)
  // Nunca sobreescribe precios congelados al abrir un presupuesto existente para edición.
  const recalculateItemsForPricing = useCallback(
    (nextPatientId: string, nextBranchId: string, nextPlanId: string) => {
      setItems((prevItems) =>
        prevItems.map((it) => {
          if (!it.serviceId) {
            return {
              ...it,
              appliedModality: nextPlanId ? 'PLAN_SEGURO' : 'PARTICULAR',
              appliedPlanId: nextPlanId || null,
              appliedPlanName: nextPlanId
                ? insurancePlans.find((ip) => ip.id === nextPlanId)?.name || null
                : null,
            };
          }
          const res = calculateItemPrice(it.serviceId, nextPatientId, nextBranchId, nextPlanId);
          return {
            ...it,
            unitPrice: res.unitPrice,
            subtotal: res.unitPrice * it.quantity,
            originalListPrice: res.listPrice,
            appliedModality: res.modality,
            appliedPlanId: res.planId,
            appliedPlanName: res.planName,
            hasSpecialPrice: res.hasSpecialPrice,
          };
        })
      );
    },
    [calculateItemPrice, insurancePlans]
  );

  // Si cambia el paciente seleccionado, sincronizar plan por defecto en presupuestos nuevos
  const handlePatientChange = (newPatientId: string) => {
    setPatientId(newPatientId);
    if (!quoteToEditId) {
      const pat = patients.find((p) => p.id === newPatientId);
      const nextPlanId =
        pat?.insurancePlanId && insurancePlans.some((ip) => ip.id === pat.insurancePlanId)
          ? pat.insurancePlanId
          : '';
      setSelectedPlanId(nextPlanId);
      recalculateItemsForPricing(newPatientId, branchId, nextPlanId);
    }
  };

  const handleBranchChange = (newBranchId: string) => {
    setBranchId(newBranchId);
    if (!quoteToEditId) {
      const nextDentists = getActiveHealthProfessionalsForScope(users, {
        organizationId: snapshotForRecents.organization?.id,
        branchId: newBranchId,
        userBranches: snapshotForRecents.userBranches,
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
    }
    recalculateItemsForPricing(patientId, newBranchId, selectedPlanId);
  };

  const handlePlanChange = (newPlanId: string) => {
    setSelectedPlanId(newPlanId);
    recalculateItemsForPricing(patientId, branchId, newPlanId);
  };

  if (!isOpen) return null;

  const currentPatient = patients.find((p) => p.id === patientId);
  const activeSelectedPlan = insurancePlans.find((ip) => ip.id === selectedPlanId);

  const activeServices = services.filter(
    (s) => !s.deletedAt && String(s.status || 'ACTIVE').toUpperCase() !== 'INACTIVE'
  );

  // Agregar Ítem garantizado (nunca bloqueado)
  const handleAddItem = () => {
    const nextService = activeServices[items.length % (activeServices.length || 1)] || activeServices[0];
    if (nextService) {
      const res = calculateItemPrice(nextService.id, patientId, branchId, selectedPlanId);
      setItems((prev) => [
        ...prev,
        {
          serviceId: nextService.id,
          toothNumber: undefined,
          description: nextService.name,
          quantity: 1,
          unitPrice: res.unitPrice,
          subtotal: res.unitPrice,
          originalListPrice: res.listPrice,
          appliedModality: res.modality,
          appliedPlanId: res.planId,
          appliedPlanName: res.planName,
          hasSpecialPrice: res.hasSpecialPrice,
        },
      ]);
    } else {
      // Ítem manual libre en caso de no haber servicios cargados
      setItems((prev) => [
        ...prev,
        {
          serviceId: '',
          toothNumber: undefined,
          description: 'Procedimiento Odontológico Adicional',
          quantity: 1,
          unitPrice: 100000,
          subtotal: 100000,
          originalListPrice: 100000,
          appliedModality: selectedPlanId ? 'PLAN_SEGURO' : 'PARTICULAR',
          appliedPlanId: selectedPlanId || null,
          appliedPlanName: activeSelectedPlan?.name || null,
          hasSpecialPrice: false,
        },
      ]);
    }
  };

  const handleRemoveItem = (index: number) => {
    if (items.length <= 1) {
      // Si solo queda un ítem, resetearlo en vez de eliminarlo
      const firstSrv = services[0];
      if (firstSrv) {
        const res = calculateItemPrice(firstSrv.id, patientId, branchId, selectedPlanId);
        setItems([
          {
            serviceId: firstSrv.id,
            toothNumber: undefined,
            description: firstSrv.name,
            quantity: 1,
            unitPrice: res.unitPrice,
            subtotal: res.unitPrice,
            originalListPrice: res.listPrice,
            appliedModality: res.modality,
            appliedPlanId: res.planId,
            appliedPlanName: res.planName,
            hasSpecialPrice: res.hasSpecialPrice,
          },
        ]);
      } else {
        setItems([
          {
            serviceId: '',
            toothNumber: undefined,
            description: 'Procedimiento Odontológico',
            quantity: 1,
            unitPrice: 0,
            subtotal: 0,
            appliedModality: selectedPlanId ? 'PLAN_SEGURO' : 'PARTICULAR',
          },
        ]);
      }
      return;
    }
    setItems((prev) => prev.filter((_, i) => i !== index));
  };

  const handleServiceChange = (index: number, sId: string) => {
    const newItems = [...items];
    if (!sId) {
      // Cambio a servicio manual / libre
      newItems[index] = {
        ...newItems[index],
        serviceId: '',
        appliedModality: selectedPlanId ? 'PLAN_SEGURO' : 'PARTICULAR',
        appliedPlanId: selectedPlanId || null,
        appliedPlanName: activeSelectedPlan?.name || null,
        hasSpecialPrice: false,
      };
      setItems(newItems);
      return;
    }

    const s = services.find((srv) => srv.id === sId);
    if (!s) return;

    const res = calculateItemPrice(sId, patientId, branchId, selectedPlanId);
    newItems[index] = {
      ...newItems[index],
      serviceId: sId,
      description: s.name,
      unitPrice: res.unitPrice,
      subtotal: res.unitPrice * newItems[index].quantity,
      originalListPrice: res.listPrice,
      appliedModality: res.modality,
      appliedPlanId: res.planId,
      appliedPlanName: res.planName,
      hasSpecialPrice: res.hasSpecialPrice,
    };
    setItems(newItems);
  };

  const handleItemChange = (index: number, field: keyof QuoteItemInput, value: any) => {
    const newItems = [...items];
    const current = { ...newItems[index] };

    if (field === 'quantity') {
      const parsed = value === '' ? 0 : parseInt(String(value), 10);
      const q = Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
      current.quantity = q;
      current.subtotal = q * current.unitPrice;
    } else if (field === 'unitPrice') {
      const p = parsePYGInput(value);
      current.unitPrice = p;
      current.subtotal = current.quantity * p;
    } else if (field === 'toothRaw') {
      const rawStr = String(value ?? '').replace(/[^\d]/g, '').slice(0, 2);
      current.toothRaw = rawStr;
      const check = validateOptionalFdiToothNumber(rawStr);
      current.toothNumber = check.valid ? check.toothNumber : undefined;
    } else {
      (current as any)[field] = value;
    }

    newItems[index] = current;
    setItems(newItems);
  };

  // Cálculos financieros en PYG
  const grossTotal = items.reduce((sum, it) => sum + (it.subtotal || 0), 0);
  const totalInsuranceSavings = items.reduce((sum, it) => {
    const orig = it.originalListPrice ?? it.unitPrice;
    return sum + Math.max(0, (orig - it.unitPrice) * it.quantity);
  }, 0);
  const rawFinalTotal = grossTotal - discountAmount;
  const finalTotal = Math.max(0, rawFinalTotal);
  const computedValidUntilISO =
    quoteToEditId && existingValidUntil && !validUntilTouched
      ? existingValidUntil
      : addDaysToIsoDate(getTodayAsuncionISO(), validDays);

  const handleSelectValidDays = (days: number) => {
    setValidDays(days);
    setValidUntilTouched(true);
    setNotes((prev) => syncValidityInNotes(prev, days));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    setFormError(null);

    if (!patientId) {
      setFormError('Debe seleccionar un paciente para emitir el presupuesto.');
      return;
    }
    if (!branchId) {
      setFormError('Debe seleccionar una sucursal emisora.');
      return;
    }
    if ((!quoteToEditId || editingHadProfessional) && !odontologistId) {
      setProfessionalError(true);
      setFormError('Debe seleccionar un Odontólogo Tratante.');
      return;
    }
    if (items.length === 0) {
      setFormError('Debe agregar al menos un ítem o procedimiento al presupuesto.');
      return;
    }

    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      if (!String(it.description || '').trim()) {
        setFormError(`El ítem #${i + 1} debe tener una descripción visible para el paciente.`);
        return;
      }
      if (!Number.isInteger(it.quantity) || it.quantity <= 0) {
        setFormError(`La cantidad del ítem #${i + 1} debe ser mayor a 0.`);
        return;
      }
      if (!Number.isInteger(it.unitPrice) || it.unitPrice <= 0) {
        setFormError(`El precio unitario del ítem #${i + 1} debe ser mayor a ₲ 0.`);
        return;
      }
      const toothInput = it.toothRaw !== undefined ? it.toothRaw : it.toothNumber;
      const toothCheck = validateOptionalFdiToothNumber(toothInput);
      if (!toothCheck.valid) {
        setFormError(`Ítem #${i + 1}: ${toothCheck.error}`);
        return;
      }
    }

    if (discountAmount < 0 || !Number.isInteger(discountAmount)) {
      setFormError('El descuento debe ser un monto entero en Guaraníes.');
      return;
    }
    if (discountAmount > grossTotal || rawFinalTotal < 0) {
      setFormError('El descuento no puede superar el subtotal del presupuesto (el total no puede ser negativo).');
      return;
    }

    const validUntilStr = computedValidUntilISO;

    const cleanItems = items.map((it) => {
      const qty = Math.max(1, Math.round(it.quantity || 1));
      const unitP = Math.max(1, Math.round(it.unitPrice || 0));
      const toothCheck = validateOptionalFdiToothNumber(
        it.toothRaw !== undefined ? it.toothRaw : it.toothNumber
      );
      return {
        serviceId: it.serviceId || undefined,
        toothNumber: toothCheck.toothNumber,
        description: it.description?.trim() || 'Procedimiento Odontológico',
        quantity: qty,
        unitPrice: unitP,
        subtotal: qty * unitP,
        appliedModality: selectedPlanId ? ('PLAN_SEGURO' as const) : ('PARTICULAR' as const),
        appliedPlanId: selectedPlanId || undefined,
        appliedPlanName: activeSelectedPlan?.name || undefined,
        originalListPrice: it.originalListPrice ?? unitP,
      };
    });

    setIsSaving(true);
    try {
      let savedQuoteId: string | null = null;
      if (quoteToEditId) {
        // Actualizar presupuesto existente
        const updated = dbStore.updateQuote(quoteToEditId, {
          branchId,
          patientId,
          odontologistId: odontologistId || undefined,
          planId: selectedPlanId || null,
          validUntil: validUntilStr,
          notes,
          discountAmount,
          items: cleanItems,
          actorUserId: session?.userId,
        });
        savedQuoteId = updated?.id || null;
      } else {
        // Crear nuevo presupuesto
        const quote = dbStore.createQuote({
          branchId,
          patientId,
          odontologistId: odontologistId || undefined,
          planId: selectedPlanId || null,
          validUntil: validUntilStr,
          notes,
          discountAmount,
          items: cleanItems,
          actorUserId: session?.userId,
        });
        savedQuoteId = quote.id;
      }

      await dbStore.flushPendingSyncStrict();

      if (savedQuoteId && onQuoteCreated) {
        onQuoteCreated(savedQuoteId);
      }
      if (onSaved) {
        onSaved(
          quoteToEditId
            ? 'Presupuesto actualizado y guardado correctamente.'
            : 'Presupuesto emitido y guardado correctamente.'
        );
      }
      onClose();
    } catch (err: any) {
      setFormError(err?.message || 'Error al guardar el presupuesto en la base de datos.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-4xl w-full my-8 overflow-hidden">
        {/* Modal Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="p-2 bg-teal-500/20 text-teal-300 rounded-xl">
              <Calculator className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-bold text-white">
                {quoteToEditId ? 'Editar Presupuesto Odontológico' : 'Nuevo Presupuesto Odontológico'}
              </h2>
              <p className="text-xs text-slate-400">
                Presupuesto de servicios odontológicos en Guaraníes (₲)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Modal Body Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {formError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
              <span>{formError}</span>
            </div>
          )}

          {/* Fila 1: Paciente con ancho completo para evitar truncamiento + Sucursal y Odontólogo debajo */}
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Paciente Beneficiario <span className="text-red-500">*</span>
              </label>
              <SearchableCombobox
                value={patientId}
                onChange={(val) => handlePatientChange(val)}
                options={patientComboboxOptions}
                recentIds={recentPatientIds}
                placeholder="Seleccionar paciente..."
                searchPlaceholder="Buscar por nombre, C.I., ficha o teléfono..."
                emptyMessage="No se encontraron pacientes. Revise el nombre, C.I. o ficha."
                ariaLabel="Paciente Beneficiario"
                mobileTitle="Seleccionar paciente"
                disabled={patients.length === 0}
                minDropdownWidth={420}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Sucursal Emisora <span className="text-red-500">*</span>
                </label>
                <select
                  value={branchId}
                  onChange={(e) => handleBranchChange(e.target.value)}
                  required
                  className="w-full text-base sm:text-xs p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-none text-slate-900 min-h-[44px] sm:min-h-[38px]"
                >
                  {branches.length === 0 ? (
                    <option value="">Sin sucursales disponibles</option>
                  ) : (
                    branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.city})
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Odontólogo Tratante {(!quoteToEditId || editingHadProfessional) && <span className="text-red-500">*</span>}
                </label>
                <SearchableCombobox
                  value={odontologistId}
                  onChange={(val) => {
                    setOdontologistId(val);
                    if (val) setProfessionalError(false);
                  }}
                  options={professionalComboboxOptions}
                  placeholder={dentists.length === 0 ? NO_PROFESSIONALS_MESSAGE : PROFESSIONAL_SELECT_PLACEHOLDER}
                  searchPlaceholder="Buscar profesional por nombre o especialidad..."
                  emptyMessage="No se encontraron profesionales de la salud."
                  ariaLabel="Odontólogo Tratante"
                  mobileTitle="Seleccionar profesional"
                  disabled={professionalComboboxOptions.length === 0}
                  hasError={professionalError && !odontologistId}
                  minDropdownWidth={340}
                />
                {dentists.length === 0 && (
                  <p className="text-[11px] text-amber-700 font-medium mt-1">
                    {NO_PROFESSIONALS_MESSAGE}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Fila 2: Planes y Cobertura (colapsado a 1 línea discreta cuando no existen planes creados) */}
          {insurancePlans.length === 0 ? (
            <div className="px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-lg flex items-center gap-2 text-xs text-slate-600">
              <Info className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              <span>
                Modalidad <strong>Particular</strong> · No hay planes o seguros configurados en esta clínica.
              </span>
            </div>
          ) : (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <span className={`p-2 rounded-lg ${selectedPlanId ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-200 text-slate-700'}`}>
                    <ShieldCheck className="h-5 w-5" />
                  </span>
                  <div>
                    <label htmlFor="plan-selector" className="text-xs font-bold text-slate-900 flex items-center gap-1.5 cursor-pointer">
                      <span>Plan / Cobertura Odontológica</span>
                      <span className="text-slate-400">·</span>
                      <span className={selectedPlanId ? 'text-indigo-700 font-semibold' : 'text-slate-600 font-medium'}>
                        {selectedPlanId ? 'Tarifario Preferencial Activo' : 'Tarifa Particular'}
                      </span>
                    </label>
                    <p className="text-[11px] text-slate-500">
                      Aplica automáticamente los precios acordados o bonificaciones del plan seleccionado.
                    </p>
                  </div>
                </div>

                <div className="w-full sm:w-72">
                  <select
                    id="plan-selector"
                    value={selectedPlanId}
                    onChange={(e) => handlePlanChange(e.target.value)}
                    className={`w-full text-xs font-semibold p-2.5 rounded-xl border focus:outline-none transition-all ${
                      selectedPlanId
                        ? 'bg-indigo-50 border-indigo-300 text-indigo-950 focus:ring-2 focus:ring-indigo-500'
                        : 'bg-white border-slate-300 text-slate-800 focus:ring-2 focus:ring-teal-500'
                    }`}
                  >
                    <option value="">Particular (sin plan)</option>
                    {insurancePlans.map((ip) => (
                      <option key={ip.id} value={ip.id}>
                        {ip.name} ({ip.code})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {selectedPlanId && activeSelectedPlan && (
                <div className="pt-2 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between text-xs text-indigo-900 gap-2">
                  <div className="space-y-0.5">
                    <span className="font-bold">{activeSelectedPlan.name}</span>
                    {activeSelectedPlan.coverageTerms && (
                      <p className="text-[11px] text-indigo-700">{activeSelectedPlan.coverageTerms}</p>
                    )}
                  </div>
                  {totalInsuranceSavings > 0 && (
                    <div className="text-emerald-700 font-bold text-xs inline-flex items-center gap-1 shrink-0 tabular-nums">
                      <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Ahorro por cobertura: ₲ {formatPYGAmount(totalInsuranceSavings)}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Fila 3: Detalle de Procedimientos & Ítems (Problema 2 Solucionado) */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                  <FileText className="h-4 w-4 text-teal-600" />
                  Detalle de Procedimientos &amp; Aranceles ({items.length})
                </h3>
              </div>
              <button
                type="button"
                onClick={handleAddItem}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-white bg-teal-600 hover:bg-teal-700 active:bg-teal-800 rounded-xl transition-all shadow-xs cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Agregar Ítem</span>
              </button>
            </div>

            <div className="border border-slate-200 rounded-xl overflow-x-auto shadow-xs">
              <table className="w-full text-left text-xs min-w-[580px]">
                <thead className="bg-slate-100 border-b border-slate-200 text-slate-700 font-semibold">
                  <tr>
                    <th className="py-2.5 px-3">Servicio / Procedimiento</th>
                    <th className="py-2.5 px-2 w-24 text-center">
                      Pieza FDI
                      <span className="block text-[10px] font-normal text-slate-500">(opcional)</span>
                    </th>
                    <th className="py-2.5 px-2 w-16 text-center">Cant.</th>
                    <th className="py-2.5 px-3 w-36 text-right">Precio Unit. (₲)</th>
                    <th className="py-2.5 px-3 w-32 text-right">Subtotal (₲)</th>
                    <th className="py-2.5 px-2 w-12 text-center"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((it, idx) => {
                    const rowServiceOptions = buildServiceComboboxOptions(services, {
                      includeInactiveId: it.serviceId || null,
                    });
                    const isDuplicatedRow = duplicateServiceToothWarnings.duplicatedRows.has(idx);
                    const toothVal = it.toothRaw !== undefined ? it.toothRaw : (it.toothNumber ? String(it.toothNumber) : '');
                    const toothValid = validateOptionalFdiToothNumber(toothVal).valid;
                    return (
                    <tr key={idx} className={isDuplicatedRow ? 'bg-amber-50/50 hover:bg-amber-50/70' : 'hover:bg-slate-50'}>
                      <td className="py-2 px-3 space-y-1">
                        <SearchableCombobox
                          value={it.serviceId || ''}
                          onChange={(sId) => {
                            handleServiceChange(idx, sId);
                            if (sId) {
                              window.requestAnimationFrame(() => {
                                toothInputRefs.current[idx]?.focus();
                              });
                            }
                          }}
                          options={rowServiceOptions}
                          recentIds={recentServiceIds}
                          allowEmpty
                          emptyOptionLabel="-- Personalizado / Libre --"
                          showCategoryFilter
                          compact
                          placeholder="Buscar servicio del catálogo..."
                          searchPlaceholder="Buscar por código, nombre o categoría (ej. endo 3ros)..."
                          emptyMessage="No se encontraron servicios. Revise la búsqueda o el filtro de categoría."
                          ariaLabel={`Servicio del ítem ${idx + 1}`}
                          mobileTitle="Seleccionar servicio"
                          minDropdownWidth={440}
                        />
                        <div className="pt-0.5">
                          <label className="block text-[10px] font-medium text-slate-500">
                            Descripción visible para el paciente
                          </label>
                          <input
                            type="text"
                            value={it.description}
                            onChange={(e) => handleItemChange(idx, 'description', e.target.value)}
                            placeholder="Descripción visible para el paciente"
                            required
                            className="w-full text-xs p-1 bg-transparent border-b border-slate-200 focus:border-teal-500 focus:outline-none text-slate-800"
                          />
                        </div>
                      </td>

                      <td className="py-2 px-2 text-center align-top">
                        <input
                          ref={(el) => {
                            toothInputRefs.current[idx] = el;
                          }}
                          type="text"
                          inputMode="numeric"
                          maxLength={2}
                          placeholder="Opcional"
                          value={toothVal}
                          onChange={(e) => handleItemChange(idx, 'toothRaw', e.target.value)}
                          title="Pieza FDI opcional (11-48 permanentes o 51-85 temporales)"
                          className={`w-20 p-1.5 text-xs text-center border rounded-lg tabular-nums ${
                            toothValid
                              ? 'border-slate-300 text-slate-900'
                              : 'border-rose-400 bg-rose-50 text-rose-800'
                          }`}
                        />
                        {!toothValid && (
                          <span className="block text-[10px] text-rose-600 mt-0.5">FDI inválido</span>
                        )}
                      </td>

                      <td className="py-2 px-2 text-center align-top">
                        <input
                          type="number"
                          min="1"
                          max="32"
                          value={it.quantity}
                          onChange={(e) => handleItemChange(idx, 'quantity', e.target.value)}
                          className={`w-14 p-1.5 text-xs text-center border rounded-lg font-semibold tabular-nums ${
                            it.quantity <= 0
                              ? 'border-rose-400 bg-rose-50 text-rose-800'
                              : 'border-slate-300 text-slate-900'
                          }`}
                        />
                      </td>

                      <td className="py-2 px-3 text-right align-top">
                        <div className="relative inline-flex items-center">
                          <span className="absolute left-2 text-[11px] font-semibold text-slate-400 pointer-events-none">
                            ₲
                          </span>
                          <input
                            type="text"
                            inputMode="numeric"
                            value={formatPYGInput(it.unitPrice)}
                            onChange={(e) => handleItemChange(idx, 'unitPrice', e.target.value)}
                            aria-label={`Precio unitario del ítem ${idx + 1}`}
                            className={`w-32 pl-6 pr-2 py-1.5 text-xs text-right font-medium border rounded-lg tabular-nums ${
                              it.unitPrice <= 0
                                ? 'border-rose-400 bg-rose-50 text-rose-800'
                                : it.hasSpecialPrice
                                  ? 'border-indigo-300 bg-indigo-50/60 font-bold text-indigo-950'
                                  : 'border-slate-300 text-slate-900'
                            }`}
                          />
                        </div>
                        {it.hasSpecialPrice && it.originalListPrice && it.originalListPrice > it.unitPrice && (
                          <div className="text-[10px] text-indigo-700 font-medium flex items-center justify-end gap-1 mt-0.5 tabular-nums">
                            <span className="line-through text-slate-400">₲ {formatPYGAmount(it.originalListPrice)}</span>
                            <span>(-₲ {formatPYGAmount(it.originalListPrice - it.unitPrice)})</span>
                          </div>
                        )}
                      </td>

                      <td className="py-2 px-3 text-right font-bold text-slate-800 align-top pt-3 tabular-nums">
                        ₲ {formatPYGAmount(it.subtotal)}
                      </td>

                      <td className="py-2 px-2 text-center align-top pt-2.5">
                        <button
                          type="button"
                          onClick={() => handleRemoveItem(idx)}
                          title="Eliminar este ítem"
                          className="p-1 text-slate-400 hover:text-red-600 rounded-md transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {duplicateServiceToothWarnings.messages.length > 0 && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2">
                <Info className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                <div>
                  <span className="font-semibold block">Aviso de posible ítem repetido (no bloquea el guardado):</span>
                  <span>{duplicateServiceToothWarnings.messages.join(' ')}</span>
                </div>
              </div>
            )}
          </div>

          {/* Fila 4: Totales & Términos Financieros */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
            <div className="space-y-3">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-semibold text-slate-700">
                    Validez del Presupuesto
                  </label>
                  <span className="text-[11px] font-semibold text-teal-700 tabular-nums">
                    Vence el {formatDateDDMMYYYY(computedValidUntilISO)}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {[15, 30, 45, 60].map((days) => (
                    <button
                      key={days}
                      type="button"
                      onClick={() => handleSelectValidDays(days)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        (!quoteToEditId || validUntilTouched) && validDays === days
                          ? 'bg-teal-600 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {days} días
                    </button>
                  ))}
                </div>
                {quoteToEditId && existingValidUntil && !validUntilTouched && (
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    Se conservará el vencimiento actual ({formatDateDDMMYYYY(existingValidUntil)}) salvo que elija nuevos días.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Condiciones y Plan de Pagos
                </label>
                <textarea
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Especificaciones sobre cuotas, materiales o garantía..."
                  className="w-full text-xs p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-none text-slate-800"
                />
              </div>
            </div>

            {/* Resumen Financiero */}
            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
              <div className="flex justify-between items-center text-xs text-slate-600">
                <span>Subtotal Bruto:</span>
                <span className="font-semibold text-slate-900 tabular-nums">
                  ₲ {formatPYGAmount(grossTotal)}
                </span>
              </div>

              {selectedPlanId && totalInsuranceSavings > 0 && (
                <div className="flex justify-between items-center text-xs text-indigo-700">
                  <span className="flex items-center gap-1">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Bonificación Plan:</span>
                  </span>
                  <span className="font-bold tabular-nums">
                    -₲ {formatPYGAmount(totalInsuranceSavings)}
                  </span>
                </div>
              )}

              <div className="flex justify-between items-center text-xs text-slate-600">
                <span>Descuento Adicional:</span>
                <div className="relative inline-flex items-center">
                  <span className="absolute left-2 text-[11px] font-semibold text-slate-400 pointer-events-none">
                    ₲
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="Descuento Adicional en Guaraníes"
                    value={formatPYGInput(discountAmount)}
                    onChange={(e) => setDiscountAmount(parsePYGInput(e.target.value))}
                    className={`w-32 pl-6 pr-2 py-1 text-xs text-right font-medium bg-white border rounded-lg tabular-nums ${
                      discountAmount > grossTotal
                        ? 'border-rose-400 bg-rose-50 text-rose-700'
                        : 'border-slate-300 text-red-600'
                    }`}
                  />
                </div>
              </div>
              {discountAmount > grossTotal && (
                <p className="text-[11px] font-medium text-rose-600 text-right">
                  El descuento supera el subtotal bruto.
                </p>
              )}

              <div className="pt-2 border-t border-slate-200 flex justify-between items-center">
                <div>
                  <span className="text-sm font-bold text-slate-900">Total Presupuestado:</span>
                  <p className="text-[10px] text-slate-500">Presupuesto de servicios odontológicos</p>
                </div>
                <div className="text-right">
                  <span className="text-lg font-black text-teal-700 tabular-nums">
                    ₲ {formatPYGAmount(finalTotal)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Botones de Acción */}
          <div className="pt-4 border-t border-slate-200 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5">
            <button
              type="button"
              disabled={isSaving}
              onClick={onClose}
              className="w-full sm:w-auto px-4 py-2.5 min-h-[44px] text-xs font-semibold text-slate-600 hover:text-slate-800 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl transition-colors flex items-center justify-center cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 min-h-[44px] text-xs font-bold text-white bg-teal-600 hover:bg-teal-700 active:bg-teal-800 rounded-xl transition-all shadow-md shadow-teal-700/20 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>
                {isSaving
                  ? 'Guardando...'
                  : quoteToEditId
                    ? 'Guardar Cambios del Presupuesto'
                    : 'Emitir Presupuesto'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
