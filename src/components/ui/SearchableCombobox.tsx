import React, { useState, useMemo, useEffect, useRef, useId, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Search, ChevronDown, X, Check, Clock } from 'lucide-react';
import {
  DEFAULT_COMBOBOX_MAX_RESULTS,
  SearchableComboboxOption,
  extractOptionCategories,
  filterComboboxOptions,
  prepareComboboxOptions,
} from '../../utils/comboboxSearch.ts';

export interface SearchableComboboxProps {
  value: string;
  onChange: (value: string, option?: SearchableComboboxOption) => void;
  options: SearchableComboboxOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  ariaLabel?: string;
  allowEmpty?: boolean;
  emptyOptionLabel?: string;
  showCategoryFilter?: boolean;
  recentIds?: string[];
  maxResults?: number;
  disabled?: boolean;
  required?: boolean;
  hasError?: boolean;
  compact?: boolean;
  minDropdownWidth?: number;
  mobileTitle?: string;
  className?: string;
}

export const SearchableCombobox: React.FC<SearchableComboboxProps> = ({
  value,
  onChange,
  options,
  placeholder = 'Seleccionar...',
  searchPlaceholder = 'Buscar...',
  emptyMessage = 'No se encontraron resultados. Revise la búsqueda o el filtro.',
  ariaLabel,
  allowEmpty = false,
  emptyOptionLabel = '-- Ninguno --',
  showCategoryFilter = false,
  recentIds,
  maxResults = DEFAULT_COMBOBOX_MAX_RESULTS,
  disabled = false,
  hasError = false,
  compact = false,
  minDropdownWidth = 320,
  mobileTitle,
  className = '',
}) => {
  const reactId = useId();
  const listboxId = `combobox-listbox-${reactId}`;

  const [isOpen, setIsOpen] = useState(false);
  const [rawQuery, setRawQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('TODAS');
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );
  const [panelStyle, setPanelStyle] = useState<React.CSSProperties>({});

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // Debounce corto para mantener respuesta fluida incluso con miles de pacientes
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(rawQuery);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [rawQuery]);

  // Pre-normalización memoizada una sola vez
  const preparedOptions = useMemo(
    () => prepareComboboxOptions(options, recentIds),
    [options, recentIds]
  );

  const categories = useMemo(
    () => (showCategoryFilter ? extractOptionCategories(options) : []),
    [showCategoryFilter, options]
  );

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value) || null,
    [options, value]
  );

  const filterResult = useMemo(
    () => filterComboboxOptions(preparedOptions, debouncedQuery, selectedCategory, maxResults),
    [preparedOptions, debouncedQuery, selectedCategory, maxResults]
  );

  // Opción vacía opcional visible al inicio cuando no se escribió búsqueda
  const showEmptyRow = allowEmpty && !debouncedQuery.trim() && selectedCategory === 'TODAS';
  const totalSelectableCount = filterResult.items.length + (showEmptyRow ? 1 : 0);

  const updateDesktopPosition = useCallback(() => {
    if (typeof window === 'undefined') return;
    const mobileNow = window.innerWidth < 640;
    setIsMobile(mobileNow);
    if (mobileNow || !triggerRef.current) return;

    const rect = triggerRef.current.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const desiredWidth = Math.min(viewportW - 24, Math.max(rect.width, minDropdownWidth));
    const left = Math.max(12, Math.min(rect.left, viewportW - desiredWidth - 12));

    const spaceBelow = viewportH - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUpward = spaceBelow < 280 && spaceAbove > spaceBelow;

    if (openUpward) {
      const maxH = Math.min(420, Math.max(200, spaceAbove));
      setPanelStyle({
        position: 'fixed',
        left,
        bottom: viewportH - rect.top + 4,
        width: desiredWidth,
        maxHeight: maxH,
      });
    } else {
      const maxH = Math.min(420, Math.max(200, spaceBelow));
      setPanelStyle({
        position: 'fixed',
        left,
        top: rect.bottom + 4,
        width: desiredWidth,
        maxHeight: maxH,
      });
    }
  }, [minDropdownWidth]);

  const closeDropdown = useCallback((returnFocus = false) => {
    setIsOpen(false);
    setRawQuery('');
    setDebouncedQuery('');
    setSelectedCategory('TODAS');
    setActiveIndex(0);
    if (returnFocus) {
      window.requestAnimationFrame(() => {
        triggerRef.current?.focus();
      });
    }
  }, []);

  const openDropdown = useCallback(() => {
    if (disabled) return;
    updateDesktopPosition();
    setIsOpen(true);
    setActiveIndex(0);
  }, [disabled, updateDesktopPosition]);

  // Al abrir, enfocar inmediatamente el buscador
  useEffect(() => {
    if (!isOpen) return;
    updateDesktopPosition();
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isOpen, updateDesktopPosition]);

  // Reposicionar al redimensionar o hacer scroll externo
  useEffect(() => {
    if (!isOpen) return;
    const handleResizeOrScroll = () => updateDesktopPosition();
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        panelRef.current &&
        !panelRef.current.contains(target) &&
        triggerRef.current &&
        !triggerRef.current.contains(target)
      ) {
        closeDropdown(false);
      }
    };
    window.addEventListener('resize', handleResizeOrScroll);
    window.addEventListener('scroll', handleResizeOrScroll, true);
    document.addEventListener('mousedown', handleOutsideClick);
    return () => {
      window.removeEventListener('resize', handleResizeOrScroll);
      window.removeEventListener('scroll', handleResizeOrScroll, true);
      document.removeEventListener('mousedown', handleOutsideClick);
    };
  }, [isOpen, updateDesktopPosition, closeDropdown]);

  // Mantener activeIndex dentro del rango cuando cambian los resultados
  useEffect(() => {
    setActiveIndex((prev) => {
      if (totalSelectableCount === 0) return 0;
      return Math.min(prev, totalSelectableCount - 1);
    });
  }, [totalSelectableCount, debouncedQuery, selectedCategory]);

  // Scroll automático al elemento resaltado por teclado
  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const activeEl = listRef.current.querySelector(`[data-option-index="${activeIndex}"]`) as HTMLElement | null;
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, isOpen]);

  const handleSelectOption = (val: string, opt?: SearchableComboboxOption) => {
    closeDropdown(false);
    onChange(val, opt);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeDropdown(true);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (totalSelectableCount > 0) {
        setActiveIndex((prev) => (prev + 1) % totalSelectableCount);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (totalSelectableCount > 0) {
        setActiveIndex((prev) => (prev - 1 + totalSelectableCount) % totalSelectableCount);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (totalSelectableCount === 0) return;
      if (showEmptyRow && activeIndex === 0) {
        handleSelectOption('', undefined);
        return;
      }
      const itemIdx = showEmptyRow ? activeIndex - 1 : activeIndex;
      const chosen = filterResult.items[itemIdx];
      if (chosen && !chosen.disabled) {
        handleSelectOption(chosen.value, chosen);
      }
    }
  };

  const activeDescendantId =
    isOpen && totalSelectableCount > 0 ? `${listboxId}-opt-${activeIndex}` : undefined;

  const triggerText = selectedOption
    ? selectedOption.code
      ? `${selectedOption.code} · ${selectedOption.label}`
      : selectedOption.label
    : allowEmpty && value === ''
      ? emptyOptionLabel
      : placeholder;

  const isPlaceholderShown = !selectedOption && !(allowEmpty && value === '' && emptyOptionLabel !== placeholder);

  const dropdownContent = isOpen ? (
    <div className="fixed inset-0 z-[120] sm:pointer-events-none" aria-hidden={false}>
      {/* Backdrop en móvil */}
      <div
        className="fixed inset-0 bg-[#1C1F1E]/45 sm:hidden"
        onClick={() => closeDropdown(false)}
      />

      <div
        ref={panelRef}
        style={isMobile ? undefined : panelStyle}
        onKeyDown={handleKeyDown}
        className={
          isMobile
            ? 'fixed inset-x-0 bottom-0 top-10 bg-white rounded-t-2xl border-t border-[#E6E2D9] shadow-2xl flex flex-col overflow-hidden pointer-events-auto'
            : 'bg-white rounded-xl border border-[#E6E2D9] shadow-xl flex flex-col overflow-hidden pointer-events-auto'
        }
      >
        {/* Cabecera móvil */}
        <div className="sm:hidden flex items-center justify-between px-4 py-3 border-b border-[#E6E2D9] bg-[#F8F7F4] shrink-0">
          <span className="text-sm font-semibold text-[#1C1F1E] truncate">
            {mobileTitle || ariaLabel || placeholder}
          </span>
          <button
            type="button"
            onClick={() => closeDropdown(true)}
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-[#525755] hover:text-[#1C1F1E] rounded-lg"
            aria-label="Cerrar selector"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Buscador en vivo (16px en móvil para evitar zoom automático en iOS) */}
        <div className="p-2.5 sm:p-2 border-b border-[#E6E2D9] bg-[#F8F7F4] shrink-0 space-y-2">
          <div className="relative">
            <Search className="h-4 w-4 text-[#6B706D] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              role="combobox"
              aria-expanded={isOpen}
              aria-controls={listboxId}
              aria-activedescendant={activeDescendantId}
              aria-autocomplete="list"
              aria-label={searchPlaceholder}
              value={rawQuery}
              onChange={(e) => {
                setRawQuery(e.target.value);
                setActiveIndex(0);
              }}
              placeholder={searchPlaceholder}
              className="w-full text-base sm:text-xs bg-white border border-[#D8D3C8] rounded-lg pl-9 pr-8 py-2.5 sm:py-2 text-[#1C1F1E] placeholder:text-[#6B706D] focus:outline-none focus:border-[#0F5C63] focus:ring-2 focus:ring-[#0F5C63]/20 min-h-[44px] sm:min-h-[36px]"
            />
            {rawQuery && (
              <button
                type="button"
                onClick={() => {
                  setRawQuery('');
                  setDebouncedQuery('');
                  searchInputRef.current?.focus();
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[#6B706D] hover:text-[#1C1F1E] rounded"
                aria-label="Limpiar búsqueda"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Filtro rápido por categoría (botones funcionales) */}
          {showCategoryFilter && categories.length > 1 && (
            <div
              className="flex items-center gap-1 overflow-x-auto pb-0.5"
              role="group"
              aria-label="Filtrar por categoría"
            >
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory('TODAS');
                  setActiveIndex(0);
                  searchInputRef.current?.focus();
                }}
                className={`px-2.5 py-1.5 sm:py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors min-h-[36px] sm:min-h-[28px] cursor-pointer ${
                  selectedCategory === 'TODAS'
                    ? 'bg-[#0F5C63] text-white'
                    : 'bg-white text-[#525755] border border-[#E6E2D9] hover:text-[#1C1F1E] hover:bg-[#F2F0EB]'
                }`}
              >
                Todas
              </button>
              {categories.map((cat) => {
                const isActiveCat = selectedCategory === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => {
                      setSelectedCategory(cat);
                      setActiveIndex(0);
                      searchInputRef.current?.focus();
                    }}
                    className={`px-2.5 py-1.5 sm:py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors min-h-[36px] sm:min-h-[28px] cursor-pointer ${
                      isActiveCat
                        ? 'bg-[#0F5C63] text-white'
                        : 'bg-white text-[#525755] border border-[#E6E2D9] hover:text-[#1C1F1E] hover:bg-[#F2F0EB]'
                    }`}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Listbox con scroll */}
        <div
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel || placeholder}
          className="overflow-y-auto flex-1 divide-y divide-[#F2F0EB]"
        >
          {showEmptyRow && (
            <button
              type="button"
              id={`${listboxId}-opt-0`}
              data-option-index={0}
              role="option"
              aria-selected={value === ''}
              onMouseEnter={() => setActiveIndex(0)}
              onClick={() => handleSelectOption('', undefined)}
              className={`w-full text-left px-3.5 py-2.5 min-h-[44px] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                activeIndex === 0
                  ? 'bg-[#EAF3F3] text-[#0F5C63]'
                  : value === ''
                    ? 'bg-[#F8F7F4] text-[#1C1F1E]'
                    : 'bg-white text-[#525755] hover:bg-[#F8F7F4]'
              }`}
            >
              <span className="text-base sm:text-xs font-medium truncate">{emptyOptionLabel}</span>
              {value === '' && <Check className="h-4 w-4 text-[#0F5C63] shrink-0" />}
            </button>
          )}

          {filterResult.items.length === 0 ? (
            <div className="px-4 py-8 text-center space-y-2.5">
              <p className="text-sm sm:text-xs text-[#525755]">{emptyMessage}</p>
              {(rawQuery || selectedCategory !== 'TODAS') && (
                <button
                  type="button"
                  onClick={() => {
                    setRawQuery('');
                    setDebouncedQuery('');
                    setSelectedCategory('TODAS');
                    searchInputRef.current?.focus();
                  }}
                  className="px-3 py-1.5 text-xs font-medium text-[#0F5C63] bg-[#EAF3F3] hover:bg-[#D8ECEC] rounded-md transition-colors cursor-pointer"
                >
                  Limpiar búsqueda y filtros
                </button>
              )}
            </div>
          ) : (
            filterResult.items.map((opt, idx) => {
              const optionIndex = showEmptyRow ? idx + 1 : idx;
              const isSelected = opt.value === value;
              const isHighlighted = activeIndex === optionIndex;
              const showRecentHint = opt.isRecent && !debouncedQuery.trim();

              return (
                <button
                  key={opt.value}
                  type="button"
                  id={`${listboxId}-opt-${optionIndex}`}
                  data-option-index={optionIndex}
                  role="option"
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  onMouseEnter={() => setActiveIndex(optionIndex)}
                  onClick={() => handleSelectOption(opt.value, opt)}
                  className={`w-full text-left px-3.5 py-2.5 min-h-[44px] flex items-center justify-between gap-3 transition-colors cursor-pointer disabled:opacity-50 ${
                    isHighlighted
                      ? 'bg-[#EAF3F3]'
                      : isSelected
                        ? 'bg-[#F5FAF9]'
                        : 'bg-white hover:bg-[#F8F7F4]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2 min-w-0">
                      {opt.code && (
                        <span className="font-mono text-xs sm:text-[11px] font-semibold text-[#0F5C63] shrink-0 tabular-nums">
                          {opt.code}
                        </span>
                      )}
                      <span
                        className={`text-base sm:text-xs leading-snug truncate ${
                          isSelected ? 'font-semibold text-[#0F5C63]' : 'font-medium text-[#1C1F1E]'
                        }`}
                      >
                        {opt.label}
                      </span>
                    </div>
                    {(opt.secondaryText || showRecentHint) && (
                      <div className="flex items-center gap-1.5 text-xs sm:text-[11px] text-[#6B706D] mt-0.5 truncate">
                        {showRecentHint && (
                          <>
                            <span className="inline-flex items-center gap-0.5 text-[#0F5C63] font-medium shrink-0">
                              <Clock className="h-3 w-3" />
                              Reciente
                            </span>
                            {opt.secondaryText && <span aria-hidden="true">·</span>}
                          </>
                        )}
                        {opt.secondaryText && <span className="truncate">{opt.secondaryText}</span>}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {opt.rightText && (
                      <span className="text-sm sm:text-xs font-semibold text-[#1C1F1E] tabular-nums whitespace-nowrap">
                        {opt.rightText}
                      </span>
                    )}
                    {isSelected && <Check className="h-4 w-4 text-[#0F5C63] shrink-0" />}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Aviso explícito cuando hay más resultados que el tope visible (sin recorte silencioso) */}
        {filterResult.hasMore && (
          <div className="px-3.5 py-2 bg-[#F8F7F4] border-t border-[#E6E2D9] text-xs sm:text-[11px] text-[#525755] flex items-center justify-between gap-2 shrink-0">
            <span>
              Mostrando <strong className="tabular-nums text-[#1C1F1E]">{filterResult.items.length}</strong> de{' '}
              <strong className="tabular-nums text-[#1C1F1E]">{filterResult.totalMatched}</strong>. Hay más resultados, siga escribiendo para afinar.
            </span>
          </div>
        )}
      </div>
    </div>
  ) : null;

  return (
    <div className={`relative ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls={isOpen ? listboxId : undefined}
        aria-label={ariaLabel || placeholder}
        aria-invalid={hasError || undefined}
        disabled={disabled}
        onClick={() => (isOpen ? closeDropdown(false) : openDropdown())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openDropdown();
          }
        }}
        className={`w-full text-left flex items-center justify-between gap-2 rounded-xl transition-colors focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer ${
          hasError
            ? 'bg-rose-50/40 hover:bg-rose-50/60 border border-rose-400 ring-1 ring-rose-300 focus:border-rose-500 focus:ring-2 focus:ring-rose-200'
            : 'bg-[#F8F7F4] hover:bg-white border border-[#D8D3C8] focus:bg-white focus:border-[#0F5C63] focus:ring-2 focus:ring-[#0F5C63]/20'
        } ${
          compact
            ? 'px-2.5 py-1.5 text-base sm:text-xs min-h-[44px] sm:min-h-[34px]'
            : 'px-3 py-2 text-base sm:text-xs min-h-[44px] sm:min-h-[38px]'
        }`}
      >
        <span
          className={`truncate flex-1 ${
            isPlaceholderShown ? 'text-[#6B706D] font-normal' : 'text-[#1C1F1E] font-medium'
          }`}
        >
          {triggerText}
        </span>

        {selectedOption?.rightText && !compact && (
          <span className="hidden sm:inline text-[11px] font-semibold text-[#525755] tabular-nums shrink-0">
            {selectedOption.rightText}
          </span>
        )}

        <ChevronDown
          className={`h-4 w-4 text-[#6B706D] shrink-0 transition-transform duration-150 ${
            isOpen ? 'rotate-180 text-[#0F5C63]' : ''
          }`}
        />
      </button>

      {dropdownContent && typeof document !== 'undefined'
        ? createPortal(dropdownContent, document.body)
        : null}
    </div>
  );
};
