import React, { useState } from 'react';
import { Search, X, SlidersHorizontal, ArrowUpDown, RotateCcw } from 'lucide-react';

export interface ListFilterOption {
  value: string;
  label: string;
}

export interface ListFilterSelectConfig {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: ListFilterOption[];
  allValue?: string;
}

export interface ListDateRangeConfig {
  from: string;
  to: string;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  fromLabel?: string;
  toLabel?: string;
}

export interface ListSortConfig {
  value: string;
  onChange: (value: string) => void;
  options: ListFilterOption[];
  label?: string;
}

export interface ListFilterBarProps {
  searchValue: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder?: string;
  filters?: ListFilterSelectConfig[];
  dateRange?: ListDateRangeConfig;
  sort?: ListSortConfig;
  filteredCount: number;
  totalCount: number;
  itemLabel?: string;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
  extraActions?: React.ReactNode;
  compact?: boolean;
  className?: string;
}

/**
 * Barra única reutilizable para todos los listados del sistema:
 * búsqueda instantánea sin tildes/mayúsculas, filtros configurables,
 * rango de fechas, ordenamiento, contador ("12 de 340") y "Limpiar filtros".
 */
export const ListFilterBar: React.FC<ListFilterBarProps> = ({
  searchValue,
  onSearchChange,
  searchPlaceholder = 'Buscar...',
  filters = [],
  dateRange,
  sort,
  filteredCount,
  totalCount,
  itemLabel,
  hasActiveFilters,
  onClearFilters,
  extraActions,
  compact = false,
  className = '',
}) => {
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const hasSecondaryControls = filters.length > 0 || Boolean(dateRange) || Boolean(sort);

  const activeSecondaryCount =
    filters.reduce((acc, f) => {
      const defaultVal = f.allValue ?? 'ALL';
      return acc + (f.value && f.value !== defaultVal ? 1 : 0);
    }, 0) +
    (dateRange?.from ? 1 : 0) +
    (dateRange?.to ? 1 : 0);

  return (
    <div
      className={`bg-white border border-[#E6E2D9] rounded-xl ${
        compact ? 'p-2.5 space-y-2' : 'p-3 sm:p-3.5 space-y-2.5'
      } ${className}`}
    >
      {/* Fila principal: buscador + botón filtros móvil + contador + limpiar */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
        <div className="relative flex-1 min-w-0">
          <Search
            className="h-4 w-4 text-[#6B706D] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchValue}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            className={`w-full text-base sm:text-xs bg-[#F8F7F4] focus:bg-white border border-[#D8D3C8] rounded-lg pl-9 pr-9 text-[#1C1F1E] placeholder:text-[#6B706D] focus:outline-none focus:border-[#0F5C63] focus:ring-2 focus:ring-[#0F5C63]/20 transition-colors ${
              compact ? 'py-2 sm:py-1.5 min-h-[42px] sm:min-h-[34px]' : 'py-2.5 sm:py-2 min-h-[44px] sm:min-h-[38px]'
            }`}
          />
          {searchValue && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Limpiar búsqueda"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-[#6B706D] hover:text-[#1C1F1E] rounded-md cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0 flex-wrap">
          {/* Toggle filtros secundarios solo en móvil */}
          {hasSecondaryControls && (
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              aria-expanded={mobileFiltersOpen}
              className={`sm:hidden inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                mobileFiltersOpen || activeSecondaryCount > 0
                  ? 'bg-[#0F5C63]/10 border-[#0F5C63]/40 text-[#0F5C63]'
                  : 'bg-[#F8F7F4] border-[#D8D3C8] text-[#1C1F1E]'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Filtros</span>
              {activeSecondaryCount > 0 && (
                <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#0F5C63] text-white rounded tabular-nums">
                  {activeSecondaryCount}
                </span>
              )}
            </button>
          )}

          {/* Contador de resultados ("12 de 340") */}
          <div className="text-xs text-[#525755] font-medium tabular-nums whitespace-nowrap px-1">
            <span className="font-bold text-[#1C1F1E]">{filteredCount.toLocaleString('es-PY')}</span>
            <span className="mx-1 text-[#6B706D]">de</span>
            <span>{totalCount.toLocaleString('es-PY')}</span>
            {itemLabel ? <span className="ml-1 text-[#6B706D]">{itemLabel}</span> : null}
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={onClearFilters}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[40px] sm:min-h-[34px] text-xs font-semibold text-[#0F5C63] bg-[#0F5C63]/5 hover:bg-[#0F5C63]/12 border border-[#0F5C63]/25 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Limpiar filtros</span>
            </button>
          )}

          {extraActions}
        </div>
      </div>

      {/* Fila secundaria: filtros desplegables, rango de fechas y orden */}
      {hasSecondaryControls && (
        <div
          className={`${
            mobileFiltersOpen ? 'grid' : 'hidden sm:flex'
          } grid-cols-1 sm:flex-wrap sm:items-end gap-2 pt-2 border-t border-[#EFECE5]`}
        >
          {filters.map((filter) => (
            <div key={filter.id} className="flex flex-col gap-1 sm:min-w-[155px] sm:max-w-[230px] flex-1 sm:flex-initial">
              <label
                htmlFor={`list-filter-${filter.id}`}
                className="text-[10px] font-semibold uppercase tracking-wider text-[#6B706D]"
              >
                {filter.label}
              </label>
              <select
                id={`list-filter-${filter.id}`}
                value={filter.value}
                onChange={(e) => filter.onChange(e.target.value)}
                className="w-full text-base sm:text-xs bg-[#F8F7F4] hover:bg-white border border-[#D8D3C8] rounded-lg px-2.5 py-2 sm:py-1.5 min-h-[44px] sm:min-h-[34px] text-[#1C1F1E] font-medium focus:outline-none focus:border-[#0F5C63] focus:ring-2 focus:ring-[#0F5C63]/20"
              >
                {filter.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          ))}

          {dateRange && (
            <div className="grid grid-cols-2 sm:flex sm:items-end gap-2">
              <div className="flex flex-col gap-1">
                <label className="text-[10px] font-semibold uppercase tracking-wider text-[#6B706D]">
                  {dateRange.fromLabel || 'Desde'}
                </label>
                <input
                  type="date"
                  value={dateRange.from}
                  onChange={(e) => dateRange.onFromChange(e.target.value)}
                  className="w-full text-base sm:text-xs tabular-nums bg-[#F8F7F4] hover:bg-white border border-[#D8D3C8] rounded-lg px-2.5 py-2 sm:py-1.5 min-h-[44px] sm:min-h-[34px] text-[#1C1F1E] focus:outline-none focus:border-[#0F5C63] focus:ring-2 focus:ring-[#0F5C63]/20"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-[10px] font-semibold uppercase tracking-wider text-[#6B706D]">
                  {dateRange.toLabel || 'Hasta'}
                </label>
                <input
                  type="date"
                  value={dateRange.to}
                  onChange={(e) => dateRange.onToChange(e.target.value)}
                  className="w-full text-base sm:text-xs tabular-nums bg-[#F8F7F4] hover:bg-white border border-[#D8D3C8] rounded-lg px-2.5 py-2 sm:py-1.5 min-h-[44px] sm:min-h-[34px] text-[#1C1F1E] focus:outline-none focus:border-[#0F5C63] focus:ring-2 focus:ring-[#0F5C63]/20"
                />
              </div>
            </div>
          )}

          {sort && sort.options.length > 0 && (
            <div className="flex flex-col gap-1 sm:ml-auto sm:min-w-[175px]">
              <label className="text-[10px] font-semibold uppercase tracking-wider text-[#6B706D] inline-flex items-center gap-1">
                <ArrowUpDown className="h-3 w-3" />
                <span>{sort.label || 'Ordenar por'}</span>
              </label>
              <select
                value={sort.value}
                onChange={(e) => sort.onChange(e.target.value)}
                className="w-full text-base sm:text-xs bg-[#F8F7F4] hover:bg-white border border-[#D8D3C8] rounded-lg px-2.5 py-2 sm:py-1.5 min-h-[44px] sm:min-h-[34px] text-[#1C1F1E] font-medium focus:outline-none focus:border-[#0F5C63] focus:ring-2 focus:ring-[#0F5C63]/20"
              >
                {sort.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
