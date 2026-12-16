import React, { useEffect, useState } from 'react';
import {
  X,
  ArrowUpRight,
  Receipt,
  MessageCircle,
  Eye,
  CreditCard,
  TrendingUp,
  TrendingDown,
  Users,
  FileText,
} from 'lucide-react';
import {
  ExecutiveDashboardMetrics,
  ExecutiveKpiType,
} from '../../utils/executiveDashboardMetrics.ts';
import { formatPYGAmount } from '../../utils/patientDocumentSanitizer.ts';
import { TabType } from '../Header.tsx';

interface ExecutiveKpiDrawerProps {
  activeKpi: ExecutiveKpiType | null;
  periodLabel: string;
  metrics: ExecutiveDashboardMetrics;
  onClose: () => void;
  onOpenReceipt: (paymentId: string) => void;
  onOpenQuote: (quoteId: string) => void;
  onNavigateTab: (tab: TabType, payload?: any) => void;
}

export const ExecutiveKpiDrawer: React.FC<ExecutiveKpiDrawerProps> = ({
  activeKpi,
  periodLabel,
  metrics,
  onClose,
  onOpenReceipt,
  onOpenQuote,
  onNavigateTab,
}) => {
  const [quotesTab, setQuotesTab] = useState<'QUOTES' | 'RECEIVABLES'>('QUOTES');

  useEffect(() => {
    if (!activeKpi) return;
    if (activeKpi === 'QUOTES_RECEIVABLES') {
      setQuotesTab(
        metrics.quotesAndReceivables.pendingQuotesCount > 0 ? 'QUOTES' : 'RECEIVABLES'
      );
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [activeKpi, onClose]);

  if (!activeKpi) return null;

  const headerConfig: Record<
    ExecutiveKpiType,
    {
      title: string;
      subtitle: string;
      totalLabel: string;
      icon: React.ReactNode;
      targetTab: TabType;
      moduleButtonLabel: string;
    }
  > = {
    INCOME: {
      title: 'Ingresos del período',
      subtitle: `${periodLabel} · ${metrics.income.count} ${
        metrics.income.count === 1 ? 'registro activo' : 'registros activos'
      }`,
      totalLabel: `₲ ${formatPYGAmount(metrics.income.total)}`,
      icon: <TrendingUp className="h-4 w-4 text-[#0F5C63]" />,
      targetTab: 'cash',
      moduleButtonLabel: 'Ir al módulo completo (Caja)',
    },
    EXPENSES: {
      title: 'Egresos del período',
      subtitle: `${periodLabel} · Balance neto: ₲ ${formatPYGAmount(metrics.expenses.netBalance)}`,
      totalLabel: `₲ ${formatPYGAmount(metrics.expenses.total)}`,
      icon: <TrendingDown className="h-4 w-4 text-[#991B1B]" />,
      targetTab: 'cash',
      moduleButtonLabel: 'Ir al módulo completo (Caja)',
    },
    ATTENDED: {
      title: 'Pacientes atendidos',
      subtitle: `${periodLabel} · ${metrics.attended.completedCount} concluidos de ${metrics.attended.scheduledCount} agendados`,
      totalLabel: `${metrics.attended.completedCount}`,
      icon: <Users className="h-4 w-4 text-[#0F5C63]" />,
      targetTab: 'agenda',
      moduleButtonLabel: 'Ir al módulo completo (Agenda)',
    },
    QUOTES_RECEIVABLES: {
      title: 'Presupuestos y Saldo por cobrar',
      subtitle: `${metrics.quotesAndReceivables.pendingQuotesCount} presupuestos pendientes · ${metrics.quotesAndReceivables.receivablesCount} tratamientos con saldo`,
      totalLabel: `₲ ${formatPYGAmount(metrics.quotesAndReceivables.receivablesTotal)}`,
      icon: <FileText className="h-4 w-4 text-[#0F5C63]" />,
      targetTab: quotesTab === 'QUOTES' ? 'quotes' : 'treatments',
      moduleButtonLabel:
        quotesTab === 'QUOTES'
          ? 'Ir al módulo completo (Presupuestos)'
          : 'Ir al módulo completo (Tratamientos)',
    },
  };

  const cfg = headerConfig[activeKpi];

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-slate-900/40 backdrop-blur-[1px] transition-opacity"
      role="dialog"
      aria-modal="true"
      aria-label={cfg.title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="relative w-full max-w-2xl bg-white h-full border-l border-[#E6E2D9] shadow-2xl flex flex-col animate-in slide-in-from-right duration-200">
        {/* Drawer Header */}
        <div className="px-5 py-4 border-b border-[#E6E2D9] bg-[#F8F7F4] flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {cfg.icon}
              <h2 className="text-base font-bold text-[#1C1F1E] truncate">{cfg.title}</h2>
            </div>
            <p className="text-xs text-[#6B706D] mt-0.5 tabular-nums">{cfg.subtitle}</p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <div className="text-right">
              <span className="block text-[10px] font-medium text-[#6B706D]">Total verificado</span>
              <span className="text-base font-bold text-[#1C1F1E] tabular-nums">
                {cfg.totalLabel}
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar panel de detalle"
              className="p-2 text-[#525755] hover:text-[#1C1F1E] hover:bg-[#EFECE5] rounded-md transition-colors cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Sub-header específico según KPI */}
        {activeKpi === 'INCOME' && (
          <div className="px-5 py-2.5 bg-white border-b border-[#EFECE5] flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#525755] tabular-nums shrink-0">
            <span>
              Efectivo: <strong className="text-[#1C1F1E]">₲ {formatPYGAmount(metrics.income.byMethod.efectivo)}</strong>
            </span>
            <span className="text-[#D5D0C5]" aria-hidden="true">·</span>
            <span>
              Transferencia / QR: <strong className="text-[#1C1F1E]">₲ {formatPYGAmount(metrics.income.byMethod.transferencia)}</strong>
            </span>
            <span className="text-[#D5D0C5]" aria-hidden="true">·</span>
            <span>
              Tarjeta: <strong className="text-[#1C1F1E]">₲ {formatPYGAmount(metrics.income.byMethod.tarjeta)}</strong>
            </span>
            {metrics.income.byMethod.otros > 0 && (
              <>
                <span className="text-[#D5D0C5]" aria-hidden="true">·</span>
                <span>
                  Otros: <strong className="text-[#1C1F1E]">₲ {formatPYGAmount(metrics.income.byMethod.otros)}</strong>
                </span>
              </>
            )}
          </div>
        )}

        {activeKpi === 'QUOTES_RECEIVABLES' && (
          <div className="px-5 pt-2.5 bg-white border-b border-[#E6E2D9] flex items-center gap-5 shrink-0">
            <button
              type="button"
              onClick={() => setQuotesTab('QUOTES')}
              className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                quotesTab === 'QUOTES'
                  ? 'border-[#0F5C63] text-[#0F5C63]'
                  : 'border-transparent text-[#6B706D] hover:text-[#1C1F1E]'
              }`}
            >
              Presupuestos pendientes ({metrics.quotesAndReceivables.pendingQuotesCount}) · ₲{' '}
              {formatPYGAmount(metrics.quotesAndReceivables.pendingQuotesTotal)}
            </button>
            <button
              type="button"
              onClick={() => setQuotesTab('RECEIVABLES')}
              className={`pb-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                quotesTab === 'RECEIVABLES'
                  ? 'border-[#0F5C63] text-[#0F5C63]'
                  : 'border-transparent text-[#6B706D] hover:text-[#1C1F1E]'
              }`}
            >
              Saldos por cobrar ({metrics.quotesAndReceivables.receivablesCount}) · ₲{' '}
              {formatPYGAmount(metrics.quotesAndReceivables.receivablesTotal)}
            </button>
          </div>
        )}

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {/* 1. INGRESOS */}
          {activeKpi === 'INCOME' && (
            metrics.income.entries.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#6B706D]">
                No se registraron ingresos activos en este período.
              </div>
            ) : (
              <div className="border border-[#E6E2D9] rounded-lg overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#F8F7F4] border-b border-[#E6E2D9] text-[#525755] font-semibold">
                    <tr>
                      <th className="py-2.5 px-3 whitespace-nowrap">Hora / Fecha</th>
                      <th className="py-2.5 px-3">Paciente y Concepto</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Medio</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Monto (₲)</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFECE5]">
                    {metrics.income.entries.map((row) => (
                      <tr key={`${row.source}-${row.id}`} className="hover:bg-[#F8F7F4] transition-colors">
                        <td className="py-2.5 px-3 whitespace-nowrap tabular-nums">
                          <div className="font-semibold text-[#1C1F1E]">{row.timeLabel}</div>
                          <div className="text-[11px] text-[#6B706D]">{row.dateLabel}</div>
                        </td>
                        <td className="py-2.5 px-3 min-w-[180px]">
                          <div className="font-semibold text-[#1C1F1E]">{row.patientName}</div>
                          <div className="text-[11px] text-[#6B706D] line-clamp-2">{row.concept}</div>
                        </td>
                        <td className="py-2.5 px-3 text-[#525755] whitespace-nowrap">
                          {row.paymentMethodLabel}
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold text-[#1C1F1E] tabular-nums whitespace-nowrap">
                          ₲ {formatPYGAmount(row.amount)}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          {row.paymentId ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => onOpenReceipt(row.paymentId!)}
                                title="Ver o reimprimir recibo"
                                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-[#0F5C63] hover:bg-[#ECF5F5] rounded-md transition-colors cursor-pointer"
                              >
                                <Receipt className="h-3.5 w-3.5" />
                                <span>Recibo</span>
                              </button>
                              {row.whatsappUrl && (
                                <a
                                  href={row.whatsappUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title="Enviar recibo por WhatsApp"
                                  className="p-1.5 text-[#3F6212] hover:bg-[#F4F8EA] rounded-md transition-colors"
                                >
                                  <MessageCircle className="h-3.5 w-3.5" />
                                </a>
                              )}
                            </div>
                          ) : (
                            <span className="text-[11px] text-[#8A8F8C]">Caja</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {/* 2. EGRESOS */}
          {activeKpi === 'EXPENSES' && (
            metrics.expenses.entries.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#6B706D]">
                No se registraron egresos ni retiros activos en este período.
              </div>
            ) : (
              <div className="border border-[#E6E2D9] rounded-lg overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#F8F7F4] border-b border-[#E6E2D9] text-[#525755] font-semibold">
                    <tr>
                      <th className="py-2.5 px-3 whitespace-nowrap">Hora / Fecha</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Categoría</th>
                      <th className="py-2.5 px-3">Descripción</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Monto (₲)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFECE5]">
                    {metrics.expenses.entries.map((row) => (
                      <tr key={row.id} className="hover:bg-[#F8F7F4] transition-colors">
                        <td className="py-2.5 px-3 whitespace-nowrap tabular-nums">
                          <div className="font-semibold text-[#1C1F1E]">{row.timeLabel}</div>
                          <div className="text-[11px] text-[#6B706D]">{row.dateLabel}</div>
                        </td>
                        <td className="py-2.5 px-3 text-[#525755] whitespace-nowrap">
                          {row.category}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-[#1C1F1E]">{row.description}</div>
                          <div className="text-[11px] text-[#6B706D]">{row.paymentMethodLabel}</div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold text-[#991B1B] tabular-nums whitespace-nowrap">
                          -₲ {formatPYGAmount(row.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {/* 3. PACIENTES ATENDIDOS */}
          {activeKpi === 'ATTENDED' && (
            metrics.attended.entries.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#6B706D]">
                No hay atenciones finalizadas en este período ({metrics.attended.scheduledCount} turnos agendados).
              </div>
            ) : (
              <div className="border border-[#E6E2D9] rounded-lg overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#F8F7F4] border-b border-[#E6E2D9] text-[#525755] font-semibold">
                    <tr>
                      <th className="py-2.5 px-3 whitespace-nowrap">Hora / Fecha</th>
                      <th className="py-2.5 px-3">Paciente</th>
                      <th className="py-2.5 px-3">Profesional</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Estado de cobro</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFECE5]">
                    {metrics.attended.entries.map((row) => (
                      <tr key={row.id} className="hover:bg-[#F8F7F4] transition-colors">
                        <td className="py-2.5 px-3 whitespace-nowrap tabular-nums">
                          <div className="font-semibold text-[#1C1F1E]">{row.timeLabel}</div>
                          <div className="text-[11px] text-[#6B706D]">{row.dateLabel}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-[#1C1F1E]">{row.patientName}</div>
                          <div className="text-[11px] text-[#6B706D]">{row.reason}</div>
                        </td>
                        <td className="py-2.5 px-3 text-[#525755]">{row.doctorName}</td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap font-semibold">
                          {row.billingStatus === 'COBRADO' ? (
                            <span className="text-[#3F6212]">Cobrado</span>
                          ) : row.billingStatus === 'SALDO_PENDIENTE' ? (
                            <span className="text-[#92400E]">Con saldo pendiente</span>
                          ) : (
                            <span className="text-[#6B706D]">Sin cobro registrado</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {/* 4A. PRESUPUESTOS PENDIENTES */}
          {activeKpi === 'QUOTES_RECEIVABLES' && quotesTab === 'QUOTES' && (
            metrics.quotesAndReceivables.pendingQuotes.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#6B706D]">
                No hay presupuestos pendientes de aprobación en esta sucursal.
              </div>
            ) : (
              <div className="border border-[#E6E2D9] rounded-lg overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#F8F7F4] border-b border-[#E6E2D9] text-[#525755] font-semibold">
                    <tr>
                      <th className="py-2.5 px-3 whitespace-nowrap">N° / Vigencia</th>
                      <th className="py-2.5 px-3">Paciente y Profesional</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Monto (₲)</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFECE5]">
                    {metrics.quotesAndReceivables.pendingQuotes.map((q) => (
                      <tr key={q.id} className="hover:bg-[#F8F7F4] transition-colors">
                        <td className="py-2.5 px-3 whitespace-nowrap tabular-nums">
                          <div className="font-mono font-bold text-[#1C1F1E]">{q.quoteNumber}</div>
                          <div className="text-[11px] text-[#6B706D]">Vence {q.validUntilLabel}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-[#1C1F1E]">{q.patientName}</div>
                          <div className="text-[11px] text-[#6B706D]">{q.doctorName}</div>
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold text-[#1C1F1E] tabular-nums whitespace-nowrap">
                          ₲ {formatPYGAmount(q.finalAmount)}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => onOpenQuote(q.id)}
                              title="Ver detalle del presupuesto"
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-[#0F5C63] hover:bg-[#ECF5F5] rounded-md transition-colors cursor-pointer"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span>Ver</span>
                            </button>
                            <a
                              href={q.whatsappUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="Enviar presupuesto por WhatsApp"
                              className="p-1.5 text-[#3F6212] hover:bg-[#F4F8EA] rounded-md transition-colors"
                            >
                              <MessageCircle className="h-3.5 w-3.5" />
                            </a>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}

          {/* 4B. SALDOS POR COBRAR */}
          {activeKpi === 'QUOTES_RECEIVABLES' && quotesTab === 'RECEIVABLES' && (
            metrics.quotesAndReceivables.receivables.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#6B706D]">
                No hay tratamientos con saldo pendiente de cobro.
              </div>
            ) : (
              <div className="border border-[#E6E2D9] rounded-lg overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#F8F7F4] border-b border-[#E6E2D9] text-[#525755] font-semibold">
                    <tr>
                      <th className="py-2.5 px-3">Paciente y Tratamiento</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Pagado / Total</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Saldo (₲)</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFECE5]">
                    {metrics.quotesAndReceivables.receivables.map((rec) => (
                      <tr key={rec.id} className="hover:bg-[#F8F7F4] transition-colors">
                        <td className="py-2.5 px-3">
                          <div className="font-semibold text-[#1C1F1E]">{rec.patientName}</div>
                          <div className="text-[11px] text-[#6B706D]">{rec.title}</div>
                        </td>
                        <td className="py-2.5 px-3 text-right text-[11px] text-[#6B706D] tabular-nums whitespace-nowrap">
                          ₲ {formatPYGAmount(rec.paidAmount)} / ₲ {formatPYGAmount(rec.totalAmount)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold text-[#92400E] tabular-nums whitespace-nowrap">
                          ₲ {formatPYGAmount(rec.balanceDue)}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onNavigateTab('treatments', { patientId: rec.patientId, treatmentId: rec.id });
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-white bg-[#0F5C63] hover:bg-[#0B474D] rounded-md transition-colors cursor-pointer"
                          >
                            <CreditCard className="h-3 w-3" />
                            <span>Cobrar</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
        </div>

        {/* Drawer Footer */}
        <div className="px-5 py-3.5 border-t border-[#E6E2D9] bg-[#F8F7F4] flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={() => {
              onClose();
              onNavigateTab(cfg.targetTab);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#0F5C63] bg-white hover:bg-[#ECF5F5] border border-[#B9D9DC] rounded-md transition-colors cursor-pointer"
          >
            <span>{cfg.moduleButtonLabel}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-[#525755] hover:text-[#1C1F1E] bg-white border border-[#E6E2D9] rounded-md transition-colors cursor-pointer"
          >
            Cerrar
          </button>
        </div>
      </aside>
    </div>
  );
};
