import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getPgPool, loadDatabaseState } from './server/stateStore.ts';
import {
  apiRateLimitMiddleware,
  authenticateServerRequest,
  corsAndCsrfMiddleware,
  loadServerSessions,
  securityHeadersMiddleware,
} from './server/security.ts';
import {
  allowClientErrorReport,
  inferModuleFromRoute,
  normalizeModuleId,
  recordSystemError,
} from './server/healthMonitor.ts';
import { createAuthRouter } from './server/routes/authRoutes.ts';
import { createDbSyncRouter } from './server/routes/dbSyncRoutes.ts';
import { createAdminRouter } from './server/routes/adminRoutes.ts';
import { createPatientsPayrollRouter } from './server/routes/patientsPayrollRoutes.ts';
import { createClinicalBillingRouter } from './server/routes/clinicalBillingRoutes.ts';
import { createOwnerRouter } from './server/routes/ownerRoutes.ts';
import { createHistoricalImportRouter } from './server/routes/historicalImportRoutes.ts';
import { createSuperAdminRouter } from './server/routes/superAdminRoutes.ts';
import {
  autoCloseAllStaleCashRegisters,
  getAsuncionTimeParts,
} from './server/cashShiftGuard.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function createConfiguredApp(options?: {
  skipFrontend?: boolean;
  staticDistPath?: string;
}): Promise<express.Express> {
  await loadDatabaseState();
  await loadServerSessions();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Middlewares globales de seguridad, CORS/CSRF, Rate Limit
  app.use(securityHeadersMiddleware);
  app.use(corsAndCsrfMiddleware);
  app.use('/api/', apiRateLimitMiddleware);

  // Endpoint liviano para reportes sanitizados del ErrorBoundary y errores de chunks (límite 4 KB, sesión obligatoria)
  app.post(
    '/api/client-errors',
    express.json({ limit: '4kb' }),
    (err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (err) {
        return res.status(204).end();
      }
      return next();
    },
    (req: express.Request, res: express.Response) => {
      try {
        const auth = authenticateServerRequest(req);
        // Descarta en silencio cualquier solicitud sin sesión válida
        if (!auth.authenticated || !auth.user) {
          return res.status(204).end();
        }
        const moduleId = normalizeModuleId(req.body?.module);
        const userId = String(auth.user.id || '');
        if (!allowClientErrorReport(userId, moduleId)) {
          return res.status(204).end();
        }
        const rawSource = String(req.body?.source || '').trim().toLowerCase();
        const source = rawSource === 'chunk' ? 'chunk' : 'frontend';
        const rawMessage = typeof req.body?.message === 'string' ? req.body.message : 'Error de interfaz en módulo';
        const rawRoute = typeof req.body?.route === 'string' && req.body.route.trim()
          ? req.body.route
          : `/ui/${moduleId}`;
        const rawErrorCode = typeof req.body?.errorCode === 'string' ? req.body.errorCode : undefined;
        const rawStack = typeof req.body?.stack === 'string' ? req.body.stack : undefined;
        const userName = `${auth.user.firstName || ''} ${auth.user.lastName || ''}`.trim() || auth.user.username || undefined;

        recordSystemError({
          source,
          module: moduleId,
          route: rawRoute,
          method: source === 'chunk' ? 'CHUNK' : 'UI',
          statusCode: 500,
          errorCode: rawErrorCode,
          message: rawMessage,
          stackTrace: rawStack,
          organizationId: auth.user.organizationId,
          userId,
          userName,
        });
      } catch {
        // Nunca interrumpir al cliente
      }
      return res.status(204).end();
    }
  );

  // Observador liviano para respuestas >= 500 devueltas directamente por rutas (excluye 4xx y /api/health*)
  app.use('/api/', (req, res, next) => {
    try {
      res.on('finish', () => {
        try {
          if (res.statusCode < 500 || (res as any).__healthRecorded) return;
          const url = req.originalUrl || req.path || '';
          if (url.startsWith('/api/health')) return;
          const deltaCols =
            url.startsWith('/api/db/delta') && req.body && typeof req.body === 'object'
              ? [
                  ...Object.keys((req.body as any).upserts || {}),
                  ...Object.keys((req.body as any).deletes || {}),
                ]
              : undefined;
          recordSystemError({
            source: 'backend',
            module: inferModuleFromRoute(url, deltaCols),
            route: url,
            method: req.method,
            statusCode: res.statusCode,
            message: `Error HTTP ${res.statusCode} en servidor`,
          });
        } catch {
          // Nunca afectar la respuesta
        }
      });
    } catch {
      // Nunca afectar la petición
    }
    next();
  });

  app.use(express.json({ limit: '25mb' }));

  // Rutas modulares de API Backend
  app.use('/api/auth', createAuthRouter());
  app.use('/api/owner', createOwnerRouter());
  app.use('/api/superadmin', createSuperAdminRouter());
  app.use('/api', createDbSyncRouter());
  app.use('/api', createAdminRouter());
  app.use('/api', createPatientsPayrollRouter());
  app.use('/api', createClinicalBillingRouter());
  app.use('/api', createHistoricalImportRouter());

  // Manejador centralizado de errores para /api/* (incluye JSON malformado y errores no controlados)
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }
    const statusCode =
      typeof err?.status === 'number'
        ? err.status
        : typeof err?.statusCode === 'number'
          ? err.statusCode
          : 500;
    if (statusCode >= 500) {
      console.error(`[Server Error] ${req.method} ${req.originalUrl}:`, err?.message || err);
      try {
        (res as any).__healthRecorded = true;
        const url = req.originalUrl || req.path || '/';
        if (!url.startsWith('/api/health')) {
          const deltaCols =
            url.startsWith('/api/db/delta') && req.body && typeof req.body === 'object'
              ? [
                  ...Object.keys((req.body as any).upserts || {}),
                  ...Object.keys((req.body as any).deletes || {}),
                ]
              : undefined;
          const maybeAuth = authenticateServerRequest(req);
          const userName = maybeAuth.authenticated && maybeAuth.user
            ? `${maybeAuth.user.firstName || ''} ${maybeAuth.user.lastName || ''}`.trim()
            : undefined;
          recordSystemError({
            source: 'backend',
            module: inferModuleFromRoute(url, deltaCols),
            route: url,
            method: req.method,
            statusCode,
            message: err?.message || 'Error interno del servidor',
            stackTrace: typeof err?.stack === 'string' ? err.stack : undefined,
            organizationId: maybeAuth.authenticated ? maybeAuth.user?.organizationId : undefined,
            userId: maybeAuth.authenticated ? maybeAuth.user?.id : undefined,
            userName,
          });
        }
      } catch {
        // Nunca afectar la respuesta original
      }
    }
    if (req.path.startsWith('/api/')) {
      return res.status(statusCode).json({
        error:
          statusCode === 400 && err?.type === 'entity.parse.failed'
            ? 'JSON inválido en el cuerpo de la solicitud.'
            : statusCode >= 500
              ? 'Error interno del servidor al procesar la solicitud.'
              : err?.message || 'Error al procesar la solicitud.',
      });
    }
    return res.status(statusCode).send('Error interno del servidor.');
  });

  if (options?.skipFrontend) {
    return app;
  }

  // Vite / Static Frontend Integration (lazy-import Vite only outside compiled dist production)
  const isProduction = process.env.NODE_ENV === 'production' || Boolean(options?.staticDistPath);
  const distPath = options?.staticDistPath ? path.resolve(options.staticDistPath) : path.join(__dirname, 'dist');
  if (!isProduction || !fs.existsSync(distPath)) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // 1. Assets con hash de Vite (/assets/*): caché inmutable de 1 año y 404 explícito si el hash ya no existe
    const assetsPath = path.join(distPath, 'assets');
    app.use(
      '/assets',
      express.static(assetsPath, {
        index: false,
        maxAge: '1y',
        immutable: true,
        setHeaders: (res) => {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        },
      })
    );
    app.use('/assets', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      return res.status(404).type('text/plain').send('Asset chunk not found');
    });

    // 2. Otros archivos estáticos de dist (excluyendo index.html que nunca debe quedar cacheado)
    app.use(
      express.static(distPath, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }
        },
      })
    );

    // 3. Fallback SPA: siempre entrega index.html fresco (no-store) para evitar referencias a hashes viejos tras deploy
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        return next();
      }
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      return res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  return app;
}

async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  if (process.env.NODE_ENV === 'production') {
    if (!process.env.DATABASE_URL) {
      console.warn('[OdontoPro Security] WARN: NODE_ENV=production sin DATABASE_URL; operando en fallback local.');
    }
    if (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.length < 32) {
      console.warn('[OdontoPro Security] WARN: AUTH_SECRET no definido o menor a 32 caracteres.');
    }
  }
  const app = await createConfiguredApp();

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`[OdontoPro Server] Running on http://0.0.0.0:${PORT}`);
  });

  // Cierre automático de cajas abiertas vencidas: respaldo al arranque + planificador 23:59 (America/Asuncion)
  autoCloseAllStaleCashRegisters({ trigger: 'STARTUP' }).catch((err) => {
    console.warn('[OdontoPro Auto-Close] Startup stale cash check warning:', err?.message || err);
  });

  let autoCloseRunning = false;
  const autoCloseTimer = setInterval(async () => {
    if (autoCloseRunning) return;
    autoCloseRunning = true;
    try {
      const now = new Date();
      const pyTime = getAsuncionTimeParts(now);
      const isEndOfDayWindow = pyTime.hour === 23 && pyTime.minute >= 59;
      await autoCloseAllStaleCashRegisters({
        referenceDate: now,
        closeEvenIfTodayAtEndOfDay: isEndOfDayWindow,
        trigger: 'SCHEDULED_EOD',
      });
    } catch (err: any) {
      console.warn('[OdontoPro Auto-Close] Scheduled check warning:', err?.message || err);
    } finally {
      autoCloseRunning = false;
    }
  }, 60_000);
  autoCloseTimer.unref();

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(autoCloseTimer);
    console.log(`[OdontoPro Server] Received ${signal}. Draining connections cleanly...`);

    const forceTimer = setTimeout(() => {
      console.error('[OdontoPro Server] Forced shutdown after timeout.');
      process.exit(1);
    }, 10000);
    forceTimer.unref();

    server.close(async () => {
      try {
        const pool = getPgPool();
        if (pool) {
          await pool.end();
        }
      } catch (err) {
        console.error('[OdontoPro Server] Error closing PostgreSQL pool:', err);
      }
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
}

const isMainEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainEntry) {
  startServer().catch((err) => {
    console.error('[OdontoPro Server] Fatal startup error:', err);
    process.exit(1);
  });
}
