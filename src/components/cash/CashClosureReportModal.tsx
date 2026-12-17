import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Printer,
  Download,
  FileText,
  List,
  Search,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { formatPYG } from '../../db/seeds/paraguay-catalogs.ts';
import {
  buildCashClosureCsv,
  computeCashRegisterArqueo,
  formatPaymentMethodLabel,
  getCashRegisterClosureLabel,
  isAutoClosedCashRegister,
  isCashMovementAnnulled,
  normalizePaymentMethodBucket,
  parseCashRegisterObservations,
} from '../../utils/cashClosureArqueo.ts';
import {
  buildCleanPrintDocumentTitle,
  printCleanDocument,
} from '../../utils/cleanPrint.ts';

interface CashClosureReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  cashRegisterId: string | null;
}

function formatAsuncionDateTime(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleString('es-PY', {
    timeZone: 'America/Asuncion',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatAsuncionTime(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleString('es-PY', {
    timeZone: 'America/Asuncion',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const CashClosureReportModal: React.FC<CashClosureReportModalProps> = ({
  isOpen,
  onClose,
  cashRegisterId,
}) => {
  const [viewMode, setViewMode] = useState<'pdf' | 'list'>('pdf');
  const [methodFilter, setMethodFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVO' | 'ANULADO'>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  useEffect(() => {
    if (!isOpen) return;
    setViewMode('pdf');
    setMethodFilter('ALL');
    setTypeFilter('ALL');
    setStatusFilter('ALL');
    setSearchQuery('');
  }, [isOpen, cashRegisterId]);

  useEffect(() => {
    const handleAfterPrint = () => {
      document.body.classList.remove('printing-cash-closure');
    };
    window.addEventListener('afterprint', handleAfterPrint);
    return () => {
      window.removeEventListener('afterprint', handleAfterPrint);
      document.body.classList.remove('printing-cash-closure');
    };
  }, []);

  const org = dbStore.getOrganization();
  const branches = dbStore.getBranches();
  const users = dbStore.getUsers();
  const patients = dbStore.getPatients();
  const payments = dbStore.getPayments();

  const register = useMemo(
    () => (cashRegisterId ? dbStore.getCashRegisters().find((cr) => cr.id === cashRegisterId) : null),
    [cashRegisterId, isOpen]
  );

  const movements = useMemo(() => {
    if (!register) return [];
    return [...dbStore.getCashMovements(register.id)].sort((a, b) => {
      const ta = new Date(a.createdAt || 0).getTime();
      const tb = new Date(b.createdAt || 0).getTime();
      return ta - tb;
    });
  }, [register, isOpen]);

  const paymentByMovementId = useMemo(() => {
    const map = new Map<string, any>();
    for (const p of payments) {
      if (p.cashMovementId) map.set(p.cashMovementId, p);
    }
    return map;
  }, [payments]);

  const arqueo = useMemo(() => {
    if (!register) return null;
    const isClosed = register.status === 'CERRADA';
    return computeCashRegisterArqueo({
      openingAmount: Number(register.openingAmount || 0),
      movements,
      countedCash: isClosed ? Number(register.closingAmountReal ?? 0) : null,
    });
  }, [register, movements]);

  const getUserName = (userId: string | null | undefined, historical?: string | null) => {
    if (historical) return historical;
    if (!userId) return '—';
    const u = users.find((item) => item.id === userId);
    return u ? `${u.firstName} ${u.lastName}`.trim() : '—';
  };

  const getPatientName = (patientId: string | null | undefined) => {
    if (!patientId) return '';
    const p = patients.find((item) => item.id === patientId);
    return p ? `${p.firstName} ${p.lastName}`.trim() : '';
  };

  const filteredListMovements = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return movements.filter((m) => {
      const annulled = isCashMovementAnnulled(m);
      if (statusFilter === 'ACTIVO' && annulled) return false;
      if (statusFilter === 'ANULADO' && !annulled) return false;
      if (typeFilter !== 'ALL' && m.movementType !== typeFilter) return false;
      if (methodFilter !== 'ALL' && normalizePaymentMethodBucket(m.paymentMethod) !== methodFilter) {
        return false;
      }
      if (q) {
        const linked = paymentByMovementId.get(m.id);
        const patName = linked ? getPatientName(linked.patientId) : '';
        const perfName = getUserName(m.performedBy, (m as any).historicalPerformedByName);
        const haystack = [
          m.concept,
          m.referenceNumber,
          linked?.receiptNumber,
          patName,
          perfName,
          formatPaymentMethodLabel(m.paymentMethod),
          (m as any).annulledReason,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [movements, statusFilter, typeFilter, methodFilter, searchQuery, paymentByMovementId]);

  const filteredSubtotals = useMemo(() => {
    let activeCount = 0;
    let ingresos = 0;
    let egresos = 0;
    for (const m of filteredListMovements) {
      if (isCashMovementAnnulled(m)) continue;
      activeCount += 1;
      const amt = Math.round(Number(m.amount || 0));
      if (m.movementType === 'INGRESO') ingresos += amt;
      else if (m.movementType === 'EGRESO') egresos += amt;
    }
    return { activeCount, ingresos, egresos, neto: ingresos - egresos };
  }, [filteredListMovements]);

  if (!isOpen || !register || !arqueo) return null;

  const branch = branches.find((b) => b.id === register.branchId);
  const isClosed = register.status === 'CERRADA';
  const openedByName = getUserName(register.openedBy, (register as any).historicalOpenedByName);
  const closedByName = isClosed
    ? getUserName(register.closedBy, (register as any).historicalClosedByName)
    : 'En curso';
  const shiftShortId = register.id.slice(0, 8).toUpperCase();
  const visibleMethodRows = arqueo.methods.filter((r) => r.key !== 'OTROS' || r.count > 0);

  const parsedObservations = parseCashRegisterObservations(register, {
    responsibleCashierName: openedByName,
  });

  const handlePrintPdf = () => {
    const triggerCleanPrint = () => {
      document.body.classList.add('printing-cash-closure');
      printCleanDocument({
        title: buildCleanPrintDocumentTitle(
          'Cierre_Caja',
          shiftShortId,
          (org as any)?.tradeName || org?.name
        ),
        pageSize: 'auto',
        onAfterPrint: () => {
          document.body.classList.remove('printing-cash-closure');
        },
      });
    };

    if (viewMode !== 'pdf') {
      setViewMode('pdf');
      window.setTimeout(triggerCleanPrint, 80);
    } else {
      triggerCleanPrint();
    }
  };

  const handleExportCsv = () => {
    const csvRows = movements.map((m) => {
      const linked = paymentByMovementId.get(m.id);
      const patName = linked ? getPatientName(linked.patientId) : '';
      const conceptFull = patName ? `${m.concept} (${patName})` : String(m.concept || '');
      return {
        fechaHora: formatAsuncionDateTime(m.createdAt),
        tipo: String(m.movementType || 'INGRESO'),
        estado: isCashMovementAnnulled(m) ? 'ANULADO' : 'ACTIVO',
        medioPago: formatPaymentMethodLabel(m.paymentMethod),
        concepto: conceptFull,
        referencia: linked?.receiptNumber || m.referenceNumber || '',
        responsable: getUserName(m.performedBy, (m as any).historicalPerformedByName),
        montoPyg: Math.round(Number(m.amount || 0)),
        motivoAnulacion: (m as any).annulledReason || '',
      };
    });

    const csv = buildCashClosureCsv({
      clinicName: org?.legalName || org?.name || 'OdontoPro',
      branchName: branch?.name || 'Sucursal',
      shiftPeriod: `${formatAsuncionDateTime(register.openedAt)} — ${isClosed ? formatAsuncionDateTime(register.closedAt) : 'Turno Abierto'}`,
      summary: arqueo,
      rows: csvRows,
    });

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const dateStamp = new Date(register.closedAt || register.openedAt || Date.now())
      .toISOString()
      .slice(0, 10);
    link.download = `arqueo-caja-${shiftShortId}-${dateStamp}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const diffValue = arqueo.difference ?? 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-3 sm:p-5 overflow-y-auto">
      <div className="bg-white rounded-lg shadow-2xl border border-slate-200 max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden">
        {/* Top Action Toolbar (hidden on print) */}
        <div className="no-print px-5 py-3.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div>
              <h2 className="text-sm sm:text-base font-semibold text-slate-900">
                {isClosed ? 'Arqueo y Cierre de Caja' : 'Vista Previa de Arqueo (Turno Abierto)'}
              </h2>
              <p className="text-xs text-slate-500">
                {branch?.name || 'Sucursal'} · Turno #{shiftShortId} ·{' '}
                {isClosed ? 'Cerrado' : 'En curso'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Segmented Mode Switch */}
            <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('pdf')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm whitespace-nowrap transition-colors ${
                  viewMode === 'pdf'
                    ? 'bg-white text-teal-700 border border-slate-200 font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                <span>Formato PDF</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-sm whitespace-nowrap transition-colors ${
                  viewMode === 'list'
                    ? 'bg-white text-teal-700 border border-slate-200 font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <List className="h-3.5 w-3.5" />
                <span>Listado detallado</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Exportar CSV</span>
            </button>

            <button
              type="button"
              onClick={handlePrintPdf}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 rounded-md whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>Imprimir / Guardar PDF</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
              aria-label="Cerrar"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto bg-slate-50 p-4 sm:p-6">
          {viewMode === 'pdf' ? (
            /* A4 PRINTABLE DOCUMENT */
            <div className="printable-document cash-closure-print-root bg-white border border-slate-200 rounded-lg max-w-[210mm] mx-auto p-6 sm:p-8 text-slate-900 space-y-6">
              {/* Document Header */}
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b-2 border-slate-900">
                <div>
                  <p className="text-lg font-bold text-slate-900 tracking-tight">
                    {org?.legalName || org?.name || 'Clínica Odontológica'}
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5">
                    {org?.taxId ? `RUC: ${org.taxId} · ` : ''}
                    Sucursal: {branch?.name || 'Casa Central'}
                    {branch?.city ? ` · ${branch.city}` : ''}
                  </p>
                  {branch?.address && (
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {branch.address}
                      {branch?.phone ? ` · Tel.: ${branch.phone}` : ''}
                    </p>
                  )}
                </div>
                <div className="sm:text-right">
                  <p className="text-xs font-bold uppercase tracking-wider text-teal-700">
                    Arqueo y Cierre de Caja
                  </p>
                  <p className="text-sm font-semibold text-slate-900 mt-0.5 tabular-nums">
                    Comprobante #{shiftShortId}
                  </p>
                  <p className="text-[11px] text-slate-600 mt-0.5">
                    Estado:{' '}
                    <span className="font-semibold text-slate-900">
                      {!isClosed
                        ? 'TURNO ABIERTO (VISTA PREVIA)'
                        : isAutoClosedCashRegister(register)
                          ? getCashRegisterClosureLabel(register).toUpperCase()
                          : 'TURNO CERRADO'}
                    </span>
                  </p>
                  {isClosed && (Number((register as any).withdrawalAmount || 0) > 0 || (register as any).carryoverAmount != null) && (
                    <p className="text-[11px] text-slate-600 mt-0.5 tabular-nums">
                      {Number((register as any).withdrawalAmount || 0) > 0
                        ? `Retiro: ${formatPYG(Number((register as any).withdrawalAmount || 0))} · `
                        : ''}
                      {((register as any).carryoverAmount != null)
                        ? `Arrastre sig. turno: ${formatPYG(Number((register as any).carryoverAmount || 0))}`
                        : ''}
                    </p>
                  )}
                </div>
              </div>

              {/* Shift Metadata Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs border border-slate-200 rounded-md p-3.5 bg-slate-50/70">
                <div>
                  <span className="text-[11px] text-slate-500 block">Apertura</span>
                  <span className="font-semibold text-slate-900 tabular-nums">
                    {formatAsuncionDateTime(register.openedAt)}
                  </span>
                  <span className="text-[11px] text-slate-500 block mt-0.5">
                    Por: {openedByName}
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500 block">Cierre</span>
                  <span className="font-semibold text-slate-900 tabular-nums">
                    {isClosed ? formatAsuncionDateTime(register.closedAt) : 'Pendiente'}
                  </span>
                  <span className="text-[11px] text-slate-500 block mt-0.5">
                    Por: {closedByName}
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-500 block">Operaciones activas</span>
                  <span className="font-semibold text-slate-900 tabular-nums">
                    {arqueo.activeCount} movimiento{arqueo.activeCount === 1 ? '' : 's'}
                  </span>
                  {arqueo.annulledCount > 0 && (
                    <span className="text-[11px] text-rose-700 block mt-0.5 tabular-nums">
                      {arqueo.annulledCount} anulado{arqueo.annulledCount === 1 ? '' : 's'} (excluidos)
                    </span>
                  )}
                </div>
                <div className="sm:text-right">
                  <span className="text-[11px] text-slate-500 block">Total General Consolidado</span>
                  <span className="text-base font-bold text-teal-800 tabular-nums">
                    {formatPYG(arqueo.totalGeneralConsolidado)}
                  </span>
                  <span className="text-[11px] text-slate-500 block mt-0.5">
                    Fondo + todos los medios
                  </span>
                </div>
              </div>

              {/* Section 1: Consolidated Summary by Payment Method */}
              <div className="print-avoid-break space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  1. Resumen Consolidado por Medio de Pago (Todo suma al cierre)
                </h3>
                <div className="border border-slate-200 rounded-md overflow-hidden">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-100 border-b border-slate-200 text-slate-600">
                        <th className="py-2 px-3 text-left font-semibold">Medio de pago</th>
                        <th className="py-2 px-3 text-right font-semibold">Cant.</th>
                        <th className="py-2 px-3 text-right font-semibold">Ingresos</th>
                        <th className="py-2 px-3 text-right font-semibold">Egresos</th>
                        <th className="py-2 px-3 text-right font-semibold">Neto del turno</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {visibleMethodRows.map((row) => (
                        <tr key={row.key}>
                          <td className="py-2 px-3 font-medium text-slate-900">{row.label}</td>
                          <td className="py-2 px-3 text-right text-slate-600 tabular-nums">
                            {row.count}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-800 tabular-nums">
                            {formatPYG(row.ingresos)}
                          </td>
                          <td className="py-2 px-3 text-right text-rose-700 tabular-nums">
                            {row.egresos > 0 ? `-${formatPYG(row.egresos)}` : formatPYG(0)}
                          </td>
                          <td className="py-2 px-3 text-right font-semibold text-slate-900 tabular-nums">
                            {row.neto < 0 ? `-${formatPYG(Math.abs(row.neto))}` : formatPYG(row.neto)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="border-t-2 border-slate-300 bg-slate-50 text-slate-900">
                      <tr>
                        <td className="py-2.5 px-3 font-bold">
                          Total recaudado neto del turno (todos los medios)
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold tabular-nums">
                          {arqueo.activeCount}
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold tabular-nums">
                          {formatPYG(arqueo.totalIngresosAllMethods)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold text-rose-700 tabular-nums">
                          {arqueo.totalEgresosAllMethods > 0
                            ? `-${formatPYG(arqueo.totalEgresosAllMethods)}`
                            : formatPYG(0)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold tabular-nums">
                          {arqueo.totalNetoRecaudado < 0
                            ? `-${formatPYG(Math.abs(arqueo.totalNetoRecaudado))}`
                            : formatPYG(arqueo.totalNetoRecaudado)}
                        </td>
                      </tr>
                      <tr className="border-t border-slate-200 bg-white">
                        <td colSpan={4} className="py-2 px-3 text-slate-600 font-medium">
                          (+) Fondo inicial de apertura en efectivo
                        </td>
                        <td className="py-2 px-3 text-right font-semibold text-slate-900 tabular-nums">
                          {formatPYG(arqueo.openingAmount)}
                        </td>
                      </tr>
                      <tr className="border-t border-slate-300 bg-teal-50/70">
                        <td colSpan={4} className="py-2.5 px-3 font-bold text-teal-900 text-xs sm:text-sm">
                          TOTAL GENERAL CONSOLIDADO DEL CIERRE (Fondo + Efectivo + Transferencias + Crédito + Débito + QR)
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold text-teal-900 text-sm tabular-nums">
                          {formatPYG(arqueo.totalGeneralConsolidado)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>

              {/* Section 2: Physical Cash Drawer Arqueo */}
              <div className="print-avoid-break space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  2. Arqueo Físico de Efectivo en Cajón
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 border border-slate-200 rounded-md p-3.5 text-xs">
                  <div>
                    <span className="text-[11px] text-slate-500 block">Fondo inicial</span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {formatPYG(arqueo.openingAmount)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-500 block">Efectivo neto</span>
                    <span className="font-semibold text-slate-900 tabular-nums">
                      {arqueo.cashNeto >= 0 ? '+' : '-'}
                      {formatPYG(Math.abs(arqueo.cashNeto))}
                    </span>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-500 block">Esperado en cajón</span>
                    <span className="font-bold text-slate-900 tabular-nums">
                      {formatPYG(arqueo.expectedCashInDrawer)}
                    </span>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-500 block">Conteo físico</span>
                    <span className="font-bold text-slate-900 tabular-nums">
                      {arqueo.countedCash !== null ? formatPYG(arqueo.countedCash) : 'Pendiente'}
                    </span>
                  </div>
                  <div className="sm:text-right">
                    <span className="text-[11px] text-slate-500 block">Diferencia</span>
                    {arqueo.countedCash !== null ? (
                      <span
                        className={`font-bold tabular-nums ${
                          diffValue === 0
                            ? 'text-emerald-700'
                            : diffValue > 0
                              ? 'text-amber-700'
                              : 'text-rose-700'
                        }`}
                      >
                        {diffValue > 0 ? '+' : ''}
                        {formatPYG(diffValue)}{' '}
                        {diffValue === 0 ? '(Cuadrada)' : diffValue > 0 ? '(Sobrante)' : '(Faltante)'}
                      </span>
                    ) : (
                      <span className="text-slate-500">—</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Section 3: Detailed Chronological Movements */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    3. Detalle Completo de Movimientos del Turno ({movements.length})
                  </h3>
                  {arqueo.annulledCount > 0 && (
                    <span className="text-[11px] text-rose-700">
                      Los movimientos anulados se muestran tachados y no suman al cierre.
                    </span>
                  )}
                </div>

                {movements.length === 0 ? (
                  <p className="text-xs text-slate-500 border border-slate-200 rounded-md p-4 text-center">
                    No se registraron movimientos durante este turno.
                  </p>
                ) : (
                  <div className="border border-slate-200 rounded-md overflow-hidden">
                    <table className="w-full text-[11px] border-collapse">
                      <thead>
                        <tr className="bg-slate-100 border-b border-slate-200 text-slate-600">
                          <th className="py-2 px-2.5 text-left font-semibold">Fecha / Hora</th>
                          <th className="py-2 px-2.5 text-left font-semibold">Tipo</th>
                          <th className="py-2 px-2.5 text-left font-semibold">Medio de pago</th>
                          <th className="py-2 px-2.5 text-left font-semibold">Concepto / Ref.</th>
                          <th className="py-2 px-2.5 text-left font-semibold">Responsable</th>
                          <th className="py-2 px-2.5 text-right font-semibold">Monto</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {movements.map((m) => {
                          const annulled = isCashMovementAnnulled(m);
                          const linked = paymentByMovementId.get(m.id);
                          const patName = linked ? getPatientName(linked.patientId) : '';
                          return (
                            <tr
                              key={m.id}
                              className={annulled ? 'bg-rose-50/40 text-slate-400' : 'text-slate-800'}
                            >
                              <td className="py-2 px-2.5 whitespace-nowrap tabular-nums">
                                {formatAsuncionTime(m.createdAt)}
                              </td>
                              <td className="py-2 px-2.5 whitespace-nowrap font-medium">
                                {annulled ? 'ANULADO' : m.movementType}
                              </td>
                              <td className="py-2 px-2.5 whitespace-nowrap">
                                {formatPaymentMethodLabel(m.paymentMethod)}
                              </td>
                              <td className="py-2 px-2.5">
                                <span className={annulled ? 'line-through' : 'font-medium text-slate-900'}>
                                  {m.concept}
                                </span>
                                {(linked?.receiptNumber || m.referenceNumber || patName) && (
                                  <span className="block text-[10px] text-slate-500">
                                    {[
                                      linked?.receiptNumber ? `Recibo ${linked.receiptNumber}` : null,
                                      !linked?.receiptNumber && m.referenceNumber
                                        ? `Ref. ${m.referenceNumber}`
                                        : null,
                                      patName || null,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </span>
                                )}
                                {annulled && (m as any).annulledReason && (
                                  <span className="block text-[10px] text-rose-700 mt-0.5">
                                    Motivo anulación: {(m as any).annulledReason}
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-2.5 whitespace-nowrap text-slate-600">
                                {getUserName(m.performedBy, (m as any).historicalPerformedByName)}
                              </td>
                              <td
                                className={`py-2 px-2.5 text-right whitespace-nowrap font-semibold tabular-nums ${
                                  annulled
                                    ? 'line-through text-slate-400'
                                    : m.movementType === 'EGRESO'
                                      ? 'text-rose-700'
                                      : 'text-slate-900'
                                }`}
                              >
                                {m.movementType === 'EGRESO' ? '-' : '+'}
                                {formatPYG(Number(m.amount || 0))}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Eventos del sistema (separados estrictamente de observaciones manuales) */}
              {parsedObservations.systemEvents.length > 0 && (
                <div className="print-avoid-break text-xs border border-amber-300 rounded-md p-3 bg-amber-50/60 space-y-1.5">
                  <span className="font-semibold text-amber-900 uppercase tracking-wider text-[10px] block">
                    Estado / Eventos del Sistema
                  </span>
                  {parsedObservations.systemEvents.map((ev, idx) => (
                    <div key={`${ev.kind}-${idx}`} className="text-slate-700">
                      <span className="font-semibold text-slate-900">{ev.title}: </span>
                      <span>{ev.detail}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Observaciones manuales del turno (exclusivamente redactadas por el cajero; ocultas al imprimir si están vacías) */}
              <div
                className={`print-avoid-break text-xs border border-slate-200 rounded-md p-3 bg-slate-50/50 ${
                  parsedObservations.manualObservations ? '' : 'print:hidden'
                }`}
              >
                <span className="font-semibold text-slate-700 block mb-0.5">
                  Observaciones del turno:
                </span>
                {parsedObservations.manualObservations ? (
                  <p className="text-slate-700 whitespace-pre-line">
                    {parsedObservations.manualObservations}
                  </p>
                ) : (
                  <p className="text-slate-400 italic">Sin observaciones</p>
                )}
              </div>

              {/* Signatures Block */}
              <div className="print-avoid-break pt-8 grid grid-cols-2 gap-10 text-xs">
                <div className="text-center">
                  <div className="border-t border-slate-400 pt-2">
                    <p className="font-semibold text-slate-900">
                      {isClosed ? closedByName : openedByName}
                    </p>
                    <p className="text-[11px] text-slate-500">Cajero / Responsable de turno</p>
                  </div>
                </div>
                <div className="text-center">
                  <div className="border-t border-slate-400 pt-2">
                    <p className="font-semibold text-slate-900">Administración / Control</p>
                    <p className="text-[11px] text-slate-500">Verificación y conformidad</p>
                  </div>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-[10px] text-slate-400">
                <span>Documento generado por {org?.name || 'OdontoPro'} · Hora oficial America/Asuncion</span>
                <span className="tabular-nums">Emitido: {formatAsuncionDateTime(new Date())}</span>
              </div>
            </div>
          ) : (
            /* INTERACTIVE FILTERABLE LIST VIEW */
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              {/* Compact Consolidated Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <span className="text-[11px] text-slate-500 block">Total consolidado cierre</span>
                  <span className="text-base font-bold text-teal-800 tabular-nums">
                    {formatPYG(arqueo.totalGeneralConsolidado)}
                  </span>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <span className="text-[11px] text-slate-500 block">Efectivo esperado cajón</span>
                  <span className="text-base font-bold text-slate-900 tabular-nums">
                    {formatPYG(arqueo.expectedCashInDrawer)}
                  </span>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <span className="text-[11px] text-slate-500 block">Medios electrónicos / tarjetas</span>
                  <span className="text-base font-bold text-slate-900 tabular-nums">
                    {formatPYG(arqueo.totalNonCashNeto)}
                  </span>
                </div>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                  <span className="text-[11px] text-slate-500 block">Estado arqueo efectivo</span>
                  {arqueo.countedCash !== null ? (
                    <span
                      className={`inline-flex items-center gap-1 text-sm font-bold tabular-nums ${
                        diffValue === 0
                          ? 'text-emerald-700'
                          : diffValue > 0
                            ? 'text-amber-700'
                            : 'text-rose-700'
                      }`}
                    >
                      {diffValue === 0 ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5" />
                      )}
                      {diffValue === 0
                        ? 'Cuadrada (₲ 0)'
                        : `${diffValue > 0 ? '+' : ''}${formatPYG(diffValue)}`}
                    </span>
                  ) : (
                    <span className="text-sm font-semibold text-slate-600">Turno abierto</span>
                  )}
                </div>
              </div>

              {/* Filters */}
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Buscar concepto, recibo, paciente o responsable..."
                    className="w-full pl-8 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-teal-600"
                  />
                </div>
                <select
                  value={methodFilter}
                  onChange={(e) => setMethodFilter(e.target.value)}
                  className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-teal-600"
                >
                  <option value="ALL">Todos los medios</option>
                  <option value="EFECTIVO">Efectivo</option>
                  <option value="TRANSFERENCIA_SIPAP">Transferencia SIPAP</option>
                  <option value="TARJETA_CREDITO">Tarjeta de Crédito</option>
                  <option value="TARJETA_DEBITO">Tarjeta de Débito</option>
                  <option value="QR_BANCARIO">QR Bancario</option>
                  <option value="OTROS">Otros</option>
                </select>
                <select
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value)}
                  className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-teal-600"
                >
                  <option value="ALL">Todos los tipos</option>
                  <option value="INGRESO">Ingresos</option>
                  <option value="EGRESO">Egresos</option>
                  <option value="AJUSTE">Ajustes</option>
                </select>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'ALL' | 'ACTIVO' | 'ANULADO')}
                  className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-teal-600"
                >
                  <option value="ALL">Activos y anulados</option>
                  <option value="ACTIVO">Solo activos</option>
                  <option value="ANULADO">Solo anulados</option>
                </select>
              </div>

              {/* Dynamic Filtered Subtotals */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-md text-xs">
                <span className="text-slate-600 tabular-nums">
                  Mostrando <strong className="text-slate-900">{filteredListMovements.length}</strong>{' '}
                  registro{filteredListMovements.length === 1 ? '' : 's'} ({filteredSubtotals.activeCount}{' '}
                  activos)
                </span>
                <div className="flex flex-wrap items-center gap-4 tabular-nums">
                  <span className="text-emerald-700 font-medium">
                    Ingresos: +{formatPYG(filteredSubtotals.ingresos)}
                  </span>
                  <span className="text-rose-700 font-medium">
                    Egresos: -{formatPYG(filteredSubtotals.egresos)}
                  </span>
                  <span className="text-slate-900 font-bold">
                    Neto filtrado:{' '}
                    {filteredSubtotals.neto < 0
                      ? `-${formatPYG(Math.abs(filteredSubtotals.neto))}`
                      : formatPYG(filteredSubtotals.neto)}
                  </span>
                </div>
              </div>

              {/* Table */}
              <div className="border border-slate-200 rounded-md overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <th className="py-2.5 px-3 text-left font-semibold">Fecha / Hora</th>
                      <th className="py-2.5 px-3 text-left font-semibold">Tipo / Estado</th>
                      <th className="py-2.5 px-3 text-left font-semibold">Medio de pago</th>
                      <th className="py-2.5 px-3 text-left font-semibold">Concepto / Recibo</th>
                      <th className="py-2.5 px-3 text-left font-semibold">Responsable</th>
                      <th className="py-2.5 px-3 text-right font-semibold">Monto</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredListMovements.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-500">
                          No hay movimientos que coincidan con los filtros aplicados.
                        </td>
                      </tr>
                    ) : (
                      filteredListMovements.map((m) => {
                        const annulled = isCashMovementAnnulled(m);
                        const linked = paymentByMovementId.get(m.id);
                        const patName = linked ? getPatientName(linked.patientId) : '';
                        return (
                          <tr
                            key={m.id}
                            className={annulled ? 'bg-rose-50/40 text-slate-400' : 'hover:bg-slate-50'}
                          >
                            <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-slate-600">
                              {formatAsuncionTime(m.createdAt)}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              {annulled ? (
                                <span className="font-semibold text-rose-700">Anulado</span>
                              ) : (
                                <span
                                  className={`font-semibold ${
                                    m.movementType === 'INGRESO'
                                      ? 'text-emerald-700'
                                      : m.movementType === 'EGRESO'
                                        ? 'text-rose-700'
                                        : 'text-amber-700'
                                  }`}
                                >
                                  {m.movementType}
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap text-slate-700">
                              {formatPaymentMethodLabel(m.paymentMethod)}
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={
                                  annulled ? 'line-through text-slate-400' : 'font-medium text-slate-900'
                                }
                              >
                                {m.concept}
                              </span>
                              {(linked?.receiptNumber || m.referenceNumber || patName) && (
                                <span className="block text-[11px] text-slate-500">
                                  {[
                                    linked?.receiptNumber ? `Recibo ${linked.receiptNumber}` : null,
                                    !linked?.receiptNumber && m.referenceNumber
                                      ? `Ref. ${m.referenceNumber}`
                                      : null,
                                    patName || null,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </span>
                              )}
                              {annulled && (m as any).annulledReason && (
                                <span className="block text-[11px] text-rose-700 mt-0.5">
                                  Motivo: {(m as any).annulledReason}
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap text-slate-600">
                              {getUserName(m.performedBy, (m as any).historicalPerformedByName)}
                            </td>
                            <td
                              className={`py-2.5 px-3 text-right whitespace-nowrap font-semibold tabular-nums ${
                                annulled
                                  ? 'line-through text-slate-400'
                                  : m.movementType === 'EGRESO'
                                    ? 'text-rose-700'
                                    : 'text-slate-900'
                              }`}
                            >
                              {m.movementType === 'EGRESO' ? '-' : '+'}
                              {formatPYG(Number(m.amount || 0))}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
