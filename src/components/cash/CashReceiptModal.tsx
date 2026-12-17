import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { dbStore } from '../../db/inMemoryStore.ts';
import { X, Printer, Download, MessageCircle, Copy, Check } from 'lucide-react';
import { hasTreatmentAgreedTotal } from '../../utils/orthodonticsPlan.ts';
import {
  buildPatientReceiptDTO,
  buildWhatsAppMessage,
  buildWhatsAppUrl,
} from '../../utils/patientDocumentSanitizer.ts';
import {
  downloadPatientReceiptPdf,
  ReceiptPdfFormat,
} from '../../utils/patientDocumentPdf.ts';
import {
  buildCleanPrintDocumentTitle,
  printCleanDocument,
} from '../../utils/cleanPrint.ts';

interface CashReceiptModalProps {
  paymentId: string | null;
  onClose: () => void;
}

export const CashReceiptModal: React.FC<CashReceiptModalProps> = ({ paymentId, onClose }) => {
  const [copied, setCopied] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [receiptFormat, setReceiptFormat] = useState<ReceiptPdfFormat>('A5');

  useEffect(() => {
    if (!paymentId) return;
    document.body.classList.add('has-patient-doc-print-portal');
    return () => {
      document.body.classList.remove('has-patient-doc-print-portal');
    };
  }, [paymentId]);

  // Regla @page con margin: 0mm para suprimir URL, fecha, título y 1/1 del navegador al imprimir
  useEffect(() => {
    if (!paymentId || typeof document === 'undefined') return;
    const styleEl = document.createElement('style');
    styleEl.setAttribute('data-odontopro-receipt-page', 'true');
    styleEl.textContent =
      receiptFormat === 'TICKET_80MM'
        ? '@media print { @page { size: 80mm auto; margin: 0mm !important; } }'
        : '@media print { @page { size: auto; margin: 0mm !important; } }';
    document.head.appendChild(styleEl);
    return () => {
      styleEl.remove();
    };
  }, [paymentId, receiptFormat]);

  if (!paymentId) return null;

  const payment = dbStore.getPayments().find((p) => p.id === paymentId) as any;
  if (!payment) return null;

  const patient = dbStore.getPatients().find((p) => p.id === payment.patientId);
  const branch = dbStore.getBranches().find((b) => b.id === payment.branchId);
  const treatment = payment.treatmentId
    ? dbStore.getTreatments().find((t) => t.id === payment.treatmentId)
    : null;
  const organization = dbStore.getOrganization();
  const orgLogoUrl = (organization as any)?.logoUrl || null;

  // DTO público estrictamente sanitizado (sin razón social personal, PAC-XXXX, TRA-XXXX, ni Atendido por)
  const receiptDTO = buildPatientReceiptDTO({
    payment,
    patient,
    branch,
    organization,
    treatment,
    hasAgreedTreatmentTotal: treatment ? hasTreatmentAgreedTotal(treatment) : false,
  });

  const whatsappText = buildWhatsAppMessage(receiptDTO);
  const whatsappHref = buildWhatsAppUrl(receiptDTO);

  const handleDownloadPdf = () => {
    if (isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    try {
      downloadPatientReceiptPdf(receiptDTO, {
        format: receiptFormat,
        logoDataUrl: orgLogoUrl,
      });
    } finally {
      window.setTimeout(() => setIsDownloadingPdf(false), 250);
    }
  };

  const handlePrint = () => {
    printCleanDocument({
      title: buildCleanPrintDocumentTitle(
        'Recibo',
        receiptDTO.receiptNumber,
        receiptDTO.clinicCommercialName
      ),
      pageSize: receiptFormat === 'TICKET_80MM' ? '80mm auto' : 'auto',
    });
  };

  const handleCopyText = async () => {
    try {
      await navigator.clipboard.writeText(whatsappText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Sin acción si el portapapeles no está disponible
    }
  };

  const printableSheetA5 = (
    <div className="p-6 sm:p-8 print:p-0 space-y-5 text-slate-800 bg-white">
      {/* Header: Nombre comercial, dirección limpia y teléfono/WhatsApp */}
      <div className="border-b-2 border-slate-900 pb-4 flex flex-col sm:flex-row print:flex-row sm:items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          {orgLogoUrl && (
            <img
              src={orgLogoUrl}
              alt={receiptDTO.clinicCommercialName}
              className="max-h-12 w-auto object-contain shrink-0"
            />
          )}
          <div>
            <h2 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">
              {receiptDTO.clinicCommercialName}
            </h2>
            <div className="text-[11px] text-slate-500 mt-1 space-y-0.5">
              {receiptDTO.clinicAddress && <p>{receiptDTO.clinicAddress}</p>}
              {receiptDTO.clinicContactLine && <p>{receiptDTO.clinicContactLine}</p>}
            </div>
          </div>
        </div>

        <div className="sm:text-right shrink-0">
          <div className="bg-slate-50 border border-slate-300 p-2.5 rounded-xl text-left">
            <span className="block text-[10px] font-bold text-slate-600 uppercase tracking-wider">
              RECIBO DE PAGO
            </span>
            <span className="block text-sm font-black font-mono text-teal-800 mt-0.5 tabular-nums">
              {receiptDTO.receiptNumber}
            </span>
            <span className="block text-[10px] text-slate-500 mt-0.5 tabular-nums">
              Fecha: {receiptDTO.dateTimeLabel}
            </span>
          </div>
        </div>
      </div>

      {/* Amount Block */}
      <div
        className={`p-3.5 rounded-xl border space-y-1.5 ${
          receiptDTO.isAnnulled
            ? 'bg-rose-50 border-rose-300 text-rose-800'
            : 'bg-teal-50 border-teal-200'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <span
              className={`text-xs font-bold uppercase block ${
                receiptDTO.isAnnulled ? 'text-rose-900' : 'text-teal-900'
              }`}
            >
              {receiptDTO.isAnnulled
                ? 'RECIBO ANULADO — VALOR REVERTIDO'
                : 'Monto abonado en Guaraníes:'}
            </span>
            {receiptDTO.isAnnulled && receiptDTO.annulledReason && (
              <span className="text-[11px] font-medium text-rose-700 italic block mt-0.5">
                Motivo: "{receiptDTO.annulledReason}"
              </span>
            )}
          </div>
          <span
            className={`text-lg font-black font-mono shrink-0 tabular-nums ${
              receiptDTO.isAnnulled ? 'text-rose-700 line-through' : 'text-teal-800'
            }`}
          >
            ₲ {receiptDTO.amountFormatted}
          </span>
        </div>

        <div
          className={`text-[11px] font-semibold border-t pt-1.5 ${
            receiptDTO.isAnnulled
              ? 'border-rose-200 text-rose-700 line-through'
              : 'border-teal-200/70 text-teal-900'
          }`}
        >
          Son: {receiptDTO.amountInWords}
        </div>
      </div>

      {/* Public Content Details */}
      <div className="space-y-2.5 text-xs">
        <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
          <span className="font-semibold text-slate-500">Paciente:</span>
          <span className="col-span-2 font-bold text-slate-900">
            {receiptDTO.patientName}
          </span>
        </div>

        {receiptDTO.patientDocument && (
          <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
            <span className="font-semibold text-slate-500">C.I. / RUC:</span>
            <span className="col-span-2 font-bold text-slate-800 tabular-nums">
              {receiptDTO.patientDocument}
            </span>
          </div>
        )}

        <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
          <span className="font-semibold text-slate-500">En concepto de:</span>
          <span className="col-span-2 font-medium text-slate-800">
            {receiptDTO.concept}
            {receiptDTO.installmentSummary && (
              <span className="block text-[11px] text-slate-500 mt-1 tabular-nums">
                Aplicación: {receiptDTO.installmentSummary}
              </span>
            )}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
          <span className="font-semibold text-slate-500">Medio de pago:</span>
          <span className="col-span-2 font-bold text-teal-700">
            {receiptDTO.paymentMethodLabel}
          </span>
        </div>

        {receiptDTO.pendingBalance !== null && receiptDTO.pendingBalance > 0 && (
          <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
            <span className="font-semibold text-slate-500">Saldo pendiente:</span>
            <span className="col-span-2 font-mono font-bold text-amber-700 tabular-nums">
              ₲ {receiptDTO.pendingBalanceFormatted}
            </span>
          </div>
        )}

        {receiptDTO.externalInvoiceRef && (
          <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
            <span className="font-semibold text-slate-500">Factura externa ref.:</span>
            <span className="col-span-2 font-mono text-slate-700 tabular-nums">
              {receiptDTO.externalInvoiceRef}
            </span>
          </div>
        )}

        {receiptDTO.observation && (
          <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
            <span className="font-semibold text-slate-500">Observación:</span>
            <span className="col-span-2 text-slate-800 whitespace-pre-line">
              {receiptDTO.observation}
            </span>
          </div>
        )}
      </div>

      {/* Clean Signatures (sin exponer nombre completo del funcionario) */}
      <div className="grid grid-cols-2 gap-8 pt-6 border-t border-slate-200 text-center text-xs print-avoid-break">
        <div>
          <div className="border-t border-dashed border-slate-400 w-36 mx-auto mb-1"></div>
          <p className="font-bold text-slate-800">Administración / Caja</p>
          <p className="text-[10px] text-slate-500">{receiptDTO.clinicCommercialName}</p>
        </div>
        <div>
          <div className="border-t border-dashed border-slate-400 w-36 mx-auto mb-1"></div>
          <p className="font-bold text-slate-800">Firma del Pagador</p>
          <p className="text-[10px] text-slate-500">
            {receiptDTO.patientDocument ? `C.I. ${receiptDTO.patientDocument}` : receiptDTO.patientName}
          </p>
        </div>
      </div>

      {/* Non-Fiscal Disclaimer */}
      <div className="pt-3 border-t border-slate-200 text-center">
        <p className="text-[11px] font-semibold text-slate-600">
          {receiptDTO.disclaimer}
        </p>
      </div>
    </div>
  );

  const printableTicket80mm = (
    <div className="bg-white text-[#111827] space-y-2.5 text-[10px] leading-snug">
      <div className="text-center border-b border-[#1F2937] pb-2 space-y-0.5">
        {orgLogoUrl && (
          <img
            src={orgLogoUrl}
            alt={receiptDTO.clinicCommercialName}
            className="max-h-10 w-auto mx-auto mb-1 object-contain"
          />
        )}
        <div className="text-xs font-bold uppercase">{receiptDTO.clinicCommercialName}</div>
        {receiptDTO.clinicAddress && (
          <div className="text-[9px] text-[#4B5563]">{receiptDTO.clinicAddress}</div>
        )}
        {receiptDTO.clinicContactLine && (
          <div className="text-[9px] text-[#4B5563]">{receiptDTO.clinicContactLine}</div>
        )}
      </div>

      <div className="text-center border-b border-[#D1D5DB] pb-2">
        <div className="font-bold uppercase">
          {receiptDTO.isAnnulled ? 'RECIBO ANULADO' : 'RECIBO DE PAGO'}
        </div>
        <div className="font-mono font-bold text-xs tabular-nums">{receiptDTO.receiptNumber}</div>
        <div className="text-[9px] text-[#4B5563] tabular-nums">{receiptDTO.dateTimeLabel}</div>
      </div>

      <div className="text-center border-b border-[#D1D5DB] pb-2">
        <div className="text-sm font-black font-mono tabular-nums">
          ₲ {receiptDTO.amountFormatted}
        </div>
        <div className="text-[9px] italic text-[#4B5563]">Son: {receiptDTO.amountInWords}</div>
      </div>

      <div className="space-y-1.5 border-b border-[#D1D5DB] pb-2">
        <div>
          <span className="font-semibold text-[#4B5563]">Paciente: </span>
          <span className="font-bold">{receiptDTO.patientName}</span>
        </div>
        {receiptDTO.patientDocument && (
          <div>
            <span className="font-semibold text-[#4B5563]">C.I. / RUC: </span>
            <span className="tabular-nums">{receiptDTO.patientDocument}</span>
          </div>
        )}
        <div>
          <span className="font-semibold text-[#4B5563]">Concepto: </span>
          <span>{receiptDTO.concept}</span>
        </div>
        <div>
          <span className="font-semibold text-[#4B5563]">Medio de pago: </span>
          <span>{receiptDTO.paymentMethodLabel}</span>
        </div>
        {receiptDTO.pendingBalance !== null && receiptDTO.pendingBalance > 0 && (
          <div>
            <span className="font-semibold text-[#4B5563]">Saldo pendiente: </span>
            <span className="font-bold tabular-nums">₲ {receiptDTO.pendingBalanceFormatted}</span>
          </div>
        )}
        {receiptDTO.observation && (
          <div>
            <span className="font-semibold text-[#4B5563]">Observación: </span>
            <span className="whitespace-pre-line">{receiptDTO.observation}</span>
          </div>
        )}
      </div>

      <div className="pt-5 text-center space-y-1">
        <div className="border-t border-dashed border-[#4B5563] w-36 mx-auto"></div>
        <div className="text-[9px] text-[#4B5563]">Firma / Conformidad</div>
        <p className="text-[8.5px] italic text-[#4B5563] pt-1">{receiptDTO.disclaimer}</p>
      </div>
    </div>
  );

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 overflow-y-auto print:hidden">
        <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-xl w-full my-6 overflow-hidden">
          {/* Actions Bar (Hidden on Print) */}
          <div className="no-print px-4 sm:px-6 py-3 bg-slate-800 text-white flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
                Recibo
              </span>
              <span className="text-xs font-mono font-bold text-teal-300 truncate tabular-nums">
                {receiptDTO.receiptNumber}
              </span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {/* Selector rápido de formato PDF / Impresión: A5 por defecto o Ticket 80mm */}
              <div
                className="inline-flex items-center rounded-lg bg-slate-900/80 p-0.5 border border-slate-700"
                role="group"
                aria-label="Formato de recibo"
              >
                <button
                  type="button"
                  onClick={() => setReceiptFormat('A5')}
                  className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer ${
                    receiptFormat === 'A5'
                      ? 'bg-white text-slate-900'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  A5
                </button>
                <button
                  type="button"
                  onClick={() => setReceiptFormat('TICKET_80MM')}
                  className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors cursor-pointer ${
                    receiptFormat === 'TICKET_80MM'
                      ? 'bg-white text-slate-900'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  80mm
                </button>
              </div>

              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <MessageCircle className="h-3.5 w-3.5" />
                WhatsApp
              </a>
              <button
                type="button"
                onClick={handleCopyText}
                title="Copiar texto del recibo"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-slate-700 hover:bg-slate-600 text-slate-100 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">{copied ? 'Copiado' : 'Copiar'}</span>
              </button>
              <button
                type="button"
                disabled={isDownloadingPdf}
                onClick={handleDownloadPdf}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-teal-600 hover:bg-teal-500 text-white rounded-lg transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                {isDownloadingPdf
                  ? 'Generando...'
                  : `PDF ${receiptFormat === 'TICKET_80MM' ? '80mm' : 'A5'}`}
              </button>
              <button
                type="button"
                onClick={handlePrint}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-slate-700 hover:bg-slate-600 text-white rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Printer className="h-3.5 w-3.5" />
                Imprimir
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Cerrar recibo"
                className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-700 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Printable Receipt Paper preview on screen (Solo DTO público) */}
          {printableSheetA5}

          {/* Footer (Hidden on Print) */}
          <div className="no-print px-6 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500">
              Impresión/PDF ahorro de tinta:{' '}
              <strong className="text-slate-700">
                {receiptFormat === 'TICKET_80MM' ? 'Ticket térmico 80mm' : 'Media hoja A5'}
              </strong>
            </span>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-xl cursor-pointer"
            >
              Cerrar
            </button>
          </div>
        </div>
      </div>

      {/* Portal aislado en document.body: garantiza exactamente 1 sola hoja monocroma ahorro de tinta */}
      {typeof document !== 'undefined' &&
        createPortal(
          <div
            className={`printable-document patient-doc-print-portal ${
              receiptFormat === 'TICKET_80MM'
                ? 'patient-doc-print-portal--80mm'
                : 'patient-doc-print-portal--a5'
            }`}
          >
            {receiptFormat === 'TICKET_80MM' ? printableTicket80mm : printableSheetA5}
          </div>,
          document.body
        )}
    </>
  );
};
