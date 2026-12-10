// "Pronto quando" da F1-03: os estados do quadro S1 de `design/telas/site.html` que dependem da
// API. Vazio, Digitando e Enviando são só do formulário (F1-04); aqui ficam os que a API decide:
// e-mail inválido, sem aceite, já está na lista, não salvou, antirrobô desconfiou e entrou.
// App inteiro contra o Postgres local (PGlite), com o siteverify do Turnstile falso.
import { PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';
import type { Db } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import type { LogEntry } from '../log.js';
import { schema } from '../test/openapi.js';
import {
  WAITLIST_CONSENT_VERSION,
  WAITLIST_ERROR_HEADER,
  WAITLIST_RETRY_AFTER_SECONDS,
  WaitlistStoreError,
} from './routes.js';

const BASE = 'http://localhost:8787';
const PATH = '/v1/waitlist';
const SITE = 'https://zapet.exemplo.test';
const OTHER = 'https://outro-site.exemplo.test';

interface JoinedBody {
  status: 'joined' | 'already_joined';
  joined_at: string;
}

function form(email: string, extra: Record<string, unknown> = {}) {
  return {
    email,
    consent: true,
    consent_version: WAITLIST_CONSENT_VERSION,
    turnstile_token: TURNSTILE_TEST_TOKEN,
    ...extra,
  };
}

async function expectProblem(response: Response, status: number, code: string): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
  const body = (await response.json()) as Problem;
  const validate = schema('Problem');
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
  expect(body.code).toBe(code);
  expect(body.instance).toBe(PATH);
  return body;
}

describe('POST /v1/waitlist (F1-03, quadro S1 do site)', () => {
  let local: LocalDatabase;
  let env: Env;
  const siteverify = fakeSiteverify();
  const reported: unknown[] = [];
  const logs: LogEntry[] = [];
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: (error) => reported.push(error) },
    logger: (entry) => logs.push(entry),
    waitlist: { fetch: siteverify },
  });

  const post = (body: unknown, headers: Record<string, string> = {}, target: Env = env) =>
    app.request(
      new Request(new URL(PATH, BASE), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE,
          'cf-connecting-ip': '203.0.113.7',
          ...headers,
        },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      }),
      undefined,
      target,
    );

  async function rows(email: string) {
    await local.pg.exec('RESET ROLE');
    try {
      const { rows } = await local.pg.query<{ consent_version: string; consent_accepted_at: Date }>(
        'SELECT consent_version, consent_accepted_at FROM public.waitlist_entries WHERE email = $1',
        [email],
      );
      return rows;
    } finally {
      await local.pg.exec('SET ROLE zapet_app');
    }
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      SITE_ORIGINS: `${SITE}, https://www.zapet.exemplo.test`,
    };
  }, 60_000);

  afterAll(async () => {
    await local?.stop();
  });

  it('Entrou: 201 com a data, e o aceite gravado com versão e data', async () => {
    const response = await post(form('  Rafaela@ClinicaSorriso.com.br '));
    expect(response.status).toBe(201);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(SITE);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as JoinedBody;
    expect(body.status).toBe('joined');
    expect(Number.isNaN(Date.parse(body.joined_at))).toBe(false);

    const saved = await rows('rafaela@clinicasorriso.com.br');
    expect(saved).toEqual([
      { consent_version: WAITLIST_CONSENT_VERSION, consent_accepted_at: expect.any(Date) },
    ]);
    // O Turnstile recebeu o IP de quem enviou.
    expect(siteverify.calls.at(-1)?.get('remoteip')).toBe('203.0.113.7');
  });

  it('Já está na lista: não é erro, devolve a data da 1ª inscrição e não cria outra', async () => {
    const first = (await (await post(form('dup@exemplo.test'))).json()) as JoinedBody;
    const response = await post(form('DUP@exemplo.test'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: 'already_joined',
      joined_at: first.joined_at,
    });
    expect(await rows('dup@exemplo.test')).toHaveLength(1);
  });

  it.each([
    ['rafaela@clinicasorriso', 'Falta o final do e-mail, como .com.br.'],
    ['rafaela.clinicasorriso.com.br', 'Falta o @ do e-mail.'],
    ['@clinicasorriso.com.br', 'Falta o começo do e-mail, antes do @.'],
    ['rafa ela@clinica.com.br', 'O e-mail não pode ter espaços.'],
    ['a@b@clinica.com.br', 'O e-mail tem mais de um @.'],
    ['', 'Falta o e-mail.'],
  ])('E-mail inválido (%j): diz o que falta', async (email, detail) => {
    const calls = siteverify.calls.length;
    const response = await post(form(email));
    const body = await expectProblem(response, 422, 'validation_failed');
    expect(body.detail).toBe(detail);
    expect(response.headers.get(WAITLIST_ERROR_HEADER)).toBe('invalid_email');
    // O site lê o motivo pelo header, liberado no CORS.
    expect(response.headers.get('Access-Control-Expose-Headers')).toContain(WAITLIST_ERROR_HEADER);
    // Não gasta o token do Turnstile, que só vale uma vez.
    expect(siteverify.calls.length).toBe(calls);
  });

  it.each([
    ['sem consent', { consent: undefined }],
    ['consent false', { consent: false }],
    ['consent "true" em texto', { consent: 'true' }],
    ['sem versão', { consent_version: undefined }],
  ])('Sem aceite (%s): 422 e nada gravado', async (_case, extra) => {
    const response = await post(form('semaceite@exemplo.test', extra));
    const body = await expectProblem(response, 422, 'validation_failed');
    expect(body.detail).toBe('Marque o aceite para a gente poder te avisar.');
    expect(response.headers.get(WAITLIST_ERROR_HEADER)).toBe('consent_required');
    expect(await rows('semaceite@exemplo.test')).toEqual([]);
  });

  it('Sem aceite: versão do texto antiga pede para recarregar', async () => {
    const response = await post(form('versao@exemplo.test', { consent_version: '2020-01-01' }));
    const body = await expectProblem(response, 422, 'validation_failed');
    expect(body.hint).toContain('Recarregue a página');
    expect(response.headers.get(WAITLIST_ERROR_HEADER)).toBe('consent_required');
  });

  it.each([
    ['token recusado', { turnstile_token: 'token-de-robo' }],
    ['sem token', { turnstile_token: undefined }],
  ])('Antirrobô desconfiou (%s): pede o desafio e não grava', async (_case, extra) => {
    const response = await post(form('robo@exemplo.test', extra));
    const body = await expectProblem(response, 422, 'validation_failed');
    expect(body.detail).toContain('antirrobô');
    expect(response.headers.get(WAITLIST_ERROR_HEADER)).toBe('challenge_required');
    expect(await rows('robo@exemplo.test')).toEqual([]);

    // Resolvido o desafio, o reenvio com o token novo entra.
    expect((await post(form('robo@exemplo.test'))).status).toBe(201);
    await local.pg.exec('RESET ROLE');
    await local.pg.query("DELETE FROM public.waitlist_entries WHERE email = 'robo@exemplo.test'");
    await local.pg.exec('SET ROLE zapet_app');
  });

  it('Não salvou: 500 dito como falha, sem o e-mail no Sentry nem no log', async () => {
    const failing = {
      joinWaitlist: () =>
        Promise.reject(new Error('Failing row contains (falhou@exemplo.test, ...)')),
      end: () => Promise.resolve(),
    } as unknown as Db;
    const broken = createApp({
      reporter: { bindRequest: () => {}, capture: (error) => reported.push(error) },
      logger: (entry) => logs.push(entry),
      waitlist: { fetch: siteverify, openDb: () => failing },
    });
    reported.length = 0;
    logs.length = 0;

    const response = await broken.request(
      new Request(new URL(PATH, BASE), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: SITE },
        body: JSON.stringify(form('falhou@exemplo.test')),
      }),
      undefined,
      env,
    );
    const body = await expectProblem(response, 500, 'internal_error');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(SITE);
    expect(response.headers.get(WAITLIST_ERROR_HEADER)).toBeNull();
    expect(JSON.stringify(body)).not.toContain('falhou@');

    expect(reported).toHaveLength(1);
    expect(reported[0]).toBeInstanceOf(WaitlistStoreError);
    expect(String((reported[0] as Error).message)).not.toContain('falhou@');
    expect(logs).toEqual([expect.objectContaining({ event: 'request_failed', status: 500 })]);
    expect(JSON.stringify(logs)).not.toContain('falhou@');
  });

  it('corpo que não é JSON: 400 invalid_request', async () => {
    await expectProblem(await post('isto não é json'), 400, 'invalid_request');
  });

  describe('navegador e CORS', () => {
    it('não cai no bloqueio de navegador da API pública (D-79)', async () => {
      const response = await post(form('cors@exemplo.test'), {
        'Sec-Fetch-Mode': 'cors',
        Origin: 'https://www.zapet.exemplo.test',
      });
      expect(response.status).toBe(201);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
        'https://www.zapet.exemplo.test',
      );
      expect(response.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    });

    it('preflight do site recebe a liberação só para POST', async () => {
      const response = await app.request(
        PATH,
        {
          method: 'OPTIONS',
          headers: {
            Origin: SITE,
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'content-type',
          },
        },
        env,
      );
      expect(response.status).toBe(204);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(SITE);
      expect(response.headers.get('Access-Control-Allow-Methods')).toBe('POST');
    });

    it('origem fora de SITE_ORIGINS não recebe CORS (o navegador barra)', async () => {
      const preflight = await app.request(
        PATH,
        { method: 'OPTIONS', headers: { Origin: OTHER, 'Access-Control-Request-Method': 'POST' } },
        env,
      );
      expect(preflight.headers.get('Access-Control-Allow-Origin')).toBeNull();
      const response = await post(form('outro@exemplo.test'), { Origin: OTHER });
      expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    });

    it('o resto de /v1 continua bloqueado para o navegador', async () => {
      const response = await app.request('/v1/health', { headers: { Origin: SITE } }, env);
      expect(response.status).toBe(403);
      expect(((await response.json()) as Problem).code).toBe('browser_requests_blocked');
    });
  });

  describe('limite por IP (antes do Turnstile)', () => {
    function limiter(allowed: number) {
      const keys: string[] = [];
      return {
        keys,
        limit: async ({ key }: { key: string }) => {
          keys.push(key);
          return { success: keys.filter((k) => k === key).length <= allowed };
        },
      };
    }

    it('acima do limite: 429 rate_limited com Retry-After, sem gastar o token nem gravar', async () => {
      const rl = limiter(1);
      const limited: Env = { ...env, WAITLIST_RATE_LIMITER: rl };
      expect((await post(form('limite1@exemplo.test'), {}, limited)).status).toBe(201);

      const calls = siteverify.calls.length;
      const response = await post(form('limite2@exemplo.test'), {}, limited);
      const body = await expectProblem(response, 429, 'rate_limited');
      expect(body.retry_after).toBe(WAITLIST_RETRY_AFTER_SECONDS);
      expect(response.headers.get('Retry-After')).toBe(String(WAITLIST_RETRY_AFTER_SECONDS));
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(SITE);
      expect(siteverify.calls.length).toBe(calls);
      expect(await rows('limite2@exemplo.test')).toEqual([]);
      // A chave é o IP de quem enviou, nunca o e-mail.
      expect(rl.keys).toEqual(['203.0.113.7', '203.0.113.7']);

      // Outro IP segue entrando.
      const other = await post(
        form('limite3@exemplo.test'),
        { 'cf-connecting-ip': '198.51.100.9' },
        limited,
      );
      expect(other.status).toBe(201);
    });

    it('limitador com falha não derruba a lista (o Turnstile continua valendo)', async () => {
      const broken: Env = {
        ...env,
        WAITLIST_RATE_LIMITER: { limit: () => Promise.reject(new Error('binding fora')) },
      };
      expect((await post(form('limite4@exemplo.test'), {}, broken)).status).toBe(201);
    });
  });

  it('sem Turnstile ou sem banco configurado, a rota não existe', async () => {
    const noTurnstile = await post(form('x@exemplo.test'), {}, { DATABASE_URL: local.url });
    expect(noTurnstile.status).toBe(404);
    const noDb = await post(
      form('x@exemplo.test'),
      {},
      {
        TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      },
    );
    expect(noDb.status).toBe(404);
  });
});
