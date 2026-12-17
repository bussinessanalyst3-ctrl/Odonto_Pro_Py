/**
 * Utilidad centralizada de impresión limpia (OdontoPro).
 *
 * Garantías:
 * 1. Reemplaza temporalmente `document.title` por un identificador limpio del documento
 *    (ej. `Recibo_REC-0001-000017`, `Presupuesto_PRE-2026-0143` o el nombre comercial de la clínica),
 *    evitando que el navegador exponga "OdontoPro" ni la razón social personal en el encabezado o nombre de archivo PDF.
 * 2. Restaura el título original automáticamente en `afterprint` (con respaldo por temporizador).
 * 3. Refuerza `@page { size: auto; margin: 0mm; }` (o `size: 80mm auto; margin: 0mm;` en ticket térmico)
 *    para eliminar la URL inferior (`onrender.com`), el contador `1/1`, la fecha y el título del navegador
 *    en Chrome, Edge y Safari.
 */

export interface CleanPrintOptions {
  /** Título limpio temporal del documento (ej. "Recibo_REC-0001-000017" o nombre comercial de la clínica). */
  title: string;
  /** Formato de página CSS opcional (por defecto 'auto' con margin: 0mm). */
  pageSize?: 'auto' | 'A4 portrait' | '80mm auto';
  /** Callback opcional a ejecutar cuando finaliza la impresión (afterprint). */
  onAfterPrint?: () => void;
}

/**
 * Sanitiza un título de documento para `document.title` / nombre sugerido de archivo PDF,
 * eliminando caracteres inválidos y asegurando que nunca exponga "OdontoPro".
 */
export function buildCleanPrintDocumentTitle(
  prefix: string,
  identifier?: string | null,
  fallbackCommercialName?: string | null
): string {
  const safePrefix = String(prefix || '')
    .trim()
    .replace(/OdontoPro/gi, '')
    .replace(/[^\p{L}\p{N}_\- ]+/gu, '')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '');

  const safeId = String(identifier || '')
    .trim()
    .replace(/[^\p{L}\p{N}_\-]+/gu, '_')
    .replace(/^_+|_+$/g, '');

  if (safePrefix && safeId) {
    return `${safePrefix}_${safeId}`;
  }
  if (safeId) return safeId;
  if (safePrefix) return safePrefix;

  const safeClinic = String(fallbackCommercialName || '')
    .trim()
    .replace(/OdontoPro/gi, '')
    .replace(/[^\p{L}\p{N}_\- ]+/gu, '')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '');

  return safeClinic || 'Documento_Clinico';
}

export function printCleanDocument(options: CleanPrintOptions): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const previousTitle = document.title;
  const cleanTitle = String(options.title || '').trim() || 'Documento_Clinico';
  const pageSize = options.pageSize || 'auto';

  let dynamicStyleEl: HTMLStyleElement | null = null;
  let restored = false;

  const cleanup = () => {
    if (restored) return;
    restored = true;
    document.title = previousTitle;
    if (dynamicStyleEl && dynamicStyleEl.parentNode) {
      dynamicStyleEl.parentNode.removeChild(dynamicStyleEl);
    }
    window.removeEventListener('afterprint', cleanup);
    if (options.onAfterPrint) {
      options.onAfterPrint();
    }
  };

  try {
    document.title = cleanTitle;

    dynamicStyleEl = document.createElement('style');
    dynamicStyleEl.setAttribute('data-clean-print-page', 'true');
    dynamicStyleEl.textContent = `@media print { @page { size: ${pageSize}; margin: 0mm !important; } }`;
    document.head.appendChild(dynamicStyleEl);

    window.addEventListener('afterprint', cleanup, { once: true });
    window.print();
  } finally {
    // Respaldo para navegadores que no disparan afterprint o cuando se cancela rápidamente
    window.setTimeout(cleanup, 1500);
  }
}
