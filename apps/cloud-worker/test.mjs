import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from './src/index.mjs';

const env = { ORIGIN_API_URL: 'http://origin.local' };
const okFetch = async (req) =>
  new Response(JSON.stringify({ proxiedTo: req.url }), { status: 200, headers: { 'content-type': 'application/json' } });

describe('EnergyHub Cloud edge', () => {
  it('health/meta sem tocar na origem', async () => {
    const h = await handleRequest(new Request('https://api.example.com/api/v1/health'), env, okFetch);
    assert.equal(h.status, 200);
    const meta = await handleRequest(new Request('https://api.example.com/api/v1/meta'), env, okFetch);
    assert.equal(meta.status, 200);
  });

  it('remove o prefixo /api/v1 ao proxiar', async () => {
    const res = await handleRequest(
      new Request('https://api.example.com/api/v1/telemetry?limit=5', {
        headers: { authorization: 'Bearer x' },
      }),
      env,
      okFetch,
    );
    const body = await res.json();
    assert.equal(body.proxiedTo, 'http://origin.local/telemetry?limit=5');
    assert.equal(res.headers.get('x-energyhub-edge'), 'cloudflare');
  });

  it('exige Bearer em rota protegida', async () => {
    const res = await handleRequest(new Request('https://api.example.com/api/v1/devices'), env, okFetch);
    assert.equal(res.status, 401);
  });

  it('permite rotas públicas de auth sem token', async () => {
    const res = await handleRequest(
      new Request('https://api.example.com/api/v1/auth/login', { method: 'POST', body: '{}' }),
      env,
      okFetch,
    );
    assert.equal(res.status, 200);
  });

  it('rate limit excedido vira 429', async () => {
    const limited = {
      ...env,
      RATE_LIMITER: { limit: async () => ({ success: false }) },
    };
    const res = await handleRequest(
      new Request('https://api.example.com/api/v1/devices', { headers: { authorization: 'Bearer x' } }),
      limited,
      okFetch,
    );
    assert.equal(res.status, 429);
  });

  it('sem ORIGIN_API_URL configurada retorna 503', async () => {
    const res = await handleRequest(
      new Request('https://api.example.com/api/v1/devices', { headers: { authorization: 'Bearer x' } }),
      {},
      okFetch,
    );
    assert.equal(res.status, 503);
  });

  it('recusa origem HTTP pública (token nunca em claro)', async () => {
    const res = await handleRequest(
      new Request('https://api.example.com/api/v1/devices', { headers: { authorization: 'Bearer x' } }),
      { ORIGIN_API_URL: 'http://painel.example.com' },
      okFetch,
    );
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error, 'origin_insecure');
  });

  it('fora de /api/v1 retorna 404', async () => {
    const res = await handleRequest(new Request('https://api.example.com/devices'), env, okFetch);
    assert.equal(res.status, 404);
  });
});
