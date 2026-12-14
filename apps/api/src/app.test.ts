import { PROBLEM_CONTENT_TYPE, type Problem } from '@zapet/contracts';
import { HTTPException } from 'hono/http-exception';
import { describe, expect, it } from 'vitest';
import { type AppDeps, createApp, DEBUG_ERROR_MESSAGE } from './app.js';
import type { Env } from './env.js';
import { ApiError } from './errors.js';
import type { LogEntry } from './log.js';
import type { ErrorReport } from './sentry.js';
import { declaredResponse, schema } from './test/openapi.js';

const REQUEST_ID = /^req_[A-Za-z0-9]{20}$/;
const DEBUG_TOKEN = 'token-de-teste';

interface Captured {
  readonly error: unknown;
  readonly report: ErrorReport;
}

function setup(env: Env = {}) {
  const captured: Captured[] = [];
  const bound: string[] = [];
  const routes: string[] = [];
  const logs: LogEntry[] = [];
  const deps: AppDeps = {
    reporter: {
      bindRequest: (requestId, method, route) => {
        bound.push(requestId);
        routes.push(`${method} ${route}`);
      },
      capture: (error, report) => captured.push({ error, report }),
    },
    logger: (entry) => logs.push(entry),
  };
  const app = createApp(deps);
  const request = (path: string, init?: RequestInit) => app.request(path, init, env);
  return { app, request, captured, bound, routes, logs };
}

async function expectProblem(response: Response, status: number, code: string): Promise<Problem> {
  expect(response.status).toBe(status);
  expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
  const body = (await response.json()) as Problem;
  const validate = schema('Problem');
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
  expect(body.code).toBe(code);
  expect(body.status).toBe(status);
  expect(body.request_id).toMatch(REQUEST_ID);
  return body;
}

describe('GET /v1/health', () => {
  it('responde 200 no formato da OpenAPI', async () => {
    const { request } = setup();
    const response = await request('/v1/health');
    const declared = declaredResponse('/v1/health', '200');

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain(declared.contentType);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = await response.json();
    const validate = schema(declared.schemaRef);
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    expect(body).toEqual({ status: 'ok' });
  });

  it('não exige key nem DSN do Sentry', async () => {
    const { request, captured } = setup({});
    expect((await request('/v1/health')).status).toBe(200);
    expect(captured).toHaveLength(0);
  });

  it('declara problem+json para 4XX e 5XX', () => {
    for (const status of ['4XX', '5XX']) {
      const declared = declaredResponse('/v1/health', status);
      expect(declared.contentType).toBe(PROBLEM_CONTENT_TYPE);
      expect(declared.schemaRef).toBe('Problem');
    }
  });
});

describe('nome do span da requisição', () => {
  it('é o padrão da rota, nunca o path com token nem a query string', async () => {
    const { request, routes } = setup();
    await request('/connect/um-token-qualquer?x=1');
    await request('/v1/health?token=abc');
    expect(routes).toEqual(['GET /connect/:token', 'GET /v1/health']);
  });
});

describe('request_id', () => {
  it('cada requisição ganha um id novo, ligado ao Sentry', async () => {
    const { request, bound } = setup();
    await request('/v1/health');
    await request('/v1/health');
    expect(bound).toHaveLength(2);
    for (const id of bound) expect(id).toMatch(REQUEST_ID);
    expect(bound[0]).not.toBe(bound[1]);
  });

  it('ignora um id mandado pelo cliente', async () => {
    const { request, bound } = setup();
    const response = await request('/nao-existe', {
      headers: { 'X-Request-Id': 'req_doCliente', 'Zapet-Request-Id': 'req_doCliente' },
    });
    const body = await expectProblem(response, 404, 'not_found');
    expect(body.request_id).not.toBe('req_doCliente');
    expect(body.request_id).toBe(bound[0]);
  });
});

describe('erros em problem+json', () => {
  it('rota inexistente: 404 not_found com instance e hint', async () => {
    const { request, captured } = setup();
    const body = await expectProblem(await request('/v1/nada'), 404, 'not_found');
    expect(body.instance).toBe('/v1/nada');
    expect(body.type).toBe('https://docs.zapet.dev/errors/not_found');
    expect(body.title).toBe('Não encontrado');
    expect(body.detail).toContain('GET /v1/nada');
    expect(body.hint).toBeTruthy();
    expect(captured).toHaveLength(0);
  });

  it('método sem rota também é 404 not_found', async () => {
    const { request } = setup();
    await expectProblem(await request('/v1/health', { method: 'POST' }), 404, 'not_found');
  });

  it('ApiError vira o code do catálogo, com Retry-After igual ao retry_after', async () => {
    const { app, request, captured } = setup();
    app.get('/teste/limite', () => {
      throw new ApiError('rate_limited', {
        detail: 'A instância passou de 10 mensagens por segundo.',
        hint: 'Espere 1 segundo e repita.',
        retryAfter: 1,
      });
    });
    const response = await request('/teste/limite');
    const body = await expectProblem(response, 429, 'rate_limited');
    expect(response.headers.get('Retry-After')).toBe('1');
    expect(body.retry_after).toBe(1);
    expect(body.hint).toBe('Espere 1 segundo e repita.');
    expect(captured).toHaveLength(0);
  });

  it('ApiError 5xx vai para o Sentry', async () => {
    const { app, request, captured } = setup();
    app.get('/teste/fornecedor', () => {
      throw new ApiError('provider_unavailable', {
        detail: 'Instabilidade no fornecedor do WhatsApp, não é o seu código.',
        retryAfter: 30,
      });
    });
    const body = await expectProblem(
      await request('/teste/fornecedor'),
      503,
      'provider_unavailable',
    );
    expect(captured).toHaveLength(1);
    expect(captured[0]?.report.requestId).toBe(body.request_id);
  });

  it('HTTPException 4xx do Hono vira invalid_request', async () => {
    const { app, request } = setup();
    app.get('/teste/ilegivel', () => {
      throw new HTTPException(400, { message: 'Malformed JSON in request body' });
    });
    const body = await expectProblem(await request('/teste/ilegivel'), 400, 'invalid_request');
    expect(body.detail).not.toContain('Malformed');
  });

  it('erro inesperado: 500 internal_error sem vazar a mensagem, reportado com request_id', async () => {
    const { app, request, captured, logs } = setup();
    app.post('/teste/explode', () => {
      throw new TypeError('conteúdo secreto da mensagem');
    });
    const response = await request('/teste/explode', {
      method: 'POST',
      body: JSON.stringify({ text: 'oi, tudo bem?' }),
      headers: { 'Content-Type': 'application/json' },
    });
    const body = await expectProblem(response, 500, 'internal_error');
    const raw = JSON.stringify(body);
    expect(raw).not.toContain('conteúdo secreto');
    expect(raw).not.toContain('oi, tudo bem?');

    expect(captured).toHaveLength(1);
    expect(captured[0]?.report).toEqual({
      requestId: body.request_id,
      method: 'POST',
      route: '/teste/explode',
      status: 500,
    });

    expect(logs).toEqual([
      {
        level: 'error',
        event: 'request_failed',
        request_id: body.request_id,
        method: 'POST',
        route: '/teste/explode',
        status: 500,
        error_name: 'TypeError',
      },
    ]);
    expect(JSON.stringify(logs)).not.toContain('secreto');
  });
});

describe('GET /_debug/sentry', () => {
  it('sem DEBUG_TOKEN configurado, é 404 e não reporta nada', async () => {
    const { request, captured } = setup({});
    const response = await request('/_debug/sentry', {
      headers: { Authorization: 'Bearer qualquer' },
    });
    await expectProblem(response, 404, 'not_found');
    expect(captured).toHaveLength(0);
  });

  it('com token errado ou ausente, é 404', async () => {
    const { request, captured } = setup({ DEBUG_TOKEN });
    await expectProblem(await request('/_debug/sentry'), 404, 'not_found');
    const wrong = await request('/_debug/sentry', { headers: { Authorization: 'Bearer outro' } });
    await expectProblem(wrong, 404, 'not_found');
    expect(captured).toHaveLength(0);
  });

  it('com o token certo, força um 500 que chega ao Sentry com o request_id da resposta', async () => {
    const { request, captured } = setup({ DEBUG_TOKEN });
    const response = await request('/_debug/sentry', {
      headers: { Authorization: `Bearer ${DEBUG_TOKEN}` },
    });
    const body = await expectProblem(response, 500, 'internal_error');
    expect(captured).toHaveLength(1);
    const [{ error, report } = { error: undefined, report: undefined }] = captured;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(DEBUG_ERROR_MESSAGE);
    expect(report).toEqual({
      requestId: body.request_id,
      method: 'GET',
      route: '/_debug/sentry',
      status: 500,
    });
  });
});

describe('feature flags', () => {
  it('cada requisição tem as flags do INTERNAL_TENANT_IDS', async () => {
    const { app, request } = setup({ INTERNAL_TENANT_IDS: 'ten_interno, ten_outro' });
    app.get('/teste/flags/:tenant', (c) =>
      c.json({ enabled: c.get('flags').isEnabled('internal.smoke', c.req.param('tenant')) }),
    );
    expect(await (await request('/teste/flags/ten_interno')).json()).toEqual({ enabled: true });
    expect(await (await request('/teste/flags/ten_cliente')).json()).toEqual({ enabled: false });
  });

  it('sem INTERNAL_TENANT_IDS, flags internas desligadas', async () => {
    const { app, request } = setup({});
    app.get('/teste/flags', (c) => c.json({ enabled: c.get('flags').enabledFor('ten_interno') }));
    expect(await (await request('/teste/flags')).json()).toEqual({ enabled: [] });
  });
});
