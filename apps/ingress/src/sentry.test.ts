import type { Event } from '@sentry/cloudflare';
import { describe, expect, it } from 'vitest';
import { REDACTED, type StreamedSpan, scrubEvent, scrubSpan, sentryOptions } from './sentry.js';
import { TEST_SECRET } from './test/fakes.js';

describe('scrubEvent', () => {
  it('tira o segredo do header, o corpo e os breadcrumbs de fetch', () => {
    const event: Event = {
      request: {
        url: 'https://ingress.test/webhooks/whatsmiau?x=1',
        data: '{"message":{"conversation":"Olá"}}',
        headers: { 'x-zapet-ingress-secret': TEST_SECRET, 'content-type': 'application/json' },
      },
      breadcrumbs: [
        { category: 'fetch', data: { url: 'https://storage.fornecedor.example/m.jpg' } },
        { category: 'console', message: 'oi' },
        { category: 'queue' },
      ],
    };
    const scrubbed = scrubEvent(event);
    expect(scrubbed.request).toEqual({
      url: 'https://ingress.test/webhooks/whatsmiau',
      headers: { 'content-type': 'application/json' },
    });
    expect(scrubbed.breadcrumbs).toEqual([{ category: 'queue' }]);
    expect(JSON.stringify(scrubbed)).not.toContain(TEST_SECRET);
  });
});

describe('sentryOptions', () => {
  it('sem DSN, fica desligado', () => {
    expect(sentryOptions({} as never).enabled).toBe(false);
  });

  it('limpa spans no modo stream, sem o beforeSendTransaction ignorado', () => {
    const options = sentryOptions({ SENTRY_DSN: 'https://k@o0.ingest.sentry.io/0' } as never);
    expect(options.traceLifecycle).toBe('stream');
    expect(options.beforeSendTransaction).toBeUndefined();
    expect(options.beforeSendSpan?.(span({ name: 'POST /webhooks/whatsmiau?k=1' })).name).toBe(
      'POST /webhooks/whatsmiau',
    );
    expect(
      options.beforeBreadcrumb?.({ category: 'fetch', data: { url: 'https://x' } }),
    ).toBeNull();
  });
});

function span(over: Partial<StreamedSpan>): StreamedSpan {
  return {
    trace_id: 't'.repeat(32),
    span_id: 's'.repeat(16),
    name: 'GET',
    start_timestamp: 1,
    status: 'ok',
    is_segment: false,
    attributes: {},
    ...over,
  };
}

describe('scrubSpan', () => {
  it('fetch da mídia: sem query assinada nem token no path, sem o header com o segredo', () => {
    const signed = 'X-Amz-Signature=abc123segredo';
    const mediaKey = 'f3b1c2d4e5a6b7c8d9e0f1a2b3c4d5e6';
    const scrubbed = scrubSpan(
      span({
        name: `GET https://storage.fornecedor.example/m/${mediaKey}.jpg?${signed}`,
        attributes: {
          'url.full': `https://storage.fornecedor.example/m/${mediaKey}.jpg?${signed}`,
          'url.query': signed,
          'http.request.header.x-zapet-ingress-secret': TEST_SECRET,
          'http.request.header.content-type': 'application/json',
          'http.request.body.content': '{"message":{"conversation":"Olá"}}',
        },
      }),
    );
    expect(scrubbed.name).toBe(`GET https://storage.fornecedor.example/m/${REDACTED}`);
    expect(scrubbed.attributes).toEqual({
      'url.full': `https://storage.fornecedor.example/m/${REDACTED}`,
      'http.request.header.content-type': 'application/json',
    });
    const text = JSON.stringify(scrubbed);
    for (const leak of [signed, mediaKey, TEST_SECRET, 'Olá']) expect(text).not.toContain(leak);
  });

  it('webhook com ?token= no nome e na URL sai sem a query string', () => {
    const scrubbed = scrubSpan(
      span({
        is_segment: true,
        name: 'POST /webhooks/whatsmiau?token=segredo',
        attributes: { 'url.full': 'https://ingress.test/webhooks/whatsmiau?token=segredo' },
      }),
    );
    expect(scrubbed.name).toBe('POST /webhooks/whatsmiau');
    expect(scrubbed.attributes).toEqual({ 'url.full': 'https://ingress.test/webhooks/whatsmiau' });
  });
});
