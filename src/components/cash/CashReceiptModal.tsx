import React, { useState } from 'react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { X, Printer, MessageCircle, Copy, Check } from 'lucide-react';
import { resolveOrganizationLegalName } from '../../config/appBrand.ts';
import {
  buildReceiptWhatsAppText,
  formatPaymentMethodLabel,
  INTERNAL_RECEIPT_DISCLAIMER,
  numberToWordsPYG,
} from '../../utils/numberToWordsPYG.ts';
import { hasTreatmentAgreedTotal } from '../../utils/orthodonticsPlan.ts';

interface CashReceiptModalProps {
  paymentId: string | null;
  onClose: () => void;
}

function formatReceiptDateTime(value: string | Date | undefined): string {
  if (!value) return 'Sin fecha';
  try {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return 'Sin fecha';
    return d.toLocaleString('es-PY', {
      timeZone: 'America/Asuncion',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return 'Sin fecha';
  }
}

export const CashReceiptModal: React.FC<CashReceiptModalProps> = ({ paymentId, onClose }) => {
  const [copied, setCopied] = useState(false);

  if (!paymentId) return null;

  const payment = dbStore.getPayments().find((p) => p.id === paymentId) as any;
  if (!payment) return null;

  const patient = dbStore.getPatients().find((p) => p.id === payment.patientId);
  const branch = dbStore.getBranches().find((b) => b.id === payment.branchId);
  const cashier = dbStore.getUsers().find((u) => u.id === payment.receivedBy);
  const treatment = payment.treatmentId
    ? dbStore.getTreatments().find((t) => t.id === payment.treatmentId)
    : null;
  const linkedQuote = treatment?.quoteId
    ? dbStore.getQuotes().find((q) => q.id === treatment.quoteId)
    : null;
  const organization = dbStore.getOrganization();
  const orgLegalName = resolveOrganizationLegalName(organization);

  const isAnnulled = payment.status === 'ANULADO';
  const intAmount = Math.round(Number(payment.amount) || 0);
  const amountInWords = numberToWordsPYG(intAmount);
  const dateTimeLabel = formatReceiptDateTime(payment.createdAt);
  const paymentMethodLabel = formatPaymentMethodLabel(payment.paymentMethod);

  const patientFullName = patient
    ? `${patient.firstName || ''} ${patient.lastName || ''}`.trim()
    : 'Paciente registrado';
  const cashierFullName = cashier
    ? `${cashier.firstName || ''} ${cashier.lastName || ''}`.trim()
    : payment.historicalReceivedByName || 'Caja / Administración';

  const conceptText = (() => {
    const notes = String(payment.notes || '').trim();
    if (treatment?.title) {
      if (notes && notes.toLowerCase().includes(String(treatment.title).toLowerCase())) {
        return notes;
      }
      return notes ? `${treatment.title} — ${notes}` : treatment.title;
    }
    return notes || 'Pago de servicios y atención odontológica';
  })();

  const pendingBalance: number | null =
    !isAnnulled && treatment && hasTreatmentAgreedTotal(treatment)
      ? Math.max(0, Math.round(Number(treatment.balanceDue ?? 0)))
      : null;

  // Solo mostrar referencia externa explícita (nunca legacy invoiceNumber ficticio)
  const externalInvoiceRef = payment.externalInvoiceNumber
    ? String(payment.externalInvoiceNumber).trim()
    : '';

  const clinicPhone = branch?.phone || organization?.phone || '';
  const clinicEmail = organization?.email || '';
  const clinicAddress = branch?.address || organization?.address || '';
  const branchLabel = branch?.name
    ? `${branch.name}${branch.city ? ` (${branch.city})` : ''}`
    : '';

  const whatsappText = buildReceiptWhatsAppText({
    orgLegalName: orgLegalName || organization?.tradeName || '',
    taxId: organization?.taxId || '',
    clinicPhone,
    branchName: branchLabel,
    branchAddress: clinicAddress,
    receiptNumber: payment.receiptNumber,
    dateTimeLabel,
    patientName: patientFullName,
    patientCode: patient?.patientCode || null,
    patientDocument: patient?.documentNumber || '',
    treatmentCode: treatment?.treatmentCode || null,
    concept: conceptText,
    amount: intAmount,
    paymentMethod: payment.paymentMethod,
    pendingBalance,
    cashierName: cashierFullName,
    externalInvoiceNumber: externalInvoiceRef || null,
    isAnnulled,
    annulledReason: payment.annulledReason || null,
  });

  const cleanPhoneDigits = String(patient?.phone || '').replace(/\D/g, '');
  const whatsappHref = cleanPhoneDigits
    ? `https://wa.me/${cleanPhoneDigits}?text=${encodeURIComponent(whatsappText)}`
    : `https://wa.me/?text=${encodeURIComponent(whatsappText)}`;

  const handlePrint = () => {
    window.print();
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 overflow-y-auto print:p-0 print:bg-white">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-xl w-full my-6 overflow-hidden print:shadow-none print:border-none print:m-0 print:max-w-none">
        {/* Actions Bar (Hidden on Print) */}
        <div className="px-4 sm:px-6 py-3 bg-slate-800 text-white flex flex-wrap items-center justify-between gap-2 print:hidden">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
              Recibo de Pago
            </span>
            <span className="text-xs font-mono font-bold text-teal-300 truncate">
              {payment.receiptNumber}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg transition-colors shadow-xs"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              WhatsApp
            </a>
            <button
              type="button"
              onClick={handleCopyText}
              title="Copiar texto del recibo"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-slate-700 hover:bg-slate-600 text-slate-100 rounded-lg transition-colors"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{copied ? 'Copiado' : 'Copiar'}</span>
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-teal-600 hover:bg-teal-500 text-white rounded-lg transition-colors shadow-xs"
            >
              <Printer className="h-3.5 w-3.5" />
              Imprimir / PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-700"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Printable Receipt Paper */}
        <div className="p-6 sm:p-8 print:p-4 space-y-5 text-slate-800">
          {/* Header */}
          <div className="border-b-2 border-slate-900 pb-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
            <div>
              {orgLegalName && (
                <h2 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">
                  {orgLegalName}
                </h2>
              )}
              {organization?.tradeName &&
                organization.tradeName.trim().toLowerCase() !== orgLegalName.trim().toLowerCase() && (
                  <p className="text-xs font-semibold text-slate-600">{organization.tradeName}</p>
                )}
              <div className="text-[11px] text-slate-500 mt-1 space-y-0.5">
                {organization?.taxId && <p>RUC: {organization.taxId}</p>}
                {branchLabel && <p>Sucursal: {branchLabel}</p>}
                {clinicAddress && <p>Dirección: {clinicAddress}</p>}
                {(clinicPhone || clinicEmail) && (
                  <p>
                    {[clinicPhone ? `Tel.: ${clinicPhone}` : '', clinicEmail].filter(Boolean).join(' • ')}
                  </p>
                )}
              </div>
            </div>

            <div className="sm:text-right shrink-0">
              <div className="bg-slate-50 border border-slate-300 p-2.5 rounded-xl text-left">
                <span className="block text-[10px] font-bold text-slate-600 uppercase tracking-wider">
                  RECIBO DE PAGO
                </span>
                <span className="block text-sm font-black font-mono text-teal-800 mt-0.5">
                  {payment.receiptNumber}
                </span>
                <span className="block text-[10px] text-slate-500 mt-0.5">
                  Fecha y hora: {dateTimeLabel}
                </span>
              </div>
            </div>
          </div>

          {/* Amount Badge */}
          <div
            className={`p-3.5 rounded-xl border space-y-1.5 ${
              isAnnulled
                ? 'bg-rose-50 border-rose-300 text-rose-800'
                : 'bg-teal-50 border-teal-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <span
                  className={`text-xs font-bold uppercase block ${
                    isAnnulled ? 'text-rose-900' : 'text-teal-900'
                  }`}
                >
                  {isAnnulled ? 'RECIBO ANULADO — VALOR REVERTIDO' : 'Monto recibido en Guaraníes:'}
                </span>
                {isAnnulled && payment.annulledReason && (
                  <span className="text-[11px] font-medium text-rose-700 italic block mt-0.5">
                    Motivo: "{payment.annulledReason}"
                  </span>
                )}
              </div>
              <span
                className={`text-lg font-black font-mono shrink-0 ${
                  isAnnulled ? 'text-rose-700 line-through' : 'text-teal-800'
                }`}
              >
                ₲ {intAmount.toLocaleString('es-PY')}
              </span>
            </div>

            <div
              className={`text-[11px] font-semibold border-t pt-1.5 ${
                isAnnulled
                  ? 'border-rose-200 text-rose-700 line-through'
                  : 'border-teal-200/70 text-teal-900'
              }`}
            >
              Son: {amountInWords}
            </div>
          </div>

          {/* Content details */}
          <div className="space-y-2.5 text-xs">
            <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
              <span className="font-semibold text-slate-500">Paciente:</span>
              <span className="col-span-2 font-bold text-slate-900">
                {patientFullName}
                {patient?.patientCode && (
                  <span className="ml-1.5 font-mono text-[11px] font-semibold text-[#0F5C63] tabular-nums">
                    ({patient.patientCode})
                  </span>
                )}
              </span>
            </div>

            {patient?.documentNumber && (
              <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
                <span className="font-semibold text-slate-500">C.I. / RUC:</span>
                <span className="col-span-2 font-bold text-slate-800">{patient.documentNumber}</span>
              </div>
            )}

            <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
              <span className="font-semibold text-slate-500">En concepto de:</span>
              <span className="col-span-2 font-medium text-slate-800">
                {treatment?.treatmentCode && (
                  <span className="font-mono font-semibold text-[#0F5C63] tabular-nums mr-1.5">
                    [{treatment.treatmentCode}]
                  </span>
                )}
                {conceptText}
                {Array.isArray(payment.installmentAllocations) && payment.installmentAllocations.length > 1 && (
                  <span className="block text-[11px] text-slate-500 mt-1 tabular-nums">
                    Aplicación:{' '}
                    {payment.installmentAllocations
                      .map(
                        (a: any) =>
                          `Cuota ${a.installmentNumber}: ₲ ${Math.round(Number(a.appliedAmount || 0)).toLocaleString('es-PY')}`
                      )
                      .join(' · ')}
                  </span>
                )}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
              <span className="font-semibold text-slate-500">Medio de pago:</span>
              <span className="col-span-2 font-bold text-teal-700">{paymentMethodLabel}</span>
            </div>

            {pendingBalance !== null && (
              <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
                <span className="font-semibold text-slate-500">
                  {linkedQuote?.quoteNumber
                    ? `Saldo pendiente (${linkedQuote.quoteNumber}):`
                    : 'Saldo pendiente:'}
                </span>
                <span
                  className={`col-span-2 font-mono font-bold ${
                    pendingBalance > 0 ? 'text-amber-700' : 'text-emerald-700'
                  }`}
                >
                  {pendingBalance > 0
                    ? `₲ ${pendingBalance.toLocaleString('es-PY')}`
                    : '₲ 0 (Cancelado)'}
                </span>
              </div>
            )}

            {externalInvoiceRef && (
              <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
                <span className="font-semibold text-slate-500">Factura externa ref.:</span>
                <span className="col-span-2 font-mono text-slate-700">{externalInvoiceRef}</span>
              </div>
            )}

            <div className="grid grid-cols-3 gap-2 py-1.5 border-b border-slate-100">
              <span className="font-semibold text-slate-500">Responsable / Cajero:</span>
              <span className="col-span-2 font-medium text-slate-800">{cashierFullName}</span>
            </div>
          </div>

          {/* Signatures */}
          <div className="grid grid-cols-2 gap-8 pt-6 border-t border-slate-200 text-center text-xs">
            <div>
              <div className="border-t border-dashed border-slate-400 w-36 mx-auto mb-1"></div>
              <p className="font-bold text-slate-800">Caja / Recaudación</p>
              <p className="text-[10px] text-slate-500">{cashierFullName}</p>
            </div>
            <div>
              <div className="border-t border-dashed border-slate-400 w-36 mx-auto mb-1"></div>
              <p className="font-bold text-slate-800">Firma del Pagador</p>
              <p className="text-[10px] text-slate-500">
                {patient?.documentNumber ? `C.I. ${patient.documentNumber}` : patientFullName}
              </p>
            </div>
          </div>

          {/* Mandatory Non-Fiscal Internal Receipt Footer */}
          <div className="pt-3 border-t border-slate-200 text-center">
            <p className="text-[11px] font-semibold text-slate-600">
              {INTERNAL_RECEIPT_DISCLAIMER}
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end print:hidden">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-xl"
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
};
