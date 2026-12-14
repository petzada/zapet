import type { Event } from '@sentry/cloudflare';
import { describe, expect, it } from 'vitest';
import { generateRequestId } from './request-id.js';
import { REDACTED, type StreamedSpan, scrubEvent, scrubSpan, sentryOptions } from './sentry.js';

describe('sentryOptions', () => {
  it('sem SENTRY_DSN, o Sentry fica desligado', () => {
    expect(sentryOptions({}).enabled).toBe(false);
    expect(sentryOptions({ SENTRY_DSN: '   ' }).enabled).toBe(false);
  });

  it('com SENTRY_DSN, liga e usa o DSN do binding', () => {
    const dsn = 'https://chave-publica@o0.ingest.sentry.io/0';
    const options = sentryOptions({ SENTRY_DSN: dsn });
    expect(options.enabled).toBe(true);
    expect(options.dsn).toBe(dsn);
    expect(options.environment).toBe('production');
  });

  it('não coleta corpo, cookie, query string nem usuário', () => {
    const { dataCollection } = sentryOptions({});
    expect(dataCollection).toMatchObject({
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    });
  });
});

describe('scrubEvent', () => {
  it('tira corpo, cookies, query string, usuário, headers fora da lista e console', () => {
    const event: Event = {
      request: {
        url: 'https://api.zapet.dev/v1/instances/inst_1/messages?text=oi#x',
        method: 'POST',
        data: '{"text":"conteúdo da mensagem"}',
        cookies: { sessao: 'abc' },
        query_string: 'text=oi',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer zp_live_segredo',
          'User-Agent': 'zapet-sdk/1.0',
          'cf-ray': 'abc123',
        },
      },
      user: { ip_address: '203.0.113.1' },
      breadcrumbs: [
        { category: 'console', message: 'conteúdo da mensagem' },
        { category: 'fetch', data: { method: 'GET' } },
      ],
    };

    const scrubbed = scrubEvent(event);
    expect(scrubbed.request).toEqual({
      url: 'https://api.zapet.dev/v1/instances/inst_1/messages',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'zapet-sdk/1.0',
        'cf-ray': 'abc123',
      },
    });
    expect(scrubbed.user).toBeUndefined();
    expect(scrubbed.breadcrumbs).toEqual([{ category: 'fetch', data: { method: 'GET' } }]);
    expect(JSON.stringify(scrubbed)).not.toContain('conteúdo');
    expect(JSON.stringify(scrubbed)).not.toContain('segredo');
  });

  it('tira query string de breadcrumbs de fetch e o texto ecoado por SyntaxError', () => {
    const scrubbed = scrubEvent({
      breadcrumbs: [
        { category: 'fetch', data: { method: 'GET', url: 'https://x.test/a?telefone=5511' } },
      ],
      exception: {
        values: [
          { type: 'SyntaxError', value: 'Unexpected token, "conteúdo da mensagem" is not valid' },
          { type: 'TypeError', value: 'x is not a function' },
        ],
      },
    });
    expect(scrubbed.breadcrumbs).toEqual([
      { category: 'fetch', data: { method: 'GET', url: 'https://x.test/a' } },
    ]);
    expect(scrubbed.exception?.values?.map((v) => v.value)).toEqual([
      '[removido]',
      'x is not a function',
    ]);
  });

  it('as opções usam o scrub para erros, spans e breadcrumbs, em modo stream', async () => {
    const options = sentryOptions({ SENTRY_DSN: 'https://k@o0.ingest.sentry.io/0' });
    // `beforeSendTransaction` é ignorado no modo stream (e o SDK avisa): não pode estar aqui.
    expect(options.traceLifecycle).toBe('stream');
    expect(options.beforeSendTransaction).toBeUndefined();
    expect(options.ignoreTransactions).toBeUndefined();
    const event = { request: { data: 'x' } };
    expect(await options.beforeSend?.({ ...event, type: undefined }, {})).toEqual({
      request: {},
      type: undefined,
    });
    expect(options.beforeSendSpan?.(span({ name: 'GET /x?token=abc' })).name).toBe('GET /x');
    expect(options.beforeBreadcrumb?.({ category: 'console', message: 'oi' })).toBeNull();
  });

  it('troca o path da URL do erro pelo padrão da rota (tag `route`)', () => {
    const scrubbed = scrubEvent({
      tags: { route: '/dashboard/cli-login/:code' },
      request: { url: 'https://api.zapet.dev/dashboard/cli-login/BCDF-GHJK?x=1' },
      transaction: 'GET /connect/AbCdEfGhIjKlMnOpQrStUvWxYz012345',
    });
    expect(scrubbed.request?.url).toBe('https://api.zapet.dev/dashboard/cli-login/:code');
    expect(scrubbed.transaction).toBe(`GET /connect/${REDACTED}`);
  });
});

const CONNECT_TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';
const MEDIA_TOKEN = 'eyJtIjoibWVkXzEiLCJrIjoiYS9iIiwiZSI6MTd9.c2lnbmF0dXJhLWRvLWhtYWM';

function span(over: Partial<StreamedSpan>): StreamedSpan {
  return {
    trace_id: 't'.repeat(32),
    span_id: 's'.repeat(16),
    name: 'GET',
    start_timestamp: 1,
    end_timestamp: 2,
    status: 'ok',
    is_segment: true,
    attributes: {},
    ...over,
  };
}

describe('scrubSpan', () => {
  it('span com ?token= no nome e na URL sai sem a query string', () => {
    const token = 'tok_magico_secreto';
    const scrubbed = scrubSpan(
      span({
        name: `GET /auth/magic-link/verify?token=${token}`,
        attributes: {
          'url.full': `https://api.zapet.dev/auth/magic-link/verify?token=${token}&callbackURL=/x`,
          'url.path': '/auth/magic-link/verify',
          'url.query': `token=${token}`,
          'http.query': `token=${token}`,
          'url.fragment': 'f',
          'http.request.method': 'GET',
          'http.response.status_code': 302,
          'sentry.segment.name': `GET /auth/magic-link/verify?token=${token}`,
        },
      }),
    );
    expect(scrubbed.name).toBe('GET /auth/magic-link/verify');
    expect(scrubbed.attributes).toEqual({
      'url.full': 'https://api.zapet.dev/auth/magic-link/verify',
      'url.path': '/auth/magic-link/verify',
      'http.request.method': 'GET',
      'http.response.status_code': 302,
      'sentry.segment.name': 'GET /auth/magic-link/verify',
    });
    expect(JSON.stringify(scrubbed)).not.toContain(token);
  });

  it('callback do Google: o code e o state não saem', () => {
    const scrubbed = scrubSpan(
      span({
        name: 'GET /auth/callback/google?code=4/0AbcSegredo&state=xyz',
        attributes: {
          'url.full': 'https://api.zapet.dev/auth/callback/google?code=4/0AbcSegredo&state=xyz',
        },
      }),
    );
    expect(JSON.stringify(scrubbed)).not.toMatch(/Segredo|state=/);
  });

  it('path com token: com a rota conhecida, vira o padrão; sem ela, o trecho vira :redacted', () => {
    const withRoute = scrubSpan(
      span({
        name: 'GET /connect/:token',
        attributes: {
          'http.route': '/connect/:token',
          'url.full': `https://api.zapet.dev/connect/${CONNECT_TOKEN}`,
          'url.path': `/connect/${CONNECT_TOKEN}`,
        },
      }),
    );
    expect(withRoute.attributes).toEqual({
      'http.route': '/connect/:token',
      'url.full': 'https://api.zapet.dev/connect/:token',
      'url.path': '/connect/:token',
    });

    const child = scrubSpan(
      span({
        is_segment: false,
        name: `GET https://api.zapet.dev/media/${MEDIA_TOKEN}`,
        attributes: {
          'url.full': `https://api.zapet.dev/media/${MEDIA_TOKEN}`,
          'url.path': `/media/${MEDIA_TOKEN}`,
          'custom.link': `/connect/${CONNECT_TOKEN}/qr`,
        },
      }),
    );
    expect(child.name).toBe(`GET https://api.zapet.dev/media/${REDACTED}`);
    expect(child.attributes).toEqual({
      'url.full': `https://api.zapet.dev/media/${REDACTED}`,
      'url.path': `/media/${REDACTED}`,
      'custom.link': `/connect/${REDACTED}/qr`,
    });
    const text = JSON.stringify([withRoute, child]);
    expect(text).not.toContain(CONNECT_TOKEN);
    expect(text).not.toContain(MEDIA_TOKEN);
  });

  it('telefone, e-mail e id longo no path viram :redacted; o host e trechos curtos ficam', () => {
    const scrubbed = scrubSpan(
      span({
        name: 'POST https://fornecedor.example.com/instance/5511999998888/chat/ana@x.com/v1',
      }),
    );
    expect(scrubbed.name).toBe(
      `POST https://fornecedor.example.com/instance/${REDACTED}/chat/${REDACTED}/v1`,
    );
  });

  it('código curto do CLI no path vira :redacted; o padrão da rota fica', () => {
    const scrubbed = scrubSpan(
      span({
        name: 'POST /dashboard/cli-login/BCDFGHJK/approve',
        attributes: { 'url.path': '/dashboard/cli-login/BCDF-GHJK' },
      }),
    );
    expect(scrubbed.name).toBe(`POST /dashboard/cli-login/${REDACTED}/approve`);
    expect(scrubbed.attributes).toMatchObject({ 'url.path': `/dashboard/cli-login/${REDACTED}` });
    expect(scrubSpan(span({ name: 'GET /dashboard/cli-login/:code' })).name).toBe(
      'GET /dashboard/cli-login/:code',
    );
  });

  it('tira corpo, headers fora da lista, usuário, IP e consulta de banco', () => {
    const scrubbed = scrubSpan(
      span({
        attributes: {
          'http.request.header.authorization': 'Bearer zp_live_segredo',
          'http.request.header.cookie': 'sessao=segredo',
          'http.request.header.content_type': 'application/json',
          'http.request.header.user-agent': 'zapet-sdk/1.0',
          'http.response.header.set-cookie': 'sessao=segredo',
          'http.request.body.content': 'conteúdo da mensagem',
          'http.request_body_size': 10,
          'user.email': 'ana@x.com',
          'client.address': '203.0.113.1',
          'db.query.text': "select 'conteúdo'",
          'gen_ai.input.messages': 'conteúdo da mensagem',
          'gen_ai.request.model': 'modelo',
          'sentry.op': 'http.server',
          'cf.ray': { value: 'abc', type: 'string' },
        },
        links: [
          { context: { traceId: 't', spanId: 's' }, attributes: { 'url.query': 'token=x' } },
        ] as unknown as NonNullable<StreamedSpan['links']>,
      }),
    );
    expect(scrubbed.attributes).toEqual({
      'http.request.header.user-agent': 'zapet-sdk/1.0',
      'gen_ai.request.model': 'modelo',
      'sentry.op': 'http.server',
      'cf.ray': { value: 'abc', type: 'string' },
    });
    expect(scrubbed.links?.[0]?.attributes).toEqual({});
    expect(JSON.stringify(scrubbed)).not.toMatch(/segredo|conteúdo|ana@x|203\.0/);
  });

  it('nunca lança: com entrada quebrada, sai um span vazio em vez do span sem limpeza', () => {
    const broken = span({ name: 'GET /x?token=abc' });
    Object.defineProperty(broken, 'attributes', {
      get() {
        throw new Error('quebrado');
      },
    });
    const scrubbed = scrubSpan(broken);
    expect(scrubbed.name).toBe('redacted');
  });
});

describe('generateRequestId', () => {
  it('segue o padrão da OpenAPI e não repete', () => {
    const ids = new Set(Array.from({ length: 1000 }, generateRequestId));
    expect(ids.size).toBe(1000);
    for (const id of ids) expect(id).toMatch(/^req_[A-Za-z0-9]{20}$/);
  });
});
