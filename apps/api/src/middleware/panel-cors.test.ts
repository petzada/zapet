import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { panelOrigins } from './panel-cors.js';

const PANEL = 'https://painel.exemplo.test';
const OTHER = 'https://outro-site.exemplo.test';
const ENV = { AUTH_TRUSTED_ORIGINS: `${PANEL}, https://preview.exemplo.test` };

function setup(env: Record<string, string> = ENV) {
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
  });
  return (path: string, init?: RequestInit) => app.request(path, init, env);
}

function preflight(origin: string, method = 'POST') {
  return {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': method,
      'Access-Control-Request-Headers': 'content-type',
    },
  };
}

describe('CORS do painel em /auth e /dashboard', () => {
  it.each(['/auth/me', '/dashboard/projects', '/dashboard/keys'])(
    'preflight da origem do painel em %s libera com credenciais',
    async (path) => {
      const response = await setup()(path, preflight(PANEL));
      expect(response.status).toBe(204);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(PANEL);
      expect(response.headers.get('Access-Control-Allow-Credentials')).toBe('true');
      expect(response.headers.get('Access-Control-Allow-Methods')).toContain('POST');
      expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Content-Type');
      // O login do painel manda o token do Turnstile neste header; sem ele, o preflight barra.
      expect(response.headers.get('Access-Control-Allow-Headers')).toContain('X-Turnstile-Token');
    },
  );

  it('resposta (mesmo de erro) para a origem do painel traz a origem exata', async () => {
    const response = await setup()('/dashboard/projects', { headers: { Origin: PANEL } });
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(PANEL);
    expect(response.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(response.headers.get('Vary')).toContain('Origin');
  });

  it('em /auth, o painel pode ler o motivo da recusa do cadastro (F2-14)', async () => {
    const response = await setup()('/auth/me', { headers: { Origin: PANEL } });
    expect(response.headers.get('Access-Control-Expose-Headers')).toContain('Zapet-Signup-Error');
    const dashboard = await setup()('/dashboard/projects', { headers: { Origin: PANEL } });
    expect(dashboard.headers.get('Access-Control-Expose-Headers')).toBeNull();
  });

  it('origem fora da lista não recebe nenhum Access-Control-*', async () => {
    const request = setup();
    for (const response of [
      await request('/dashboard/keys', preflight(OTHER)),
      await request('/auth/me', { headers: { Origin: OTHER } }),
    ]) {
      expect(response.status).not.toBe(204);
      for (const name of response.headers.keys()) expect(name).not.toMatch(/^access-control-/i);
    }
  });

  it('sem AUTH_TRUSTED_ORIGINS, ninguém é liberado', async () => {
    const response = await setup({})('/dashboard/projects', preflight(PANEL));
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('a origem do painel continua bloqueada em /v1', async () => {
    const request = setup();
    for (const response of [
      await request('/v1/health', { headers: { Origin: PANEL } }),
      await request('/v1/health', preflight(PANEL, 'GET')),
    ]) {
      expect(response.status).toBe(403);
      for (const name of response.headers.keys()) expect(name).not.toMatch(/^access-control-/i);
    }
  });
});

describe('panelOrigins', () => {
  it('separa por vírgula, apara e ignora vazio e curinga', () => {
    expect(panelOrigins({ AUTH_TRUSTED_ORIGINS: ` ${PANEL} ,, *, ${OTHER}` })).toEqual([
      PANEL,
      OTHER,
    ]);
    expect(panelOrigins(undefined)).toEqual([]);
  });
});
