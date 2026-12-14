// Prova com o SDK de verdade (modo stream): o envelope que sairia para o Sentry não leva token.
import * as Sentry from '@sentry/cloudflare';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { Env } from './env.js';
import { sentryOptions, sentryReporter } from './sentry.js';

const CONNECT_TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345';

describe('Sentry real em modo stream', () => {
  it('o span da requisição sai com o padrão da rota, sem query nem token no path', async () => {
    const sent: string[] = [];
    const options = {
      ...sentryOptions({ SENTRY_DSN: 'https://k@o0.ingest.sentry.io/0' }),
      tracesSampleRate: 1,
      transport: () => ({
        send: async (envelope: unknown) => {
          sent.push(JSON.stringify(envelope));
          return {};
        },
        flush: async () => true,
      }),
    };
    const app = createApp({ reporter: sentryReporter, logger: () => {} });
    const waits: Promise<unknown>[] = [];
    const context = {
      waitUntil: (p: Promise<unknown>) => waits.push(p),
      passThroughOnException: () => {},
      props: {},
    } as unknown as ExecutionContext;
    const request = new Request(`https://api.zapet.dev/connect/${CONNECT_TOKEN}?token=segredo123`);
    const worker = Sentry.withSentry<Env>(() => options, {
      fetch: (req, env, ctx) => app.fetch(req, env, ctx),
    } satisfies ExportedHandler<Env>) as ExportedHandler<Env>;
    const response = await worker.fetch?.(
      request as Parameters<NonNullable<ExportedHandler<Env>['fetch']>>[0],
      {},
      context,
    );
    if (!response) throw new Error('sem resposta');
    await response.text();
    await Promise.all(waits);
    const payload = sent.join('\n');
    expect(payload).toContain('/connect/:token');
    expect(payload).not.toContain(CONNECT_TOKEN);
    expect(payload).not.toContain('segredo123');
  });
});
