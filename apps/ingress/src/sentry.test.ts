import type { Event } from '@sentry/cloudflare';
import { describe, expect, it } from 'vitest';
import { scrubEvent, sentryOptions } from './sentry.js';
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
});
