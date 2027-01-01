import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import path from 'node:path';
import { ZodError } from 'zod';
import { config } from './config.js';
import { csrfGuard, loadSession } from './lib/auth.js';
import { HttpError } from './lib/util.js';
import { authRouter } from './routes/auth.js';
import { usersRouter } from './routes/users.js';
import { customersRouter } from './routes/customers.js';
import { ordersRouter } from './routes/orders.js';
import { paymentsRouter } from './routes/payments.js';
import { filesRouter } from './routes/files.js';
import { inventoryRouter } from './routes/inventory.js';
import { auditRouter, backupRouter, cronRouter, dashboardRouter, notificationsRouter, queueRouter, reportsRouter, whatsappRouter } from './routes/misc.js';

const SELLER_ALLOWED: [string, RegExp][] = [
  ['GET', /^\/health$/],
  ['GET', /^\/auth\/me$/],
  ['POST', /^\/auth\/(login|logout|change-password)$/],
  ['GET', /^\/inventory\/staff\/home$/],
  ['POST', /^\/inventory\/staff\/items$/],
  ['POST', /^\/inventory\/products\/[0-9a-f-]{36}\/stock-in$/],
  ['POST', /^\/inventory\/sales$/],
  ['POST', /^\/inventory\/sales\/[0-9a-f-]{36}\/(status|credit)$/],
];

export function buildApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
          scriptSrc: ["'self'"],
          connectSrc: ["'self'"],
          fontSrc: ["'self'", 'data:'],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );

  // Webhook needs the raw body for signature verification, so mount it before JSON parsing.
  app.use('/api/whatsapp', whatsappRouter);

  app.use(express.json({ limit: '200kb' }));
  app.use(cookieParser());
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', loadSession, csrfGuard);

  // Manager login: Owner-level work access, but the Team (users), Audit log and Backup stay with the real Owner.
  app.use('/api', (req, _res, next) => {
    if (req.user?.realRole !== 'stock') return next();
    const adminOnly = req.path.startsWith('/audit') || req.path.startsWith('/backup') || (req.path.startsWith('/users') && req.method !== 'GET');
    next(adminOnly ? new HttpError(403, 'Team aur Audit log sirf Owner ke liye hain') : undefined);
  });

  // Staff login ('seller'): only what the Sell / Stock / COD screens need. Everything else is closed by default.
  app.use('/api', (req, _res, next) => {
    if (req.user?.realRole !== 'seller') return next();
    const ok = SELLER_ALLOWED.some(([m, re]) => m === req.method && re.test(req.path));
    next(ok ? undefined : new HttpError(403, 'Ye sirf Owner dekh sakta hai'));
  });

  // Which web build is being served; open apps compare it with their own and update themselves.
  let web: string | null = null;
  try { web = fs.readFileSync(path.join(path.resolve(config.webDist), 'index.html'), 'utf8').match(/\/assets\/index-[\w-]+\.js/)?.[0] ?? null; } catch { /* no web build (tests) */ }
  app.get('/api/health', async (_req, res) => res.json({ ok: true, web, demoMode: config.demoMode, time: new Date().toISOString() }));
  app.use('/api/auth', authRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/customers', customersRouter);
  app.use('/api/orders', ordersRouter);
  app.use('/api/payments', paymentsRouter);
  app.use('/api/files', filesRouter);
  app.use('/api/inventory', inventoryRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/queue', queueRouter);
  app.use('/api/notifications', notificationsRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api/audit', auditRouter);
  app.use('/api/cron', cronRouter);
  app.use('/api/backup', backupRouter);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

  // Links the YAGAMI Stock Android app (android-stock/) to this site, so it opens full screen and owns its alerts.
  app.get('/.well-known/assetlinks.json', (_req, res) => {
    res.json([{
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app', package_name: 'in.yagami.stock',
        sha256_cert_fingerprints: ['A4:1F:D0:C4:0A:86:EB:8E:BC:EE:0F:54:0B:0D:79:E4:7E:9A:D7:9F:12:7B:61:CE:A5:5E:89:65:B8:D6:05:32'],
      },
    }]);
  });

  // Serve the built PWA
  const dist = path.resolve(config.webDist);
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h', setHeaders: (res, p) => { if (p.endsWith('sw.js') || p.endsWith('.webmanifest')) res.setHeader('Cache-Control', 'no-cache'); } }));
    app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return res.status(400).json({ error: `${first.path.join('.') || 'input'}: ${first.message}`, issues: err.issues });
    }
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, details: err.details });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    if (err?.code === '23505') return res.status(409).json({ error: 'Duplicate entry' });
    if (err?.code === '22P02') return res.status(400).json({ error: 'Invalid identifier' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });
  return app;
}
