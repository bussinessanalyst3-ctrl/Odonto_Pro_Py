import React, { lazy } from 'react';
import { getApiBaseUrl } from '../config/apiConfig.ts';

export const CHUNK_RELOAD_STORAGE_KEY = 'odontopro_chunk_reload_guard';
export const CHUNK_RELOAD_COOLDOWN_MS = 30_000;

const CLIENT_REPORT_COOLDOWN_MS = 10_000;
const lastReportByKey = new Map<string, number>();

let activeUiModule: string | null = null;
let chunkReloadInProgress = false;

const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /loading chunk [\w-]+ failed/i,
  /loading css chunk [\w-]+ failed/i,
  /chunkloaderror/i,
  /unable to preload css/i,
  /dynamically imported module/i,
];

export function setActiveUiModule(moduleId: string | null | undefined): void {
  const clean = typeof moduleId === 'string' ? moduleId.trim() : '';
  activeUiModule = clean || null;
}

export function isChunkReloadInProgress(): boolean {
  return chunkReloadInProgress;
}

export function resetChunkRecoveryStateForTests(): void {
  activeUiModule = null;
  chunkReloadInProgress = false;
  lastReportByKey.clear();
}

export function isDynamicChunkLoadError(err: unknown): boolean {
  if (!err) return false;
  const name = typeof err === 'object' && 'name' in err ? String((err as any).name || '') : '';
  const message =
    typeof err === 'string'
      ? err
      : typeof err === 'object' && 'message' in err
        ? String((err as any).message || '')
        : String(err);

  if (name.toLowerCase() === 'chunkloaderror') {
    return true;
  }
  return CHUNK_ERROR_PATTERNS.some((rx) => rx.test(message));
}

export interface ClientErrorReportPayload {
  moduleId: string;
  message: string;
  stack?: string;
  source?: 'frontend' | 'chunk';
  errorCode?: string;
  route?: string;
  sessionToken?: string;
}

export function reportClientErrorToServer(payload: ClientErrorReportPayload): void {
  try {
    const now = Date.now();
    const dedupeKey = `${payload.moduleId}:${payload.source || 'frontend'}:${payload.errorCode || ''}`;
    const last = lastReportByKey.get(dedupeKey) || 0;
    if (now - last < CLIENT_REPORT_COOLDOWN_MS) {
      return;
    }
    lastReportByKey.set(dedupeKey, now);

    const baseUrl = getApiBaseUrl();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (payload.sessionToken && !payload.sessionToken.startsWith('httpOnly_')) {
      headers.Authorization = `Bearer ${payload.sessionToken}`;
    }

    const body = JSON.stringify({
      module: payload.moduleId || 'other',
      source: payload.source || 'frontend',
      errorCode: payload.errorCode,
      route: payload.route || `/ui/${payload.moduleId || 'other'}`,
      message: String(payload.message || 'Error de interfaz en módulo').slice(0, 240),
      stack: payload.stack ? String(payload.stack).slice(0, 1800) : undefined,
    });

    void fetch(`${baseUrl}/api/client-errors`, {
      method: 'POST',
      credentials: 'include',
      headers,
      keepalive: true,
      body,
    }).catch(() => {
      // Silencioso: el reporte jamás debe interrumpir al usuario
    });
  } catch {
    // Silencioso
  }
}

/**
 * Ejecuta una única recarga controlada tras un error de chunk desactualizado.
 * Usa sessionStorage para prevenir bucles infinitos si el problema persiste.
 * Devuelve true si autorizó la recarga, false si ya se recargó dentro de la ventana de enfriamiento.
 */
export function canPerformControlledChunkReload(
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
  nowMs: number = Date.now()
): boolean {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : null);
    if (!store) return false;

    const raw = store.getItem(CHUNK_RELOAD_STORAGE_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && nowMs - parsed < CHUNK_RELOAD_COOLDOWN_MS) {
        return false;
      }
    }
    store.setItem(CHUNK_RELOAD_STORAGE_KEY, String(nowMs));
    return true;
  } catch {
    return false;
  }
}

export interface ControlledChunkReloadOptions {
  moduleId?: string;
  message?: string;
  stack?: string;
  errorCode?: string;
  sessionToken?: string;
  delayMs?: number;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  nowMs?: number;
  onReload?: () => void;
  onReportPersistentError?: (payload: ClientErrorReportPayload) => void;
}

/**
 * Ejecuta una recarga automática silenciosa cuando se detecta un chunk desactualizado tras un deploy.
 * - Si la recarga automática está autorizada (primera vez dentro de 30s): NO reporta error al
 *   Monitor de Salud y recarga inmediatamente para una transición limpia sin pantalla de error.
 * - Solo si el fallo persiste después de ya haberse intentado la recarga (dentro de 30s):
 *   reporta un único error real al Monitor de Salud con el módulo exacto afectado.
 */
export function triggerControlledChunkReload(
  options?: ControlledChunkReloadOptions
): boolean {
  if (chunkReloadInProgress) {
    return true;
  }

  const moduleId = options?.moduleId || inferActiveUiModule();

  if (canPerformControlledChunkReload(options?.storage, options?.nowMs)) {
    chunkReloadInProgress = true;
    const performReload =
      options?.onReload ??
      (() => {
        if (typeof window !== 'undefined') {
          window.location.reload();
        }
      });

    const delay = typeof options?.delayMs === 'number' ? options.delayMs : 0;
    if (delay > 0 && typeof window !== 'undefined') {
      window.setTimeout(performReload, delay);
    } else {
      performReload();
    }
    return true;
  }

  // El fallo persistió tras la recarga automática: reportar un único incidente real con el módulo correcto
  const reportFn = options?.onReportPersistentError ?? reportClientErrorToServer;
  reportFn({
    moduleId,
    source: 'chunk',
    errorCode: options?.errorCode || 'CHUNK_LOAD_ERROR',
    route: `/ui/${moduleId}`,
    message:
      options?.message ||
      'No se pudo cargar el módulo actualizado incluso después de recargar la aplicación',
    stack: options?.stack,
    sessionToken: options?.sessionToken,
  });

  return false;
}

function createChunkLoadError(message: string): Error {
  const err = new Error(message);
  err.name = 'ChunkLoadError';
  return err;
}

/**
 * Carga un componente nombrado mediante import() dinámico protegiendo contra:
 * 1) Chunks 404 tras un nuevo deploy (TypeError / ChunkLoadError).
 * 2) Promesas resueltas en `undefined` cuando `vite:preloadError` hace `preventDefault()`.
 *
 * Mientras la recarga controlada está en curso, mantiene la promesa pendiente para que
 * `<Suspense>` conserve el spinner de carga sin disparar `Cannot read properties of undefined`.
 */
export async function loadNamedModuleWithChunkRecovery<
  TModule extends Record<string, any>,
  TKey extends keyof TModule,
>(
  importer: () => Promise<TModule | undefined>,
  exportName: TKey,
  moduleId: string,
  reloadOptions?: Omit<ControlledChunkReloadOptions, 'moduleId' | 'message' | 'stack' | 'errorCode'>
): Promise<{ default: TModule[TKey] }> {
  try {
    const mod = await importer();
    if (mod && typeof mod === 'object' && mod[exportName]) {
      return { default: mod[exportName] };
    }

    const message = `Módulo dinámico ausente o desactualizado (${String(exportName)}) tras actualización del sistema`;
    const reloaded = triggerControlledChunkReload({
      ...reloadOptions,
      moduleId,
      message,
      errorCode: 'CHUNK_UNDEFINED_MODULE',
    });

    if (reloaded) {
      return new Promise<never>(() => {
        // Mantener <Suspense> activo mientras el navegador finaliza la recarga limpia
      });
    }

    throw createChunkLoadError(message);
  } catch (err) {
    if (isChunkReloadInProgress() || isDynamicChunkLoadError(err)) {
      const message =
        err instanceof Error ? err.message : String(err || 'Error al cargar módulo dinámico');
      const stack = err instanceof Error ? err.stack : undefined;
      const reloaded = triggerControlledChunkReload({
        ...reloadOptions,
        moduleId,
        message,
        stack,
        errorCode: 'CHUNK_LOAD_ERROR',
      });

      if (reloaded) {
        return new Promise<never>(() => {
          // Mantener <Suspense> activo mientras el navegador finaliza la recarga limpia
        });
      }

      if (err instanceof Error) {
        if (!isDynamicChunkLoadError(err)) {
          err.name = 'ChunkLoadError';
        }
        throw err;
      }
      throw createChunkLoadError(message);
    }

    throw err;
  }
}

export function lazyWithChunkRecovery<
  TModule extends Record<string, any>,
  TKey extends keyof TModule,
>(
  importer: () => Promise<TModule>,
  exportName: TKey,
  moduleId: string
): React.LazyExoticComponent<TModule[TKey]> {
  return lazy(() => loadNamedModuleWithChunkRecovery(importer, exportName, moduleId));
}

let globalHandlersInstalled = false;

export function installGlobalChunkErrorHandlers(): void {
  if (globalHandlersInstalled || typeof window === 'undefined') return;
  globalHandlersInstalled = true;

  // Listener oficial de Vite para errores de precarga / chunks ausentes tras un nuevo deploy
  window.addEventListener('vite:preloadError', (event: Event) => {
    const payload = (event as CustomEvent)?.detail ?? (event as any)?.payload ?? event;
    const message =
      payload instanceof Error
        ? payload.message
        : typeof payload?.message === 'string'
          ? payload.message
          : 'Failed to fetch dynamically imported module (vite:preloadError)';
    const stack = payload instanceof Error ? payload.stack : undefined;

    const reloaded = triggerControlledChunkReload({
      moduleId: inferActiveUiModule(),
      message,
      stack,
      errorCode: 'VITE_PRELOAD_ERROR',
    });

    if (reloaded && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
  });

  // Respaldo para import() dinámicos rechazados fuera del ciclo de preload de Vite
  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    if (!isDynamicChunkLoadError(event.reason)) return;
    const err = event.reason;
    const message = err instanceof Error ? err.message : String(err || 'Chunk load error');
    const stack = err instanceof Error ? err.stack : undefined;

    const reloaded = triggerControlledChunkReload({
      moduleId: inferActiveUiModule(),
      message,
      stack,
      errorCode: 'CHUNK_UNHANDLED_REJECTION',
    });

    if (reloaded) {
      event.preventDefault();
    }
  });
}

export function inferActiveUiModule(): string {
  if (activeUiModule) return activeUiModule;
  try {
    if (typeof window === 'undefined') return 'other';
    const path = window.location.pathname.replace(/^\/+|\/+$/g, '');
    if (path.startsWith('ui/')) return path.slice(3) || 'other';
    if (path === 'owner') return 'other';
    return 'other';
  } catch {
    return 'other';
  }
}
