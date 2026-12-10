import { describe, expect, it } from 'vitest';
import { DigestError, digestHtml, digestSubject, runDailyDigest } from './digest.js';
import type { Env } from './env.js';
import { fakeFetch, fakeLogger, type Responder } from './test/fakes.js';

const ENV: Env = {
  SENTRY_ORG: 'org-de-teste',
  SENTRY_API_TOKEN: 'token-sentry-de-teste',
  MILLIONSEND_API_KEY: 'ms_chave_de_teste',
  ALERTS_EMAIL_TO: 'fundador@exemplo.com',
};
const NOW = new Date('2026-12-10T11:00:00Z');

const ISSUES = [
  {
    shortId: 'ZAPET-API-1',
    title: 'TypeError: x is undefined',
    count: '12',
    level: 'error',
    permalink: 'https://exemplo.sentry.io/issues/1/',
  },
  { shortId: 'ZAPET-API-2', title: 'sem link' },
];

function route(sentry: () => Response, email: () => Response = () => Response.json({ id: 'e1' })) {
  const responder: Responder = (url) => (url.includes('sentry.io') ? sentry() : email());
  return responder;
}

function setup(responder: Responder, env: Env = ENV) {
  const { fetcher, calls } = fakeFetch(responder);
  const { logger, logs } = fakeLogger();
  const run = () => runDailyDigest(env, { fetch: fetcher, logger, now: () => NOW });
  return { run, calls, logs };
}

describe('runDailyDigest', () => {
  it('lê as issues novas das últimas 24 h e manda um e-mail pelo MillionSend', async () => {
    const { run, calls } = setup(route(() => Response.json(ISSUES)));
    expect(await run()).toEqual({ status: 'sent', issues: 1 });

    const [sentry, email] = calls;
    const sentryUrl = new URL(sentry?.url ?? '');
    expect(sentryUrl.origin + sentryUrl.pathname).toBe(
      'https://sentry.io/api/0/organizations/org-de-teste/issues/',
    );
    expect(sentryUrl.searchParams.get('query')).toBe(
      'is:unresolved firstSeen:-24h project:zapet-api',
    );
    expect(new Headers(sentry?.init?.headers).get('Authorization')).toBe(
      'Bearer token-sentry-de-teste',
    );

    expect(email?.url).toBe('https://api.millionsend.com/emails');
    const headers = new Headers(email?.init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer ms_chave_de_teste');
    expect(headers.get('Idempotency-Key')).toBe('zapet-alerts-digest-2026-12-10');
    expect(email?.json).toMatchObject({
      from: 'Zapet <avisos@zapet.com.br>',
      to: 'fundador@exemplo.com',
      subject: 'Zapet · resumo diário: 1 erro novo',
    });
    const text = String((email?.json as { text?: string } | undefined)?.text);
    expect(text).toContain('ZAPET-API-1 TypeError: x is undefined (12x)');
    expect(text).toContain('https://exemplo.sentry.io/issues/1/');
  });

  it('sem issue nova, manda o e-mail "nenhum erro novo" (prova de que rodou)', async () => {
    const { run, calls } = setup(route(() => Response.json([])));
    expect(await run()).toEqual({ status: 'sent', issues: 0 });
    expect(calls[1]?.json).toMatchObject({ subject: 'Zapet · resumo diário: nenhum erro novo' });
  });

  it('sem algum dos secrets, não chama nada e avisa no log', async () => {
    for (const missing of Object.keys(ENV) as (keyof Env)[]) {
      const { run, calls, logs } = setup(
        route(() => Response.json([])),
        {
          ...ENV,
          [missing]: ' ',
        },
      );
      expect(await run()).toEqual({ status: 'skipped' });
      expect(calls).toHaveLength(0);
      expect(logs).toEqual([{ level: 'warn', event: 'digest_not_configured' }]);
    }
  });

  it('Sentry fora: DigestError sem mandar e-mail', async () => {
    const { run, calls } = setup(route(() => new Response('', { status: 500 })));
    await expect(run()).rejects.toMatchObject({
      name: 'DigestError',
      step: 'sentry',
      httpStatus: 500,
    });
    expect(calls).toHaveLength(1);
  });

  it('MillionSend recusa: DigestError na etapa de e-mail', async () => {
    const { run } = setup(
      route(
        () => Response.json([]),
        () => new Response('{}', { status: 422 }),
      ),
    );
    const error = await run().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DigestError);
    expect(error).toMatchObject({ step: 'email', httpStatus: 422 });
  });
});

describe('formato do resumo', () => {
  it('assunto no singular e no plural', () => {
    expect(digestSubject(2)).toBe('Zapet · resumo diário: 2 erros novos');
  });

  it('escapa HTML do título', () => {
    const html = digestHtml('2026-12-10', [
      { shortId: 'Z-1', title: '<script>x</script>', count: 1, level: 'error', url: 'https://x/' },
    ]);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});
