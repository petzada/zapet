// App Hono do Worker de alertas (D-74). Rotas:
// - GET  /health           → 200, sem depender de secret.
// - POST /webhooks/sentry  → confere a assinatura do Sentry e repassa alertas ao Telegram.
// Rota interna: fora do contrato público da API, sem problem+json. Respostas curtas, sem
// detalhe que ajude quem tenta adivinhar o segredo.
import { Hono } from 'hono';
import { type Env, secret } from './env.js';
import { consoleLogger, type Logger } from './log.js';
import { formatAlert, toAlert, verifySentrySignature } from './sentry-webhook.js';
import { sendTelegram } from './telegram.js';

/** Corpo máximo aceito do Sentry (um evento completo cabe com folga). */
export const MAX_BODY_BYTES = 1024 * 1024;

export interface AppDeps {
  readonly fetch: typeof fetch;
  readonly logger: Logger;
}

export const defaultDeps: AppDeps = {
  fetch: (input, init) => fetch(input, init),
  logger: consoleLogger,
};

export function createApp(deps: AppDeps = defaultDeps): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.get('/health', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ status: 'ok' });
  });

  app.post('/webhooks/sentry', async (c) => {
    const webhookSecret = secret(c.env?.SENTRY_WEBHOOK_SECRET);
    if (!webhookSecret) {
      deps.logger({ level: 'error', event: 'sentry_webhook_not_configured' });
      return c.json({ error: 'not_configured' }, 503);
    }

    const declared = Number(c.req.header('Content-Length') ?? '0');
    if (declared > MAX_BODY_BYTES) return c.json({ error: 'too_large' }, 413);
    const rawBody = await c.req.arrayBuffer();
    if (rawBody.byteLength > MAX_BODY_BYTES) return c.json({ error: 'too_large' }, 413);

    const valid = await verifySentrySignature(
      webhookSecret,
      rawBody,
      c.req.header('Sentry-Hook-Signature'),
    );
    if (!valid) {
      deps.logger({ level: 'warn', event: 'sentry_webhook_bad_signature' });
      return c.json({ error: 'invalid_signature' }, 401);
    }

    const resource = c.req.header('Sentry-Hook-Resource') ?? '';
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(rawBody));
    } catch {
      deps.logger({ level: 'warn', event: 'sentry_webhook_bad_json', resource });
      return c.json({ error: 'invalid_json' }, 400);
    }

    const alert = toAlert(resource, payload);
    if (!alert) {
      // `installation`, `issue`, `error`... chegam e são ignorados: só regra de alerta vira
      // mensagem (D-74).
      deps.logger({ level: 'info', event: 'sentry_webhook_ignored', resource });
      return c.body(null, 204);
    }

    const botToken = secret(c.env?.TELEGRAM_BOT_TOKEN);
    const chatId = secret(c.env?.TELEGRAM_CHAT_ID);
    if (!botToken || !chatId) {
      deps.logger({ level: 'error', event: 'telegram_not_configured', resource });
      return c.json({ error: 'telegram_not_configured' }, 503);
    }

    const result = await sendTelegram(deps.fetch, { botToken, chatId }, formatAlert(alert));
    if (!result.ok) {
      deps.logger({ level: 'error', event: 'telegram_failed', resource, status: result.status });
      return c.json({ error: 'telegram_failed' }, 502);
    }
    deps.logger({ level: 'info', event: 'alert_forwarded', resource });
    return c.json({ forwarded: true });
  });

  app.notFound((c) => c.json({ error: 'not_found' }, 404));

  app.onError((error, c) => {
    deps.logger({ level: 'error', event: 'unhandled_error', error_name: error.name });
    return c.json({ error: 'internal_error' }, 500);
  });

  return app;
}
