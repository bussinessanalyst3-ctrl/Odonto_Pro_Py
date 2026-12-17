import React, { useState, useEffect, useMemo } from 'react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { hasBackendSession, postAuthoritativeAction } from '../../services/authoritativeApi.ts';
import { OpenCashRegisterModal } from './OpenCashRegisterModal.tsx';
import { RecordCashMovementModal } from './RecordCashMovementModal.tsx';
import { CloseCashRegisterModal } from './CloseCashRegisterModal.tsx';
import { CashReceiptModal } from './CashReceiptModal.tsx';
import { CashClosedGuardBanner } from './CashClosedGuardBanner.tsx';
import { EditCashMovementModal } from './EditCashMovementModal.tsx';
import { AnnulCashMovementModal } from './AnnulCashMovementModal.tsx';
import { CashClosureReportModal } from './CashClosureReportModal.tsx';
import { HistoricalImportModal } from '../shared/HistoricalImportModal.tsx';
import {
  computeCashRegisterArqueo,
  formatPaymentMethodLabel,
  getCashRegisterClosureLabel,
  isAutoClosedCashRegister,
  isCashMovementAnnulled,
} from '../../utils/cashClosureArqueo.ts';
import {
  Plus,
  Lock,
  Unlock,
  Building2,
  ArrowUpRight,
  ArrowDownLeft,
  Printer,
  AlertCircle,
  AlertTriangle,
  FileSpreadsheet,
  FileText,
  Pencil,
  Ban,
} from 'lucide-react';
import { StatusLabel, UnderlineTabs } from '../ui/DesignPrimitives.tsx';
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

export const CashRegisterManagementView: React.FC = () => {
  const { session } = useAuth();
  const [branches, setBranches] = useState(() => dbStore.getBranches());
  const [selectedBranchId, setSelectedBranchId] = useState<string>(
    session?.currentBranchId || dbStore.getBranches()[0]?.id || ''
  );

  const [cashRegisters, setCashRegisters] = useState(dbStore.getCashRegisters());
  const [cashMovements, setCashMovements] = useState(dbStore.getCashMovements());
  const [payments, setPayments] = useState(dbStore.getPayments());
  const [users, setUsers] = useState(dbStore.getUsers());
  const [patients, setPatients] = useState(dbStore.getPatients());

  const [activeTab, setActiveTab] = useState<'current' | 'history' | 'receipts'>('current');

  // Movimientos del turno activo — filtros y paginación
  const [movementSearch, setMovementSearch] = useState<string>('');
  const [movementTypeFilter, setMovementTypeFilter] = useState<string>('ALL');
  const [movementMethodFilter, setMovementMethodFilter] = useState<string>('ALL');
  const [movementStatusFilter, setMovementStatusFilter] = useState<'ALL' | 'ACTIVO' | 'ANULADO'>('ALL');
  const [movementSort, setMovementSort] = useState<'date_desc' | 'amount_desc' | 'amount_asc'>('date_desc');
  const [movementsPage, setMovementsPage] = useState<number>(1);
  const [movementsPageSize, setMovementsPageSize] = useState<ListPageSize>(DEFAULT_LIST_PAGE_SIZE);

  // Recibos emitidos — filtros y paginación
  const [receiptSearch, setReceiptSearch] = useState<string>('');
  const [receiptMethodFilter, setReceiptMethodFilter] = useState<string>('ALL');
  const [receiptStatusFilter, setReceiptStatusFilter] = useState<string>('ALL');
  const [receiptDateFrom, setReceiptDateFrom] = useState<string>('');
  const [receiptDateTo, setReceiptDateTo] = useState<string>('');
  const [receiptSort, setReceiptSort] = useState<'date_desc' | 'date_asc' | 'amount_desc' | 'receipt_asc'>('date_desc');
  const [receiptsPage, setReceiptsPage] = useState<number>(1);
  const [receiptsPageSize, setReceiptsPageSize] = useState<ListPageSize>(DEFAULT_LIST_PAGE_SIZE);

  // Historial de cajas — filtros y paginación
  const [historySearch, setHistorySearch] = useState<string>('');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<string>('ALL');
  const [historyDateFrom, setHistoryDateFrom] = useState<string>('');
  const [historyDateTo, setHistoryDateTo] = useState<string>('');
  const [historySort, setHistorySort] = useState<'date_desc' | 'date_asc' | 'diff_desc'>('date_desc');
  const [historyPage, setHistoryPage] = useState<number>(1);
  const [historyPageSize, setHistoryPageSize] = useState<ListPageSize>(DEFAULT_LIST_PAGE_SIZE);

  // Modals state
  const [isOpenModalOpen, setIsOpenModalOpen] = useState(false);
  const [isMovementModalOpen, setIsMovementModalOpen] = useState(false);
  const [isCloseModalOpen, setIsCloseModalOpen] = useState(false);
  const [isHistoricalImportOpen, setIsHistoricalImportOpen] = useState(false);
  const [viewPaymentId, setViewPaymentId] = useState<string | null>(null);
  const [reportCashRegisterId, setReportCashRegisterId] = useState<string | null>(null);
  const [editingMovement, setEditingMovement] = useState<any | null>(null);
  const [annullingMovement, setAnnullingMovement] = useState<any | null>(null);
  const [annulPaymentId, setAnnulPaymentId] = useState<string | null>(null);
  const [annulReason, setAnnulReason] = useState<string>('');
  const [annulError, setAnnulError] = useState<string | null>(null);
  const [annulCashClosedError, setAnnulCashClosedError] = useState<string | null>(null);
  const [isAnnulling, setIsAnnulling] = useState<boolean>(false);

  const canAdminManageMovements =
    session?.role === 'SUPER_ADMIN' || session?.role === 'ADMIN_ORGANIZACION';

  const reloadData = () => {
    const freshBranches = [...dbStore.getBranches()];
    setBranches(freshBranches);
    setSelectedBranchId((prev) =>
      prev && freshBranches.some((b) => b.id === prev)
        ? prev
        : session?.currentBranchId && freshBranches.some((b) => b.id === session.currentBranchId)
          ? session.currentBranchId
          : freshBranches[0]?.id || ''
    );
    setCashRegisters([...dbStore.getCashRegisters()]);
    setCashMovements([...dbStore.getCashMovements()]);
    setPayments([...dbStore.getPayments()]);
    setUsers([...dbStore.getUsers()]);
    setPatients([...dbStore.getPatients()]);
  };

  const [dismissedAutoCloseNoticeId, setDismissedAutoCloseNoticeId] = useState<string | null>(null);

  useEffect(() => {
    return dbStore.subscribe(reloadData);
  }, []);

  // Respaldo lazy obligatorio al entrar al módulo de Caja o cambiar de sucursal:
  // si quedó un turno ABIERTA de un día anterior, el servidor lo cierra automáticamente.
  useEffect(() => {
    if (!selectedBranchId || !hasBackendSession()) return;
    let cancelled = false;
    (async () => {
      try {
        const result = await postAuthoritativeAction('/api/cash-registers/sync-stale', {
          branchId: selectedBranchId,
        });
        if (cancelled) return;
        if (Array.isArray(result?.closedRegisters) && result.closedRegisters.length > 0) {
          dbStore.applyAuthoritativeSync(
            {
              cashRegisters: result.closedRegisters,
              ...(result.auditLogs?.length ? { auditLogs: result.auditLogs } : {}),
            },
            result.stateVersion
          );
          reloadData();
        }
      } catch {
        // No interrumpir la vista si la red está momentáneamente inestable
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedBranchId]);

  // Find active open register for current selected branch
  const activeRegister = cashRegisters.find(
    (cr) => cr.branchId === selectedBranchId && cr.status === 'ABIERTA'
  );

  // Movements of the active register
  const activeMovements = activeRegister
    ? cashMovements.filter((m) => m.cashRegisterId === activeRegister.id)
    : [];

  // Summary calculations for active register (shared pure arqueo engine; excludes ANULADO movements)
  const activeArqueo = useMemo(() => {
    return computeCashRegisterArqueo({
      openingAmount: activeRegister ? Number(activeRegister.openingAmount || 0) : 0,
      movements: activeMovements,
    });
  }, [activeRegister, activeMovements]);

  const currentCashInDrawer = activeRegister ? activeArqueo.expectedCashInDrawer : 0;
  const totalTurnoNeto = activeArqueo.totalNetoRecaudado;
  const totalTurnoEgresos = activeArqueo.totalEgresosAllMethods;
  const totalSipap = activeArqueo.byMethod.TRANSFERENCIA_SIPAP.neto;
  const totalCredito = activeArqueo.byMethod.TARJETA_CREDITO.neto;
  const totalDebito = activeArqueo.byMethod.TARJETA_DEBITO.neto;
  const totalQr = activeArqueo.byMethod.QR_BANCARIO.neto;
  const totalTarjetasYQr = totalCredito + totalDebito + totalQr;

  // Active cashier user
  const activeCashier = activeRegister
    ? users.find((u) => u.id === activeRegister.openedBy)
    : null;

  const currentBranch = branches.find((b) => b.id === selectedBranchId);

  // Branch history registers
  const branchHistoryRegisters = useMemo(
    () => cashRegisters.filter((cr) => cr.branchId === selectedBranchId),
    [cashRegisters, selectedBranchId]
  );

  // Último cierre automático reciente de la sucursal (para aviso discreto en Caja)
  const latestAutoClosedRegister = useMemo(() => {
    const sortedClosed = [...branchHistoryRegisters]
      .filter((cr) => cr.status !== 'ABIERTA')
      .sort(
        (a, b) =>
          new Date(b.closedAt || b.openedAt || 0).getTime() -
          new Date(a.closedAt || a.openedAt || 0).getTime()
      );
    const mostRecent = sortedClosed[0];
    if (!mostRecent || !isAutoClosedCashRegister(mostRecent)) return null;
    const closedTs = new Date(mostRecent.closedAt || mostRecent.openedAt || 0).getTime();
    const ageHours = (Date.now() - closedTs) / (1000 * 60 * 60);
    if (!Number.isFinite(ageHours) || ageHours > 72) return null;
    return mostRecent;
  }, [branchHistoryRegisters]);

  // Branch payments
  const branchPayments = useMemo(
    () => payments.filter((p) => p.branchId === selectedBranchId),
    [payments, selectedBranchId]
  );
  const allTreatments = dbStore.getTreatments();

  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const patientById = useMemo(() => new Map(patients.map((pt) => [pt.id, pt])), [patients]);
  const treatmentById = useMemo(() => new Map(allTreatments.map((t) => [t.id, t])), [allTreatments]);
  const cashRegisterById = useMemo(() => new Map(cashRegisters.map((cr) => [cr.id, cr])), [cashRegisters]);
  const cashMovementById = useMemo(() => new Map(cashMovements.map((m) => [m.id, m])), [cashMovements]);
  const paymentByCashMovementId = useMemo(() => {
    const map = new Map<string, any>();
    for (const p of payments) {
      if (p.cashMovementId) {
        map.set(p.cashMovementId, p);
      }
    }
    return map;
  }, [payments]);
  const movementsByRegisterId = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const m of cashMovements) {
      const list = map.get(m.cashRegisterId) || [];
      list.push(m);
      map.set(m.cashRegisterId, list);
    }
    return map;
  }, [cashMovements]);
  const reversalMovementByPaymentId = useMemo(() => {
    const map = new Map<string, any>();
    for (const m of cashMovements) {
      if ((m as any).reversedPaymentId) {
        map.set(String((m as any).reversedPaymentId), m);
      }
    }
    return map;
  }, [cashMovements]);
  const cashRequireOpenShift = dbStore.isCashRequireOpenShiftEnabled();

  // 1) Movimientos del turno activo (KPIs siguen sobre activeMovements sin filtrar)
  const indexedActiveMovements = useMemo(
    () =>
      prepareSearchIndex(activeMovements, (m) => {
        const performer = userById.get(m.performedBy);
        return [
          m.concept,
          m.referenceNumber,
          m.paymentMethod,
          String(m.paymentMethod || '').replace(/_/g, ' '),
          m.movementType,
          performer?.firstName,
          performer?.lastName,
          String(m.createdAt || '').slice(0, 10),
        ];
      }),
    [activeMovements, userById]
  );

  const filteredActiveMovements = useMemo(() => {
    const tokens = tokenizeSearchQuery(movementSearch);
    const matched = indexedActiveMovements
      .filter(({ item: m, haystack }) => {
        const annulled = isCashMovementAnnulled(m);
        if (movementStatusFilter === 'ACTIVO' && annulled) return false;
        if (movementStatusFilter === 'ANULADO' && !annulled) return false;
        if (movementTypeFilter !== 'ALL' && m.movementType !== movementTypeFilter) return false;
        if (movementMethodFilter !== 'ALL' && m.paymentMethod !== movementMethodFilter) return false;
        if (tokens.length > 0 && !matchesSearchTokens(haystack, tokens)) return false;
        return true;
      })
      .map((entry) => entry.item);

    return [...matched].sort((a, b) => {
      if (movementSort === 'amount_desc') return (Number(b.amount) || 0) - (Number(a.amount) || 0);
      if (movementSort === 'amount_asc') return (Number(a.amount) || 0) - (Number(b.amount) || 0);
      return toTimestampSafe(b.createdAt) - toTimestampSafe(a.createdAt);
    });
  }, [
    indexedActiveMovements,
    movementSearch,
    movementTypeFilter,
    movementMethodFilter,
    movementStatusFilter,
    movementSort,
  ]);

  const movementsPagination = useMemo(
    () => paginateItems(filteredActiveMovements, movementsPage, movementsPageSize),
    [filteredActiveMovements, movementsPage, movementsPageSize]
  );

  useEffect(() => {
    setMovementsPage(1);
  }, [
    movementSearch,
    movementTypeFilter,
    movementMethodFilter,
    movementStatusFilter,
    movementSort,
    movementsPageSize,
    selectedBranchId,
  ]);

  // 2) Recibos emitidos
  const indexedBranchPayments = useMemo(
    () =>
      prepareSearchIndex(branchPayments, (p) => {
        const pat = patientById.get(p.patientId);
        const tr = p.treatmentId ? treatmentById.get(p.treatmentId) : undefined;
        return [
          p.receiptNumber,
          (p as any).externalInvoiceNumber,
          p.paymentMethod,
          String(p.paymentMethod || '').replace(/_/g, ' '),
          p.status,
          p.notes,
          String(p.createdAt || '').slice(0, 10),
          pat?.patientCode,
          pat?.firstName,
          pat?.lastName,
          pat?.documentNumber,
          tr?.treatmentCode,
          tr?.title,
        ];
      }),
    [branchPayments, patientById, treatmentById]
  );

  const filteredBranchPayments = useMemo(() => {
    const tokens = tokenizeSearchQuery(receiptSearch);
    const matched = indexedBranchPayments
      .filter(({ item: p, haystack }) => {
        if (receiptMethodFilter !== 'ALL' && p.paymentMethod !== receiptMethodFilter) return false;
        if (receiptStatusFilter === 'ACTIVO' && p.status === 'ANULADO') return false;
        if (receiptStatusFilter === 'ANULADO' && p.status !== 'ANULADO') return false;
        if (receiptDateFrom || receiptDateTo) {
          const isoDate = String(p.createdAt || '').slice(0, 10);
          if (receiptDateFrom && isoDate < receiptDateFrom) return false;
          if (receiptDateTo && isoDate > receiptDateTo) return false;
        }
        if (tokens.length > 0 && !matchesSearchTokens(haystack, tokens)) return false;
        return true;
      })
      .map((entry) => entry.item);

    return [...matched].sort((a, b) => {
      if (receiptSort === 'date_asc') return toTimestampSafe(a.createdAt) - toTimestampSafe(b.createdAt);
      if (receiptSort === 'amount_desc') return (Number(b.amount) || 0) - (Number(a.amount) || 0);
      if (receiptSort === 'receipt_asc') return compareStringsSpanish(a.receiptNumber, b.receiptNumber);
      return toTimestampSafe(b.createdAt) - toTimestampSafe(a.createdAt);
    });
  }, [
    indexedBranchPayments,
    receiptSearch,
    receiptMethodFilter,
    receiptStatusFilter,
    receiptDateFrom,
    receiptDateTo,
    receiptSort,
  ]);

  const receiptsPagination = useMemo(
    () => paginateItems(filteredBranchPayments, receiptsPage, receiptsPageSize),
    [filteredBranchPayments, receiptsPage, receiptsPageSize]
  );

  useEffect(() => {
    setReceiptsPage(1);
  }, [
    receiptSearch,
    receiptMethodFilter,
    receiptStatusFilter,
    receiptDateFrom,
    receiptDateTo,
    receiptSort,
    receiptsPageSize,
    selectedBranchId,
  ]);

  // 3) Historial de turnos de caja
  const indexedHistoryRegisters = useMemo(
    () =>
      prepareSearchIndex(branchHistoryRegisters, (cr) => {
        const opener = userById.get(cr.openedBy);
        return [
          opener?.firstName,
          opener?.lastName,
          cr.status,
          String(cr.openedAt || '').slice(0, 10),
          String(cr.closedAt || '').slice(0, 10),
        ];
      }),
    [branchHistoryRegisters, userById]
  );

  const filteredHistoryRegisters = useMemo(() => {
    const tokens = tokenizeSearchQuery(historySearch);
    const matched = indexedHistoryRegisters
      .filter(({ item: cr, haystack }) => {
        if (historyStatusFilter === 'AUTO') {
          if (!isAutoClosedCashRegister(cr)) return false;
        } else if (historyStatusFilter !== 'ALL' && cr.status !== historyStatusFilter) {
          return false;
        }
        if (historyDateFrom || historyDateTo) {
          const isoDate = String(cr.openedAt || '').slice(0, 10);
          if (historyDateFrom && isoDate < historyDateFrom) return false;
          if (historyDateTo && isoDate > historyDateTo) return false;
        }
        if (tokens.length > 0 && !matchesSearchTokens(haystack, tokens)) return false;
        return true;
      })
      .map((entry) => entry.item);

    return [...matched].sort((a, b) => {
      if (historySort === 'date_asc') return toTimestampSafe(a.openedAt) - toTimestampSafe(b.openedAt);
      if (historySort === 'diff_desc') {
        return Math.abs(Number(b.differenceAmount) || 0) - Math.abs(Number(a.differenceAmount) || 0);
      }
      return toTimestampSafe(b.openedAt) - toTimestampSafe(a.openedAt);
    });
  }, [indexedHistoryRegisters, historySearch, historyStatusFilter, historyDateFrom, historyDateTo, historySort]);

  const historyPagination = useMemo(
    () => paginateItems(filteredHistoryRegisters, historyPage, historyPageSize),
    [filteredHistoryRegisters, historyPage, historyPageSize]
  );

  useEffect(() => {
    setHistoryPage(1);
  }, [historySearch, historyStatusFilter, historyDateFrom, historyDateTo, historySort, historyPageSize, selectedBranchId]);

  const paymentMethodOptions = [
    { value: 'ALL', label: 'Todos los medios' },
    { value: 'EFECTIVO', label: 'Efectivo' },
    { value: 'TRANSFERENCIA_SIPAP', label: 'Transferencia SIPAP' },
    { value: 'QR_BANCARIO', label: 'QR Bancario' },
    { value: 'TARJETA_DEBITO', label: 'Tarjeta de débito' },
    { value: 'TARJETA_CREDITO', label: 'Tarjeta de crédito' },
    { value: 'CHEQUE', label: 'Cheque' },
  ];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-[#1C1F1E] tracking-tight">
            Caja
          </h1>
          <p className="text-xs text-[#6B706D] mt-0.5">
            {currentBranch?.name || 'Sucursal'} · Guaraníes (₲)
          </p>
        </div>

        {/* Branch selector */}
        <div className="flex items-center gap-1.5 bg-white px-3 py-2 rounded-lg border border-[#E6E2D9] text-xs min-h-[40px]">
          <Building2 className="h-4 w-4 text-[#525755]" />
          <select
            value={selectedBranchId}
            onChange={(e) => setSelectedBranchId(e.target.value)}
            className="bg-transparent font-medium text-[#1C1F1E] focus:outline-none cursor-pointer"
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.city})
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Aviso discreto si el último turno fue cerrado automáticamente por cambio de día */}
      {latestAutoClosedRegister && dismissedAutoCloseNoticeId !== latestAutoClosedRegister.id && (
        <div className="bg-[#FDFBF5] border border-[#E5D7B2] rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="h-4 w-4 text-[#9A5B13] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="font-semibold text-[#1C1F1E]">
                Cierre Automático (Sin arqueo físico) aplicado al turno del{' '}
                {new Date(latestAutoClosedRegister.openedAt).toLocaleDateString('es-PY', {
                  timeZone: 'America/Asuncion',
                })}
              </p>
              <p className="text-[#525755] mt-0.5 tabular-nums">
                Responsable:{' '}
                <span className="font-medium text-[#1C1F1E]">
                  {(() => {
                    const u = userById.get(
                      (latestAutoClosedRegister as any).autoClosedResponsibleUserId ||
                        latestAutoClosedRegister.openedBy
                    );
                    return u
                      ? `${u.firstName} ${u.lastName}`
                      : (latestAutoClosedRegister as any).historicalOpenedByName || 'Cajero asignado';
                  })()}
                </span>{' '}
                · Efectivo teórico provisional arrastrado:{' '}
                <span className="font-semibold text-[#1C1F1E]">
                  ₲{' '}
                  {Number(
                    (latestAutoClosedRegister as any).carryoverAmount ??
                      latestAutoClosedRegister.closingAmountExpected ??
                      0
                  ).toLocaleString('es-PY')}
                </span>
                . Evento registrado en auditoría.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setReportCashRegisterId(latestAutoClosedRegister.id)}
              className="px-2.5 py-1.5 text-[11px] font-medium text-[#0F5C63] bg-white hover:bg-[#ECF5F5] border border-[#B9D9DC] rounded-md cursor-pointer whitespace-nowrap"
            >
              Ver cierre
            </button>
            <button
              type="button"
              onClick={() => setDismissedAutoCloseNoticeId(latestAutoClosedRegister.id)}
              className="px-2 py-1.5 text-[11px] font-medium text-[#6B706D] hover:text-[#1C1F1E] cursor-pointer"
            >
              Entendido
            </button>
          </div>
        </div>
      )}

      {/* Active Cash Register Surface (flat, no card-in-card) */}
      {activeRegister ? (
        <div className="bg-white rounded-lg border border-[#E6E2D9] overflow-hidden">
          <div className="px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#EFECE5]">
            <div className="space-y-1">
              <div className="flex items-center gap-2.5 flex-wrap">
                <StatusLabel tone="paid" label="Turno abierto" />
                <span className="text-sm font-semibold text-[#1C1F1E]">
                  {currentBranch?.name}
                </span>
              </div>
              <p className="text-xs text-[#6B706D] tabular-nums">
                Abierta por{' '}
                <span className="font-medium text-[#1C1F1E]">
                  {activeCashier?.firstName} {activeCashier?.lastName}
                </span>{' '}
                a las {new Date(activeRegister.openedAt).toLocaleTimeString('es-PY', { hour: '2-digit', minute: '2-digit' })} hs · Fondo inicial: ₲ {activeRegister.openingAmount.toLocaleString('es-PY')}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setIsMovementModalOpen(true)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 min-h-[44px] bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                <Plus className="h-4 w-4" />
                <span>Nuevo cobro</span>
              </button>

              <button
                onClick={() => setReportCashRegisterId(activeRegister.id)}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 min-h-[44px] bg-white hover:bg-[#F2F0EB] text-[#1C1F1E] border border-[#E6E2D9] rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
              >
                <FileText className="h-4 w-4 text-[#0F5C63]" />
                <span>Vista previa PDF</span>
              </button>

              <button
                onClick={() => setIsCloseModalOpen(true)}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 min-h-[44px] bg-white hover:bg-[#F2F0EB] text-[#1C1F1E] border border-[#E6E2D9] rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
              >
                <Lock className="h-4 w-4 text-[#525755]" />
                <span>Arqueo y cierre</span>
              </button>
            </div>
          </div>

          {/* Continuous Real-time Turn KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#EFECE5]">
            <div className="px-5 py-4">
              <div className="text-[11px] font-medium text-[#6B706D]">Efectivo en cajón</div>
              <p className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
                ₲ {currentCashInDrawer.toLocaleString('es-PY')}
              </p>
              <span className="text-[11px] text-[#6B706D] tabular-nums">
                Apertura: ₲ {activeRegister.openingAmount.toLocaleString('es-PY')}
              </span>
            </div>

            <div className="px-5 py-4">
              <div className="text-[11px] font-medium text-[#6B706D]">Consolidado del turno</div>
              <p className="text-xl font-semibold text-[#0F5C63] tabular-nums mt-1">
                ₲ {activeArqueo.totalGeneralConsolidado.toLocaleString('es-PY')}
              </p>
              <span className="text-[11px] text-[#6B706D] tabular-nums">
                Neto: ₲ {totalTurnoNeto.toLocaleString('es-PY')}
                {totalTurnoEgresos > 0 ? ` · -₲ ${totalTurnoEgresos.toLocaleString('es-PY')} egr.` : ''}
                {activeArqueo.annulledCount > 0 ? ` · ${activeArqueo.annulledCount} anul.` : ''}
              </span>
            </div>

            <div className="px-5 py-4">
              <div className="text-[11px] font-medium text-[#6B706D]">Transferencias SIPAP</div>
              <p className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
                ₲ {totalSipap.toLocaleString('es-PY')}
              </p>
              <span className="text-[11px] text-[#6B706D] tabular-nums">
                {activeArqueo.byMethod.TRANSFERENCIA_SIPAP.count} oper. · Bancos PY
              </span>
            </div>

            <div className="px-5 py-4">
              <div className="text-[11px] font-medium text-[#6B706D]">Crédito · Débito · QR</div>
              <p className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
                ₲ {totalTarjetasYQr.toLocaleString('es-PY')}
              </p>
              <span className="text-[11px] text-[#6B706D] tabular-nums">
                Créd.: ₲ {totalCredito.toLocaleString('es-PY')} · Déb.: ₲ {totalDebito.toLocaleString('es-PY')} · QR: ₲ {totalQr.toLocaleString('es-PY')}
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-[#E6E2D9] rounded-lg p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <StatusLabel tone="pending" label="Caja cerrada" />
              <span className="text-sm font-semibold text-[#1C1F1E]">
                {currentBranch?.name}
              </span>
            </div>
            <p className="text-xs text-[#6B706D]">
              Abre un turno con fondo inicial para registrar cobros o egresos.
            </p>
          </div>

          <button
            onClick={() => setIsOpenModalOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 min-h-[44px] bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-lg text-xs font-semibold transition-colors shrink-0 cursor-pointer"
          >
            <Unlock className="h-4 w-4" />
            <span>Abrir turno de caja</span>
          </button>
        </div>
      )}

      {/* Navigation Sub-Tabs */}
      <UnderlineTabs
        items={[
          { id: 'current', label: 'Movimientos del turno', count: activeMovements.length },
          { id: 'receipts', label: 'Recibos emitidos', count: branchPayments.length },
          { id: 'history', label: 'Historial y arqueos', count: branchHistoryRegisters.length },
        ]}
        activeId={activeTab}
        onChange={(id) => setActiveTab(id as typeof activeTab)}
      />

      {/* Sub-Tab 1: Movements of current turn */}
      {activeTab === 'current' && (
        <div className="space-y-3">
          <ListFilterBar
            searchValue={movementSearch}
            onSearchChange={setMovementSearch}
            searchPlaceholder="Buscar movimiento por concepto, referencia, medio de pago o cajero..."
            filteredCount={filteredActiveMovements.length}
            totalCount={activeMovements.length}
            itemLabel="movimientos"
            hasActiveFilters={Boolean(
              movementSearch.trim() ||
                movementTypeFilter !== 'ALL' ||
                movementMethodFilter !== 'ALL' ||
                movementStatusFilter !== 'ALL' ||
                movementSort !== 'date_desc'
            )}
            onClearFilters={() => {
              setMovementSearch('');
              setMovementTypeFilter('ALL');
              setMovementMethodFilter('ALL');
              setMovementStatusFilter('ALL');
              setMovementSort('date_desc');
              setMovementsPage(1);
            }}
            filters={[
              {
                id: 'cash-movement-type',
                label: 'Tipo',
                value: movementTypeFilter,
                onChange: setMovementTypeFilter,
                options: [
                  { value: 'ALL', label: 'Ingresos y egresos' },
                  { value: 'INGRESO', label: 'Solo ingresos' },
                  { value: 'EGRESO', label: 'Solo egresos' },
                ],
              },
              {
                id: 'cash-movement-method',
                label: 'Medio de pago',
                value: movementMethodFilter,
                onChange: setMovementMethodFilter,
                options: paymentMethodOptions,
              },
              {
                id: 'cash-movement-status',
                label: 'Estado',
                value: movementStatusFilter,
                onChange: (val) => setMovementStatusFilter(val as 'ALL' | 'ACTIVO' | 'ANULADO'),
                options: [
                  { value: 'ALL', label: 'Activos y anulados' },
                  { value: 'ACTIVO', label: 'Solo activos' },
                  { value: 'ANULADO', label: 'Solo anulados' },
                ],
              },
            ]}
            sort={{
              value: movementSort,
              onChange: (val) => setMovementSort(val as any),
              options: [
                { value: 'date_desc', label: 'Más recientes' },
                { value: 'amount_desc', label: 'Mayor monto' },
                { value: 'amount_asc', label: 'Menor monto' },
              ],
            }}
          />

          <div className="bg-white rounded-lg border border-[#E6E2D9] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#EFECE5] flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h3 className="text-sm font-semibold text-[#1C1F1E]">
                  Movimientos del turno activo
                </h3>
                {canAdminManageMovements && activeRegister && (
                  <p className="text-[11px] text-[#6B706D] mt-0.5">
                    Permiso de administración habilitado: puede editar o anular movimientos del turno abierto.
                  </p>
                )}
              </div>
              {activeRegister && (
                <button
                  onClick={() => setIsMovementModalOpen(true)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#0F5C63] bg-[#ECF5F5] hover:bg-[#D5EAEA] rounded-md transition-colors border border-[#B9D9DC] cursor-pointer whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Registrar movimiento</span>
                </button>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#F2F0EB] border-b border-[#E6E2D9] text-[#525755] font-semibold uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="py-3 px-4">Hora</th>
                    <th className="py-3 px-3">Tipo</th>
                    <th className="py-3 px-4">Concepto</th>
                    <th className="py-3 px-3">Medio de pago</th>
                    <th className="py-3 px-3">Referencia</th>
                    <th className="py-3 px-3">Cajero</th>
                    <th className="py-3 px-4 text-right">Monto</th>
                    {canAdminManageMovements && activeRegister && (
                      <th className="py-3 px-4 text-right">Acciones</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFECE5]">
                  {filteredActiveMovements.length === 0 ? (
                    <tr>
                      <td
                        colSpan={canAdminManageMovements && activeRegister ? 8 : 7}
                        className="py-10 text-center text-[#6B706D]"
                      >
                        <AlertCircle className="h-6 w-6 mx-auto text-[#A0A4A1] mb-2" />
                        {activeRegister
                          ? activeMovements.length === 0
                            ? 'Aún no hay cobros ni egresos en este turno.'
                            : 'No se encontraron movimientos con los filtros seleccionados.'
                          : 'Abre un turno para visualizar los movimientos.'}
                      </td>
                    </tr>
                  ) : (
                    movementsPagination.pageItems.map((m) => {
                      const performer = userById.get(m.performedBy);
                      const isIngreso = m.movementType === 'INGRESO';
                      const annulled = isCashMovementAnnulled(m);
                      const isReversal = Boolean((m as any).reversedPaymentId);
                      const wasEdited = Boolean((m as any).updatedAt && !annulled);

                      return (
                        <tr
                          key={m.id}
                          className={`transition-colors ${
                            annulled ? 'bg-[#FEF2F2]/40 opacity-80' : 'hover:bg-[#F8F7F4]'
                          }`}
                        >
                          <td className="py-3 px-4 text-[#6B706D] tabular-nums whitespace-nowrap">
                            {new Date(m.createdAt).toLocaleTimeString('es-PY', {
                              timeZone: 'America/Asuncion',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </td>

                          <td className="py-3 px-3 whitespace-nowrap">
                            {annulled ? (
                              <StatusLabel tone="danger" label="Anulado" />
                            ) : (
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border ${
                                  isIngreso
                                    ? 'bg-[#F4F8EA] text-[#3F6212] border-[#D7E6B5]'
                                    : 'bg-[#FEF2F2] text-[#991B1B] border-[#F5C2C2]'
                                }`}
                              >
                                {isIngreso ? (
                                  <ArrowDownLeft className="h-3 w-3" />
                                ) : (
                                  <ArrowUpRight className="h-3 w-3" />
                                )}
                                {isIngreso ? 'Ingreso' : m.movementType === 'EGRESO' ? 'Egreso' : 'Ajuste'}
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-4">
                            <span
                              className={
                                annulled
                                  ? 'font-medium text-[#6B706D] line-through'
                                  : 'font-medium text-[#1C1F1E]'
                              }
                            >
                              {m.concept}
                            </span>
                            {annulled && (m as any).annulledReason && (
                              <span className="block text-[11px] text-[#991B1B] mt-0.5">
                                Motivo anulación: {(m as any).annulledReason}
                              </span>
                            )}
                            {wasEdited && (
                              <span className="block text-[10px] text-[#6B706D] mt-0.5">
                                Editado por administración
                              </span>
                            )}
                          </td>

                          <td className="py-3 px-3 text-[#525755] whitespace-nowrap">
                            {formatPaymentMethodLabel(m.paymentMethod)}
                          </td>

                          <td className="py-3 px-3 text-[11px] text-[#6B706D] tabular-nums whitespace-nowrap">
                            {m.referenceNumber || '—'}
                          </td>

                          <td className="py-3 px-3 text-[#525755] whitespace-nowrap">
                            {performer
                              ? `${performer.firstName} ${performer.lastName}`
                              : (m as any).historicalPerformedByName || '—'}
                          </td>

                          <td
                            className={`py-3 px-4 text-right font-semibold text-xs tabular-nums whitespace-nowrap ${
                              annulled
                                ? 'text-[#6B706D] line-through'
                                : isIngreso
                                  ? 'text-[#1C1F1E]'
                                  : 'text-[#B91C1C]'
                            }`}
                          >
                            {isIngreso ? '' : '-'}₲ {Number(m.amount || 0).toLocaleString('es-PY')}
                          </td>

                          {canAdminManageMovements && activeRegister && (
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              {annulled ? (
                                <span className="text-[11px] text-[#6B706D]">—</span>
                              ) : (
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  {!isReversal && (
                                    <button
                                      type="button"
                                      onClick={() => setEditingMovement(m)}
                                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#0F5C63] bg-[#ECF5F5] hover:bg-[#D5EAEA] border border-[#B9D9DC] rounded-md cursor-pointer whitespace-nowrap"
                                      title="Editar movimiento (Solo Admin)"
                                    >
                                      <Pencil className="h-3 w-3" />
                                      <span>Editar</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setAnnullingMovement(m)}
                                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#991B1B] bg-[#FEF2F2] hover:bg-[#FDE4E4] border border-[#F5C2C2] rounded-md cursor-pointer whitespace-nowrap"
                                    title="Anular movimiento (Solo Admin)"
                                  >
                                    <Ban className="h-3 w-3" />
                                    <span>Anular</span>
                                  </button>
                                </div>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <ListPagination
            currentPage={movementsPagination.currentPage}
            totalPages={movementsPagination.totalPages}
            totalItems={movementsPagination.totalItems}
            pageSize={movementsPagination.pageSize}
            startIndex={movementsPagination.startIndex}
            endIndex={movementsPagination.endIndex}
            onPageChange={setMovementsPage}
            onPageSizeChange={(size) => {
              setMovementsPageSize(size);
              setMovementsPage(1);
            }}
            itemLabel="movimientos"
          />
        </div>
      )}

      {/* Sub-Tab 2: Receipts Issued */}
      {activeTab === 'receipts' && (
        <div className="space-y-3">
          <ListFilterBar
            searchValue={receiptSearch}
            onSearchChange={setReceiptSearch}
            searchPlaceholder="Buscar por recibo (REC-...), paciente (PAC-...), C.I., tratamiento, medio de pago o fecha..."
            filteredCount={filteredBranchPayments.length}
            totalCount={branchPayments.length}
            itemLabel="recibos"
            hasActiveFilters={Boolean(
              receiptSearch.trim() ||
                receiptMethodFilter !== 'ALL' ||
                receiptStatusFilter !== 'ALL' ||
                receiptDateFrom ||
                receiptDateTo ||
                receiptSort !== 'date_desc'
            )}
            onClearFilters={() => {
              setReceiptSearch('');
              setReceiptMethodFilter('ALL');
              setReceiptStatusFilter('ALL');
              setReceiptDateFrom('');
              setReceiptDateTo('');
              setReceiptSort('date_desc');
              setReceiptsPage(1);
            }}
            filters={[
              {
                id: 'receipts-method',
                label: 'Medio de cobro',
                value: receiptMethodFilter,
                onChange: setReceiptMethodFilter,
                options: paymentMethodOptions,
              },
              {
                id: 'receipts-status',
                label: 'Estado',
                value: receiptStatusFilter,
                onChange: setReceiptStatusFilter,
                options: [
                  { value: 'ALL', label: 'Todos los estados' },
                  { value: 'ACTIVO', label: 'Vigentes' },
                  { value: 'ANULADO', label: 'Anulados' },
                ],
              },
            ]}
            dateRange={{
              from: receiptDateFrom,
              to: receiptDateTo,
              onFromChange: setReceiptDateFrom,
              onToChange: setReceiptDateTo,
            }}
            sort={{
              value: receiptSort,
              onChange: (val) => setReceiptSort(val as any),
              options: [
                { value: 'date_desc', label: 'Más recientes' },
                { value: 'date_asc', label: 'Más antiguos' },
                { value: 'amount_desc', label: 'Mayor monto' },
                { value: 'receipt_asc', label: 'N° de recibo (A–Z)' },
              ],
            }}
            extraActions={
              <button
                type="button"
                onClick={() => setIsHistoricalImportOpen(true)}
                className="px-3 py-1.5 min-h-[40px] sm:min-h-[34px] bg-[#ECF5F5] hover:bg-[#D5EAEA] text-[#0F5C63] border border-[#B9D9DC] rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span>Importar cobros</span>
              </button>
            }
          />

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="px-6 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
              <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                Recibos de Dinero Emitidos en {currentBranch?.name} ({filteredBranchPayments.length})
              </h3>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-100 border-b border-slate-200 text-slate-700 font-semibold">
                  <tr>
                    <th className="py-3 px-4">Recibo N°</th>
                    <th className="py-3 px-4">Fecha y hora</th>
                    <th className="py-3 px-4">Paciente</th>
                    <th className="py-3 px-4">Concepto</th>
                    <th className="py-3 px-3">Turno</th>
                    <th className="py-3 px-3">Medio de cobro</th>
                    <th className="py-3 px-4 text-right">Monto</th>
                    <th className="py-3 px-4 text-center">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFECE5]">
                  {filteredBranchPayments.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-[#6B706D]">
                        {branchPayments.length > 0
                          ? 'No se encontraron recibos que coincidan con los filtros.'
                          : 'No se han emitido recibos en esta sucursal aún.'}
                      </td>
                    </tr>
                  ) : (
                    receiptsPagination.pageItems.map((p) => {
                      const pat = patientById.get(p.patientId);
                      const isAnnulled = p.status === 'ANULADO';
                      const reversalMov = reversalMovementByPaymentId.get(p.id);
                      const isReversed = !isAnnulled && Boolean(reversalMov);
                      const resolvedRegisterId =
                        (p as any).cashRegisterId ||
                        (p.cashMovementId ? cashMovementById.get(p.cashMovementId)?.cashRegisterId : null) ||
                        null;
                      const linkedRegister = resolvedRegisterId
                        ? cashRegisterById.get(resolvedRegisterId)
                        : null;

                    return (
                      <tr
                        key={p.id}
                        className={`hover:bg-[#F8F7F4] transition-colors ${isAnnulled ? 'bg-[#FEF2F2]/40 opacity-80' : isReversed ? 'bg-amber-50/40' : ''}`}
                      >
                        <td className={`py-3 px-4 font-semibold tabular-nums ${isAnnulled ? 'text-[#6B706D] line-through' : 'text-[#0F5C63]'}`}>
                          {p.receiptNumber}
                        </td>

                        <td className="py-3 px-4 text-[#6B706D] tabular-nums">
                          {new Date(p.createdAt).toLocaleDateString('es-PY')}{' '}
                          {new Date(p.createdAt).toLocaleTimeString('es-PY', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>

                        <td className="py-3 px-4">
                          <span className="font-medium text-[#1C1F1E] block">
                            {pat?.firstName} {pat?.lastName}
                          </span>
                          <span className="text-[11px] text-[#6B706D] tabular-nums">
                            {pat?.patientCode ? (
                              <span className="font-mono font-semibold text-[#0F5C63] mr-1.5">
                                {pat.patientCode}
                              </span>
                            ) : null}
                            C.I. {pat?.documentNumber}
                          </span>
                        </td>

                        <td className="py-3 px-4 text-[#525755]">{p.notes || 'Atención odontológica'}</td>

                        <td className="py-3 px-3 text-[#525755] whitespace-nowrap">
                          {linkedRegister ? (
                            <span className="text-[11px] font-medium text-[#1C1F1E] tabular-nums">
                              Turno {new Date(linkedRegister.openedAt).toLocaleDateString('es-PY', { day: '2-digit', month: '2-digit' })}
                              <span className="text-[10px] text-[#6B706D] ml-1">
                                ({linkedRegister.status === 'ABIERTA' ? 'Abierta' : 'Cerrada'})
                              </span>
                            </span>
                          ) : (
                            <span className="text-[11px] font-medium text-[#6B706D] italic">
                              Histórico
                            </span>
                          )}
                        </td>

                        <td className="py-3 px-3 text-[#525755]">
                          {String(p.paymentMethod || '').replace(/_/g, ' ')}
                        </td>

                        <td className={`py-3 px-4 text-right font-semibold text-xs tabular-nums ${isAnnulled ? 'text-[#B91C1C] line-through' : 'text-[#1C1F1E]'}`}>
                          ₲ {p.amount.toLocaleString('es-PY')}
                        </td>

                        <td className="py-3 px-4 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              onClick={() => setViewPaymentId(p.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#0F5C63] bg-[#ECF5F5] hover:bg-[#D5EAEA] rounded-md transition-colors border border-[#B9D9DC] cursor-pointer"
                            >
                              <Printer className="h-3.5 w-3.5" />
                              <span>Recibo</span>
                            </button>
                            {isAnnulled ? (
                              <StatusLabel tone="danger" label="Anulado" />
                            ) : isReversed ? (
                              <StatusLabel tone="warn" label="Revertido" />
                            ) : (
                              <button
                                onClick={() => {
                                  setAnnulPaymentId(p.id);
                                  setAnnulReason('');
                                  setAnnulError(null);
                                  setAnnulCashClosedError(null);
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-[#991B1B] bg-[#FEF2F2] hover:bg-[#FDE4E4] rounded-md transition-colors border border-[#F5C2C2] cursor-pointer"
                                title="Anular / Revertir Recibo"
                              >
                                Anular
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          </div>

          <ListPagination
            currentPage={receiptsPagination.currentPage}
            totalPages={receiptsPagination.totalPages}
            totalItems={receiptsPagination.totalItems}
            pageSize={receiptsPagination.pageSize}
            startIndex={receiptsPagination.startIndex}
            endIndex={receiptsPagination.endIndex}
            onPageChange={setReceiptsPage}
            onPageSizeChange={(size) => {
              setReceiptsPageSize(size);
              setReceiptsPage(1);
            }}
            itemLabel="recibos"
          />
        </div>
      )}

      {/* Sub-Tab 3: Cash Registers & Arqueos History */}
      {activeTab === 'history' && (
        <div className="space-y-3">
          <ListFilterBar
            searchValue={historySearch}
            onSearchChange={setHistorySearch}
            searchPlaceholder="Buscar turno por cajero, estado o fecha..."
            filteredCount={filteredHistoryRegisters.length}
            totalCount={branchHistoryRegisters.length}
            itemLabel="turnos de caja"
            hasActiveFilters={Boolean(
              historySearch.trim() ||
                historyStatusFilter !== 'ALL' ||
                historyDateFrom ||
                historyDateTo ||
                historySort !== 'date_desc'
            )}
            onClearFilters={() => {
              setHistorySearch('');
              setHistoryStatusFilter('ALL');
              setHistoryDateFrom('');
              setHistoryDateTo('');
              setHistorySort('date_desc');
              setHistoryPage(1);
            }}
            filters={[
              {
                id: 'cash-history-status',
                label: 'Estado',
                value: historyStatusFilter,
                onChange: setHistoryStatusFilter,
                options: [
                  { value: 'ALL', label: 'Abiertas y cerradas' },
                  { value: 'ABIERTA', label: 'Abierta' },
                  { value: 'CERRADA', label: 'Cerrada' },
                  { value: 'AUTO', label: 'Cierre automático (sin arqueo)' },
                ],
              },
            ]}
            dateRange={{
              from: historyDateFrom,
              to: historyDateTo,
              onFromChange: setHistoryDateFrom,
              onToChange: setHistoryDateTo,
            }}
            sort={{
              value: historySort,
              onChange: (val) => setHistorySort(val as any),
              options: [
                { value: 'date_desc', label: 'Más recientes' },
                { value: 'date_asc', label: 'Más antiguos' },
                { value: 'diff_desc', label: 'Mayor diferencia de arqueo' },
              ],
            }}
          />

          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="px-6 py-4 border-b border-slate-200">
              <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                Historial de Turnos de Caja & Balances de Arqueo
              </h3>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-100 border-b border-slate-200 text-slate-700 font-semibold">
                  <tr>
                    <th className="py-3 px-4">Apertura</th>
                    <th className="py-3 px-4">Cierre</th>
                    <th className="py-3 px-3">Cajero</th>
                    <th className="py-3 px-3 text-right">Fondo Inicial</th>
                    <th className="py-3 px-3 text-right">Consolidado Total</th>
                    <th className="py-3 px-3 text-right">Efectivo Esp. / Real</th>
                    <th className="py-3 px-3 text-right">Diferencia</th>
                    <th className="py-3 px-3 text-center">Estado</th>
                    <th className="py-3 px-4 text-right">Arqueo / PDF</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredHistoryRegisters.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-8 text-center text-slate-500">
                        {branchHistoryRegisters.length > 0
                          ? 'No se encontraron turnos de caja con los filtros seleccionados.'
                          : 'No hay registros históricos de caja para esta sucursal.'}
                      </td>
                    </tr>
                  ) : (
                    historyPagination.pageItems.map((cr) => {
                      const opener = userById.get(cr.openedBy);
                      const diff = cr.differenceAmount || 0;
                      const isOpen = cr.status === 'ABIERTA';
                      const shiftMovements = movementsByRegisterId.get(cr.id) || [];
                      const shiftArqueo = computeCashRegisterArqueo({
                        openingAmount: Number(cr.openingAmount || 0),
                        movements: shiftMovements,
                        countedCash: isOpen ? null : Number(cr.closingAmountReal ?? 0),
                      });

                    return (
                      <tr key={cr.id} className="hover:bg-slate-50 transition-colors">
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="font-semibold text-slate-900 tabular-nums">
                            {new Date(cr.openedAt).toLocaleDateString('es-PY', {
                              timeZone: 'America/Asuncion',
                            })}
                          </div>
                          <div className="text-[10px] text-slate-500 tabular-nums">
                            {new Date(cr.openedAt).toLocaleTimeString('es-PY', {
                              timeZone: 'America/Asuncion',
                              hour: '2-digit',
                              minute: '2-digit',
                            })} hs
                          </div>
                        </td>

                        <td className="py-3 px-4 whitespace-nowrap">
                          {cr.closedAt ? (
                            <>
                              <div className="font-semibold text-slate-900 tabular-nums">
                                {new Date(cr.closedAt).toLocaleDateString('es-PY', {
                                  timeZone: 'America/Asuncion',
                                })}
                              </div>
                              <div className="text-[10px] text-slate-500 tabular-nums">
                                {new Date(cr.closedAt).toLocaleTimeString('es-PY', {
                                  timeZone: 'America/Asuncion',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })} hs
                              </div>
                            </>
                          ) : (
                            <span className="text-emerald-700 font-semibold italic">En curso...</span>
                          )}
                        </td>

                        <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                          {opener
                            ? `${opener.firstName} ${opener.lastName}`
                            : (cr as any).historicalOpenedByName || '—'}
                        </td>

                        <td className="py-3 px-3 text-right font-medium text-slate-800 tabular-nums whitespace-nowrap">
                          ₲ {Number(cr.openingAmount || 0).toLocaleString('es-PY')}
                        </td>

                        <td className="py-3 px-3 text-right tabular-nums whitespace-nowrap">
                          <div className="font-bold text-teal-800">
                            ₲ {shiftArqueo.totalGeneralConsolidado.toLocaleString('es-PY')}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {shiftArqueo.activeCount} oper. todos los medios
                          </div>
                        </td>

                        <td className="py-3 px-3 text-right tabular-nums whitespace-nowrap">
                          <div className="font-semibold text-slate-900">
                            {cr.closingAmountReal != null
                              ? `₲ ${cr.closingAmountReal.toLocaleString('es-PY')}`
                              : `₲ ${shiftArqueo.expectedCashInDrawer.toLocaleString('es-PY')}`}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            Esp.: ₲{' '}
                            {(cr.closingAmountExpected ?? shiftArqueo.expectedCashInDrawer).toLocaleString(
                              'es-PY'
                            )}
                          </div>
                        </td>

                        <td className="py-3 px-3 text-right font-bold tabular-nums whitespace-nowrap">
                          {isOpen ? (
                            <span className="text-slate-400">—</span>
                          ) : diff === 0 ? (
                            <span className="text-emerald-700">₲ 0 (Cuadrada)</span>
                          ) : diff > 0 ? (
                            <span className="text-amber-700">+₲ {diff.toLocaleString('es-PY')}</span>
                          ) : (
                            <span className="text-rose-700">-₲ {Math.abs(diff).toLocaleString('es-PY')}</span>
                          )}
                        </td>

                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          {isOpen ? (
                            <StatusLabel tone="paid" label="Abierta" />
                          ) : isAutoClosedCashRegister(cr) ? (
                            <StatusLabel
                              tone="warn"
                              label={getCashRegisterClosureLabel(cr)}
                            />
                          ) : (
                            <StatusLabel tone="neutral" label="Cerrada" />
                          )}
                        </td>

                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setReportCashRegisterId(cr.id)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#0F5C63] bg-[#ECF5F5] hover:bg-[#D5EAEA] border border-[#B9D9DC] rounded-md transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <FileText className="h-3.5 w-3.5" />
                            <span>Ver arqueo / PDF</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
                </tbody>
              </table>
            </div>
          </div>

          <ListPagination
            currentPage={historyPagination.currentPage}
            totalPages={historyPagination.totalPages}
            totalItems={historyPagination.totalItems}
            pageSize={historyPagination.pageSize}
            startIndex={historyPagination.startIndex}
            endIndex={historyPagination.endIndex}
            onPageChange={setHistoryPage}
            onPageSizeChange={(size) => {
              setHistoryPageSize(size);
              setHistoryPage(1);
            }}
            itemLabel="turnos"
          />
        </div>
      )}

      {/* Modals */}
      <OpenCashRegisterModal
        isOpen={isOpenModalOpen}
        onClose={() => setIsOpenModalOpen(false)}
        branchId={selectedBranchId}
        onOpened={reloadData}
      />

      {activeRegister && (
        <>
          <RecordCashMovementModal
            isOpen={isMovementModalOpen}
            onClose={() => setIsMovementModalOpen(false)}
            cashRegisterId={activeRegister.id}
            onMovementAdded={reloadData}
          />

          <CloseCashRegisterModal
            isOpen={isCloseModalOpen}
            onClose={() => setIsCloseModalOpen(false)}
            cashRegisterId={activeRegister.id}
            onClosed={(closedId, openReport) => {
              reloadData();
              if (openReport) {
                setReportCashRegisterId(closedId);
              }
            }}
          />

          <EditCashMovementModal
            isOpen={Boolean(editingMovement)}
            onClose={() => setEditingMovement(null)}
            cashRegisterId={activeRegister.id}
            movement={editingMovement}
            linkedPayment={editingMovement ? paymentByCashMovementId.get(editingMovement.id) || null : null}
            onSaved={reloadData}
          />

          <AnnulCashMovementModal
            isOpen={Boolean(annullingMovement)}
            onClose={() => setAnnullingMovement(null)}
            cashRegisterId={activeRegister.id}
            movement={annullingMovement}
            linkedPayment={annullingMovement ? paymentByCashMovementId.get(annullingMovement.id) || null : null}
            onAnnulled={reloadData}
          />
        </>
      )}

      <CashClosureReportModal
        isOpen={Boolean(reportCashRegisterId)}
        onClose={() => setReportCashRegisterId(null)}
        cashRegisterId={reportCashRegisterId}
      />

      <CashReceiptModal
        paymentId={viewPaymentId}
        onClose={() => setViewPaymentId(null)}
      />

      {/* Modal de Anulación de Recibo */}
      {annulPaymentId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95">
            <div className="flex items-center gap-3 pb-3 border-b border-slate-100">
              <div className="h-10 w-10 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center font-bold">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Anulación de Recibo de Pago</h3>
                <p className="text-xs text-slate-500">Reversión de saldo y contra-asiento de caja</p>
              </div>
            </div>

            {!activeRegister && (cashRequireOpenShift || annulCashClosedError) && (
              <CashClosedGuardBanner
                branchId={selectedBranchId}
                message={annulCashClosedError}
                onCashOpened={() => {
                  setAnnulCashClosedError(null);
                  setAnnulError(null);
                  reloadData();
                }}
                className="mt-3"
              />
            )}

            {annulError && (
              <div className="mt-3 p-2.5 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-xl flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{annulError}</span>
              </div>
            )}

            <div className="mt-4 space-y-3">
              <p className="text-xs text-slate-600 leading-relaxed">
                Esta acción revertirá el cobro, restaurará el saldo pendiente del paciente y asentará el movimiento de reversión en la caja activa con fines de auditoría. Si el cobro pertenece a un turno ya cerrado, el registro original se conservará intacto.
              </p>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Motivo de Anulación / Reversión (Requerido):
                </label>
                <textarea
                  value={annulReason}
                  onChange={(e) => setAnnulReason(e.target.value)}
                  placeholder="Ej: Error de digitación en monto, duplicación involuntaria, solicitud del paciente..."
                  rows={3}
                  className="w-full text-xs p-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-rose-500 focus:outline-hidden"
                />
              </div>
            </div>

            <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={isAnnulling}
                onClick={() => {
                  setAnnulPaymentId(null);
                  setAnnulReason('');
                  setAnnulError(null);
                  setAnnulCashClosedError(null);
                }}
                className="px-3.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={
                  isAnnulling ||
                  annulReason.trim().length < 5 ||
                  (!activeRegister && (cashRequireOpenShift || Boolean(annulCashClosedError)))
                }
                onClick={async () => {
                  if (annulReason.trim().length < 5) {
                    setAnnulError('El motivo debe contener al menos 5 caracteres.');
                    return;
                  }
                  setIsAnnulling(true);
                  setAnnulError(null);
                  setAnnulCashClosedError(null);
                  try {
                    if (hasBackendSession()) {
                      const result = await postAuthoritativeAction(`/api/payments/${annulPaymentId}/annul`, {
                        reason: annulReason.trim(),
                      });
                      const reversalMov = result.reversalMovement || result.counterMovement;
                      dbStore.applyAuthoritativeSync(
                        {
                          ...(!result.reversed && result.payment ? { payments: [result.payment] } : {}),
                          ...(result.restoredTreatment ? { treatments: [result.restoredTreatment] } : {}),
                          ...(result.restoredInstallments?.length
                            ? { treatmentInstallments: result.restoredInstallments }
                            : {}),
                          ...(reversalMov ? { cashMovements: [reversalMov] } : {}),
                          ...(result.reversedCommissions?.length
                            ? { generatedCommissions: result.reversedCommissions }
                            : {}),
                          ...(result.auditLogs?.length ? { auditLogs: result.auditLogs } : {}),
                        },
                        result.stateVersion
                      );
                    } else {
                      dbStore.annulPayment({
                        paymentId: annulPaymentId,
                        reason: annulReason.trim(),
                        actorUserId: session?.userId || dbStore.getUsers()[0]?.id,
                      });
                    }
                    reloadData();
                    setAnnulPaymentId(null);
                    setAnnulReason('');
                    setAnnulError(null);
                    setAnnulCashClosedError(null);
                  } catch (err: any) {
                    if (err?.code === 'CAJA_CERRADA') {
                      setAnnulCashClosedError(
                        err.message || 'Caja cerrada en esta sucursal. Abra un turno de caja para confirmar la reversión.'
                      );
                    } else {
                      setAnnulError(err.message || 'Error al anular el recibo.');
                    }
                  } finally {
                    setIsAnnulling(false);
                  }
                }}
                className="px-4 py-1.5 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-xl shadow-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isAnnulling ? 'Procesando...' : 'Confirmar Anulación'}
              </button>
            </div>
          </div>
        </div>
      )}

      <HistoricalImportModal
        isOpen={isHistoricalImportOpen}
        onClose={() => setIsHistoricalImportOpen(false)}
        defaultEntity="payments"
        onImportCompleted={() => reloadData()}
      />
    </div>
  );
};
