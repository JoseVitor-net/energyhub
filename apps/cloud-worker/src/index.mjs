/**
 * EnergyHub Cloud — Cloudflare Worker edge (Fase 1).
 *
 * Role: the public, HTTPS-only front door. It exposes the versioned
 * `/api/v1` surface, applies rate limiting at the edge, requires
 * authentication on protected routes, and proxies everything else to the
 * origin EnergyHub API (NestJS + PostgreSQL), which stays the single
 * source of truth. No second database: D1 is intentionally NOT used for
 * telemetry/accounts (Postgres already does that well); the Worker holds
 * no state between requests (Workers are ephemeral/on-demand by design,
 * and nothing here needs a warm server).
 *
 * Realtime: Socket.IO polling/websocket upgrades pass through the fetch
 * proxy to the origin. If we later need edge-native fan-out, Durable
 * Objects are the evaluated path (see docs/cloud-architecture.md).
 */

const PUBLIC_PATHS = new Set([
  '/auth/status',
  '/auth/login',
  '/auth/register',
  '/auth/google',
  '/auth/refresh',
  '/auth/forgot-password',
  '/auth/reset-password',
  '/auth/passkeys/auth/options',
  '/auth/passkeys/auth/verify',
  '/health',
]);

const VERSION = '1.0.0';

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-energyhub-edge': 'cloudflare', ...extraHeaders },
  });
}

export async function handleRequest(request, env = {}, fetchImpl = fetch) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === '/api/v1/health' && request.method === 'GET') {
    return json({ ok: true, version: VERSION, edge: 'cloudflare-workers' });
  }
  if (path === '/api/v1/meta' && request.method === 'GET') {
    return json({
      version: VERSION,
      edge: 'cloudflare-workers',
      // The origin API keeps its historic unversioned routes internally;
      // /api/v1 is the public contract promised to agents and apps.
      prefix: '/api/v1',
    });
  }
  if (!path.startsWith('/api/v1/')) {
    return json({ error: 'not_found', message: 'Use /api/v1/... (ver /api/v1/meta).' }, 404);
  }

  const originPath = path.slice('/api/v1'.length); // '/telemetry', '/auth/login', ...

  // Auth: protected routes require a Bearer token (user JWT or agent token);
  // the origin validates it — the edge only enforces presence + public list.
  const isPublic = PUBLIC_PATHS.has(originPath);
  const authorization = request.headers.get('authorization') ?? '';
  if (!isPublic && !authorization.startsWith('Bearer ')) {
    return json({ error: 'unauthorized', message: 'Token ausente.' }, 401);
  }

  // Edge rate limiting by client IP (binding configured in wrangler.toml).
  const limiter = env.RATE_LIMITER;
  if (limiter && typeof limiter.limit === 'function') {
    const key = `${request.headers.get('cf-connecting-ip') ?? 'unknown'}:${originPath.startsWith('/auth/') ? 'auth' : 'api'}`;
    const { success } = await limiter.limit({ key });
    if (!success) {
      return json({ error: 'rate_limited', message: 'Muitas requisições. Tente de novo em instantes.' }, 429, {
        'retry-after': '60',
      });
    }
  }

  const origin = (env.ORIGIN_API_URL ?? '').replace(/\/$/, '');
  if (!origin) {
    return json({ error: 'origin_not_configured', message: 'ORIGIN_API_URL não configurado no Worker.' }, 503);
  }
  // Never forward bearer tokens to a plaintext origin outside localhost
  // (the public origin must be an HTTPS tunnel/VPS URL).
  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch {
    return json({ error: 'origin_invalid', message: 'ORIGIN_API_URL inválida.' }, 503);
  }
  const isLocalOrigin =
    ['localhost', '127.0.0.1'].includes(originUrl.hostname) || originUrl.hostname.endsWith('.local');
  if (originUrl.protocol === 'http:' && !isLocalOrigin) {
    return json({ error: 'origin_insecure', message: 'ORIGIN_API_URL precisa ser HTTPS.' }, 503);
  }

  const target = `${origin}${originPath}${url.search}`;
  let body;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const buf = await request.arrayBuffer();
    body = buf.byteLength > 0 ? buf : undefined;
  }
  const proxied = new Request(target, {
    method: request.method,
    headers: request.headers,
    body,
    redirect: 'manual',
  });
  const upstream = await fetchImpl(proxied);
  const headers = new Headers(upstream.headers);
  headers.set('x-energyhub-edge', 'cloudflare');
  return new Response(upstream.body, { status: upstream.status, headers });
}

export default {
  fetch(request, env, ctx) {
    return handleRequest(request, env);
  },
};
