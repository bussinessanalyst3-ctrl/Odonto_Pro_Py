import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { dbStore } from '../../db/inMemoryStore.ts';
import { useAuth } from '../../auth/authContext.tsx';
import { hasBackendSession, postAuthoritativeAction } from '../../services/authoritativeApi.ts';
import {
  buildPatientQuoteDTO,
  buildWhatsAppUrl,
} from '../../utils/patientDocumentSanitizer.ts';
import { downloadPatientQuotePdf } from '../../utils/patientDocumentPdf.ts';
import {
  buildCleanPrintDocumentTitle,
  printCleanDocument,
} from '../../utils/cleanPrint.ts';
import {
  X,
  Printer,
  Download,
  CheckCircle2,
  XCircle,
  Clock,
  Send,
  AlertCircle,
  ShieldCheck,
} from 'lucide-react';

interface QuoteDetailModalProps {
  quoteId: string | null;
  onClose: () => void;
  onStatusUpdated?: () => void;
}

export const QuoteDetailModal: React.FC<QuoteDetailModalProps> = ({
  quoteId,
  onClose,
  onStatusUpdated,
}) => {
  const { session } = useAuth();
  const [pendingAction, setPendingAction] = useState<'approve' | 'reject' | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setPendingAction(null);
    setActionError(null);
    setIsSubmitting(false);
  }, [quoteId]);

  useEffect(() => {
    if (!quoteId) return;
    document.body.classList.add('has-patient-doc-print-portal');
    return () => {
      document.body.classList.remove('has-patient-doc-print-portal');
    };
  }, [quoteId]);

  if (!quoteId) return null;

  const quote = dbStore.getQuotes().find((q) => q.id === quoteId);
  if (!quote) return null;

  const items = dbStore.getQuoteItems(quote.id);
  const patient = dbStore.getPatients().find((p) => p.id === quote.patientId);
  const branch = dbStore.getBranches().find((b) => b.id === quote.branchId);
  const odontologist = dbStore.getUsers().find((u) => u.id === quote.odontologistId);
  const organization = dbStore.getOrganization();

  // DTO público estrictamente sanitizado para vista paciente, impresión PDF y WhatsApp
  const quoteDTO = buildPatientQuoteDTO({
    quote,
    items,
    patient,
    branch,
    organization,
    odontologist,
  });

  const waUrl = buildWhatsAppUrl(quoteDTO);

  const handleConfirmAction = async () => {
    if (!pendingAction || isSubmitting) return;
    setActionError(null);
    setIsSubmitting(true);

    try {
      if (hasBackendSession()) {
        const endpoint =
          pendingAction === 'approve'
            ? `/api/quotes/${quote.id}/approve`
            : `/api/quotes/${quote.id}/reject`;
        const res = await postAuthoritativeAction<{
          quote?: any;
          treatment?: any;
          insuranceClaim?: any;
          auditLogs?: any[];
          stateVersion?: number;
        }>(endpoint, pendingAction === 'approve' ? { autoCreateTreatment: true } : {});

        dbStore.applyAuthoritativeSync(
          {
            ...(res.quote ? { quotes: [res.quote] } : {}),
            ...(res.treatment ? { treatments: [res.treatment] } : {}),
            ...(res.insuranceClaim ? { insuranceClaims: [res.insuranceClaim] } : {}),
            ...(res.auditLogs?.length ? { auditLogs: res.auditLogs } : {}),
          },
          res.stateVersion
        );
      } else {
        if (pendingAction === 'approve') {
          dbStore.updateQuoteStatus(quote.id, 'APROBADO', session?.userId, true);
        } else {
          dbStore.updateQuoteStatus(quote.id, 'RECHAZADO', session?.userId, false);
        }
      }

      setPendingAction(null);
      if (onStatusUpdated) onStatusUpdated();
      onClose();
    } catch (err: any) {
      setActionError(err.message || 'No se pudo actualizar el estado del presupuesto.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDownloadPdf = () => {
    if (isDownloadingPdf) return;
    setActionError(null);
    setIsDownloadingPdf(true);
    try {
      downloadPatientQuotePdf(quoteDTO, {
        logoDataUrl: (organization as any)?.logoUrl || null,
      });
    } catch (err: any) {
      setActionError(err?.message || 'No se pudo generar el archivo PDF.');
    } finally {
      window.setTimeout(() => setIsDownloadingPdf(false), 250);
    }
  };

  const handlePrint = () => {
    printCleanDocument({
      title: buildCleanPrintDocumentTitle(
        'Presupuesto',
        quoteDTO.quoteNumber,
        quoteDTO.clinicCommercialName
      ),
      pageSize: 'auto',
    });
  };

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'APROBADO':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-semibold bg-emerald-100 text-emerald-800 border border-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5" /> Aprobado
          </span>
        );
      case 'RECHAZADO':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-semibold bg-red-100 text-red-800 border border-red-300">
            <XCircle className="h-3.5 w-3.5" /> Rechazado
          </span>
        );
      case 'VENCIDO':
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-300">
            <Clock className="h-3.5 w-3.5" /> Vencido
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-300">
            <Clock className="h-3.5 w-3.5" /> Pendiente de Aprobación
          </span>
        );
    }
  };

  const printableSheet = (
    <div className="p-4 md:p-8 print:p-0 space-y-4 md:space-y-6 bg-white text-slate-900">
      {/* Clinic Header */}
      <div className="border-b-2 border-slate-800 pb-4 md:pb-6 flex flex-col md:flex-row print:flex-row items-start justify-between gap-3">
            <div>
              <h1 className="text-lg md:text-2xl font-black text-slate-900 tracking-tight">
                {quoteDTO.clinicCommercialName}
              </h1>
              <div className="text-xs text-slate-500 mt-1.5 space-y-0.5">
                {quoteDTO.clinicAddress && <p>{quoteDTO.clinicAddress}</p>}
                {quoteDTO.clinicContactLine && <p>{quoteDTO.clinicContactLine}</p>}
              </div>
            </div>

            <div className="text-right shrink-0">
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 inline-block text-left">
                <span className="block text-[10px] uppercase font-bold text-slate-500">
                  Presupuesto N°
                </span>
                <span className="text-base font-black font-mono text-teal-700 tabular-nums">
                  {quoteDTO.quoteNumber}
                </span>
                <span className="block text-[11px] text-slate-600 mt-1 tabular-nums">
                  Fecha: {quoteDTO.dateLabel}
                </span>
                <span className="block text-[11px] font-semibold text-amber-700 tabular-nums">
                  Válido hasta: {quoteDTO.validUntilLabel}
                </span>
              </div>
            </div>
          </div>

          {/* Patient & Professional Meta (3ra columna solo si tiene Plan/Seguro activo) */}
          <div
            className={`grid grid-cols-1 ${
              quoteDTO.hasCoveragePlan ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
            } gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200 text-xs`}
          >
            <div>
              <span className="font-bold text-slate-700 block mb-1 uppercase tracking-wide">
                Datos del Paciente
              </span>
              <p className="font-bold text-slate-900 text-sm">{quoteDTO.patientName}</p>
              {quoteDTO.patientDocument && (
                <p className="text-slate-600 tabular-nums">C.I. / RUC: {quoteDTO.patientDocument}</p>
              )}
              {quoteDTO.patientPhoneDisplay && (
                <p className="text-slate-600">Teléfono: {quoteDTO.patientPhoneDisplay}</p>
              )}
              {quoteDTO.patientCityDisplay && (
                <p className="text-slate-600">Ciudad: {quoteDTO.patientCityDisplay}</p>
              )}
            </div>

            <div>
              <span className="font-bold text-slate-700 block mb-1 uppercase tracking-wide">
                Profesional Responsable
              </span>
              <p className="font-bold text-slate-900 text-sm">{quoteDTO.doctorName}</p>
              {quoteDTO.doctorLicense && (
                <p className="text-slate-600 tabular-nums">
                  Registro MSPBS: {quoteDTO.doctorLicense}
                </p>
              )}
            </div>

            {quoteDTO.hasCoveragePlan && quoteDTO.coveragePlanName && (
              <div>
                <span className="font-bold text-slate-700 block mb-1 uppercase tracking-wide">
                  Cobertura
                </span>
                <p className="font-bold text-indigo-900 text-sm flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-indigo-700 shrink-0" />
                  <span>{quoteDTO.coveragePlanName}</span>
                </p>
                <p className="text-[11px] text-indigo-700 mt-0.5">
                  Tarifario preferencial aplicado
                </p>
              </div>
            )}
          </div>

          {/* Items Table (sin códigos internos de arancel) */}
          <div>
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-900 text-white font-semibold">
                <tr>
                  <th className="py-2.5 px-3 rounded-l-lg">Procedimiento</th>
                  <th className="py-2.5 px-2 text-center w-24">Pieza FDI</th>
                  <th className="py-2.5 px-2 text-center w-16">Cant.</th>
                  <th className="py-2.5 px-3 text-right w-32">Precio Unit. (₲)</th>
                  <th className="py-2.5 px-3 text-right w-36 rounded-r-lg">Subtotal (₲)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {quoteDTO.items.map((it, idx) => (
                  <tr key={it.id || idx} className="hover:bg-slate-50">
                    <td className="py-3 px-3">
                      <p className="font-semibold text-slate-900">{it.description}</p>
                      {it.appliedPlanName && (
                        <span className="text-[10px] text-indigo-700 block mt-0.5 font-medium">
                          Cobertura: {it.appliedPlanName}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-2 text-center font-semibold text-teal-700 tabular-nums">
                      {it.toothNumber ? `Pieza ${it.toothNumber}` : 'General'}
                    </td>
                    <td className="py-3 px-2 text-center font-medium text-slate-700 tabular-nums">
                      {it.quantity}
                    </td>
                    <td className="py-3 px-3 text-right text-slate-700 tabular-nums">
                      ₲ {it.unitPriceFormatted}
                    </td>
                    <td className="py-3 px-3 text-right font-bold text-slate-900 tabular-nums">
                      ₲ {it.subtotalFormatted}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Financial Totals (ocultar Subtotal General si descuento = 0) */}
          <div className="flex justify-end pt-2 print-avoid-break">
            <div className="w-76 bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-2 text-xs">
              {quoteDTO.hasDiscount && (
                <>
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal General:</span>
                    <span className="font-semibold text-slate-800 tabular-nums">
                      ₲ {quoteDTO.grossTotalFormatted}
                    </span>
                  </div>
                  <div className="flex justify-between text-red-600 font-medium">
                    <span>Descuento Otorgado:</span>
                    <span className="tabular-nums">- ₲ {quoteDTO.discountFormatted}</span>
                  </div>
                </>
              )}
              <div
                className={`${
                  quoteDTO.hasDiscount ? 'pt-2 border-t border-slate-200' : ''
                } flex justify-between items-center gap-3`}
              >
                <span className="font-black text-slate-900 text-sm">TOTAL PRESUPUESTADO:</span>
                <span className="font-black text-teal-700 text-base tabular-nums whitespace-nowrap">
                  ₲ {quoteDTO.finalAmountFormatted}
                </span>
              </div>
            </div>
          </div>

          {/* Observaciones (solo visible si contiene texto redactado) */}
          {quoteDTO.notes && (
            <div className="bg-white p-4 rounded-xl border border-slate-300 text-xs print-avoid-break">
              <span className="font-bold text-slate-800 block mb-1">
                Observaciones:
              </span>
              <p className="text-slate-700 leading-relaxed whitespace-pre-line">{quoteDTO.notes}</p>
            </div>
          )}

      {/* Signatures Area */}
      <div className="grid grid-cols-2 gap-12 pt-10 border-t border-slate-200 text-center text-xs print-avoid-break">
        <div>
          <div className="border-t border-dashed border-slate-400 w-48 mx-auto mb-1"></div>
          <p className="font-bold text-slate-800">Firma del Odontólogo</p>
          <p className="text-[11px] text-slate-600">{quoteDTO.doctorName}</p>
          {quoteDTO.doctorLicense && (
            <p className="text-[11px] text-slate-500 tabular-nums">
              Reg. MSPBS: {quoteDTO.doctorLicense}
            </p>
          )}
        </div>
        <div>
          <div className="border-t border-dashed border-slate-400 w-48 mx-auto mb-1"></div>
          <p className="font-bold text-slate-800">Firma / Conformidad del Paciente</p>
          <p className="text-[11px] text-slate-500">
            {quoteDTO.patientDocument ? `C.I. ${quoteDTO.patientDocument}` : quoteDTO.patientName}
          </p>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-2.5 md:p-4 overflow-y-auto print:hidden">
        <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-3xl w-full my-2 md:my-6 overflow-hidden">
          {/* Actions Bar (Hidden when printing) */}
          <div className="no-print px-3 py-2.5 md:px-6 md:py-3 bg-slate-800 text-white flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 md:gap-2 flex-wrap">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
                Presupuesto
              </span>
              <span className="text-xs font-mono font-bold text-teal-300 tabular-nums">
                {quoteDTO.quoteNumber}
              </span>
              {getStatusLabel(quote.status)}
            </div>

            <div className="flex items-center gap-1.5 md:gap-2 flex-wrap">
              <a
                href={waUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-2.5 md:px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Send className="h-3.5 w-3.5" />
                WhatsApp
              </a>

              <button
                type="button"
                disabled={isDownloadingPdf}
                onClick={handleDownloadPdf}
                className="inline-flex items-center gap-1.5 px-2.5 md:px-3 py-1.5 text-xs font-semibold bg-teal-600 hover:bg-teal-500 text-white rounded-lg transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                {isDownloadingPdf ? 'Generando...' : 'Descargar PDF'}
              </button>

              <button
                type="button"
                onClick={handlePrint}
                className="inline-flex items-center gap-1.5 px-2.5 md:px-3 py-1.5 text-xs font-semibold bg-slate-700 hover:bg-slate-600 text-white rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Printer className="h-3.5 w-3.5" />
                Imprimir
              </button>

              <button
                type="button"
                onClick={onClose}
                aria-label="Cerrar presupuesto"
                className="p-1.5 md:p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-700 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Printable Document Sheet (DTO público sanitizado) */}
          {printableSheet}

          {/* Modal Footer Controls (Hidden when printing) */}
          <div className="no-print px-6 py-4 bg-slate-100 border-t border-slate-200 space-y-3">
            {actionError && (
              <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl flex items-center gap-2 text-xs text-red-700 font-medium">
                <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />
                <span>{actionError}</span>
              </div>
            )}

            {pendingAction && (
              <div className="p-3 bg-white border border-slate-300 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-800">
                  {pendingAction === 'approve'
                    ? '¿Confirmar aprobación? Se creará automáticamente el Plan de Tratamiento activo.'
                    : '¿Confirmar rechazo de este presupuesto?'}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => setPendingAction(null)}
                    className="px-3 py-1.5 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                  >
                    Volver
                  </button>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={handleConfirmAction}
                    className={`px-3 py-1.5 text-xs font-bold text-white rounded-lg transition-colors cursor-pointer disabled:opacity-60 ${
                      pendingAction === 'approve'
                        ? 'bg-teal-600 hover:bg-teal-700'
                        : 'bg-red-600 hover:bg-red-700'
                    }`}
                  >
                    {isSubmitting
                      ? 'Procesando...'
                      : pendingAction === 'approve'
                        ? 'Sí, Aprobar y Crear Plan'
                        : 'Sí, Rechazar'}
                  </button>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between">
              <div className="text-xs text-slate-500">
                {quote.status === 'PENDIENTE' && (
                  <span>* Al aprobar, se creará el Plan de Tratamiento en el módulo clínico.</span>
                )}
              </div>

              <div className="flex items-center gap-2">
                {quote.status === 'PENDIENTE' && !pendingAction && (
                  <>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => {
                        setActionError(null);
                        setPendingAction('reject');
                      }}
                      className="inline-flex items-center gap-1 px-3 py-2 text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 rounded-xl transition-colors border border-red-200 cursor-pointer disabled:opacity-60"
                    >
                      <XCircle className="h-4 w-4" />
                      Rechazar
                    </button>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => {
                        setActionError(null);
                        setPendingAction('approve');
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-teal-600 hover:bg-teal-700 rounded-xl transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      Aprobar y Crear Tratamiento
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-800 bg-white border border-slate-200 rounded-xl transition-colors cursor-pointer"
                >
                  Cerrar
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Portal aislado en document.body: garantiza exactamente 1 sola hoja al imprimir */}
      {typeof document !== 'undefined' &&
        createPortal(
          <div className="patient-doc-print-portal">{printableSheet}</div>,
          document.body
        )}
    </>
  );
};
