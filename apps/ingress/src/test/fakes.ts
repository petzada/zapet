// Fakes dos testes: fila, bucket, logger e reporter em memória. Nenhum teste sai para a rede,
// e nenhum usa um segredo real: o segredo dos testes é gerado aqui a cada execução.
import type { AppDeps } from '../app.js';
import type { Env } from '../env.js';
import type { IngressEvent, MediaJob } from '../ingress-event.js';
import type { LogEntry } from '../log.js';
import type { MediaBucket } from '../media.js';
import type { ErrorReport, Reporter } from '../sentry.js';
import type { ActivitySignal, SilenceNotice } from '../silence.js';

export const TEST_SECRET = `teste-${crypto.randomUUID()}-${crypto.randomUUID()}`;

export class FakeQueue<T> {
  readonly sent: T[] = [];
  failWith: Error | null = null;

  async send(body: T): Promise<void> {
    if (this.failWith) throw this.failWith;
    this.sent.push(structuredClone(body));
  }

  async sendBatch(messages: Iterable<{ body: T }>): Promise<void> {
    if (this.failWith) throw this.failWith;
    for (const message of messages) this.sent.push(structuredClone(message.body));
  }
}

export interface StoredObject {
  readonly bytes: Uint8Array;
  readonly contentType: string | undefined;
  readonly customMetadata: Record<string, string> | undefined;
}

export class FakeBucket implements MediaBucket {
  readonly objects = new Map<string, StoredObject>();
  failWith: Error | null = null;

  async head(key: string) {
    return this.objects.has(key) ? { key } : null;
  }

  async put(
    key: string,
    value: ReadableStream | ArrayBuffer,
    options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> },
  ) {
    if (this.failWith) throw this.failWith;
    const bytes =
      value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : new Uint8Array(await new Response(value).arrayBuffer());
    this.objects.set(key, {
      bytes,
      contentType: options?.httpMetadata?.contentType,
      customMetadata: options?.customMetadata,
    });
    return { key };
  }
}

export function fakeLogger() {
  const logs: LogEntry[] = [];
  return { logger: (entry: LogEntry) => logs.push(entry), logs };
}

export function fakeReporter() {
  const captured: { error: unknown; report: ErrorReport }[] = [];
  const notices: SilenceNotice[] = [];
  const reporter: Reporter = {
    capture: (error, report) => captured.push({ error, report }),
    silence: (notice) => notices.push(notice),
  };
  return { reporter, captured, notices };
}

export function fakeCtx() {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;
  return { ctx, settle: () => Promise.all(pending) };
}

export function harness(options: { secret?: string | undefined } = {}) {
  const events = new FakeQueue<IngressEvent>();
  const media = new FakeQueue<MediaJob>();
  const bucket = new FakeBucket();
  const { logger, logs } = fakeLogger();
  const { reporter, captured } = fakeReporter();
  const activity: ActivitySignal[] = [];
  let seq = 0;
  const deps: AppDeps = {
    logger,
    reporter,
    now: () => Date.UTC(2026, 11, 10, 12, 0, 0),
    newId: () => `ing_TESTE${String(++seq).padStart(21, '0')}`,
    recordActivity: async (_env, signal) => {
      activity.push(signal);
    },
  };
  // Só os bindings que o ingress usa. Não existe binding da API: o ingress não depende dela.
  const env = {
    WHATSMIAU_INGRESS_SECRET: 'secret' in options ? options.secret : TEST_SECRET,
    INGRESS_EVENTS: events,
    INGRESS_MEDIA: media,
    MEDIA_BUCKET: bucket,
    INSTANCE_ACTIVITY: {},
  } as unknown as Env;
  return { deps, env, events, media, bucket, logs, captured, activity };
}

/** `messages.upsert` de texto no formato do fornecedor (wm-webhooks.md §4.1). */
export function textMessage(overrides: Record<string, unknown> = {}) {
  return {
    event: 'messages.upsert',
    instance: 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK',
    date_time: '2026-03-30T14:32:00Z',
    data: {
      key: { remoteJid: '5511999999999@s.whatsapp.net', fromMe: false, id: '3EB04A2D1F75' },
      pushName: 'Maria Silva',
      status: 'received',
      message: { conversation: 'Olá! Gostaria de saber o status do meu pedido.' },
      messageType: 'conversation',
      messageTimestamp: 1743349920,
      instanceId: 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK',
    },
    ...overrides,
  };
}

/** `messages.upsert` de imagem, com `mediaUrl` dentro de `message` (§4.1). */
export function imageMessage() {
  return {
    event: 'messages.upsert',
    instance: 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK',
    date_time: '2026-03-30T14:35:00Z',
    data: {
      key: { remoteJid: '5511999999999@s.whatsapp.net', fromMe: false, id: '3EB04B3C2E86' },
      pushName: 'Maria Silva',
      status: 'received',
      message: {
        imageMessage: { mimetype: 'image/jpeg', caption: 'Foto do produto', fileLength: '245832' },
        mediaUrl: 'https://storage.fornecedor.example/media/3EB04B3C2E86.jpg',
      },
      messageType: 'imageMessage',
      messageTimestamp: 1743350100,
      instanceId: 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK',
    },
  };
}
