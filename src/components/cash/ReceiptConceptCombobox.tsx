import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Plus, Sparkles, X, Check, ChevronDown } from 'lucide-react';
import { formatPYG } from '../../db/seeds/paraguay-catalogs.ts';
import {
  filterCatalogServicesForConcept,
  filterDefaultReceiptConcepts,
  isInternalOrTestTreatmentTitle,
  RECEIPT_CONCEPT_QUICK_CHIPS,
} from '../../utils/receiptConceptHelper.ts';

interface ReceiptConceptComboboxProps {
  value: string;
  onChange: (nextConcept: string) => void;
  services: any[];
  contextualSuggestion?: string | null;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  showQuickChips?: boolean;
  onSelectServicePrice?: (basePrice: number) => void;
}

export const ReceiptConceptCombobox: React.FC<ReceiptConceptComboboxProps> = ({
  value,
  onChange,
  services,
  contextualSuggestion,
  placeholder = 'Seleccionar o escribir concepto del recibo...',
  required = true,
  disabled = false,
  showQuickChips = true,
  onSelectServicePrice,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [inputValue, setInputValue] = useState(value);
  // Cuando el usuario abre el desplegable haciendo clic en la flecha o enfocando el valor por defecto,
  // mostramos TODAS las opciones predeterminadas + todo el catálogo hasta que empiece a escribir.
  const [isFiltering, setIsFiltering] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const latestInputRef = useRef<string>(value);
  const latestValueRef = useRef<string>(value);

  useEffect(() => {
    setInputValue(value);
    latestInputRef.current = value;
    latestValueRef.current = value;
  }, [value]);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        const clean = latestInputRef.current.trim();
        if (clean !== latestInputRef.current) {
          latestInputRef.current = clean;
          setInputValue(clean);
        }
        if (clean !== latestValueRef.current) {
          latestValueRef.current = clean;
          onChange(clean);
        }
        setIsOpen(false);
        setIsFiltering(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [onChange]);

  const activeQuery = isFiltering ? inputValue : '';

  const filteredDefaults = useMemo(
    () => filterDefaultReceiptConcepts(activeQuery),
    [activeQuery]
  );

  const filteredServices = useMemo(
    () => filterCatalogServicesForConcept(services, activeQuery, 50),
    [services, activeQuery]
  );

  const allCleanCatalogNames = useMemo(
    () =>
      filterCatalogServicesForConcept(services, '', 1000).map((item) =>
        item.cleanName.toLowerCase()
      ),
    [services]
  );

  const trimmedInput = inputValue.trim();
  const hasExactMatch = useMemo(() => {
    const lower = trimmedInput.toLowerCase();
    if (!lower) return true;
    const matchesDefault = RECEIPT_CONCEPT_QUICK_CHIPS.some((c) => c.toLowerCase() === lower);
    const matchesCatalog = allCleanCatalogNames.includes(lower);
    return matchesDefault || matchesCatalog;
  }, [allCleanCatalogNames, trimmedInput]);

  const safeSuggestion =
    contextualSuggestion &&
    contextualSuggestion.trim() &&
    !isInternalOrTestTreatmentTitle(contextualSuggestion)
      ? contextualSuggestion.trim()
      : null;

  const handleInputChange = (nextText: string) => {
    latestInputRef.current = nextText;
    latestValueRef.current = nextText;
    setInputValue(nextText);
    onChange(nextText);
    setIsFiltering(true);
    if (!isOpen) setIsOpen(true);
  };

  const commitCurrentInputAndClose = () => {
    const clean = latestInputRef.current.trim();
    latestInputRef.current = clean;
    setInputValue(clean);
    if (clean !== latestValueRef.current) {
      latestValueRef.current = clean;
      onChange(clean);
    }
    setIsOpen(false);
    setIsFiltering(false);
  };

  const handleSelectOption = (conceptText: string, basePrice?: number) => {
    const clean = conceptText.trim();
    latestInputRef.current = clean;
    latestValueRef.current = clean;
    setInputValue(clean);
    onChange(clean);
    setIsOpen(false);
    setIsFiltering(false);
    if (basePrice && basePrice > 0 && onSelectServicePrice) {
      onSelectServicePrice(basePrice);
    }
  };

  const handleToggleDropdown = () => {
    if (disabled) return;
    if (isOpen) {
      setIsOpen(false);
      setIsFiltering(false);
    } else {
      setIsFiltering(false);
      setIsOpen(true);
      inputRef.current?.focus();
    }
  };

  return (
    <div ref={containerRef} className="space-y-2">
      {/* Sugerencia contextual limpia (nunca títulos internos ni de prueba) */}
      {safeSuggestion && value.trim() !== safeSuggestion && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => handleSelectOption(safeSuggestion)}
          className="w-full text-left px-3 py-1.5 rounded-lg bg-[#ECF5F5] hover:bg-[#D5EAEA] border border-[#B9D9DC] text-[11px] text-[#0B474D] flex items-center justify-between gap-2 transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
            <Sparkles className="h-3.5 w-3.5 text-[#0F5C63] shrink-0" />
            <span className="truncate">
              Sugerido: <strong>{safeSuggestion}</strong>
            </span>
          </span>
          <span className="text-[10px] font-semibold uppercase tracking-wide shrink-0">
            Usar
          </span>
        </button>
      )}

      {/* Combobox desplegable buscable con flecha visible + escritura libre */}
      <div className="relative">
        <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={isOpen}
          aria-autocomplete="list"
          required={required}
          disabled={disabled}
          value={inputValue}
          onFocus={() => {
            setIsFiltering(false);
            setIsOpen(true);
          }}
          onChange={(e) => handleInputChange(e.target.value)}
          onBlur={commitCurrentInputAndClose}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              // Confirma el concepto libre tipeado y cierra el desplegable sin enviar el formulario de cobro
              e.preventDefault();
              commitCurrentInputAndClose();
            } else if (e.key === 'Escape') {
              setIsOpen(false);
              setIsFiltering(false);
            } else if (e.key === 'ArrowDown' && !isOpen) {
              e.preventDefault();
              setIsFiltering(false);
              setIsOpen(true);
            }
          }}
          placeholder={placeholder}
          autoComplete="off"
          className="w-full text-xs pl-8 pr-14 py-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-teal-500 focus:bg-white focus:outline-none"
        />

        <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
          {inputValue && !disabled && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                latestInputRef.current = '';
                latestValueRef.current = '';
                setInputValue('');
                onChange('');
                setIsFiltering(false);
                setIsOpen(true);
                inputRef.current?.focus();
              }}
              className="text-slate-400 hover:text-slate-700 p-1 rounded cursor-pointer"
              aria-label="Limpiar concepto"
              title="Limpiar concepto"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleToggleDropdown}
            className="text-slate-500 hover:text-slate-900 p-1 rounded cursor-pointer disabled:opacity-50"
            aria-label={isOpen ? 'Cerrar opciones de concepto' : 'Desplegar opciones de concepto'}
            title="Desplegar conceptos y catálogo"
          >
            <ChevronDown
              className={`h-4 w-4 transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
            />
          </button>
        </div>

        {/* Menú desplegable: 1) Predeterminados limpios, 2) Catálogo activo, 3) Concepto manual */}
        {isOpen && !disabled && (
          <div
            role="listbox"
            className="absolute z-40 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-lg max-h-64 overflow-y-auto divide-y divide-slate-100"
          >
            {trimmedInput && !hasExactMatch && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSelectOption(trimmedInput)}
                className="w-full px-3 py-2 text-left text-xs hover:bg-[#ECF5F5] text-[#0F5C63] font-semibold flex items-center gap-2 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Usar concepto: &ldquo;{trimmedInput}&rdquo;</span>
              </button>
            )}

            {/* 1. Opciones predeterminadas limpias */}
            {filteredDefaults.length > 0 && (
              <div>
                <div className="px-3 py-1 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Opciones predeterminadas
                </div>
                {filteredDefaults.map((option) => {
                  const isSelected = value.trim().toLowerCase() === option.toLowerCase();
                  return (
                    <button
                      key={option}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleSelectOption(option)}
                      className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[#ECF5F5] text-[#0B474D] font-semibold'
                          : 'hover:bg-slate-50 text-slate-800'
                      }`}
                    >
                      <span className="truncate">{option}</span>
                      {isSelected && <Check className="h-3.5 w-3.5 text-[#0F5C63] shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}

            {/* 2. Servicios activos del catálogo de la clínica (solo nombre limpio) */}
            {filteredServices.length > 0 ? (
              <div>
                <div className="px-3 py-1 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Catálogo de servicios de la clínica
                </div>
                {filteredServices.map((svc) => {
                  const isSelected = value.trim().toLowerCase() === svc.cleanName.toLowerCase();
                  return (
                    <button
                      key={svc.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleSelectOption(svc.cleanName, svc.basePrice)}
                      className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[#ECF5F5] text-[#0B474D]'
                          : 'hover:bg-slate-50 text-slate-800'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-medium truncate flex items-center gap-1.5">
                          <span>{svc.cleanName}</span>
                          {isSelected && <Check className="h-3 w-3 text-[#0F5C63] shrink-0" />}
                        </div>
                        <div className="text-[10px] text-slate-500 truncate">{svc.category}</div>
                      </div>
                      {svc.basePrice > 0 && (
                        <span className="text-[11px] font-medium text-slate-500 tabular-nums shrink-0">
                          {formatPYG(svc.basePrice)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : filteredDefaults.length === 0 ? (
              <div className="px-3 py-2.5 text-[11px] text-slate-500">
                Sin coincidencias en el catálogo. Puede escribir cualquier concepto personalizado y confirmarlo arriba.
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Chips de acceso rápido en 1 clic */}
      {showQuickChips && !disabled && (
        <div className="flex flex-wrap gap-1.5">
          {RECEIPT_CONCEPT_QUICK_CHIPS.map((chip) => {
            const active = value.trim().toLowerCase() === chip.toLowerCase();
            return (
              <button
                key={chip}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSelectOption(chip)}
                className={`px-2.5 py-1 text-[11px] rounded-md border transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#0F5C63] text-white border-[#0F5C63] font-semibold'
                    : 'bg-[#F8F7F4] hover:bg-[#ECF5F5] text-[#525755] hover:text-[#0F5C63] border-[#E6E2D9]'
                }`}
              >
                {chip}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
