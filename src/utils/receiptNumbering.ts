/**
 * Generación determinista de numeración correlativa interna de Recibos de Pago
 * por sucursal: REC-<SUC4>-<SEQ6> (ej.: REC-0001-000001, REC-0002-000001).
 *
 * Reglas:
 * - Nunca utiliza formato fiscal de factura (001-001-XXXXXXX).
 * - Considera TODOS los pagos existentes (incluyendo ANULADO) para no reutilizar
 *   jamás un número anulado.
 * - Cada sucursal mantiene su propio prefijo determinista de 4 dígitos y contador.
 */

export const INTERNAL_RECEIPT_REGEX = /^REC-\d{4}-\d{6}$/;

function extractBranchDigits(branch: any): number | null {
  const code = String(branch?.code || '').trim();
  if (!code) return null;
  const matches = code.match(/\d+/g);
  if (!matches || matches.length === 0) return null;
  const parsed = parseInt(matches[matches.length - 1], 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 9999) return null;
  return parsed;
}

export function resolveBranchReceiptCode(
  branches: any[],
  branchId?: string | null,
  organizationId?: string | null
): string {
  const list = (Array.isArray(branches) ? branches : [])
    .filter((b) => b && (!organizationId || !b.organizationId || b.organizationId === organizationId))
    .slice()
    .sort((a, b) => {
      const aTime = a?.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bTime = b?.createdAt ? new Date(b.createdAt).getTime() : 0;
      if (aTime !== bTime) return aTime - bTime;
      return String(a?.id || '').localeCompare(String(b?.id || ''));
    });

  if (!branchId || list.length === 0) {
    return '0001';
  }

  // Asignación determinista garantizando unicidad por sucursal dentro de la organización
  const assigned = new Map<string, string>();
  const usedCodes = new Set<string>();

  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    const fromCode = extractBranchDigits(b);
    let candidateNum = fromCode ?? i + 1;
    let candidate = String(candidateNum).padStart(4, '0');
    while (usedCodes.has(candidate)) {
      candidateNum += 1;
      candidate = String(candidateNum).padStart(4, '0');
    }
    usedCodes.add(candidate);
    assigned.set(String(b.id), candidate);
  }

  return assigned.get(String(branchId)) || '0001';
}

export function formatInternalReceiptNumber(branchCode4: string, sequence: number): string {
  const safeCode = /^\d{4}$/.test(branchCode4) ? branchCode4 : '0001';
  const safeSeq = Math.max(1, Math.floor(Number(sequence) || 1));
  return `REC-${safeCode}-${String(safeSeq).padStart(6, '0')}`;
}

export function getMaxBranchReceiptSequence(params: {
  payments: any[];
  organizationId?: string | null;
  branchId?: string | null;
  branchCode4: string;
  persistedSequence?: number;
}): number {
  const { payments, organizationId, branchId, branchCode4, persistedSequence = 0 } = params;
  let maxSeq = Math.max(0, Math.floor(Number(persistedSequence) || 0));
  const prefixPattern = new RegExp(`^REC-${branchCode4}-(\\d+)$`);

  for (const p of Array.isArray(payments) ? payments : []) {
    if (!p) continue;
    if (organizationId && p.organizationId && p.organizationId !== organizationId) continue;
    // Evaluamos TODOS los pagos (activos y ANULADOS) que correspondan a esta sucursal o prefijo
    if (branchId && p.branchId && p.branchId !== branchId) {
      // Si el recibo ya usa el mismo prefijo exacto en esta org, también lo contemplamos para evitar colisión
      const rec = String(p.receiptNumber || '').trim();
      const crossMatch = rec.match(prefixPattern);
      if (crossMatch && crossMatch[1]) {
        const num = parseInt(crossMatch[1], 10);
        if (!Number.isNaN(num) && num > maxSeq) maxSeq = num;
      }
      continue;
    }

    const rec = String(p.receiptNumber || '').trim();
    const match = rec.match(prefixPattern);
    if (match && match[1]) {
      const num = parseInt(match[1], 10);
      if (!Number.isNaN(num) && num > maxSeq) {
        maxSeq = num;
      }
    }
  }

  return maxSeq;
}

export function computeNextBranchReceipt(params: {
  payments: any[];
  branches: any[];
  organizationId?: string | null;
  branchId?: string | null;
  persistedSequence?: number;
}): { receiptNumber: string; branchCode4: string; nextSequence: number } {
  const branchCode4 = resolveBranchReceiptCode(
    params.branches,
    params.branchId,
    params.organizationId
  );

  const existingNumbers = new Set(
    (Array.isArray(params.payments) ? params.payments : [])
      .filter((p) => !params.organizationId || !p?.organizationId || p.organizationId === params.organizationId)
      .map((p) => String(p?.receiptNumber || '').trim())
      .filter(Boolean)
  );

  let nextSequence =
    getMaxBranchReceiptSequence({
      payments: params.payments,
      organizationId: params.organizationId,
      branchId: params.branchId,
      branchCode4,
      persistedSequence: params.persistedSequence,
    }) + 1;

  let candidate = formatInternalReceiptNumber(branchCode4, nextSequence);
  while (existingNumbers.has(candidate)) {
    nextSequence += 1;
    candidate = formatInternalReceiptNumber(branchCode4, nextSequence);
  }

  return {
    receiptNumber: candidate,
    branchCode4,
    nextSequence,
  };
}
