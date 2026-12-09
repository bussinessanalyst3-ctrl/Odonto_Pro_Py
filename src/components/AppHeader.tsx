import React, { useState, useEffect, useRef } from 'react';
import {
  Search,
  MapPin,
  HeartPulse,
  Calculator,
  Calendar,
  Stethoscope,
  X,
  Menu,
  Lock,
  Unlock,
} from 'lucide-react';
import { dbStore } from '../db/inMemoryStore.ts';
import { useAuth } from '../auth/authContext.tsx';
import { useBranding } from '../branding/BrandingContext.tsx';
import { TabType } from './Header.tsx';
import { formatPYG } from '../db/seeds/paraguay-catalogs.ts';
import { UserSessionMenu } from './auth/UserSessionMenu.tsx';
import { APP_NAME, resolveOrganizationLegalName } from '../config/appBrand.ts';
import { hasModuleAccess } from '../security/moduleCatalog.ts';
import { OdontoProWordmark } from './ui/DesignPrimitives.tsx';

interface AppHeaderProps {
  selectedBranchId: string;
  onSelectBranch: (branchId: string) => void;
  onNavigateTab: (tab: TabType, extraPayload?: any) => void;
  onOpenMobileSidebar: () => void;
}

interface SearchResult {
  type: 'patient' | 'quote' | 'treatment' | 'appointment';
  id: string;
  title: string;
  subtitle: string;
  extra?: string;
  tab: TabType;
  payload?: any;
}

export const AppHeader: React.FC<AppHeaderProps> = ({
  selectedBranchId,
  onSelectBranch,
  onNavigateTab,
  onOpenMobileSidebar,
}) => {
  const { session } = useAuth();
  const { branding } = useBranding();
  const [storeTick, setStoreTick] = useState(0);
  useEffect(() => {
    return dbStore.subscribe(() => setStoreTick((t) => t + 1));
  }, []);

  const branches = dbStore.getBranches();
  const org = dbStore.getActiveOrganization();

  // Búsqueda global interactiva
  const [searchTerm, setSearchTerm] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isMobileSearchOpen, setIsMobileSearchOpen] = useState(false);
  const [results, setResults] = useState<SearchResult[]>([]);
  const searchRef = useRef<HTMLDivElement>(null);
  const mobileSearchInputRef = useRef<HTMLInputElement>(null);

  // Selector de sucursal activa y estado de caja en tiempo real
  const activeBranch = branches.find((b) => b.id === selectedBranchId);
  const effectiveCashBranchId =
    selectedBranchId || session?.currentBranchId || branches[0]?.id || '';
  const openCashRegister = effectiveCashBranchId
    ? dbStore.getOpenCashRegisterForBranch(effectiveCashBranchId)
    : null;
  const effectiveCashBranch = branches.find((b) => b.id === effectiveCashBranchId);
  const headerRoleObj = dbStore.getRoles().find((r) => r.id === session?.role);
  const canNavigateCash = hasModuleAccess(session, 'cash', headerRoleObj);
  void storeTick;

  // Focus mobile input when opened
  useEffect(() => {
    if (isMobileSearchOpen && mobileSearchInputRef.current) {
      mobileSearchInputRef.current.focus();
    }
  }, [isMobileSearchOpen]);

  // Cerrar dropdown de búsqueda al hacer clic afuera
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (searchRef.current && !searchRef.current.contains(event.target as Node)) {
        setIsSearchOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Motor de Búsqueda Global en tiempo real (estrictamente filtrado por módulos habilitados)
  useEffect(() => {
    if (!searchTerm.trim() || searchTerm.length < 2) {
      setResults([]);
      setIsSearchOpen(false);
      return;
    }

    const roleObj = dbStore.getRoles().find((r) => r.id === session?.role);
    const canSearchPatients = hasModuleAccess(session, 'patients', roleObj);
    const canSearchQuotes = hasModuleAccess(session, 'quotes', roleObj);
    const canSearchTreatments = hasModuleAccess(session, 'treatments', roleObj);
    const canSearchAgenda = hasModuleAccess(session, 'agenda', roleObj);

    if (!canSearchPatients && !canSearchQuotes && !canSearchTreatments && !canSearchAgenda) {
      setResults([]);
      setIsSearchOpen(false);
      return;
    }

    const term = searchTerm.toLowerCase().trim();
    const cleanDoc = term.replace(/[.\-]/g, '');

    const patients = dbStore.getPatients();
    const quotes = canSearchQuotes ? dbStore.getQuotes() : [];
    const treatments = canSearchTreatments ? dbStore.getTreatments() : [];
    const appointments = canSearchAgenda ? dbStore.getAppointments() : [];

    const matchedResults: SearchResult[] = [];

    // 1. Pacientes (por código PAC-XXXX, Nombre, Apellido, Cédula o Teléfono)
    if (canSearchPatients) {
      patients.forEach((p) => {
        const fullName = `${p.firstName} ${p.lastName}`.toLowerCase();
        const patientDoc = (p.documentNumber || '').replace(/[.\-]/g, '');
        const patientCode = (p.patientCode || '').toLowerCase();
        const phone = (p.phone || '').replace(/[\s+]/g, '');

        if (
          fullName.includes(term) ||
          patientDoc.includes(cleanDoc) ||
          patientCode.includes(term) ||
          phone.includes(term)
        ) {
          matchedResults.push({
            type: 'patient',
            id: p.id,
            title: `${p.firstName} ${p.lastName}`,
            subtitle: `${p.patientCode ? `${p.patientCode} • ` : ''}C.I. ${p.documentNumber} • Tel: ${p.phone}`,
            extra: p.allergies?.length ? `⚠️ Alergia: ${p.allergies}` : undefined,
            tab: 'patients',
            payload: { patientId: p.id },
          });
        }
      });
    }

    // 2. Presupuestos (por código PRE-XXXX, código paciente o paciente)
    if (canSearchQuotes) {
      quotes.forEach((q) => {
        const code = (q.quoteNumber || '').toLowerCase();
        const p = patients.find((pat) => pat.id === q.patientId);
        const patName = p ? `${p.firstName} ${p.lastName}`.toLowerCase() : '';
        const patCode = (p?.patientCode || '').toLowerCase();

        if (code.includes(term) || patName.includes(term) || patCode.includes(term)) {
          matchedResults.push({
            type: 'quote',
            id: q.id,
            title: `Presupuesto ${q.quoteNumber}`,
            subtitle: `${p ? `${p.firstName} ${p.lastName}` : 'Paciente'}${p?.patientCode ? ` (${p.patientCode})` : ''} • ${q.status}`,
            extra: `Total: ${formatPYG(q.finalAmount ?? q.totalAmountPyg ?? q.totalAmount ?? 0)}`,
            tab: 'quotes',
            payload: { quoteId: q.id },
          });
        }
      });
    }

    // 3. Tratamientos (por código TRA-XXXX, título o paciente)
    if (canSearchTreatments) {
      treatments.forEach((t) => {
        const tCode = (t.treatmentCode || '').toLowerCase();
        const tTitle = (t.title || '').toLowerCase();
        const p = patients.find((pat) => pat.id === t.patientId);
        const patName = p ? `${p.firstName} ${p.lastName}`.toLowerCase() : '';
        const patCode = (p?.patientCode || '').toLowerCase();

        if (
          tCode.includes(term) ||
          tTitle.includes(term) ||
          patName.includes(term) ||
          patCode.includes(term)
        ) {
          matchedResults.push({
            type: 'treatment',
            id: t.id,
            title: `${t.treatmentCode ? `${t.treatmentCode} · ` : ''}${t.title}`,
            subtitle: `${p ? `${p.firstName} ${p.lastName}` : 'Paciente'}${p?.patientCode ? ` (${p.patientCode})` : ''} • ${t.status}`,
            extra: formatPYG(t.totalAmount ?? 0),
            tab: 'treatments',
            payload: { treatmentId: t.id, patientId: t.patientId },
          });
        }
      });
    }

    // 4. Citas / Turnos (por código CIT-XXXX, paciente o motivo)
    if (canSearchAgenda) {
      appointments.forEach((a) => {
        const p = patients.find((pat) => pat.id === a.patientId);
        const patName = p ? `${p.firstName} ${p.lastName}`.toLowerCase() : '';
        const patCode = (p?.patientCode || '').toLowerCase();
        const appCode = (a.appointmentCode || '').toLowerCase();
        if (
          appCode.includes(term) ||
          patCode.includes(term) ||
          patName.includes(term) ||
          (a.reason || '').toLowerCase().includes(term)
        ) {
          const dateLabel = a.appointmentDate || a.date || '';
          const timeLabel = String(a.startTime || a.time || '').slice(0, 5);
          matchedResults.push({
            type: 'appointment',
            id: a.id,
            title: `Cita${a.appointmentCode ? ` ${a.appointmentCode}` : ''}: ${p ? `${p.firstName} ${p.lastName}` : 'Paciente'}`,
            subtitle: `${dateLabel}${timeLabel ? ` a las ${timeLabel}` : ''} • ${a.reason || 'Consulta'}`,
            extra: a.status,
            tab: 'agenda',
            payload: { appointmentId: a.id },
          });
        }
      });
    }

    setResults(matchedResults.slice(0, 8)); // Top 8 resultados más relevantes
    setIsSearchOpen(true);
  }, [searchTerm, session?.role, session?.allowedNavTabs, session?.permissionsVersion]);

  const handleSelectResult = (result: SearchResult) => {
    setIsSearchOpen(false);
    setSearchTerm('');
    onNavigateTab(result.tab, result.payload);
  };

  return (
    <header className="sticky top-0 z-30 bg-white border-b border-[#E6E2D9] px-2.5 md:px-6 lg:px-8 h-14 md:h-16 flex items-center justify-between gap-2 md:gap-4 transition-all">
      {/* Barra de búsqueda móvil expandida */}
      {isMobileSearchOpen ? (
        <div className="flex items-center gap-2 w-full sm:hidden animate-in fade-in duration-150 py-1">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              ref={mobileSearchInputRef}
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar ficha (PAC-0001), C.I., presupuesto o cita..."
              className="w-full pl-9 pr-8 py-2 bg-slate-100 border border-slate-300 rounded-xl text-base text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500 min-h-[44px]"
            />
            {searchTerm && (
              <button
                onClick={() => {
                  setSearchTerm('');
                  setResults([]);
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 rounded-full min-h-[32px] min-w-[32px] flex items-center justify-center"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <button
            onClick={() => {
              setIsMobileSearchOpen(false);
              setSearchTerm('');
              setResults([]);
            }}
            className="px-2.5 py-2 text-xs font-bold text-slate-600 hover:text-slate-900 rounded-xl hover:bg-slate-100 shrink-0 min-h-[44px] flex items-center justify-center cursor-pointer"
          >
            Cerrar
          </button>

          {/* Resultados de búsqueda en móvil */}
          {results.length > 0 && (
            <div className="fixed left-2 right-2 top-16 mt-1 bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden z-50 max-h-[75vh] flex flex-col animate-in fade-in duration-100">
              <div className="p-2.5 bg-slate-50 border-b border-slate-100 text-[10px] font-bold text-slate-500 uppercase flex items-center justify-between">
                <span>Resultados ({results.length})</span>
                <span className="text-teal-700">Toca para ir</span>
              </div>
              <div className="overflow-y-auto divide-y divide-slate-100">
                {results.map((r) => (
                  <button
                    key={`${r.type}-${r.id}`}
                    onClick={() => {
                      setIsMobileSearchOpen(false);
                      handleSelectResult(r);
                    }}
                    className="w-full p-3 text-left hover:bg-teal-50/50 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="h-8 w-8 rounded-lg flex items-center justify-center shrink-0 bg-teal-100 text-teal-800">
                        {r.type === 'patient' && <HeartPulse className="h-4 w-4" />}
                        {r.type === 'quote' && <Calculator className="h-4 w-4" />}
                        {r.type === 'treatment' && <Stethoscope className="h-4 w-4" />}
                        {r.type === 'appointment' && <Calendar className="h-4 w-4" />}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 truncate">{r.title}</p>
                        <p className="text-[11px] text-slate-500 truncate">{r.subtitle}</p>
                      </div>
                    </div>
                    {r.extra && (
                      <span className="text-[10px] font-semibold text-slate-700 bg-slate-100 px-2 py-0.5 rounded-md shrink-0">
                        {r.extra}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Botón para abrir sidebar en móvil + Marca ODONTOPRO + Botón Buscar */}
          <div className="flex items-center gap-1 sm:gap-2 lg:hidden shrink-0">
            <button
              onClick={onOpenMobileSidebar}
              className="p-2 text-[#525755] hover:text-[#1C1F1E] rounded-md hover:bg-[#F2F0EB] transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center cursor-pointer"
              aria-label="Abrir menú de navegación"
            >
              <Menu className="h-5 w-5" />
            </button>
            <span
              className="flex items-center truncate max-w-[125px] min-[360px]:max-w-[165px]"
              title={
                resolveOrganizationLegalName({ legalName: branding.legalName, name: org?.name })
                  ? `${APP_NAME} — ${resolveOrganizationLegalName({ legalName: branding.legalName, name: org?.name })}`
                  : APP_NAME
              }
            >
              <OdontoProWordmark size="sm" />
            </span>
            <button
              onClick={() => setIsMobileSearchOpen(true)}
              className="p-2 text-[#525755] hover:text-[#0F5C63] rounded-md hover:bg-[#F2F0EB] transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center sm:hidden cursor-pointer"
              aria-label="Buscar pacientes y citas"
              title="Buscar pacientes y citas"
            >
              <Search className="h-4 w-4" />
            </button>
          </div>

          {/* Buscador Global (Centro / Izquierda en Desktop) */}
          <div ref={searchRef} className="relative flex-1 max-w-lg hidden sm:block">
            <div className="relative">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                onFocus={() => {
                  if (results.length > 0) setIsSearchOpen(true);
                }}
                placeholder="Buscar paciente (PAC-0001), C.I., presupuesto (PRE-...), tratamiento o cita..."
                className="w-full pl-9 pr-8 py-2 bg-slate-50 border border-slate-200/90 rounded-xl text-xs sm:text-sm text-slate-800 placeholder-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 transition-all shadow-2xs"
              />
              {searchTerm && (
                <button
                  onClick={() => {
                    setSearchTerm('');
                    setIsSearchOpen(false);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 rounded-full"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* Dropdown de Resultados de Búsqueda Global en Desktop */}
            {isSearchOpen && results.length > 0 && (
              <div className="absolute left-0 right-0 mt-2 bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden z-50 animate-in fade-in zoom-in-95 duration-100">
                <div className="p-2 border-b border-slate-100 text-[11px] font-bold text-slate-400 uppercase tracking-wider flex items-center justify-between">
                  <span>Resultados encontrados ({results.length})</span>
                  <span className="text-teal-600 font-medium">Presiona para ir al módulo</span>
                </div>
                <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                  {results.map((r) => (
                    <button
                      key={`${r.type}-${r.id}`}
                      onClick={() => handleSelectResult(r)}
                      className="w-full p-3 text-left hover:bg-teal-50/50 transition-colors flex items-center justify-between group cursor-pointer"
                    >
                      <div className="flex items-center gap-3">
                        <div className="h-8 w-8 rounded-lg flex items-center justify-center shrink-0 bg-slate-100 text-slate-600 group-hover:bg-teal-100 group-hover:text-teal-700 transition-colors">
                          {r.type === 'patient' && <HeartPulse className="h-4 w-4" />}
                          {r.type === 'quote' && <Calculator className="h-4 w-4" />}
                          {r.type === 'treatment' && <Stethoscope className="h-4 w-4" />}
                          {r.type === 'appointment' && <Calendar className="h-4 w-4" />}
                        </div>
                        <div>
                          <p className="text-xs font-bold text-slate-900 group-hover:text-teal-900">
                            {r.title}
                          </p>
                          <p className="text-[11px] text-slate-500">{r.subtitle}</p>
                        </div>
                      </div>
                      {r.extra && (
                        <span className="text-[11px] font-semibold text-slate-700 bg-slate-100 px-2 py-0.5 rounded-md group-hover:bg-teal-100 group-hover:text-teal-800">
                          {r.extra}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Controles de la derecha: Estado de Caja, Selector de Sede y Menú de Usuario */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* Indicador de Estado de Caja de la sucursal activa */}
            {effectiveCashBranchId && (
              <button
                type="button"
                onClick={() => {
                  if (canNavigateCash) onNavigateTab('cash');
                }}
                disabled={!canNavigateCash}
                title={
                  openCashRegister
                    ? `Caja abierta en ${effectiveCashBranch?.name || 'sucursal activa'}`
                    : `Caja cerrada en ${effectiveCashBranch?.name || 'sucursal activa'}`
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-semibold transition-colors min-h-[38px] whitespace-nowrap shrink-0 ${
                  openCashRegister
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100/70'
                    : 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100/70'
                } ${canNavigateCash ? 'cursor-pointer' : 'cursor-default'}`}
              >
                {openCashRegister ? (
                  <Unlock className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                ) : (
                  <Lock className="h-3.5 w-3.5 text-amber-700 shrink-0" />
                )}
                <span className="hidden md:inline">
                  {openCashRegister ? 'Caja abierta' : 'Caja cerrada'}
                </span>
                <span className="md:hidden">
                  {openCashRegister ? 'Abierta' : 'Cerrada'}
                </span>
              </button>
            )}

            {/* Selector de Sucursal */}
            <div className="flex items-center gap-1.5 bg-[#F8F7F4] hover:bg-[#F2F0EB] px-2 sm:px-3 py-1.5 rounded-md border border-[#E6E2D9] text-xs transition-colors max-w-[105px] min-[360px]:max-w-[135px] sm:max-w-none min-h-[38px]">
              <MapPin className="h-3.5 w-3.5 text-[#0F5C63] shrink-0" />
              <select
                value={selectedBranchId}
                onChange={(e) => onSelectBranch(e.target.value)}
                aria-label="Seleccionar sucursal"
                className="bg-transparent font-medium text-[#1C1F1E] focus:outline-none cursor-pointer pr-1 truncate text-xs"
              >
                <option value="">Todas ({branches.length})</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.city})
                  </option>
                ))}
              </select>
            </div>

            {/* Menú de Usuario con perfil y cambio de contraseña */}
            <UserSessionMenu />
          </div>
        </>
      )}
    </header>
  );
};
