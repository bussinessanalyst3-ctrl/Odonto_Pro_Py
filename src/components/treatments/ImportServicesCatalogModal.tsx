import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Upload,
  Download,
  FileSpreadsheet,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Play,
  Database,
  ShieldCheck,
  Filter,
  Trash2,
} from 'lucide-react';
import { dbStore } from '../../db/inMemoryStore.ts';
import { formatPYG } from '../../db/seeds/paraguay-catalogs.ts';
import {
  buildServiceCatalogTemplateCsv,
  CatalogImportStrategy,
  parseCatalogPygPrice,
  ParsedCatalogRowInput,
  parseServiceCatalogCsvFiles,
  sanitizeServiceCode,
} from '../../utils/serviceCatalogCsv.ts';
import { hasBackendSession, postAuthoritativeAction } from '../../services/authoritativeApi.ts';
import { useAuth } from '../../auth/authContext.tsx';

interface ImportServicesCatalogModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported?: (message: string) => void;
}

interface CatalogSimulationResult {
  mode: 'dry_run' | 'commit';
  importStrategy: CatalogImportStrategy;
  totalRows: number;
  validCount: number;
  skippedCount: number;
  errorCount: number;
  willCreateCount: number;
  willDeactivateCount: number;
  existingActiveCount: number;
  categoriesSummary: Array<{ category: string; count: number }>;
  outcomes: Array<{
    rowNumber: number;
    status: 'VALID' | 'SKIPPED' | 'ERROR';
    code?: string;
    category?: string;
    name?: string;
    basePrice?: number;
    reason?: string;
  }>;
  outcomesTruncated?: boolean;
  committed?: boolean;
  stateVersion?: number;
  upserts?: Record<string, any[]>;
}

const MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MB por archivo CSV

export const ImportServicesCatalogModal: React.FC<ImportServicesCatalogModalProps> = ({
  isOpen,
  onClose,
  onImported,
}) => {
  const { session } = useAuth();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [importStrategy, setImportStrategy] = useState<CatalogImportStrategy>('append');
  const [loadedFiles, setLoadedFiles] = useState<string[]>([]);
  const [rows, setRows] = useState<ParsedCatalogRowInput[]>([]);
  const [showOnlyIssues, setShowOnlyIssues] = useState<boolean>(false);
  const [searchFilter, setSearchFilter] = useState<string>('');
  const [simulation, setSimulation] = useState<CatalogSimulationResult | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [warningMsgs, setWarningMsgs] = useState<string[]>([]);

  const existingActiveServices = useMemo(() => {
    const snap = dbStore.getSnapshot();
    return (snap.services || []).filter(
      (s) => !s.deletedAt && String(s.status || 'ACTIVE').toUpperCase() !== 'INACTIVE'
    );
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    setWarningMsgs([]);
    setSimulation(null);
    setShowOnlyIssues(false);
    setSearchFilter('');
    setIsProcessing(false);
  }, [isOpen]);

  const rowStats = useMemo(() => {
    let included = 0;
    let valid = 0;
    let issues = 0;
    let excluded = 0;
    const categoryCounts = new Map<string, number>();

    for (const r of rows) {
      if (!r.include) {
        excluded += 1;
        continue;
      }
      included += 1;
      if (r.parseIssue || !r.name.trim() || r.basePrice === null) {
        issues += 1;
      } else {
        valid += 1;
        categoryCounts.set(r.category, (categoryCounts.get(r.category) || 0) + 1);
      }
    }

    return {
      total: rows.length,
      included,
      valid,
      issues,
      excluded,
      categories: Array.from(categoryCounts.entries()),
    };
  }, [rows]);

  const visibleRows = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    return rows.filter((r) => {
      if (showOnlyIssues) {
        const hasIssue = r.include && Boolean(r.parseIssue || !r.name.trim() || r.basePrice === null);
        if (!hasIssue) return false;
      }
      if (q) {
        return (
          r.name.toLowerCase().includes(q) ||
          r.category.toLowerCase().includes(q) ||
          r.code.toLowerCase().includes(q) ||
          r.description.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [rows, showOnlyIssues, searchFilter]);

  if (!isOpen) return null;

  const handleDownloadTemplate = () => {
    const csv = buildServiceCatalogTemplateCsv();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Plantilla_ODONTOPRO_Catalogo_Servicios.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files || []);
    if (fileList.length === 0) return;

    setErrorMsg(null);
    setWarningMsgs([]);
    setSimulation(null);

    try {
      const payloads: Array<{ fileName: string; content: string }> = [];
      for (const file of fileList) {
        if (file.size > MAX_FILE_BYTES) {
          throw new Error(`El archivo "${file.name}" supera el límite de 2 MB.`);
        }
        const content = await file.text();
        payloads.push({ fileName: file.name, content });
      }

      const existingCodes =
        importStrategy === 'append'
          ? existingActiveServices.map((s) => String(s.code || ''))
          : [];

      const parsed = parseServiceCatalogCsvFiles(payloads, existingCodes);
      if (parsed.rows.length === 0) {
        setErrorMsg(
          'No se encontraron filas válidas. Verifique que el CSV tenga encabezados (categoria, servicio, precio_pyg, observaciones).'
        );
        return;
      }
      if (parsed.rows.length > 1000) {
        setErrorMsg(`El lote tiene ${parsed.rows.length} filas y supera el máximo permitido de 1.000 servicios por importación.`);
        return;
      }

      setLoadedFiles(payloads.map((p) => p.fileName));
      setRows(parsed.rows);
      setWarningMsgs(parsed.warnings);
    } catch (err: any) {
      setErrorMsg(err?.message || 'No se pudo leer el archivo CSV seleccionado.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleClearFiles = () => {
    setLoadedFiles([]);
    setRows([]);
    setSimulation(null);
    setErrorMsg(null);
    setWarningMsgs([]);
  };

  const updateRowField = (
    rowNumber: number,
    patch: Partial<Pick<ParsedCatalogRowInput, 'include' | 'code' | 'basePriceRaw' | 'defaultDurationMin' | 'description'>>
  ) => {
    setSimulation(null);
    setRows((prev) =>
      prev.map((r) => {
        if (r.rowNumber !== rowNumber) return r;
        const next: ParsedCatalogRowInput = { ...r, ...patch };
        if (patch.code !== undefined) {
          next.code = sanitizeServiceCode(patch.code);
        }
        if (patch.basePriceRaw !== undefined) {
          const parsed = parseCatalogPygPrice(patch.basePriceRaw);
          if (parsed.ok) {
            next.basePrice = parsed.value;
            next.parseIssue = next.name.trim() ? undefined : 'Nombre del servicio vacío.';
          } else {
            next.basePrice = null;
            next.parseIssue = parsed.error;
          }
        }
        return next;
      })
    );
  };

  const handleExcludeAllIssues = () => {
    setSimulation(null);
    setRows((prev) =>
      prev.map((r) =>
        r.include && (r.parseIssue || !r.name.trim() || r.basePrice === null)
          ? { ...r, include: false }
          : r
      )
    );
    setShowOnlyIssues(false);
  };

  const buildPayloadRows = () =>
    rows.map((r) => ({
      rowNumber: r.rowNumber,
      category: r.category,
      code: r.code,
      name: r.name,
      basePrice: r.basePrice,
      basePriceRaw: r.basePriceRaw,
      defaultDurationMin: r.defaultDurationMin,
      description: r.description,
      include: r.include,
    }));

  const runImportRequest = async (mode: 'dry_run' | 'commit') => {
    if (isProcessing || rows.length === 0) return;

    if (mode === 'commit' && rowStats.issues > 0) {
      setErrorMsg(
        `Hay ${rowStats.issues} fila(s) incluida(s) sin precio válido. Ingrese un precio base en PYG o desmarque la fila antes de confirmar.`
      );
      setShowOnlyIssues(true);
      return;
    }

    setIsProcessing(true);
    setErrorMsg(null);

    try {
      const activeOrgId = dbStore.getSnapshot().organization?.id;
      const payload = {
        organizationId: activeOrgId,
        mode,
        importStrategy,
        rows: buildPayloadRows(),
      };

      let result: CatalogSimulationResult;
      if (hasBackendSession()) {
        result = await postAuthoritativeAction<CatalogSimulationResult>('/api/services/import', payload);
        if (mode === 'commit' && result.committed && result.upserts) {
          dbStore.applyAuthoritativeSync(result.upserts, result.stateVersion);
        }
      } else {
        result = dbStore.importServicesCatalog({
          rows: payload.rows,
          importStrategy,
          mode,
          actorUserId: session?.userId,
        }) as CatalogSimulationResult;
      }

      setSimulation(result);

      if (mode === 'commit' && result.committed) {
        const msg =
          importStrategy === 'replace_catalog'
            ? `Catálogo actualizado: ${result.willCreateCount} aranceles importados (${result.willDeactivateCount} anteriores pasados a inactivo conservando el historial).`
            : `Importación completada: ${result.willCreateCount} aranceles agregados al catálogo (${result.skippedCount} omitidos).`;
        onImported?.(msg);
        onClose();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'No se pudo procesar la importación del catálogo.');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white rounded-3xl max-w-5xl w-full shadow-2xl border border-slate-100 flex flex-col max-h-[92vh] animate-in fade-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 shrink-0">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-[#0F5C63] text-white flex items-center justify-center shadow-xs">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Importar Catálogo de Servicios (CSV)
              </h3>
              <p className="text-xs text-slate-500">
                Carga aranceles propios para la clínica activa sin afectar otras clínicas ni registros históricos.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-xl transition-colors disabled:opacity-50"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {/* Strategy & File Upload Row */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Strategy */}
            <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-2.5">
              <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-[#0F5C63]" />
                <span>Modo de incorporación en esta clínica</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => {
                    setImportStrategy('append');
                    setSimulation(null);
                  }}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    importStrategy === 'append'
                      ? 'bg-white border-[#0F5C63] ring-2 ring-[#0F5C63]/15'
                      : 'bg-white/60 border-slate-200 hover:bg-white'
                  }`}
                >
                  <div className="text-xs font-bold text-slate-900">Agregar al catálogo actual</div>
                  <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                    Mantiene los {existingActiveServices.length} servicios activos y suma los nuevos sin duplicar.
                  </p>
                </button>

                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => {
                    setImportStrategy('replace_catalog');
                    setSimulation(null);
                  }}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    importStrategy === 'replace_catalog'
                      ? 'bg-white border-amber-600 ring-2 ring-amber-500/20'
                      : 'bg-white/60 border-slate-200 hover:bg-white'
                  }`}
                >
                  <div className="text-xs font-bold text-slate-900">Reemplazar catálogo activo</div>
                  <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                    Pasa los {existingActiveServices.length} actuales a inactivo (preserva historial) y activa este CSV.
                  </p>
                </button>
              </div>
            </div>

            {/* File drop / upload */}
            <div className="p-4 rounded-2xl border border-dashed border-slate-300 bg-white flex flex-col justify-between gap-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-slate-800">
                    Archivos CSV de aranceles (puede seleccionar varios a la vez)
                  </div>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Columnas aceptadas: <span className="font-mono">categoria, servicio, precio_pyg, observaciones</span> (opcional: <span className="font-mono">codigo, duracion_min</span>).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  className="px-2.5 py-1.5 text-[11px] font-semibold text-[#0F5C63] bg-teal-50 hover:bg-teal-100 rounded-lg inline-flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Plantilla</span>
                </button>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.txt,text/csv"
                  multiple
                  onChange={handleFilesSelected}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3.5 py-2 text-xs font-semibold bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-xl inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>{loadedFiles.length > 0 ? 'Cambiar archivos CSV' : 'Seleccionar archivo(s) CSV'}</span>
                </button>

                {loadedFiles.length > 0 && (
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={handleClearFiles}
                    className="px-2.5 py-2 text-xs font-medium text-slate-600 hover:text-rose-700 hover:bg-rose-50 rounded-xl inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Limpiar</span>
                  </button>
                )}

                {loadedFiles.length > 0 && (
                  <span className="text-[11px] text-slate-600 truncate max-w-full">
                    {loadedFiles.length} archivo(s): {loadedFiles.join(', ')}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Errors & Warnings */}
          {errorMsg && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-2">
              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {warningMsgs.length > 0 && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-1">
              {warningMsgs.map((w, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Server Dry-Run Summary */}
          {simulation && (
            <div className="p-4 rounded-2xl border border-teal-200 bg-teal-50/60 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-teal-950">
                  <CheckCircle2 className="h-4 w-4 text-teal-700" />
                  <span>Resultado de simulación en servidor (aún no guardado)</span>
                </div>
                <span className="text-[11px] font-semibold text-teal-800">
                  Modo: {simulation.importStrategy === 'replace_catalog' ? 'Reemplazar catálogo activo' : 'Agregar al catálogo'}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                <div className="bg-white rounded-xl p-2.5 border border-teal-100">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">Se crearán</div>
                  <div className="text-lg font-bold text-teal-700 tabular-nums">{simulation.willCreateCount}</div>
                </div>
                <div className="bg-white rounded-xl p-2.5 border border-teal-100">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">Pasarán a inactivo</div>
                  <div className="text-lg font-bold text-amber-700 tabular-nums">{simulation.willDeactivateCount}</div>
                </div>
                <div className="bg-white rounded-xl p-2.5 border border-teal-100">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">Omitidos / Dup.</div>
                  <div className="text-lg font-bold text-slate-700 tabular-nums">{simulation.skippedCount}</div>
                </div>
                <div className="bg-white rounded-xl p-2.5 border border-teal-100">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">Errores</div>
                  <div className={`text-lg font-bold tabular-nums ${simulation.errorCount > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                    {simulation.errorCount}
                  </div>
                </div>
              </div>

              {simulation.categoriesSummary.length > 0 && (
                <div className="text-[11px] text-teal-900 flex flex-wrap gap-x-4 gap-y-1">
                  <span className="font-semibold">Categorías a incorporar:</span>
                  {simulation.categoriesSummary.map((c) => (
                    <span key={c.category}>
                      {c.category} (<strong>{c.count}</strong>)
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Editable Preview Table */}
          {rows.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex items-center gap-3 flex-wrap text-xs">
                  <span className="font-bold text-slate-900">
                    Vista previa editable ({rowStats.total} filas)
                  </span>
                  <span className="text-emerald-700 font-semibold">
                    Listos: {rowStats.valid}
                  </span>
                  {rowStats.issues > 0 && (
                    <span className="text-amber-700 font-semibold inline-flex items-center gap-1">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Pendientes de corregir: {rowStats.issues}
                    </span>
                  )}
                  {rowStats.excluded > 0 && (
                    <span className="text-slate-500">Excluidos: {rowStats.excluded}</span>
                  )}
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    type="text"
                    value={searchFilter}
                    onChange={(e) => setSearchFilter(e.target.value)}
                    placeholder="Filtrar vista previa..."
                    className="text-xs px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-teal-500 focus:outline-hidden w-44"
                  />
                  {rowStats.issues > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setShowOnlyIssues((v) => !v)}
                        className={`px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border inline-flex items-center gap-1 cursor-pointer ${
                          showOnlyIssues
                            ? 'bg-amber-100 border-amber-300 text-amber-900'
                            : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <Filter className="h-3.5 w-3.5" />
                        <span>{showOnlyIssues ? 'Ver todos' : `Solo alertas (${rowStats.issues})`}</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleExcludeAllIssues}
                        className="px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        Excluir filas sin precio
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                <div className="max-h-80 overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500 font-bold uppercase sticky top-0 z-10">
                      <tr>
                        <th className="py-2.5 px-3 w-10 text-center">Inc.</th>
                        <th className="py-2.5 px-3 w-24">Código</th>
                        <th className="py-2.5 px-3">Categoría</th>
                        <th className="py-2.5 px-3">Servicio / Observaciones</th>
                        <th className="py-2.5 px-3 w-36 text-right">Precio PYG</th>
                        <th className="py-2.5 px-3 w-20 text-right">Min.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {visibleRows.map((row) => {
                        const hasIssue =
                          row.include && Boolean(row.parseIssue || !row.name.trim() || row.basePrice === null);
                        return (
                          <tr
                            key={row.rowNumber}
                            className={
                              !row.include
                                ? 'bg-slate-50/70 opacity-55'
                                : hasIssue
                                  ? 'bg-amber-50/70'
                                  : 'hover:bg-slate-50/60'
                            }
                          >
                            <td className="py-2 px-3 text-center align-top pt-2.5">
                              <input
                                type="checkbox"
                                checked={row.include}
                                onChange={(e) => updateRowField(row.rowNumber, { include: e.target.checked })}
                                className="rounded border-slate-300 text-[#0F5C63] focus:ring-[#0F5C63] cursor-pointer"
                              />
                            </td>
                            <td className="py-2 px-3 align-top">
                              <input
                                type="text"
                                value={row.code}
                                disabled={!row.include}
                                onChange={(e) => updateRowField(row.rowNumber, { code: e.target.value })}
                                className="w-20 text-[11px] font-mono font-bold text-teal-900 bg-white border border-slate-200 rounded-lg px-2 py-1 focus:ring-1 focus:ring-teal-500 focus:outline-hidden disabled:bg-slate-100"
                              />
                            </td>
                            <td className="py-2 px-3 align-top text-slate-700 font-medium whitespace-nowrap">
                              {row.category}
                            </td>
                            <td className="py-2 px-3 align-top min-w-[240px]">
                              <div className="font-semibold text-slate-900">{row.name || '(Sin nombre)'}</div>
                              <input
                                type="text"
                                value={row.description}
                                disabled={!row.include}
                                placeholder="Observaciones opcionales..."
                                onChange={(e) => updateRowField(row.rowNumber, { description: e.target.value })}
                                className="mt-1 w-full text-[11px] text-slate-600 bg-white/80 border border-slate-200/80 rounded-lg px-2 py-0.5 focus:ring-1 focus:ring-teal-500 focus:outline-hidden disabled:bg-transparent"
                              />
                              {hasIssue && row.parseIssue && (
                                <div className="mt-1 text-[11px] font-semibold text-amber-800 flex items-center gap-1">
                                  <AlertTriangle className="h-3 w-3 shrink-0" />
                                  <span>{row.parseIssue}</span>
                                </div>
                              )}
                            </td>
                            <td className="py-2 px-3 align-top text-right">
                              <input
                                type="text"
                                inputMode="numeric"
                                value={row.basePriceRaw}
                                disabled={!row.include}
                                placeholder="Ej: 250000"
                                onChange={(e) => updateRowField(row.rowNumber, { basePriceRaw: e.target.value })}
                                className={`w-28 text-right text-xs font-bold rounded-lg px-2 py-1 border focus:outline-hidden focus:ring-1 ${
                                  hasIssue
                                    ? 'border-amber-400 bg-white text-amber-900 focus:ring-amber-500'
                                    : 'border-slate-200 bg-white text-slate-900 focus:ring-teal-500'
                                } disabled:bg-slate-100`}
                              />
                              {row.basePrice !== null && (
                                <div className="text-[10px] text-teal-700 font-semibold mt-0.5 tabular-nums">
                                  {formatPYG(row.basePrice)}
                                </div>
                              )}
                            </td>
                            <td className="py-2 px-3 align-top text-right">
                              <input
                                type="number"
                                min={5}
                                max={480}
                                step={5}
                                value={row.defaultDurationMin}
                                disabled={!row.include}
                                onChange={(e) =>
                                  updateRowField(row.rowNumber, {
                                    defaultDurationMin: Math.max(5, parseInt(e.target.value, 10) || 30),
                                  })
                                }
                                className="w-16 text-right text-xs bg-white border border-slate-200 rounded-lg px-2 py-1 focus:ring-1 focus:ring-teal-500 focus:outline-hidden disabled:bg-slate-100"
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0 bg-slate-50/60 rounded-b-3xl">
          <div className="text-[11px] text-slate-500">
            Los presupuestos, tratamientos y cobros ya emitidos conservan sus precios originales.
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isProcessing}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200/70 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>

            <button
              type="button"
              disabled={isProcessing || rows.length === 0}
              onClick={() => runImportRequest('dry_run')}
              className="px-4 py-2 text-xs font-semibold bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 rounded-xl inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5 text-[#0F5C63]" />
              <span>{isProcessing ? 'Procesando...' : 'Simular'}</span>
            </button>

            <button
              type="button"
              disabled={
                isProcessing ||
                rows.length === 0 ||
                rowStats.valid === 0 ||
                rowStats.issues > 0 ||
                !simulation
              }
              onClick={() => runImportRequest('commit')}
              title={!simulation ? 'Ejecute primero la simulación antes de confirmar' : undefined}
              className="px-5 py-2 text-xs font-semibold bg-[#0F5C63] hover:bg-[#0B474D] text-white rounded-xl inline-flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Database className="h-3.5 w-3.5" />
              <span>
                {isProcessing
                  ? 'Importando...'
                  : `Confirmar Importación (${simulation ? simulation.willCreateCount : rowStats.valid})`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
