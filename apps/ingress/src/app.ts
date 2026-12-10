// App Hono do Worker de entrada (D-93.8, D-108, D-118). Rotas:
// - GET  /health              → 200, sem depender de secret nem de binding.
// - POST /webhooks/whatsmiau  → confere o segredo do header, grava o evento na fila e só então
//   responde 2xx. O fornecedor não reenvia (W2): um 2xx sem o evento gravado é evento perdido.
//
// O ingress não fala com a API nem com o banco: com a API fora do ar, o evento espera na fila
// (retenção da Queue) até o consumidor voltar. Erros saem em problem+json (D-21) com
// `request_id`, sem detalhe que ajude a adivinhar o segredo.
import { buildProblem, type ErrorCode, PROBLEM_CONTENT_TYPE } from '@zapet/contracts';
import { INGRESS_SECRET_HEADER } from '@zapet/provider';
import { Hono } from 'hono';
import { type Env, secret } from './env.js';
import { readEnvelope } from './envelope.js';
import {
  type IngressEvent,
  type IngressMedia,
  type MediaJob,
  mediaKey,
  newIngressId,
  payloadKey,
} from './ingress-event.js';
import { consoleLogger, errorName, type Logger } from './log.js';
import { generateRequestId, safeEqual } from './security.js';
import { type Reporter, sentryReporter } from './sentry.js';
import type { ActivitySignal } from './silence.js';

export const WEBHOOK_PATH = '/webhooks/whatsmiau';

/** Corpo máximo aceito. Sem `webhook.base64`, a mídia vem por URL e o corpo é pequeno. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024;
/**
 * Corpo que ainda vai inline na mensagem da fila (o teto da Queue é 128 KB por mensagem). Acima
 * disso, o corpo vai para o R2 e a mensagem leva só a chave.
 */
export const INLINE_PAYLOAD_MAX_BYTES = 96 * 1024;

/** Métodos RPC do Durable Object de atividade (activity-do.ts). */
export interface ActivityRpc {
  record(signal: ActivitySignal): Promise<void>;
}

export interface AppDeps {
  readonly logger: Logger;
  readonly reporter: Reporter;
  readonly now: () => number;
  readonly newId: (now: number) => string;
  /** Avisa o vigia de silêncio da instância. Fora do caminho crítico (`waitUntil`). */
  readonly recordActivity: (env: Env, signal: ActivitySignal) => Promise<void>;
}

export const defaultDeps: AppDeps = {
  logger: consoleLogger,
  reporter: sentryReporter,
  now: () => Date.now(),
  newId: newIngressId,
  recordActivity: async (env, signal) => {
    const namespace = env.INSTANCE_ACTIVITY;
    const stub = namespace.get(namespace.idFromName(signal.instanceRef)) as unknown as ActivityRpc;
    await stub.record(signal);
  },
};

type AppEnv = { Bindings: Env; Variables: { requestId: string } };

export function createApp(deps: AppDeps = defaultDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use(async (c, next) => {
    c.set('requestId', generateRequestId());
    await next();
  });

  app.get('/health', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ status: 'ok' });
  });

  app.post(WEBHOOK_PATH, async (c) => {
    const requestId = c.get('requestId');
    const fail = (code: ErrorCode, detail: string) => problem(code, detail, c.req.path, requestId);

    const expected = secret(c.env?.WHATSMIAU_INGRESS_SECRET);
    if (!expected) {
      deps.logger({ level: 'error', event: 'ingress_not_configured', request_id: requestId });
      return fail('internal_error', 'O ingress está sem segredo configurado.');
    }
    const received = c.req.header(INGRESS_SECRET_HEADER) ?? '';
    if (!(await safeEqual(received, expected))) {
      deps.logger({ level: 'warn', event: 'ingress_bad_secret', request_id: requestId });
      return fail('invalid_api_key', 'Segredo do ingress ausente ou inválido.');
    }

    const declared = Number(c.req.header('Content-Length') ?? '0');
    if (declared > MAX_BODY_BYTES) return fail('invalid_request', 'Corpo grande demais.');
    const raw = await c.req.arrayBuffer();
    if (raw.byteLength > MAX_BODY_BYTES) return fail('invalid_request', 'Corpo grande demais.');

    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      deps.logger({ level: 'warn', event: 'ingress_bad_json', request_id: requestId });
      return fail('invalid_request', 'O corpo não é JSON válido.');
    }

    const envelope = readEnvelope(payload);
    if (!envelope) {
      deps.logger({ level: 'warn', event: 'ingress_bad_envelope', request_id: requestId });
      return fail('validation_failed', 'O corpo não traz `event` e `instance` válidos.');
    }

    const now = deps.now();
    const id = deps.newId(now);
    const instanceRef = envelope.instanceRef;
    const media: IngressMedia[] = envelope.media.map((ref, index) => ({
      index,
      key: mediaKey(instanceRef, id, index),
      ...(ref.mimeType && { mime_type: ref.mimeType }),
    }));
    const base = {
      v: 1,
      id,
      received_at: new Date(now).toISOString(),
      source: 'whatsmiau',
      instance_ref: instanceRef,
      provider_event: envelope.event,
      media,
    } as const;
    const context = {
      request_id: requestId,
      ingress_id: id,
      instance_ref: instanceRef,
      provider_event: envelope.event,
    };

    // 1. O evento na fila. Daqui para frente, só falha que impede gravar vira resposta não 2xx.
    try {
      let event: IngressEvent;
      if (raw.byteLength <= INLINE_PAYLOAD_MAX_BYTES) {
        event = { ...base, payload };
      } else {
        const key = payloadKey(instanceRef, id);
        await c.env.MEDIA_BUCKET.put(key, raw, {
          httpMetadata: { contentType: 'application/json' },
          customMetadata: { ingress_id: id, instance_ref: instanceRef },
        });
        event = { ...base, payload_key: key };
      }
      await c.env.INGRESS_EVENTS.send(event, { contentType: 'json' });
    } catch (error) {
      deps.logger({
        level: 'error',
        event: 'ingress_enqueue_failed',
        ...context,
        error_name: errorName(error),
      });
      deps.reporter.capture(error, {
        where: 'ingress_enqueue',
        requestId,
        ingressId: id,
        instanceRef,
      });
      return fail('internal_error', 'Não deu para guardar o evento. Nada foi aceito.');
    }

    // 2. As cópias de mídia. O evento já está salvo: se a fila de mídia falhar, o evento segue
    // e a mídia fica indisponível (log + Sentry), em vez de devolver erro por algo já aceito.
    if (media.length > 0) {
      const jobs = envelope.media.map(
        (ref, index): MessageSendRequest<MediaJob> => ({
          body: {
            v: 1,
            event_id: id,
            instance_ref: instanceRef,
            index,
            key: mediaKey(instanceRef, id, index),
            url: ref.url,
            ...(ref.mimeType && { mime_type: ref.mimeType }),
          },
          contentType: 'json',
        }),
      );
      try {
        await c.env.INGRESS_MEDIA.sendBatch(jobs);
      } catch (error) {
        deps.logger({
          level: 'error',
          event: 'ingress_media_enqueue_failed',
          ...context,
          count: jobs.length,
          error_name: errorName(error),
        });
        deps.reporter.capture(error, {
          where: 'ingress_media_enqueue',
          requestId,
          ingressId: id,
          instanceRef,
        });
      }
    }

    // 3. O vigia de silêncio, fora do caminho crítico.
    const signal: ActivitySignal = {
      instanceRef,
      at: now,
      ...(envelope.connection && { connection: envelope.connection }),
    };
    c.executionCtx.waitUntil(
      deps.recordActivity(c.env, signal).catch((error: unknown) => {
        deps.logger({
          level: 'warn',
          event: 'ingress_activity_failed',
          ...context,
          error_name: errorName(error),
        });
      }),
    );

    return c.json({ id }, 200);
  });

  app.notFound((c) =>
    problem('not_found', 'Rota não encontrada.', c.req.path, c.get('requestId') ?? 'req_none'),
  );

  app.onError((error, c) => {
    const requestId = c.get('requestId') ?? 'req_none';
    deps.logger({
      level: 'error',
      event: 'ingress_unhandled_error',
      request_id: requestId,
      error_name: errorName(error),
    });
    deps.reporter.capture(error, { where: 'ingress_unhandled', requestId });
    return problem('internal_error', 'Erro inesperado no ingress.', c.req.path, requestId);
  });

  return app;
}

function problem(code: ErrorCode, detail: string, path: string, requestId: string): Response {
  const body = buildProblem({ code, detail, instance: path, request_id: requestId });
  return new Response(JSON.stringify(body), {
    status: body.status,
    headers: { 'Content-Type': PROBLEM_CONTENT_TYPE },
  });
}
