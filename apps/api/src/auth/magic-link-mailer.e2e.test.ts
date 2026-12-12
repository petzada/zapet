// O link mágico do Worker publicado sai pelo MillionSend do ambiente (packages/emails, F6-01).
// Sem mailer injetado, `authRoutes` monta o envio a partir das variáveis de e-mail; sem elas,
// recusa sem logar o link. Rede só falsa: o `fetch` global atende o siteverify e o MillionSend.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import type { Env } from '../env.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import { type LocalDatabase, startLocalDatabase } from './testing/harness.js';
import { fakeSiteverify } from './testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from './turnstile.js';

const BASE = 'http://localhost:8787';
const MILLIONSEND = 'https://millionsend.exemplo.test';

describe('link mágico pelo MillionSend do ambiente', () => {
  let local: LocalDatabase;
  let env: Env;
  const siteverify = fakeSiteverify();
  const sent: { url: string; body: Record<string, unknown> }[] = [];

  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
    auth: { fetch: siteverify, validateSchema: true, signupFlags: OPEN_SIGNUP_FLAGS },
  });

  const requestLink = (email: string, envOverride: Env) =>
    app.request(
      new Request(new URL('/auth/sign-in/magic-link', BASE), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: BASE,
          'X-Turnstile-Token': TURNSTILE_TEST_TOKEN,
          'cf-connecting-ip': `10.9.0.${sent.length + 1}`,
        },
        body: JSON.stringify({ email, callbackURL: `${BASE}/painel` }),
      }),
      undefined,
      envOverride,
    );

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
    };
  }, 60_000);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await local?.stop();
  });

  it('com a config de e-mail, envia o link pelo MillionSend', async () => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith(MILLIONSEND)) throw new Error(`fetch inesperado: ${url}`);
      sent.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return Response.json({ id: 'msg_teste' });
    });
    const response = await requestLink('ana@exemplo.test', {
      ...env,
      MILLIONSEND_API_KEY: 'chave-de-teste',
      MILLIONSEND_API_URL: MILLIONSEND,
      EMAIL_FROM: 'Zapet <oi@exemplo.test>',
      EMAIL_APP_URL: 'https://painel.exemplo.test',
    });
    expect(response.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(`${MILLIONSEND}/emails`);
    expect(JSON.stringify(sent[0]?.body)).toContain('/auth/magic-link/verify');
  });

  it('sem a config de e-mail, recusa sem chamar a rede', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      calls.push(String(input));
      throw new Error('rede não esperada');
    });
    const response = await requestLink('bia@exemplo.test', env);
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(calls).toEqual([]);
  });
});
