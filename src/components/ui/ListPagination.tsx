import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { LIST_PAGE_SIZE_OPTIONS, ListPageSize } from '../../utils/listSearch.ts';

export interface ListPaginationProps {
  currentPage: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  startIndex: number;
  endIndex: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: ListPageSize) => void;
  itemLabel?: string;
  className?: string;
}

/**
 * Paginación unificada por páginas (25 o 50 por vista) para listados con volumen.
 */
export const ListPagination: React.FC<ListPaginationProps> = ({
  currentPage,
  totalPages,
  totalItems,
  pageSize,
  startIndex,
  endIndex,
  onPageChange,
  onPageSizeChange,
  itemLabel = 'registros',
  className = '',
}) => {
  if (totalItems === 0) return null;

  return (
    <div
      className={`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 px-3.5 py-2.5 bg-[#F8F7F4] border border-[#E6E2D9] rounded-xl text-xs text-[#525755] ${className}`}
    >
      <div className="flex items-center justify-between sm:justify-start gap-3 flex-wrap">
        <span className="tabular-nums">
          Mostrando{' '}
          <strong className="text-[#1C1F1E]">
            {startIndex.toLocaleString('es-PY')}–{endIndex.toLocaleString('es-PY')}
          </strong>{' '}
          de <strong className="text-[#1C1F1E]">{totalItems.toLocaleString('es-PY')}</strong> {itemLabel}
        </span>

        <label className="inline-flex items-center gap-1.5 text-[#525755]">
          <span className="text-[11px] font-medium">Por vista:</span>
          <select
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value) as ListPageSize)}
            aria-label="Registros por página"
            className="text-base sm:text-xs font-semibold tabular-nums bg-white border border-[#D8D3C8] rounded-lg px-2 py-1 min-h-[40px] sm:min-h-[30px] text-[#1C1F1E] focus:outline-none focus:border-[#0F5C63] focus:ring-2 focus:ring-[#0F5C63]/20"
          >
            {LIST_PAGE_SIZE_OPTIONS.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex items-center justify-between sm:justify-end gap-2">
        <button
          type="button"
          disabled={currentPage <= 1}
          onClick={() => onPageChange(currentPage - 1)}
          className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[44px] sm:min-h-[32px] bg-white hover:bg-[#F3F1EC] disabled:opacity-45 disabled:pointer-events-none border border-[#D8D3C8] rounded-lg font-semibold text-[#1C1F1E] transition-colors cursor-pointer"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          <span>Anterior</span>
        </button>

        <span className="px-2 font-semibold text-[#1C1F1E] tabular-nums whitespace-nowrap">
          Página {currentPage} de {totalPages}
        </span>

        <button
          type="button"
          disabled={currentPage >= totalPages}
          onClick={() => onPageChange(currentPage + 1)}
          className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[44px] sm:min-h-[32px] bg-white hover:bg-[#F3F1EC] disabled:opacity-45 disabled:pointer-events-none border border-[#D8D3C8] rounded-lg font-semibold text-[#1C1F1E] transition-colors cursor-pointer"
        >
          <span>Siguiente</span>
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
};
