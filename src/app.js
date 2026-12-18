import express from 'express';
import path from 'node:path';
import textReadingRoutes from './routes/textReadingRoutes.js'
import textReadingMobileRoutes from './routes/textReadingMobileRoutes.js'
import linkReadingRoutes from './routes/linkReadingRoutes.js'
import anchorReadingRoutes from './routes/anchorReadingRoutes.js'
import imageReadingRoutes from './routes/imageReadingRoutes.js'
import fullAnalysisRoutes from './routes/fullAnalysisRoutes.js'
import qaExcelRoutes from './routes/qaExcelRoutes.js'
import authRoutes from './routes/authRoutes.js'
import adminUserRoutes from './routes/adminUserRoutes.js'
import qaRecordRoutes from './routes/qaRecordRoutes.js'
import { activeBrowsers } from './services/textReadingService.js'
import { activeBrowsersMobile } from './services/textReadingMobileService.js'
import { activeBrowsersLink } from './services/linkReadingService.js'
import { activeAnchorFetchControllers } from './services/anchorReadingService.js'
import { activeBrowsersFull } from './services/fullAnalysisService.js'
import { securityHeaders } from './middleware/securityHeaders.js'
import { httpsRedirect } from './middleware/httpsRedirect.js'
import { sessionMiddleware } from './middleware/sessionMiddleware.js'
import { publicAllowList } from './middleware/publicAllowList.js'
import { requireAuth } from './middleware/requireAuth.js'
import { requireRole } from './middleware/requireRole.js'
import { requireAdminPage, requirePageRole } from './middleware/requireAdminPage.js'
import { requirePasswordChanged } from './middleware/requirePasswordChanged.js'
import { originCheck } from './middleware/originCheck.js'
import { requireDealerCmsHost } from './middleware/requireDealerCmsHost.js'
import { notFoundHandler, errorHandler } from './middleware/errorHandler.js'
import { PUBLIC_DIR } from './paths.js'

// Middleware order is the protection model of design §6. Default deny:
// only the public allow-list (step 4) answers anonymous requests; every
// route and static file mounted below requireAuth needs a session.
export function createApp({ config, pool }) {
  if (!config || !pool) {
    throw new Error('createApp requires config and pool: authentication is always on (T8).');
  }
  const app = express();

  // §6 step 1: trust proxy + HTTPS redirect/HSTS in production (T10) +
  // security headers.
  app.set('trust proxy', config.trustProxy ?? 0);
  app.use(httpsRedirect(config.nodeEnv, config.appOrigin));
  app.use(securityHeaders);
  // §6 step 2
  app.use(express.json({ limit: '5mb' }));
  // §6 step 3: attaches req.user / req.session, never blocks.
  app.use(sessionMiddleware({ pool, secure: config.nodeEnv === 'production' }));
  // §6 step 4: the ONLY anonymous resources (login page + script, shared
  // CSS, healthz). Files served from src/paths.js, not from the cwd.
  app.use(publicAllowList());
  // §6 step 5: CSRF — every state-changing request, public ones included.
  app.use(originCheck(config.appOrigin));
  // §6 steps 4/5: POST /api/auth/login is public and origin-checked
  // ("POST /api/auth/login (+ originCheck)"). Logout joins it here (L25):
  // §7.1 idempotency — it revokes the session when the cookie is valid and
  // always answers 204 clearing the cookie, so it must not sit behind
  // requireAuth. Both answer before requireAuth but after originCheck.
  app.use('/api/auth', authRoutes({ pool, config, only: ['login', 'logout'] }));
  // §6 step 6: default deny. APIs → 401 unauthenticated; pages → 302 login.
  app.use(requireAuth());
  // §6 step 7: while must_change_password is set, only the change-password
  // flow may run (allow-list inside the middleware).
  app.use(requirePasswordChanged());
  // §6 step 8 minus logout.
  app.use('/api/auth', authRoutes({ pool, config, only: ['me', 'change-password'] }));
  // §6 step 9: user administration (§7.2). requireRole('admin') answers
  // 403 forbidden before any handler; the guards of §7.2 (last_admin,
  // self_change) live in the service.
  app.use('/api/admin/users', requireRole('admin'), adminUserRoutes({ pool }));
  app.use('/api/admin/qa-excel', requireRole('admin'), qaExcelRoutes);

  // §6 step 9b: save a QA (PLAN F2) and the Shadow's review routes (F5).
  // Behind requireAuth + requirePasswordChanged. POST /, GET /mine and
  // PATCH /:id have NO role guard on purpose — qa_engineer and qa_shadow
  // both save their own records (D5) and the owner comes from the session.
  // The F5 routes inside the same router carry requireRole('qa_shadow')
  // themselves, so the guard only covers what it must (D6, D14).
  app.use('/api/qa-records', qaRecordRoutes({ pool }));

  // §6 step 10: existing QA routers, contract unchanged (S12).
  app.use('/api/text-reading', requireDealerCmsHost, textReadingRoutes);
  app.use('/api/text-reading-mobile', requireDealerCmsHost, textReadingMobileRoutes);
  app.use('/api/link-reading', requireDealerCmsHost, linkReadingRoutes);
  app.use('/api/anchor-reading', requireDealerCmsHost, anchorReadingRoutes);
  app.use('/api/image-reading', requireDealerCmsHost, imageReadingRoutes);
  app.use('/api/full-analysis', requireDealerCmsHost, fullAnalysisRoutes);

  // Endpoint to cancel/stop all active processes
  app.post('/api/cancel', async (req, res) => {
    let closed = 0;
    for (const controller of activeAnchorFetchControllers) controller.abort();
    activeAnchorFetchControllers.clear();
    const allSets = [activeBrowsers, activeBrowsersMobile, activeBrowsersLink, activeBrowsersFull];
    for (const set of allSets) {
      for (const browser of set) {
        try { await browser.close(); closed++; } catch {}
      }
      set.clear();
    }
    console.log(`[cancel] Closed ${closed} active browsers`);
    res.json({ cancelled: true, browsersClosed: closed });
  });

  // §6 step 11: protected static files and the index page. The admin screen
  // is gated by the ROLE, not only by the session (§7.2, plan T9b): a
  // signed-in non-admin gets 403 even typing the URL, while every other file
  // in public/ stays behind requireAuth alone.
  app.use(requireAdminPage([
    '/admin-users.html',
    '/admin-users.js',
    '/admin-qa.html',
    '/admin-qa.js',
    '/upload-csv.html',
    '/upload-csv.js',
    '/csv-header.js',
  ]));
  // PLAN F4: the Shadow screen is qa_shadow-only (D6: the Admin assigns the
  // role weekly). Same shape as the admin gate — a session with any other
  // role answers 403 even typing the URL. Fase 6b (D36) splits the area into
  // three pages (Queue, Review, History); their scripts are assets of those
  // pages, so they are gated with them.
  app.use(
    requirePageRole('qa_shadow', [
      '/shadow.html',
      '/shadow-review.html',
      '/shadow-history.html',
      '/shadow-common.js',
      '/shadow-queue.js',
      '/shadow-review.js',
      '/shadow-history.js',
    ])
  );
  app.use(express.static(PUBLIC_DIR, { index: false }));
  app.get('/', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  // §6 step 12
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
