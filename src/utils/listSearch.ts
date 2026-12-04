import { normalizeSearchText } from './comboboxSearch.ts';

export { normalizeSearchText };

export const DEFAULT_LIST_PAGE_SIZE = 25;
export const LIST_PAGE_SIZE_OPTIONS = [25, 50] as const;
export type ListPageSize = (typeof LIST_PAGE_SIZE_OPTIONS)[number];

export interface IndexedSearchItem<T> {
  item: T;
  haystack: string;
}

export interface PaginationResult<T> {
  pageItems: T[];
  totalItems: number;
  totalPages: number;
  currentPage: number;
  pageSize: number;
  startIndex: number;
  endIndex: number;
}

/**
 * Une y normaliza una sola vez los campos buscables de una entidad
 * (insensible a mayúsculas, tildes y espacios múltiples).
 */
export function buildNormalizedHaystack(
  values: Array<string | number | null | undefined>
): string {
  const parts: string[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v !== null && v !== undefined && v !== '') {
      parts.push(String(v));
    }
  }
  return normalizeSearchText(parts.join(' '));
}

/**
 * Tokeniza una consulta en palabras normalizadas para búsqueda multi-palabra
 * en cualquier orden.
 */
export function tokenizeSearchQuery(rawQuery: string): string[] {
  const normalized = normalizeSearchText(rawQuery);
  if (!normalized) return [];
  return normalized.split(' ').filter(Boolean);
}

/**
 * Evalúa si un texto previamente normalizado contiene todos los tokens
 * de la búsqueda en cualquier orden y en cualquier posición.
 */
export function matchesSearchTokens(
  normalizedHaystack: string,
  tokens: string[]
): boolean {
  if (tokens.length === 0) return true;
  if (!normalizedHaystack) return false;
  for (let i = 0; i < tokens.length; i++) {
    if (!normalizedHaystack.includes(tokens[i])) {
      return false;
    }
  }
  return true;
}

/**
 * Evalúa una búsqueda multi-palabra sin tildes ni mayúsculas directamente
 * contra un texto previamente normalizado.
 */
export function matchesMultiWordSearch(
  normalizedHaystack: string,
  rawQuery: string
): boolean {
  const tokens = tokenizeSearchQuery(rawQuery);
  return matchesSearchTokens(normalizedHaystack, tokens);
}

/**
 * Pre-normaliza un arreglo una sola vez (ideal para envolver en useMemo)
 * para mantener filtrado instantáneo incluso con miles de registros.
 */
export function prepareSearchIndex<T>(
  items: T[] | null | undefined,
  getFields: (item: T) => Array<string | number | null | undefined>
): IndexedSearchItem<T>[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const indexed = new Array<IndexedSearchItem<T>>(items.length);
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    indexed[i] = {
      item,
      haystack: buildNormalizedHaystack(getFields(item)),
    };
  }
  return indexed;
}

/**
 * Filtra un índice pre-normalizado por consulta multi-palabra en cualquier orden.
 */
export function filterPreparedItems<T>(
  indexed: IndexedSearchItem<T>[],
  rawQuery: string
): T[] {
  const tokens = tokenizeSearchQuery(rawQuery);
  if (tokens.length === 0) {
    return indexed.map((entry) => entry.item);
  }
  const result: T[] = [];
  for (let i = 0; i < indexed.length; i++) {
    if (matchesSearchTokens(indexed[i].haystack, tokens)) {
      result.push(indexed[i].item);
    }
  }
  return result;
}

/**
 * Pagina de forma segura cualquier listado (25 o 50 por página),
 * ajustando la página actual cuando los filtros reducen el total.
 */
export function paginateItems<T>(
  items: T[] | null | undefined,
  page: number,
  pageSize: number = DEFAULT_LIST_PAGE_SIZE
): PaginationResult<T> {
  const safeList = Array.isArray(items) ? items : [];
  const safeSize = Math.max(1, Math.floor(Number(pageSize) || DEFAULT_LIST_PAGE_SIZE));
  const totalItems = safeList.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const currentPage = Math.min(Math.max(1, Math.floor(Number(page) || 1)), totalPages);
  const startZero = (currentPage - 1) * safeSize;
  const pageItems = safeList.slice(startZero, startZero + safeSize);
  const startIndex = totalItems === 0 ? 0 : startZero + 1;
  const endIndex = totalItems === 0 ? 0 : startZero + pageItems.length;

  return {
    pageItems,
    totalItems,
    totalPages,
    currentPage,
    pageSize: safeSize,
    startIndex,
    endIndex,
  };
}

export function compareStringsSpanish(a: unknown, b: unknown): number {
  return String(a ?? '').localeCompare(String(b ?? ''), 'es', {
    sensitivity: 'base',
    numeric: true,
  });
}

export function toTimestampSafe(val: unknown): number {
  if (!val) return 0;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? 0 : val.getTime();
  const parsed = new Date(String(val)).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}
