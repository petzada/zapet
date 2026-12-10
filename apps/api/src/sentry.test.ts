import type { Event } from '@sentry/cloudflare';
import { describe, expect, it } from 'vitest';
import { generateRequestId } from './request-id.js';
import { scrubEvent, sentryOptions } from './sentry.js';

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
        url: 'https://api.zapet.com.br/v1/instances/inst_1/messages?text=oi#x',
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
      url: 'https://api.zapet.com.br/v1/instances/inst_1/messages',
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

  it('as opções usam o scrub para erros e transações', async () => {
    const options = sentryOptions({ SENTRY_DSN: 'https://k@o0.ingest.sentry.io/0' });
    const event = { request: { data: 'x' } };
    const hint = {};
    expect(await options.beforeSend?.({ ...event, type: undefined }, hint)).toEqual({
      request: {},
      type: undefined,
    });
    expect(await options.beforeSendTransaction?.({ ...event, type: 'transaction' }, hint)).toEqual({
      request: {},
      type: 'transaction',
    });
  });
});

describe('generateRequestId', () => {
  it('segue o padrão da OpenAPI e não repete', () => {
    const ids = new Set(Array.from({ length: 1000 }, generateRequestId));
    expect(ids.size).toBe(1000);
    for (const id of ids) expect(id).toMatch(/^req_[A-Za-z0-9]{20}$/);
  });
});
