import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Plus, Sparkles, X, Check } from 'lucide-react';
import { formatPYG } from '../../db/seeds/paraguay-catalogs.ts';
import {
  filterCatalogServicesForConcept,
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
  placeholder = 'Buscar tratamiento del catálogo o escribir concepto libre...',
  required = true,
  disabled = false,
  showQuickChips = true,
  onSelectServicePrice,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState(value);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setSearchTerm(value);
  }, [value]);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const filteredServices = useMemo(
    () => filterCatalogServicesForConcept(services, searchTerm, 8),
    [services, searchTerm]
  );

  const trimmedQuery = searchTerm.trim();
  const hasExactCatalogMatch = useMemo(() => {
    const lower = trimmedQuery.toLowerCase();
    return filteredServices.some((item) => item.cleanName.toLowerCase() === lower);
  }, [filteredServices, trimmedQuery]);

  const handleInputChange = (nextText: string) => {
    setSearchTerm(nextText);
    onChange(nextText);
    if (!isOpen) setIsOpen(true);
  };

  const handleSelectOption = (conceptText: string, basePrice?: number) => {
    setSearchTerm(conceptText);
    onChange(conceptText);
    setIsOpen(false);
    if (basePrice && basePrice > 0 && onSelectServicePrice) {
      onSelectServicePrice(basePrice);
    }
  };

  return (
    <div ref={containerRef} className="space-y-2">
      {/* Sugerencia contextual automática (presupuesto aprobado o tratamiento activo) */}
      {contextualSuggestion && contextualSuggestion.trim() && value.trim() !== contextualSuggestion.trim() && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => handleSelectOption(contextualSuggestion.trim())}
          className="w-full text-left px-3 py-1.5 rounded-lg bg-[#ECF5F5] hover:bg-[#D5EAEA] border border-[#B9D9DC] text-[11px] text-[#0B474D] flex items-center justify-between gap-2 transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
            <Sparkles className="h-3.5 w-3.5 text-[#0F5C63] shrink-0" />
            <span className="truncate">
              Sugerido: <strong>{contextualSuggestion.trim()}</strong>
            </span>
          </span>
          <span className="text-[10px] font-semibold uppercase tracking-wide shrink-0">
            Usar
          </span>
        </button>
      )}

      {/* Combobox buscable + entrada libre */}
      <div className="relative">
        <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          required={required}
          disabled={disabled}
          value={searchTerm}
          onFocus={() => setIsOpen(true)}
          onChange={(e) => handleInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setIsOpen(false);
            }
          }}
          placeholder={placeholder}
          autoComplete="off"
          className="w-full text-xs pl-8 pr-8 py-2.5 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-teal-500 focus:bg-white focus:outline-none"
        />
        {searchTerm && !disabled && (
          <button
            type="button"
            onClick={() => {
              setSearchTerm('');
              onChange('');
              setIsOpen(true);
            }}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-0.5 rounded cursor-pointer"
            aria-label="Limpiar concepto"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}

        {/* Desplegable de catálogo + entrada personalizada */}
        {isOpen && !disabled && (
          <div className="absolute z-40 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-lg max-h-56 overflow-y-auto divide-y divide-slate-100">
            {trimmedQuery && !hasExactCatalogMatch && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSelectOption(trimmedQuery)}
                className="w-full px-3 py-2 text-left text-xs hover:bg-[#ECF5F5] text-[#0F5C63] font-semibold flex items-center gap-2 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Usar &ldquo;{trimmedQuery}&rdquo;</span>
              </button>
            )}

            {filteredServices.length > 0 ? (
              <div>
                <div className="px-3 py-1 bg-slate-50 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Catálogo de servicios de la clínica (solo nombre limpio)
                </div>
                {filteredServices.map((svc) => {
                  const isSelected = value.trim().toLowerCase() === svc.cleanName.toLowerCase();
                  return (
                    <button
                      key={svc.id}
                      type="button"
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
            ) : (
              <div className="px-3 py-2.5 text-[11px] text-slate-500">
                Sin coincidencias en catálogo. Escriba su concepto libre y confirme arriba.
              </div>
            )}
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
