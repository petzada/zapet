import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { Env } from './env.js';
import { signSentryBody } from './sentry-webhook.js';
import {
  eventAlertPayload,
  fakeFetch,
  fakeLogger,
  metricAlertPayload,
  type Responder,
} from './test/fakes.js';

const WEBHOOK_SECRET = 'segredo-de-teste';
const BOT_TOKEN = '000000:token-de-teste';
const CHAT_ID = '-1000000000000';

const FULL_ENV: Env = {
  SENTRY_WEBHOOK_SECRET: WEBHOOK_SECRET,
  TELEGRAM_BOT_TOKEN: BOT_TOKEN,
  TELEGRAM_CHAT_ID: CHAT_ID,
};

function setup(env: Env = FULL_ENV, responder?: Responder) {
  const { fetcher, calls } = fakeFetch(responder);
  const { logger, logs } = fakeLogger();
  const app = createApp({ fetch: fetcher, logger });
  async function webhook(
    payload: unknown,
    opts: { resource?: string; signature?: string | null; secret?: string } = {},
  ) {
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Sentry-Hook-Resource': opts.resource ?? 'event_alert',
    };
    if (opts.signature !== null) {
      headers['Sentry-Hook-Signature'] =
        opts.signature ?? (await signSentryBody(opts.secret ?? WEBHOOK_SECRET, body));
    }
    return app.request('/webhooks/sentry', { method: 'POST', headers, body }, env);
  }
  return { app, webhook, calls, logs };
}

describe('GET /health', () => {
  it('responde 200 sem nenhum secret', async () => {
    const { app } = setup({});
    const response = await app.request('/health', undefined, {});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });
});

describe('POST /webhooks/sentry', () => {
  it('alerta de issue assinado chega no Telegram com request_id, rota e link', async () => {
    const { webhook, calls } = setup();
    const response = await webhook(eventAlertPayload());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ forwarded: true });

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`);
    expect(call?.init?.method).toBe('POST');
    const sent = call?.json as { chat_id: string; text: string };
    expect(sent.chat_id).toBe(CHAT_ID);
    expect(sent.text).toContain('[CRÍTICO] Zapet');
    expect(sent.text).toContain('Erro forçado para conferir o Sentry');
    expect(sent.text).toContain('Regra: API: erro novo em produção');
    expect(sent.text).toContain('request_id: req_AAAAAAAAAAAAAAAAAAAA');
    expect(sent.text).toContain('Rota: GET /_debug/sentry');
    expect(sent.text).toContain('https://exemplo.sentry.io/issues/1/events/abc/');
  });

  it('nunca repassa corpo de requisição nem dado do usuário do evento', async () => {
    const { webhook, calls } = setup();
    await webhook(eventAlertPayload());
    const text = String((calls[0]?.json as { text?: string } | undefined)?.text);
    expect(text).not.toContain('conteúdo da mensagem');
    expect(text).not.toContain('cliente@exemplo.com');
  });

  it('alerta de métrica (ex.: 5xx alto) e resolução chegam no Telegram', async () => {
    const { webhook, calls } = setup();
    expect(
      (await webhook(metricAlertPayload('critical'), { resource: 'metric_alert' })).status,
    ).toBe(200);
    expect(
      (await webhook(metricAlertPayload('resolved'), { resource: 'metric_alert' })).status,
    ).toBe(200);
    const [critical, resolved] = calls.map((c) => (c.json as { text: string }).text);
    expect(critical).toContain('[CRÍTICO] Zapet');
    expect(critical).toContain('Taxa de 5xx da API acima de 5%');
    expect(critical).toContain('Regra: API 5xx alto');
    expect(critical).toContain('Nível: critical');
    expect(resolved).toContain('[RESOLVIDO] Zapet');
  });

  it('assinatura ausente, errada ou de outro segredo: 401 e nada sai', async () => {
    const { webhook, calls, logs } = setup();
    expect((await webhook(eventAlertPayload(), { signature: null })).status).toBe(401);
    expect((await webhook(eventAlertPayload(), { signature: 'abc' })).status).toBe(401);
    expect((await webhook(eventAlertPayload(), { signature: '0'.repeat(64) })).status).toBe(401);
    expect((await webhook(eventAlertPayload(), { secret: 'outro-segredo' })).status).toBe(401);
    expect(calls).toHaveLength(0);
    expect(logs.every((l) => l.event === 'sentry_webhook_bad_signature')).toBe(true);
  });

  it('corpo alterado depois de assinado: 401', async () => {
    const { app, calls } = setup();
    const body = JSON.stringify(eventAlertPayload());
    const signature = await signSentryBody(WEBHOOK_SECRET, body);
    const response = await app.request(
      '/webhooks/sentry',
      {
        method: 'POST',
        headers: { 'Sentry-Hook-Resource': 'event_alert', 'Sentry-Hook-Signature': signature },
        body: body.replace('triggered', 'resolved'),
      },
      FULL_ENV,
    );
    expect(response.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('sem SENTRY_WEBHOOK_SECRET: 503 e nada sai', async () => {
    const { webhook, calls } = setup({ TELEGRAM_BOT_TOKEN: BOT_TOKEN, TELEGRAM_CHAT_ID: CHAT_ID });
    expect((await webhook(eventAlertPayload())).status).toBe(503);
    expect(calls).toHaveLength(0);
  });

  it('recursos que não são alerta (installation, issue, error) são ignorados com 204', async () => {
    const { webhook, calls } = setup();
    for (const resource of ['installation', 'issue', 'error']) {
      const response = await webhook({ action: 'created', data: {} }, { resource });
      expect(response.status).toBe(204);
    }
    expect(calls).toHaveLength(0);
  });

  it('JSON inválido com assinatura válida: 400', async () => {
    const { webhook, calls } = setup();
    expect((await webhook('{não é json')).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('sem token ou chat do Telegram: 503 e log sem segredo', async () => {
    const { webhook, calls, logs } = setup({ SENTRY_WEBHOOK_SECRET: WEBHOOK_SECRET });
    expect((await webhook(eventAlertPayload())).status).toBe(503);
    expect(calls).toHaveLength(0);
    expect(logs.at(-1)?.event).toBe('telegram_not_configured');
  });

  it('Telegram recusa: 502, e o log não leva o token nem o chat', async () => {
    const { webhook, logs } = setup(FULL_ENV, () => new Response('{"ok":false}', { status: 400 }));
    expect((await webhook(eventAlertPayload())).status).toBe(502);
    expect(logs.at(-1)).toMatchObject({ event: 'telegram_failed', status: 400 });
    const serialized = JSON.stringify(logs);
    expect(serialized).not.toContain(BOT_TOKEN);
    expect(serialized).not.toContain(CHAT_ID);
  });

  it('Telegram fora do ar (erro de rede): 502', async () => {
    const { webhook, logs } = setup(FULL_ENV, () => {
      throw new TypeError('network');
    });
    expect((await webhook(eventAlertPayload())).status).toBe(502);
    expect(logs.at(-1)).toMatchObject({ event: 'telegram_failed', status: 0 });
  });

  it('corpo acima do limite: 413', async () => {
    const { app } = setup();
    const response = await app.request(
      '/webhooks/sentry',
      {
        method: 'POST',
        headers: { 'Content-Length': String(2 * 1024 * 1024) },
        body: 'x',
      },
      FULL_ENV,
    );
    expect(response.status).toBe(413);
  });
});

describe('rotas desconhecidas', () => {
  it('404', async () => {
    const { app } = setup();
    expect((await app.request('/qualquer', undefined, FULL_ENV)).status).toBe(404);
    expect((await app.request('/webhooks/sentry', undefined, FULL_ENV)).status).toBe(404);
  });
});
