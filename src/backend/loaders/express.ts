import compression from 'compression';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import type { Express } from 'express';
import { requestContext } from '../api/middleware/request-context.js';
import { attachAuthSession } from '../api/middleware/auth-session.js';
import { env } from '../config/env.js';
import { corsOriginCallback } from '../config/cors.js';
import { AI_CATALOG_PATH, ARD_MANIFEST_PATH, MCP_ENDPOINT_PATH, MCP_LEGACY_SERVER_CARD_PATH, MCP_PUBLIC_ENDPOINT_PATH, MCP_SERVER_CARD_PATH } from '../modules/identity/services/oauth-server-config.js';

export function createExpressApp(): Express {
  const app = express();

  // Trust only proxies on loopback and private networks (Nginx arrives via
  // Docker's port proxy, the frontend from the Docker network), so `req.ip`
  // is the last address one of our own proxies added. `true` trusted every
  // hop, which made `req.ip` the left-most X-Forwarded-For entry — a value
  // any client can write — and let callers pick their own rate-limit key.
  app.set('trust proxy', 'loopback, uniquelocal');
  app.use(requestContext);
  app.use(helmet());

  // The MCP Server Card and the ARD manifest must be readable from any origin,
  // so they send their own wildcard CORS headers and skip this check, which
  // refuses every browser origin but the site's own.
  app.use(skipForPublicDiscovery(cors({
    origin: corsOriginCallback,
    credentials: true
  })));

  app.use(compression());
  // Pass SESSION_SECRET so cookie-parser populates `req.signedCookies` for any
  // signed cookies (s:<value>.<HMAC> on the wire); unsigned cookies populate
  // `req.cookies`. Identity rides the Better Auth session cookie, which Better
  // Auth signs and verifies itself — this stays wired so any future signed
  // cookie is verifiable.
  app.use(cookieParser(env.SESSION_SECRET));
  // Body parsers consume the raw request stream, but Better Auth's
  // Node integration needs the original body to validate email-OTP
  // codes, OAuth callbacks, and passkey assertions. Skip them on
  // `/api/auth/*` so `toNodeHandler` (mounted by IdentityModule.run()) can
  // read the body itself. Skip them on `/mcp` and `/mcp/public` too: the MCP
  // endpoints admit the caller first and only then parse the body with their
  // own small limit, so an unadmitted caller cannot make the server read 5 MB. Cookie-parser
  // above is safe to leave global because it only reads headers.
  app.use(skipForRawBodyRoutes(express.json({ limit: '5mb' })));
  app.use(skipForRawBodyRoutes(express.urlencoded({ extended: true })));
  app.use(morgan(env.NODE_ENV === 'production' ? 'combined' : 'dev'));

  // Serve uploaded files from /public/uploads directory
  // Files are accessible at /uploads/* routes
  app.use('/uploads', express.static('public/uploads'));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: Date.now() });
  });

  app.get('/metrics', async (req, res) => {
    if (!env.ENABLE_TELEMETRY) {
      res.status(503).send('# Telemetry disabled\n');
      return;
    }

    if (env.METRICS_TOKEN) {
      const header = req.headers['x-metrics-token'];
      const token = Array.isArray(header) ? header[0] : header;
      if (token !== env.METRICS_TOKEN) {
        res.status(403).send('Forbidden');
        return;
      }
    }

    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.send('# Market metrics moved to plugin API\n# See: /api/plugins/resource-markets/system/platforms\n# See: /api/plugins/resource-markets/system/freshness\n');
  });

  // Phase 2 of the auth refactor: mount the Better Auth session
  // middleware in the framework layer so every downstream route
  // (including the /api router mounted by bootstrapInit after this
  // function returns) inherits a pre-resolved req.authSession.
  // Registering it inside a module's run() would be too late —
  // bootstrapInit mounts the /api router before module.run() fires,
  // so middleware added there would never see /api/* requests. The
  // middleware lazily resolves the auth instance via the facade, so
  // it is safe to register here before IdentityModule.init() configures
  // the BA singleton; real traffic only arrives after both phases
  // complete and the server starts listening.
  app.use(attachAuthSession);

  // Note: API routes are mounted in bootstrapInit() after database is initialized
  // This allows routers to receive the shared coreDatabase via dependency injection
  //
  // The error handler is deliberately not registered here. Express only searches
  // layers registered after the one that failed, so an error handler mounted at
  // app-creation time never sees an error raised by the /api router, a module
  // router, or a plugin router, because all of those mount later. bootstrap()
  // registers it once every router is in place.
  return app;
}

/**
 * Build the pattern matching every spelling of a path that Express's default
 * routing (case-insensitive, trailing slash optional) sends to its route.
 * Built from the same constants the MCP URLs are derived from, so the mounted
 * routes and this bypass cannot drift apart if a path changes.
 *
 * @param path - The mounted route path.
 * @returns A pattern matching that path, any case, with or without a trailing slash.
 */
function routePathPattern(path: string): RegExp {
  return new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?$`, 'i');
}

/** The signed-in MCP endpoint and the public one; both parse their own body. */
const MCP_PATH_PATTERNS = [routePathPattern(MCP_ENDPOINT_PATH), routePathPattern(MCP_PUBLIC_ENDPOINT_PATH)];

/** Public discovery documents that answer every origin with their own CORS headers. */
const PUBLIC_DISCOVERY_PATTERNS = [
  routePathPattern(MCP_SERVER_CARD_PATH),
  routePathPattern(MCP_LEGACY_SERVER_CARD_PATH),
  routePathPattern(ARD_MANIFEST_PATH),
  routePathPattern(AI_CATALOG_PATH)
];

/**
 * Wrap the global CORS middleware so it skips the public discovery documents.
 *
 * Those routes carry only public, read-only metadata and set
 * `Access-Control-Allow-Origin: *` themselves, as the MCP Server Card extension
 * requires. The global policy would refuse a foreign origin before the route
 * ran, so a browser-based client could never read the card.
 *
 * @param middleware - The CORS middleware to bypass on those paths.
 * @returns A middleware that calls straight through on those paths and
 *          delegates to the original elsewhere.
 */
function skipForPublicDiscovery(middleware: express.RequestHandler): express.RequestHandler {
  /**
   * Let the discovery routes answer CORS themselves, and apply the site-wide
   * policy to everything else.
   *
   * @param req - Incoming request; its path decides whether to skip.
   * @param res - Response, passed through to the wrapped middleware.
   * @param next - Continues the middleware chain.
   */
  return function publicDiscoveryBypass(req, res, next): void {
    if (PUBLIC_DISCOVERY_PATTERNS.some(pattern => pattern.test(req.path))) {
      next();
    } else {
      middleware(req, res, next);
    }
  };
}

/**
 * Wrap an Express middleware so it skips itself on paths that read their own
 * request body.
 *
 * Used to keep the global body parsers from consuming the request stream on
 * `/api/auth/*`, which Better Auth's Node handler reads itself, and on `/mcp`
 * and `/mcp/public`, which parse their body only after the caller is admitted. The wrapper
 * preserves the original middleware's signature so it composes transparently
 * with `app.use(...)`.
 *
 * @param middleware - Middleware to bypass on those paths.
 * @returns A new middleware that calls straight through on those paths and
 *          delegates to the original elsewhere.
 */
function skipForRawBodyRoutes(middleware: express.RequestHandler): express.RequestHandler {
  /**
   * Leave the request stream unread on paths that parse their own body, and
   * run the wrapped parser everywhere else.
   *
   * @param req - Incoming request; its path decides whether to skip.
   * @param res - Response, passed through to the wrapped parser.
   * @param next - Continues the middleware chain.
   */
  return function rawBodyBypass(req, res, next): void {
    // Express routes case-insensitively and ignores a trailing slash, so
    // `app.all('/mcp')` also serves `/MCP` and `/mcp/`. Match the same set
    // here, or those spellings would be body-parsed before authentication.
    const readsOwnBody = req.path.startsWith('/api/auth/') || req.path === '/api/auth' || MCP_PATH_PATTERNS.some(pattern => pattern.test(req.path));
    if (readsOwnBody) {
      next();
    } else {
      middleware(req, res, next);
    }
  };
}
