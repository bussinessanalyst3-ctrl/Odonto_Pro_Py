import React from 'react';
import { AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react';
import {
  isChunkReloadInProgress,
  isDynamicChunkLoadError,
  reportClientErrorToServer,
  triggerControlledChunkReload,
} from '../../utils/chunkRecovery.ts';

interface ModuleErrorBoundaryProps {
  moduleId: string;
  sessionToken?: string;
  children: React.ReactNode;
}

interface ModuleErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
  isAutoReloading: boolean;
  retryCount: number;
}

export class ModuleErrorBoundary extends React.Component<
  ModuleErrorBoundaryProps,
  ModuleErrorBoundaryState
> {
  constructor(props: ModuleErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      isChunkError: false,
      isAutoReloading: false,
      retryCount: 0,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ModuleErrorBoundaryState> {
    const reloading = isChunkReloadInProgress();
    return {
      hasError: true,
      isChunkError: reloading || isDynamicChunkLoadError(error),
      isAutoReloading: reloading,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    // Si ya hay una recarga automática de chunks en curso tras un deploy, no mostrar error ni ensuciar logs
    if (isChunkReloadInProgress()) {
      this.setState({ isChunkError: true, isAutoReloading: true });
      return;
    }

    const chunkErr = isDynamicChunkLoadError(error);
    const combinedStack = [error?.stack, info?.componentStack].filter(Boolean).join('\n');

    if (chunkErr) {
      const willReload = triggerControlledChunkReload({
        moduleId: this.props.moduleId,
        message: error?.message || 'Error al cargar módulo dinámico',
        stack: combinedStack,
        errorCode: 'CHUNK_LOAD_ERROR',
        sessionToken: this.props.sessionToken,
      });
      if (willReload) {
        this.setState({ isChunkError: true, isAutoReloading: true });
      }
      return;
    }

    reportClientErrorToServer({
      moduleId: this.props.moduleId,
      source: 'frontend',
      route: `/ui/${this.props.moduleId}`,
      message: error?.message || error?.name || 'Error de renderizado en módulo',
      stack: combinedStack,
      sessionToken: this.props.sessionToken,
    });
  }

  private handleRetry = (): void => {
    this.setState((prev) => ({
      hasError: false,
      isChunkError: false,
      isAutoReloading: false,
      retryCount: prev.retryCount + 1,
    }));
  };

  private handleFullReload = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      if (this.state.isAutoReloading) {
        return (
          <div
            role="status"
            className="max-w-lg mx-auto my-8 md:my-12 p-6 md:p-8 bg-white border border-teal-200 rounded-2xl shadow-xs text-center"
          >
            <div className="h-12 w-12 rounded-xl bg-teal-50 text-teal-600 border border-teal-100 flex items-center justify-center mx-auto mb-4">
              <RefreshCw className="h-6 w-6 animate-spin" aria-hidden="true" />
            </div>
            <h3 className="text-base md:text-lg font-bold text-slate-900 mb-1.5">
              Actualizando a la versión más reciente...
            </h3>
            <p className="text-xs md:text-sm text-slate-600">
              Detectamos una actualización publicada en el servidor. Recargando el módulo automáticamente.
            </p>
          </div>
        );
      }

      return (
        <div
          role="alert"
          className="max-w-lg mx-auto my-8 md:my-12 p-6 md:p-8 bg-white border border-rose-200 rounded-2xl shadow-xs text-center"
        >
          <div className="h-12 w-12 rounded-xl bg-rose-50 text-rose-600 border border-rose-100 flex items-center justify-center mx-auto mb-4">
            <AlertTriangle className="h-6 w-6" aria-hidden="true" />
          </div>
          <h3 className="text-base md:text-lg font-bold text-slate-900 mb-1.5">
            {this.state.isChunkError
              ? 'Hay una nueva versión disponible del sistema.'
              : 'Este módulo tuvo un problema. Intente nuevamente.'}
          </h3>
          <p className="text-xs md:text-sm text-slate-600 mb-6">
            {this.state.isChunkError
              ? 'El archivo anterior de este módulo fue reemplazado por una actualización. Recargue la página para cargar la versión vigente.'
              : 'El resto del sistema continúa funcionando con normalidad. Puede reintentar o cambiar de módulo desde el menú.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {this.state.isChunkError ? (
              <button
                type="button"
                onClick={this.handleFullReload}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-sm font-semibold transition-colors shadow-xs cursor-pointer"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>Recargar aplicación</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={this.handleRetry}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-sm font-semibold transition-colors shadow-xs cursor-pointer"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  <span>Reintentar</span>
                </button>
                <button
                  type="button"
                  onClick={this.handleFullReload}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-sm font-semibold transition-colors cursor-pointer"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  <span>Recargar página</span>
                </button>
              </>
            )}
          </div>
        </div>
      );
    }

    return <React.Fragment key={this.state.retryCount}>{this.props.children}</React.Fragment>;
  }
}
