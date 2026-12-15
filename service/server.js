/**
 * The Charter service — a local HTTP API.
 *
 * Serves three consumers:
 *   - the Mosaic renderer add-on (the visual surface),
 *   - the MCP server (the assistant's tool surface),
 *   - a human with a browser (the audit surface).
 *
 * Because every consumer goes through this API, there is one implementation
 * of every rule (in service/lib/engine.js) and one place where the data
 * rules live.
 *
 * Zero runtime dependencies: Node's own http module. The package is meant to
 * stay portable, and an API that needs `npm install` to start is an API
 * that does not start.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as engine from './lib/engine.js';
import { listAudit, listCharters, listRevocations, dataDir } from './lib/store.js';
import { acquireStoreLock } from './lib/lock.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PUBLIC_DIR = path.join(HERE, 'public');
/**
 * The add-on renderer, served by the API itself.
 *
 * Two reasons. First, verification: the renderer is an Electron page in
 * Mosaic, and driving it there is awkward; serving the identical files over
 * loopback means the UI can be exercised and screenshotted in a real
 * browser. Second, product value: the same dashboard is the human's audit
 * surface, and an operator should be able to open it without the desktop
 * app. Because it is the SAME origin as the API, the browser makes no
 * cross-origin request and the CORS allow-list is not involved.
 */
const RENDERER_DIR = path.join(ROOT, 'addon', 'mosaic-addon', 'charter', 'renderer');
const PORT = Number(process.env.CHARTER_PORT || 4520);
const HOST = process.env.CHARTER_HOST || '127.0.0.1';

/**
 * Allowed origins.
 *
 * The Mosaic add-on runs on `mosaic-addon://charter` and calls cross-origin,
 * so that origin is allowed explicitly. Everything else is refused with
 * 403 — this API holds delegation authority, and a page the operator happens
 * to have open must not be able to issue a charter against it.
 */
const ADDON_ORIGIN = 'mosaic-addon://charter';
const ALLOWED_ORIGINS = new Set(
  [
    ADDON_ORIGIN,
    `http://127.0.0.1:${PORT}`,
    `http://localhost:${PORT}`,
  ].concat(
    String(process.env.CHARTER_CORS_ORIGIN || '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  ),
);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** Read and parse a JSON request body, with a hard size cap. */
function readJsonBody(req, limitBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        reject(Object.assign(new Error('request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('request body is not valid JSON'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

/**
 * CORS guard.
 *
 * A request with no Origin header is a same-origin or non-browser client
 * (the MCP server, curl, node) and is allowed. A request WITH an Origin
 * header is allowed only if that origin is in the allow-list — and the
 * refusal is 403, not merely a missing header, so the difference is
 * testable.
 */
function corsGuard(req, res) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    return true;
  }
  sendJson(res, 403, {
    ok: false,
    error: 'forbidden_origin',
    message: `origin not allowed: ${origin}`,
  });
  return false;
}

/**
 * Serve a static file, safely.
 *
 * `baseDir` is the root the path is resolved under. The resolved path must
 * stay inside it, so a request for `../../etc/passwd` cannot escape.
 *
 * The containment test is a SEPARATOR-BOUNDARY test, not a plain
 * `startsWith`. A plain prefix test also accepts a SIBLING directory whose
 * name merely extends the base - "…\\renderer-evil\\x" starts with
 * "…\\renderer" - so it would pass the check while sitting outside the
 * directory the check is meant to confine. Resolving both paths and
 * requiring the result to be the base itself or to continue past it with a
 * separator closes that gap.
 *
 * The path is also resolved (not just joined), so a '..' segment is
 * collapsed before the comparison rather than after it.
 */
function serveFrom(res, baseDir, rel) {
  const root = path.resolve(baseDir);
  const file = path.resolve(root, rel);
  const contained = file === root || file.startsWith(root + path.sep);
  if (!contained) {
    sendJson(res, 403, { ok: false, error: 'forbidden_path' });
    return true;
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
  const ext = path.extname(file).toLowerCase();
  const data = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': 'no-cache',
  });
  res.end(data);
  return true;
}

/** Serve a static file from service/public, safely. */
function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  return serveFrom(res, PUBLIC_DIR, rel);
}

/* ------------------------------------------------------------------ routes */

/**
 * The route table. Each entry returns the HTTP status alongside the body,
 * so a refusal is a 403 and a missing record is a 404 — a caller can tell
 * "not allowed" from "not there" without parsing prose.
 */
const ROUTES = {
  'GET /api/health': () => ({
    status: 200,
    body: {
      ok: true,
      service: 'charter',
      version: '0.1.0',
      port: PORT,
      dataDir: dataDir(),
      pid: process.pid,
      uptimeSeconds: Math.floor(process.uptime()),
      // The cheap counters, NOT the full inventory: this endpoint is the
      // liveness probe and must not scale with the size of the ledger.
      inventory: engine.healthCounts(),
    },
  }),

  'GET /api/inventory': () => ({ status: 200, body: { ok: true, ...engine.inventory() } }),

  'GET /api/charters': () => ({
    status: 200,
    body: {
      ok: true,
      count: listCharters().length,
      charters: engine.summariseAll(),
    },
  }),

  'GET /api/charters/:id': (params) => {
    const id = decodeURIComponent(params.id);
    const row = listCharters().find(
      (r) => r.charter?.claims?.delegationId === id || engine.summarise(r)?.id === id,
    );
    if (!row) return { status: 404, body: { ok: false, error: 'not_found', message: 'no such charter' } };
    return {
      status: 200,
      body: { ok: true, charter: row.charter, summary: engine.summarise(row) },
    };
  },

  'GET /api/revocations': () => ({
    status: 200,
    body: { ok: true, count: listRevocations().length, revocations: listRevocations() },
  }),

  'GET /api/audit': (params, url) => {
    const limit = Number(url.searchParams.get('limit') || 200);
    return { status: 200, body: { ok: true, rows: listAudit(Number.isFinite(limit) ? limit : 200) } };
  },

  'GET /api/tree': () => ({ status: 200, body: { ok: true, tree: engine.delegationTree() } }),

  'GET /api/audit-report': () => {
    const report = engine.auditAll();
    return {
      status: 200,
      body: { ok: true, ...report, inventory: engine.inventory() },
    };
  },

  'POST /api/charters': async (params, url, body) => {
    const result = engine.issue(body);
    return { status: result.ok ? 201 : 400, body: result };
  },

  'POST /api/verify': async (params, url, body) => {
    // Every endpoint names a charter the same way: `charter`, `charterId`,
    // `delegationId`, `id` or `shortId`, with the value being any of the
    // three identifier forms.
    const resolved = engine.resolveCharterRef(body);
    const result = resolved.ok
      ? engine.verify(resolved.charter)
      : { ok: false, error: 'not_found', message: 'no such charter', detail: null };
    return { status: result.ok ? 200 : 400, body: result };
  },

  'POST /api/check': async (params, url, body) => {
    const result = engine.check(body);
    return { status: result.ok ? 200 : 403, body: result };
  },

  'POST /api/revoke': async (params, url, body) => {
    const result = engine.revoke(body);
    return { status: result.ok ? 200 : 400, body: result };
  },

  'POST /api/delegatee': async () => ({ status: 200, body: engine.newDelegatee() }),
};

/* ------------------------------------------------------------------ server */

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') {
      if (!corsGuard(req, res)) return;
      res.writeHead(204);
      res.end();
      return;
    }

    if (!corsGuard(req, res)) return;

    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    // API routes first.
    for (const [key, handler] of Object.entries(ROUTES)) {
      const [method, pattern] = key.split(' ');
      if (req.method !== method) continue;
      const pp = pattern.split('/');
      const up = pathname.split('/');
      const params = {};
      let matched = pp.length === up.length;
      if (matched) {
        for (let i = 0; i < pp.length; i += 1) {
          if (pp[i].startsWith(':')) params[pp[i].slice(1)] = up[i];
          else if (pp[i] !== up[i]) { matched = false; break; }
        }
      }
      if (!matched) continue;
      let body = {};
      if (req.method === 'POST') body = await readJsonBody(req);
      const out = await handler(params, url, body);
      sendJson(res, out.status, out.body);
      return;
    }

    // Static files.
    if (req.method === 'GET') {
      // The root is the human-facing dashboard. Everything the operator
      // needs is one click away, and it is the same origin as the API.
      if (pathname === '/') {
        res.writeHead(302, { Location: '/app/index.html' });
        res.end();
        return;
      }
      // The add-on renderer, mounted at /app/.
      if (pathname === '/app' || pathname === '/app/') {
        res.writeHead(302, { Location: '/app/index.html' });
        res.end();
        return;
      }
      if (pathname.startsWith('/app/')) {
        const rel = pathname.slice('/app/'.length);
        if (serveFrom(res, RENDERER_DIR, rel)) return;
        if (serveFrom(res, RENDERER_DIR, 'index.html')) return;
      }
      if (serveStatic(res, pathname)) return;
      // Single-page fallback: unknown non-API paths render the app shell.
      if (!pathname.startsWith('/api/') && serveStatic(res, '/index.html')) return;
    }

    sendJson(res, 404, { ok: false, error: 'not_found', message: `no route for ${req.method} ${pathname}` });
  } catch (err) {
    const status = err?.statusCode || 500;
    if (!res.headersSent) {
      sendJson(res, status, { ok: false, error: 'internal_error', message: err?.message ?? 'unexpected error' });
    } else {
      res.end();
    }
  }
});

/**
 * Refuse to start when another live instance already owns this data
 * directory.
 *
 * The service is an authority broker: it holds the issuer key and mints
 * delegatee keys. Two instances over one data directory are two different
 * authority planes over the same files, and nothing on the wire says which
 * one is answering. Saying so plainly is the difference between a five
 * second fix and an afternoon of chasing a phantom.
 */
const lock = acquireStoreLock(dataDir(), {
  port: PORT,
  issuerDid: engine.inventory().issuerDid,
});
if (!lock.ok) {
  console.error(`[charter] REFUSING TO START: ${lock.reason}`);
  process.exit(1);
}

/**
 * A port that is already in use is the same failure wearing a different
 * hat, and the raw Node stack trace does not say so. Say it in words.
 */
server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(
      `[charter] REFUSING TO START: ${HOST}:${PORT} is already in use. ` +
      `Another service is already listening there - stop it, or start this ` +
      `one with a different CHARTER_PORT.`,
    );
    lock.release();
    process.exit(1);
  }
  console.error('[charter] server error:', err && err.message);
  lock.release();
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const inv = engine.inventory();
  console.log(`[charter] API listening on http://${HOST}:${PORT}`);
  console.log(`[charter] data dir: ${dataDir()}`);
  console.log(`[charter] issuer: ${inv.issuerDid}`);
  console.log(`[charter] charters: ${inv.total} (active ${inv.active}, revoked ${inv.revoked})`);
  console.log(`[charter] lock: pid ${lock.holder.pid} holds this store`);
});

function shutdown(signal) {
  console.log(`[charter] ${signal} received, shutting down`);
  lock.release();
  server.close(() => process.exit(0));
  // Do not hang forever on a stuck connection.
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

export { server, PORT, HOST, ALLOWED_ORIGINS };
