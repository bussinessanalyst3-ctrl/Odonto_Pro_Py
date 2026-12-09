import React, { useState, useEffect, useMemo } from 'react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { hasBackendSession, postAuthoritativeAction } from '../../services/authoritativeApi.ts';
import { OpenCashRegisterModal } from './OpenCashRegisterModal.tsx';
import { RecordCashMovementModal } from './RecordCashMovementModal.tsx';
import { CloseCashRegisterModal } from './CloseCashRegisterModal.tsx';
import { CashReceiptModal } from './CashReceiptModal.tsx';
import { CashClosedGuardBanner } from './CashClosedGuardBanner.tsx';
import { HistoricalImportModal } from '../shared/HistoricalImportModal.tsx';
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
  const [annulPaymentId, setAnnulPaymentId] = useState<string | null>(null);
  const [annulReason, setAnnulReason] = useState<string>('');
  const [annulError, setAnnulError] = useState<string | null>(null);
  const [annulCashClosedError, setAnnulCashClosedError] = useState<string | null>(null);
  const [isAnnulling, setIsAnnulling] = useState<boolean>(false);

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

  useEffect(() => {
    return dbStore.subscribe(reloadData);
  }, []);

  // Find active open register for current selected branch
  const activeRegister = cashRegisters.find(
    (cr) => cr.branchId === selectedBranchId && cr.status === 'ABIERTA'
  );

  // Movements of the active register
  const activeMovements = activeRegister
    ? cashMovements.filter((m) => m.cashRegisterId === activeRegister.id)
    : [];

  // Summary calculations for active register
  const cashIngresos = activeMovements
    .filter((m) => m.movementType === 'INGRESO' && m.paymentMethod === 'EFECTIVO')
    .reduce((sum, m) => sum + m.amount, 0);

  const cashEgresos = activeMovements
    .filter((m) => m.movementType === 'EGRESO' && m.paymentMethod === 'EFECTIVO')
    .reduce((sum, m) => sum + m.amount, 0);

  const currentCashInDrawer = activeRegister
    ? activeRegister.openingAmount + cashIngresos - cashEgresos
    : 0;

  const totalTurnoIngresos = activeMovements
    .filter((m) => m.movementType === 'INGRESO')
    .reduce((sum, m) => sum + m.amount, 0);

  const totalTurnoEgresos = activeMovements
    .filter((m) => m.movementType === 'EGRESO')
    .reduce((sum, m) => sum + m.amount, 0);

  const totalTurnoNeto = totalTurnoIngresos - totalTurnoEgresos;

  const totalSipap = activeMovements
    .filter((m) => m.paymentMethod === 'TRANSFERENCIA_SIPAP')
    .reduce((sum, m) => sum + (m.movementType === 'INGRESO' ? m.amount : -m.amount), 0);

  const totalQrYPos = activeMovements
    .filter(
      (m) =>
        m.paymentMethod === 'QR_BANCARIO' ||
        m.paymentMethod === 'TARJETA_DEBITO' ||
        m.paymentMethod === 'TARJETA_CREDITO'
    )
    .reduce((sum, m) => sum + (m.movementType === 'INGRESO' ? m.amount : -m.amount), 0);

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
  }, [indexedActiveMovements, movementSearch, movementTypeFilter, movementMethodFilter, movementSort]);

  const movementsPagination = useMemo(
    () => paginateItems(filteredActiveMovements, movementsPage, movementsPageSize),
    [filteredActiveMovements, movementsPage, movementsPageSize]
  );

  useEffect(() => {
    setMovementsPage(1);
  }, [movementSearch, movementTypeFilter, movementMethodFilter, movementSort, movementsPageSize, selectedBranchId]);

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
        if (historyStatusFilter !== 'ALL' && cr.status !== historyStatusFilter) return false;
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
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 min-h-[44px] bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>Nuevo cobro</span>
              </button>

              <button
                onClick={() => setIsCloseModalOpen(true)}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 min-h-[44px] bg-white hover:bg-[#F2F0EB] text-[#1C1F1E] border border-[#E6E2D9] rounded-lg text-xs font-medium transition-colors cursor-pointer"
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
              <div className="text-[11px] font-medium text-[#6B706D]">Neto del turno</div>
              <p className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
                ₲ {totalTurnoNeto.toLocaleString('es-PY')}
              </p>
              <span className="text-[11px] text-[#6B706D] tabular-nums">
                {activeMovements.filter((m) => m.movementType === 'INGRESO').length} ingresos
                {totalTurnoEgresos > 0 ? ` · -₲ ${totalTurnoEgresos.toLocaleString('es-PY')} egresos` : ''}
              </span>
            </div>

            <div className="px-5 py-4">
              <div className="text-[11px] font-medium text-[#6B706D]">Transferencias SIPAP</div>
              <p className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
                ₲ {totalSipap.toLocaleString('es-PY')}
              </p>
              <span className="text-[11px] text-[#6B706D]">Bancos de Paraguay</span>
            </div>

            <div className="px-5 py-4">
              <div className="text-[11px] font-medium text-[#6B706D]">QR y tarjetas</div>
              <p className="text-xl font-semibold text-[#1C1F1E] tabular-nums mt-1">
                ₲ {totalQrYPos.toLocaleString('es-PY')}
              </p>
              <span className="text-[11px] text-[#6B706D]">POS y QR Bancard</span>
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
                movementSort !== 'date_desc'
            )}
            onClearFilters={() => {
              setMovementSearch('');
              setMovementTypeFilter('ALL');
              setMovementMethodFilter('ALL');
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
            <div className="px-5 py-3.5 border-b border-[#EFECE5] flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#1C1F1E]">
                Movimientos del turno activo
              </h3>
              {activeRegister && (
                <button
                  onClick={() => setIsMovementModalOpen(true)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-[#0F5C63] bg-[#ECF5F5] hover:bg-[#D5EAEA] rounded-md transition-colors border border-[#B9D9DC] cursor-pointer"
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
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFECE5]">
                  {filteredActiveMovements.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-[#6B706D]">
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

                      return (
                        <tr key={m.id} className="hover:bg-[#F8F7F4] transition-colors">
                          <td className="py-3 px-4 text-[#6B706D] tabular-nums">
                            {new Date(m.createdAt).toLocaleTimeString('es-PY', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </td>

                          <td className="py-3 px-3">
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
                              {isIngreso ? 'Ingreso' : 'Egreso'}
                            </span>
                          </td>

                          <td className="py-3 px-4 font-medium text-[#1C1F1E]">{m.concept}</td>

                          <td className="py-3 px-3 text-[#525755]">
                            {m.paymentMethod.replace(/_/g, ' ')}
                          </td>

                          <td className="py-3 px-3 text-[11px] text-[#6B706D] tabular-nums">
                            {m.referenceNumber || '—'}
                          </td>

                          <td className="py-3 px-3 text-[#525755]">
                            {performer?.firstName} {performer?.lastName}
                          </td>

                          <td
                            className={`py-3 px-4 text-right font-semibold text-xs tabular-nums ${
                              isIngreso ? 'text-[#1C1F1E]' : 'text-[#B91C1C]'
                            }`}
                          >
                            {isIngreso ? '' : '-'}₲ {m.amount.toLocaleString('es-PY')}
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
                    <th className="py-3 px-3 text-right">Esperado</th>
                    <th className="py-3 px-3 text-right">Físico Real</th>
                    <th className="py-3 px-3 text-right">Diferencia</th>
                    <th className="py-3 px-4 text-center">Estado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredHistoryRegisters.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-500">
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

                    return (
                      <tr key={cr.id} className="hover:bg-slate-50 transition-colors">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">
                            {new Date(cr.openedAt).toLocaleDateString('es-PY')}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {new Date(cr.openedAt).toLocaleTimeString('es-PY', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}hs
                          </div>
                        </td>

                        <td className="py-3 px-4">
                          {cr.closedAt ? (
                            <>
                              <div className="font-semibold text-slate-900">
                                {new Date(cr.closedAt).toLocaleDateString('es-PY')}
                              </div>
                              <div className="text-[10px] text-slate-400">
                                {new Date(cr.closedAt).toLocaleTimeString('es-PY', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}hs
                              </div>
                            </>
                          ) : (
                            <span className="text-emerald-700 font-semibold italic">En curso...</span>
                          )}
                        </td>

                        <td className="py-3 px-3 text-slate-700">
                          {opener?.firstName} {opener?.lastName}
                        </td>

                        <td className="py-3 px-3 text-right font-medium text-slate-800">
                          ₲ {cr.openingAmount.toLocaleString('es-PY')}
                        </td>

                        <td className="py-3 px-3 text-right font-medium text-slate-800">
                          {cr.closingAmountExpected != null
                            ? `₲ ${cr.closingAmountExpected.toLocaleString('es-PY')}`
                            : '—'}
                        </td>

                        <td className="py-3 px-3 text-right font-bold text-slate-900">
                          {cr.closingAmountReal != null
                            ? `₲ ${cr.closingAmountReal.toLocaleString('es-PY')}`
                            : '—'}
                        </td>

                        <td className="py-3 px-3 text-right font-black">
                          {isOpen ? (
                            '—'
                          ) : diff === 0 ? (
                            <span className="text-emerald-700">₲ 0 (Exacto)</span>
                          ) : diff > 0 ? (
                            <span className="text-blue-700">+₲ {diff.toLocaleString('es-PY')}</span>
                          ) : (
                            <span className="text-red-600">-₲ {Math.abs(diff).toLocaleString('es-PY')}</span>
                          )}
                        </td>

                        <td className="py-3 px-4 text-center">
                          {isOpen ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                              <Unlock className="h-3 w-3" /> Abierta
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-300">
                              <Lock className="h-3 w-3" /> Cerrada
                            </span>
                          )}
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
            onClosed={reloadData}
          />
        </>
      )}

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
