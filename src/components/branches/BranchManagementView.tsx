import React, { useState, useEffect, useMemo } from 'react';
import {
  Building2,
  MapPin,
  Phone,
  Clock,
  Settings,
  Plus,
  Edit2,
  Power,
  ShieldCheck,
  CheckCircle2,
  Users,
  Armchair,
  MessageCircle,
  FileSpreadsheet,
  Globe2,
  Landmark,
  Save,
  ShieldAlert,
  X
} from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { BranchModal } from './BranchModal.tsx';
import { BranchSettingsModal } from './BranchSettingsModal.tsx';
import { useAuth } from '../../auth/authContext.tsx';
import { ListFilterBar } from '../ui/ListFilterBar.tsx';
import { ListPagination } from '../ui/ListPagination.tsx';
import {
  DEFAULT_LIST_PAGE_SIZE,
  ListPageSize,
  compareStringsSpanish,
  filterPreparedItems,
  paginateItems,
  prepareSearchIndex,
} from '../../utils/listSearch.ts';

export const BranchManagementView: React.FC = () => {
  const { session } = useAuth();
  const [, setTick] = useState(0);

  // Modals state
  const [isBranchModalOpen, setIsBranchModalOpen] = useState(false);
  const [branchToEdit, setBranchToEdit] = useState<any | null>(null);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [branchToConfigure, setBranchToConfigure] = useState<any | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Edit organization state
  const [isEditingOrg, setIsEditingOrg] = useState(false);
  const [orgLegalName, setOrgLegalName] = useState('');
  const [orgTaxId, setOrgTaxId] = useState('');
  const [orgPhone, setOrgPhone] = useState('');
  const [orgEmail, setOrgEmail] = useState('');
  const [orgAddress, setOrgAddress] = useState('');

  // Buscador, filtros y paginación (25/50)
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [departmentFilter, setDepartmentFilter] = useState('ALL');
  const [sortBy, setSortBy] = useState<'name_asc' | 'name_desc' | 'code_asc' | 'status_asc'>('name_asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<ListPageSize>(DEFAULT_LIST_PAGE_SIZE);

  useEffect(() => {
    const unsub = dbStore.subscribe(() => setTick((t) => t + 1));
    return unsub;
  }, []);

  const snapshot = dbStore.getSnapshot();
  const org = snapshot.organization;
  const actorCtx = session
    ? {
        userId: session.userId,
        role: session.role,
        organizationId: session.organizationId,
        allowedBranchIds: session.allowedBranchIds,
      }
    : undefined;
  const branches = dbStore.getBranches(actorCtx);

  useEffect(() => {
    if (org) {
      setOrgLegalName(org.legalName || org.name);
      setOrgTaxId(org.taxId);
      setOrgPhone(org.phone);
      setOrgEmail(org.email);
      setOrgAddress(org.address);
    }
  }, [org]);

  const canCreateBranch = session?.role === 'SUPER_ADMIN' || session?.role === 'ADMIN_ORGANIZACION';
  const canEditOrg = session?.role === 'SUPER_ADMIN' || session?.role === 'ADMIN_ORGANIZACION';

  const handleOpenAddBranch = () => {
    if (!canCreateBranch) {
      setErrorMessage('403 Prohibido: El Administrador de Sucursal no tiene autorización para crear sucursales.');
      setTimeout(() => setErrorMessage(null), 5000);
      return;
    }
    setBranchToEdit(null);
    setIsBranchModalOpen(true);
  };

  const handleOpenEditBranch = (branch: any) => {
    setBranchToEdit(branch);
    setIsBranchModalOpen(true);
  };

  const handleOpenSettings = (branch: any) => {
    setBranchToConfigure(branch);
    setIsSettingsModalOpen(true);
  };

  const handleToggleStatus = async (branchId: string) => {
    try {
      dbStore.toggleBranchStatus(branchId, actorCtx);
      if (dbStore.getBackendActorContext()) {
        await dbStore.flushPendingSyncStrict();
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'Operación de cambio de estado no autorizada.');
      setTimeout(() => setErrorMessage(null), 5000);
    }
  };

  const handleSaveOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      dbStore.updateOrganization({
        legalName: orgLegalName,
        name: orgLegalName,
        taxId: orgTaxId,
        phone: orgPhone,
        email: orgEmail,
        address: orgAddress,
      });
      if (dbStore.getBackendActorContext()) {
        await dbStore.flushPendingSyncStrict();
      }
      setIsEditingOrg(false);
    } catch (err: any) {
      setErrorMessage(err.message || 'Error al guardar los datos de la organización.');
    }
  };

  const activeBranches = branches.filter((b) => b.status === 'ACTIVE');

  const availableDepartments = useMemo(() => {
    const depts = new Set<string>();
    for (const b of branches) {
      if (b.department) depts.add(b.department);
    }
    return Array.from(depts).sort((a, b) => compareStringsSpanish(a, b));
  }, [branches]);

  const indexedBranches = useMemo(
    () =>
      prepareSearchIndex(branches, (b: any) => {
        const settings = dbStore.getBranchSettings(b.id);
        const branchChairs = (snapshot.dentalChairs || []).filter(
          (c: any) => c.branchId === b.id && c.status !== 'INACTIVE'
        );
        return [
          b.name,
          b.code,
          b.city,
          b.department,
          b.neighborhood,
          b.address,
          b.phone,
          settings?.receiptSeries,
          b.status === 'ACTIVE' ? 'operativa activa' : 'inactiva',
          ...branchChairs.flatMap((c: any) => [c.name, c.code]),
        ];
      }),
    [branches, snapshot.dentalChairs]
  );

  const filteredBranches = useMemo(() => {
    const searched = filterPreparedItems(indexedBranches, searchTerm).filter((b: any) => {
      if (statusFilter !== 'ALL' && b.status !== statusFilter) return false;
      if (departmentFilter !== 'ALL' && b.department !== departmentFilter) return false;
      return true;
    });

    return [...searched].sort((a: any, b: any) => {
      switch (sortBy) {
        case 'name_desc':
          return compareStringsSpanish(b.name, a.name);
        case 'code_asc':
          return compareStringsSpanish(a.code, b.code);
        case 'status_asc':
          return compareStringsSpanish(a.status, b.status) || compareStringsSpanish(a.name, b.name);
        case 'name_asc':
        default:
          return compareStringsSpanish(a.name, b.name);
      }
    });
  }, [indexedBranches, searchTerm, statusFilter, departmentFilter, sortBy]);

  const pagedBranches = useMemo(
    () => paginateItems(filteredBranches, page, pageSize),
    [filteredBranches, page, pageSize]
  );

  const hasActiveFilters = Boolean(
    searchTerm.trim() || statusFilter !== 'ALL' || departmentFilter !== 'ALL'
  );

  const handleClearFilters = () => {
    setSearchTerm('');
    setStatusFilter('ALL');
    setDepartmentFilter('ALL');
    setPage(1);
  };

  return (
    <div className="space-y-6">
      {errorMessage && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-xs font-semibold text-rose-800 flex items-center justify-between gap-2 animate-in fade-in">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-rose-600 shrink-0" />
            <span>{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="text-rose-700 hover:text-rose-900 p-1 rounded-lg cursor-pointer"
            aria-label="Cerrar error"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Top Banner */}
      <div className="bg-white rounded-lg border border-[#E6E2D9] p-4 sm:p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-[#1C1F1E]">
              Sucursales
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canEditOrg && (
              <button
                onClick={() => setIsEditingOrg(!isEditingOrg)}
                className="flex-1 sm:flex-none px-3.5 py-2.5 min-h-[42px] sm:min-h-[44px] text-xs font-medium text-[#1C1F1E] bg-white hover:bg-[#FAF9F7] border border-[#E6E2D9] rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Edit2 className="h-3.5 w-3.5 text-[#525755]" />
                <span>{isEditingOrg ? 'Cancelar edición' : 'Editar datos fiscales'}</span>
              </button>
            )}

            {canCreateBranch && (
              <button
                onClick={handleOpenAddBranch}
                className="w-full sm:w-auto px-4 py-2.5 min-h-[42px] sm:min-h-[44px] text-xs font-medium text-white bg-[#0F5C63] hover:bg-[#0B474D] rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>Nueva sucursal</span>
              </button>
            )}
          </div>
        </div>

        {/* Organization Info Form or Summary */}
        {isEditingOrg ? (
          <form onSubmit={handleSaveOrg} className="mt-5 p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-3">
            <div className="text-xs font-bold text-slate-900 uppercase tracking-wider mb-2">
              Modificar Parámetros de la Organización Central
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Razón Social</label>
                <input
                  type="text"
                  required
                  value={orgLegalName}
                  onChange={(e) => setOrgLegalName(e.target.value)}
                  className="w-full text-xs bg-white border border-slate-300 rounded-xl px-3 py-2 font-medium"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">RUC Paraguay</label>
                <input
                  type="text"
                  required
                  value={orgTaxId}
                  onChange={(e) => setOrgTaxId(e.target.value)}
                  className="w-full text-xs font-mono bg-white border border-slate-300 rounded-xl px-3 py-2 font-medium"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Teléfono Central</label>
                <input
                  type="text"
                  required
                  value={orgPhone}
                  onChange={(e) => setOrgPhone(e.target.value)}
                  className="w-full text-xs bg-white border border-slate-300 rounded-xl px-3 py-2 font-medium"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Correo Institucional</label>
                <input
                  type="email"
                  required
                  value={orgEmail}
                  onChange={(e) => setOrgEmail(e.target.value)}
                  className="w-full text-xs bg-white border border-slate-300 rounded-xl px-3 py-2 font-medium"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Dirección Matriz</label>
                <input
                  type="text"
                  required
                  value={orgAddress}
                  onChange={(e) => setOrgAddress(e.target.value)}
                  className="w-full text-xs bg-white border border-slate-300 rounded-xl px-3 py-2 font-medium"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsEditingOrg(false)}
                className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-200 rounded-lg"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 text-xs font-bold text-white bg-teal-600 hover:bg-teal-700 rounded-lg shadow-xs flex items-center gap-1.5"
              >
                <Save className="h-3.5 w-3.5" />
                <span>Guardar Cambios</span>
              </button>
            </div>
          </form>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5 pt-4 border-t border-slate-100">
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
              <div className="text-[11px] font-medium text-slate-500 uppercase">Clínica / Razón Social</div>
              <div className="text-sm font-bold text-slate-900 truncate mt-0.5">{org.legalName}</div>
              <div className="text-[11px] font-mono text-teal-700">RUC: {org.taxId}</div>
            </div>

            <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
              <div className="text-[11px] font-medium text-slate-500 uppercase">Sucursales Activas</div>
              <div className="text-sm font-bold text-slate-900 mt-0.5">
                {activeBranches.length} de {branches.length} operativas
              </div>
              <div className="text-[11px] text-slate-400">Paraguay (Central & Capital)</div>
            </div>

            <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
              <div className="text-[11px] font-medium text-slate-500 uppercase">Zona Horaria & Moneda</div>
              <div className="text-sm font-bold text-slate-900 mt-0.5">America/Asuncion</div>
              <div className="text-[11px] text-emerald-700 font-semibold">Guaraníes (PYG ₲)</div>
            </div>

            <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
              <div className="text-[11px] font-medium text-slate-500 uppercase">Aislamiento de Datos</div>
              <div className="text-sm font-bold text-teal-800 mt-0.5">Multi-Tenant Activo</div>
              <div className="text-[11px] text-emerald-600 font-medium">Anti-IDOR estricto</div>
            </div>
          </div>
        )}
      </div>

      {/* Barra de búsqueda y filtros de sucursales y sillones */}
      <ListFilterBar
        searchValue={searchTerm}
        onSearchChange={(val) => {
          setSearchTerm(val);
          setPage(1);
        }}
        searchPlaceholder="Buscar sucursal por nombre, código, ciudad, dirección, teléfono o sillón..."
        filters={[
          {
            id: 'branches-status',
            label: 'Estado',
            value: statusFilter,
            onChange: (val) => {
              setStatusFilter(val as 'ALL' | 'ACTIVE' | 'INACTIVE');
              setPage(1);
            },
            options: [
              { value: 'ALL', label: 'Todos los estados' },
              { value: 'ACTIVE', label: 'Operativas' },
              { value: 'INACTIVE', label: 'Inactivas' },
            ],
          },
          ...(availableDepartments.length > 0
            ? [
                {
                  id: 'branches-department',
                  label: 'Departamento',
                  value: departmentFilter,
                  onChange: (val: string) => {
                    setDepartmentFilter(val);
                    setPage(1);
                  },
                  options: [
                    { value: 'ALL', label: 'Todos los departamentos' },
                    ...availableDepartments.map((d) => ({ value: d, label: d })),
                  ],
                },
              ]
            : []),
        ]}
        sort={{
          value: sortBy,
          onChange: (val) => {
            setSortBy(val as any);
            setPage(1);
          },
          options: [
            { value: 'name_asc', label: 'Nombre A–Z' },
            { value: 'name_desc', label: 'Nombre Z–A' },
            { value: 'code_asc', label: 'Código' },
            { value: 'status_asc', label: 'Estado' },
          ],
        }}
        filteredCount={filteredBranches.length}
        totalCount={branches.length}
        itemLabel="sucursales"
        hasActiveFilters={hasActiveFilters}
        onClearFilters={handleClearFilters}
      />

      {/* Branch Cards Grid */}
      {filteredBranches.length === 0 ? (
        <div className="bg-white rounded-3xl border border-dashed border-slate-200 p-10 text-center text-xs text-slate-500">
          No se encontraron sucursales que coincidan con los criterios aplicados.
        </div>
      ) : (
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {pagedBranches.pageItems.map((b) => {
          const settings = dbStore.getBranchSettings(b.id);
          const branchUsers = snapshot.userBranches.filter((ub) => ub.branchId === b.id);
          const branchChairs = (snapshot.dentalChairs || []).filter(
            (c) => c.branchId === b.id && c.status !== 'INACTIVE'
          );
          const isCurrentActive = session?.currentBranchId === b.id;
          const canToggleStatus = session?.role === 'SUPER_ADMIN' || session?.role === 'ADMIN_ORGANIZACION';
          const canManageThisBranch =
            session?.role === 'SUPER_ADMIN' ||
            session?.role === 'ADMIN_ORGANIZACION' ||
            (session?.role === 'ADMIN_SUCURSAL' && (session.allowedBranchIds?.includes(b.id) ?? false));

          return (
            <div
              key={b.id}
              className={`bg-white rounded-3xl border transition-all p-5 shadow-xs flex flex-col justify-between ${
                isCurrentActive
                  ? 'border-teal-500 ring-2 ring-teal-500/20'
                  : b.status === 'ACTIVE'
                  ? 'border-slate-200 hover:border-slate-300'
                  : 'border-slate-200 bg-slate-50/50 opacity-75'
              }`}
            >
              <div>
                {/* Branch Header */}
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-lg bg-slate-100 text-slate-800 border border-slate-200">
                      {b.code}
                    </span>
                    {isCurrentActive && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 border border-teal-200">
                        Sucursal Activa en Sesión
                      </span>
                    )}
                  </div>

                  <span
                    className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      b.status === 'ACTIVE'
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        b.status === 'ACTIVE' ? 'bg-emerald-600' : 'bg-slate-500'
                      }`}
                    ></span>
                    {b.status === 'ACTIVE' ? 'OPERATIVA' : 'INACTIVA'}
                  </span>
                </div>

                <h3 className="text-base font-bold text-slate-900 leading-tight">{b.name}</h3>

                <div className="text-xs text-slate-500 mt-1 flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5 text-teal-600 shrink-0" />
                  <span>
                    {b.neighborhood ? `${b.neighborhood}, ` : ''}
                    {b.city} ({b.department})
                  </span>
                </div>

                <div className="text-xs text-slate-600 mt-1 pl-4 text-[11px] truncate">
                  {b.address}
                </div>

                {/* Operating details */}
                <div className="mt-4 pt-3 border-t border-slate-100 grid grid-cols-2 gap-2 text-xs">
                  <div className="p-2 bg-slate-50 rounded-xl">
                    <div className="text-[10px] text-slate-400 font-semibold uppercase flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      <span>Horario</span>
                    </div>
                    <div className="font-bold text-slate-800 mt-0.5">
                      {b.openingTime} - {b.closingTime}
                    </div>
                  </div>

                  <div className="p-2 bg-slate-50 rounded-xl">
                    <div className="text-[10px] text-slate-400 font-semibold uppercase flex items-center gap-1">
                      <Phone className="h-3 w-3" />
                      <span>Teléfono</span>
                    </div>
                    <div className="font-bold text-slate-800 mt-0.5 truncate">{b.phone}</div>
                  </div>
                </div>

                {/* Additional metrics */}
                <div className="mt-3 grid grid-cols-3 gap-1.5 text-center text-xs">
                  <div className="p-2 rounded-xl bg-teal-50/50 border border-teal-100/60">
                    <div className="text-xs font-bold text-teal-900">{branchUsers.length}</div>
                    <div className="text-[10px] text-teal-700">Personal</div>
                  </div>

                  <div className="p-2 rounded-xl bg-indigo-50/50 border border-indigo-100/60">
                    <div className="text-xs font-bold text-indigo-900">{branchChairs.length}</div>
                    <div className="text-[10px] text-indigo-700">Sillones</div>
                  </div>

                  <div className="p-2 rounded-xl bg-slate-100/70 border border-slate-200/60">
                    <div className="text-xs font-bold text-slate-800 font-mono">
                      {settings?.receiptSeries || '001-001'}
                    </div>
                    <div className="text-[10px] text-slate-500">Serie Legal</div>
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="mt-5 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                {canToggleStatus ? (
                  <button
                    type="button"
                    onClick={() => handleToggleStatus(b.id)}
                    title={b.status === 'ACTIVE' ? 'Desactivar sucursal' : 'Activar sucursal'}
                    className={`p-2.5 min-h-[40px] min-w-[40px] rounded-xl border transition-colors flex items-center justify-center cursor-pointer ${
                      b.status === 'ACTIVE'
                        ? 'border-slate-200 text-slate-600 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200'
                        : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                    }`}
                  >
                    <Power className="h-4 w-4" />
                  </button>
                ) : (
                  <span className="text-[10px] text-slate-400 font-semibold px-2 py-1 rounded bg-slate-50 border border-slate-100">
                    Solo Org Admin
                  </span>
                )}

                <div className="flex items-center gap-1.5 ml-auto">
                  {canManageThisBranch ? (
                    <>
                      <button
                        type="button"
                        onClick={() => handleOpenSettings(b)}
                        className="px-3 py-2 min-h-[40px] text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Settings className="h-3.5 w-3.5 text-slate-500" />
                        <span>Sillones & Reglas</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenEditBranch(b)}
                        className="px-3.5 py-2 min-h-[40px] text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 active:bg-teal-800 rounded-xl transition-colors shadow-xs flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Edit2 className="h-3.5 w-3.5" />
                        <span>Editar</span>
                      </button>
                    </>
                  ) : (
                    <span className="text-[10px] text-slate-400 font-medium italic">
                      Sucursal no asignada
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      )}

      <ListPagination
        currentPage={pagedBranches.currentPage}
        totalPages={pagedBranches.totalPages}
        totalItems={pagedBranches.totalItems}
        pageSize={pagedBranches.pageSize}
        startIndex={pagedBranches.startIndex}
        endIndex={pagedBranches.endIndex}
        onPageChange={setPage}
        onPageSizeChange={(size) => {
          setPageSize(size);
          setPage(1);
        }}
        itemLabel="sucursales"
      />

      {/* Modals */}
      <BranchModal
        isOpen={isBranchModalOpen}
        onClose={() => setIsBranchModalOpen(false)}
        branchToEdit={branchToEdit}
      />

      <BranchSettingsModal
        isOpen={isSettingsModalOpen}
        onClose={() => setIsSettingsModalOpen(false)}
        branch={branchToConfigure}
      />
    </div>
  );
};
