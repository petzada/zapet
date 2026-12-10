// Servidor falso da tela de Webhooks, em memória: para os testes e para olhar a tela no
// `pnpm dev` sem API. Faz o papel das rotas `/dashboard/webhooks/*`, do inspetor ao vivo e do
// "simular mensagem recebida". Os nomes são os dos quadros de design (inventados).
import type { WebhookEventType } from '@zapet/contracts';
import type {
  Attempt,
  BacklogAction,
  Delivery,
  DeliveryDetail,
  DeliveryError,
  Endpoint,
  LiveEvent,
  UrlTest,
  WebhookMode,
  WebhooksApi,
} from '../api';
import { isFailure } from '../format';

export const FAKE_PROJECT_ID = 'proj_fake_padrao';
export const FAKE_WEBHOOK_URL = 'https://xkqzbn.supabase.co/functions/v1/zapet-webhook';
/** Segredos de exemplo do modo fake: não são segredo de nada. */
export const FAKE_SECRET = 'whsec_exemplo_do_modo_fake_sem_valor';
export const FAKE_ROTATED_SECRET = 'whsec_exemplo_novo_do_modo_fake';

const before = (now: Date, seconds: number): string =>
  new Date(now.getTime() - seconds * 1000).toISOString();
const after = (now: Date, seconds: number): string =>
  new Date(now.getTime() + seconds * 1000).toISOString();

export function fakeEndpoint(overrides: Partial<Endpoint> = {}, now: Date = new Date()): Endpoint {
  return {
    id: 'wh_fake01',
    projectId: FAKE_PROJECT_ID,
    mode: 'live',
    url: FAKE_WEBHOOK_URL,
    status: 'active',
    pauseReason: null,
    secretPrefix: 'whsec_9fK2',
    pausedAt: null,
    lastSuccessAt: before(now, 60),
    lastFailureAt: null,
    ...overrides,
  };
}

/** Quadro 04: pausado pelo Zapet depois de 24 h só de falhas. */
export function fakePausedEndpoint(now: Date = new Date()): Endpoint {
  return fakeEndpoint(
    {
      status: 'paused',
      pauseReason: 'failing',
      pausedAt: before(now, 5 * 3600),
      lastSuccessAt: null,
      lastFailureAt: before(now, 5 * 3600),
      deliveryRate24h: 0,
    },
    now,
  );
}

/** O envelope de um `message.received`, como o app recebe. */
export function fakeEnvelope(
  type: string,
  eventId: string,
  createdAt: string,
  contact = 'Rafael Cunha',
  said = 'Pode ser às 15h?',
): Record<string, unknown> {
  const isMessage = type.startsWith('message.');
  return {
    id: eventId,
    type,
    created_at: createdAt,
    livemode: true,
    project_id: FAKE_PROJECT_ID,
    instance_id: 'inst_Lc4n7R',
    connected_phone: '+5511900000001',
    api_version: '2026-12-01',
    from_me: isMessage ? type !== 'message.received' : null,
    source: isMessage ? 'phone' : null,
    redelivered: false,
    data: isMessage
      ? {
          chat: { chat_id: 'chat_8Tq1', type: 'user', name: contact },
          message: { id: 'msg_Zr5y', type: 'text', text: said },
        }
      : {},
  };
}

interface Seed {
  readonly id: string;
  readonly ago: number;
  readonly type: string;
  readonly summary: string;
  readonly contact?: string;
  readonly said?: string;
  /** Tentativas que falharam antes (e o que cada uma devolveu). */
  readonly failed?: { readonly status: number | null; readonly error: DeliveryError };
  readonly attempts?: number;
  readonly nextIn?: number;
  readonly responseBody?: string | null;
  readonly redeliveryOf?: string;
}

const HTML_500 = `<!DOCTYPE html><html><head><title>500: Internal
Server Error</title>…
TypeError: Cannot read properties of undefined
  (reading 'text')
    at handler (zapet-webhook/index.ts:14:31)`;

/** As 11 linhas do quadro 01, da mais nova para a mais antiga. */
const BOARD_01: readonly Seed[] = [
  {
    id: 'dlv_9Lm2xQ1',
    ago: 0,
    type: 'message.received',
    summary: 'Maria Fernanda de Albuquerque Santos: "Oi, meu pedido já saiu?"',
    contact: 'Maria Fernanda de Albuquerque Santos',
    said: 'Oi, meu pedido já saiu?',
  },
  { id: 'dlv_8Kp4nR7', ago: 13, type: 'message.status', summary: 'delivered · msg_9fQ2kL7' },
  {
    id: 'dlv_3Hk9pW2',
    ago: 28,
    type: 'message.received',
    summary: 'Rafael Cunha: "Pode ser às 15h?"',
    failed: { status: 500, error: 'http_status' },
    attempts: 3,
    nextIn: 240,
    responseBody: HTML_500,
  },
  {
    id: 'dlv_7Jt1bV5',
    ago: 116,
    type: 'message.sent',
    summary: 'Loja Centro → +55 11 91234-5678',
  },
  {
    id: 'dlv_6Gs8cX3',
    ago: 141,
    type: 'message.received',
    summary: '+44 7700 900123: "Hello, do you ship abroad?"',
    contact: '+44 7700 900123',
    said: 'Hello, do you ship abroad?',
    failed: { status: null, error: 'timeout' },
    attempts: 1,
    nextIn: 60,
    responseBody: null,
  },
  { id: 'dlv_5Fr6dZ9', ago: 305, type: 'message.status', summary: 'read · msg_Pq81Zt' },
  {
    id: 'dlv_4Eq5eY8',
    ago: 409,
    type: 'instance.disconnected',
    summary: 'Bot de Teste do Agente de IA',
  },
  { id: 'dlv_2Dp3fW6', ago: 557, type: 'message.received', summary: 'Joana: áudio de 0:42' },
  {
    id: 'dlv_1Co2gU4',
    ago: 638,
    type: 'message.received',
    summary: 'Carlos Eduardo: "Obrigado!"',
    contact: 'Carlos Eduardo',
    said: 'Obrigado!',
    redeliveryOf: 'dlv_7aQ1',
  },
  {
    id: 'dlv_0Bn1hT2',
    ago: 846,
    type: 'group.participants_changed',
    summary: 'Grupo Clientes VIP · 1 entrou',
  },
  {
    id: 'dlv_0Am0iS1',
    ago: 984,
    type: 'message.edited',
    summary: 'Maria Fernanda: "…às 16h, não 15h"',
  },
];

function seeded(seed: Seed, now: Date): DeliveryDetail {
  const createdAt = before(now, seed.ago);
  const tries = seed.attempts ?? 1;
  const attemptLog: Attempt[] = [];
  // Tentativas com o backoff do quadro: a 1ª na hora, depois 30 s, depois 2 min.
  const offsets = [0, 30, 150, 630, 2430, 6030, 13230, 34830];
  for (let index = 0; index < tries; index += 1) {
    attemptLog.push({
      attempt: index + 1,
      at: new Date(new Date(createdAt).getTime() + (offsets[index] ?? 0) * 1000).toISOString(),
      statusCode: seed.failed ? seed.failed.status : 200,
      latencyMs: seed.failed ? (seed.failed.error === 'timeout' ? 8000 : 2100) : 140,
      error: seed.failed ? seed.failed.error : null,
    });
  }
  const last = attemptLog[attemptLog.length - 1];
  return {
    id: seed.id,
    eventId: `evt_${seed.id.slice(4)}`,
    eventType: seed.type,
    kind: seed.redeliveryOf ? 'redelivery' : 'event',
    redeliveryOf: seed.redeliveryOf ?? null,
    status: seed.failed ? (seed.nextIn === undefined ? 'failed' : 'pending') : 'succeeded',
    attempts: tries,
    maxAttempts: seed.redeliveryOf ? 1 : 8,
    nextAttemptAt: seed.nextIn === undefined ? null : after(now, seed.nextIn),
    lastAttemptAt: last?.at ?? createdAt,
    lastStatusCode: last?.statusCode ?? null,
    lastLatencyMs: last?.latencyMs ?? null,
    lastError: last?.error ?? null,
    createdAt,
    summary: seed.summary,
    payload: fakeEnvelope(seed.type, `evt_${seed.id.slice(4)}`, createdAt, seed.contact, seed.said),
    responseBody: seed.responseBody === undefined ? 'ok' : seed.responseBody,
    attemptLog,
  };
}

/** Quadro 01: entregas misturadas, com duas falhas esperando a próxima tentativa. */
export function fakeDeliveries(now: Date = new Date()): DeliveryDetail[] {
  return BOARD_01.map((seed) => seeded(seed, now));
}

/** Quadro 04: tudo falhou com 404 e as tentativas acabaram. */
export function fakeAllFailed(now: Date = new Date()): DeliveryDetail[] {
  return BOARD_01.slice(0, 8).map((seed) =>
    seeded(
      {
        ...seed,
        failed: { status: 404, error: 'http_status' },
        attempts: 8,
        responseBody: 'Cannot POST /api/zapet/webhook',
      },
      now,
    ),
  );
}

/** Como o app da pessoa responde às entregas feitas na hora (teste e reenvio). */
export interface FakeAppResponse {
  readonly statusCode: number | null;
  readonly error?: DeliveryError;
  readonly latencyMs?: number;
  readonly body?: string | null;
}

type Failable =
  | 'find'
  | 'create'
  | 'updateUrl'
  | 'setStatus'
  | 'rotateSecret'
  | 'remove'
  | 'deliveries'
  | 'delivery'
  | 'redeliver'
  | 'sendTest'
  | 'resolveBacklog'
  | 'simulateInbound';

export interface FakeWebhooksOptions {
  /** O endpoint já salvo. Padrão: nenhum (quadro 02). */
  readonly endpoint?: Endpoint | null;
  /** Entregas no log, da mais nova para a mais antiga. */
  readonly deliveries?: readonly DeliveryDetail[];
  /** Eventos guardados com o endpoint pausado. */
  readonly backlog?: number;
  readonly now?: () => Date;
  /** Resposta do app às entregas na hora. Padrão: 200 em 140 ms. */
  readonly app?: FakeAppResponse;
  /** Resultado do teste de URL; `'unavailable'` faz a chamada falhar (a rota ainda não existe). */
  readonly urlTest?: UrlTest | 'unavailable';
  /** Chamadas que falham: `true` sem resposta da API, ou o erro a lançar. */
  readonly fail?: Partial<Record<Failable, boolean | Error>>;
  /** Tamanho da página do log. */
  readonly pageSize?: number;
  /** A carga só termina quando `release()` for chamado (quadro 05). */
  readonly holdLoad?: boolean;
  readonly secret?: string;
  readonly rotatedSecret?: string;
}

export interface FakeWebhooks extends WebhooksApi {
  readonly calls: Record<Failable | 'testUrl' | 'backlog', number>;
  /** O que cada chamada recebeu, para conferir nos testes. */
  readonly seen: {
    created: { projectId: string; mode: WebhookMode; url: string }[];
    tests: WebhookEventType[];
    backlog: { action: BacklogAction; limit?: number }[];
    urlTests: string[];
  };
  endpoint(): Endpoint | null;
  /** Uma entrega nova chegou pelo fluxo normal (fila): entra no topo do log. */
  push(delivery: DeliveryDetail): void;
  /** Um evento do projeto chega pelo inspetor ao vivo. */
  emit(event: LiveEvent): void;
  /** Quantas telas estão ouvindo o inspetor. */
  listeners(): number;
  /** Solta a carga presa por `holdLoad`. */
  release(): void;
}

export function createFakeWebhooks(options: FakeWebhooksOptions = {}): FakeWebhooks {
  const now = options.now ?? (() => new Date());
  const pageSize = options.pageSize ?? 20;
  let endpoint: Endpoint | null = options.endpoint ?? null;
  let log: DeliveryDetail[] = [...(options.deliveries ?? [])];
  let backlog = options.backlog ?? 0;
  let serial = 0;
  let holding = options.holdLoad ?? false;
  const held: (() => void)[] = [];
  const listeners = new Set<(event: LiveEvent) => void>();
  const calls: FakeWebhooks['calls'] = {
    find: 0,
    create: 0,
    updateUrl: 0,
    setStatus: 0,
    rotateSecret: 0,
    remove: 0,
    deliveries: 0,
    delivery: 0,
    redeliver: 0,
    sendTest: 0,
    resolveBacklog: 0,
    simulateInbound: 0,
    testUrl: 0,
    backlog: 0,
  };
  const seen: FakeWebhooks['seen'] = { created: [], tests: [], backlog: [], urlTests: [] };

  const step = (name: Failable): void => {
    calls[name] += 1;
    const failure = options.fail?.[name];
    if (failure) throw failure instanceof Error ? failure : new Error(`falha simulada: ${name}`);
  };
  const current = (): Endpoint => {
    if (!endpoint) throw new Error('fake: não há endpoint salvo');
    return endpoint;
  };
  const nextId = (prefix: string): string => {
    serial += 1;
    return `${prefix}_fake${String(serial).padStart(3, '0')}`;
  };
  const summaryOf = (delivery: DeliveryDetail): Delivery => {
    const { payload: _payload, responseBody: _body, attemptLog: _log, ...summary } = delivery;
    return summary;
  };

  /** Uma tentativa na hora, com a resposta configurada do app. */
  function deliverNow(base: {
    eventId: string;
    eventType: string;
    kind: 'test' | 'redelivery';
    redeliveryOf: string | null;
    payload: unknown;
    summary?: string;
  }): DeliveryDetail {
    const app = options.app ?? { statusCode: 200 };
    const at = now().toISOString();
    const error = app.error ?? (isOk(app.statusCode) ? null : 'http_status');
    const latencyMs = app.latencyMs ?? 140;
    const delivery: DeliveryDetail = {
      id: nextId('dlv'),
      eventId: base.eventId,
      eventType: base.eventType,
      kind: base.kind,
      redeliveryOf: base.redeliveryOf,
      status: error === null ? 'succeeded' : 'failed',
      attempts: 1,
      maxAttempts: 1,
      nextAttemptAt: null,
      lastAttemptAt: at,
      lastStatusCode: app.statusCode,
      lastLatencyMs: latencyMs,
      lastError: error,
      createdAt: at,
      ...(base.summary && { summary: base.summary }),
      payload: base.payload,
      responseBody: app.body === undefined ? 'ok' : app.body,
      attemptLog: [{ attempt: 1, at, statusCode: app.statusCode, latencyMs, error }],
    };
    log = [delivery, ...log];
    return delivery;
  }

  const fake: FakeWebhooks = {
    calls,
    seen,
    endpoint: () => endpoint,
    listeners: () => listeners.size,
    push(delivery) {
      log = [delivery, ...log];
    },
    emit(event) {
      for (const listener of listeners) listener(event);
    },
    release() {
      holding = false;
      for (const resolve of held.splice(0)) resolve();
    },
    async find(_projectId, mode) {
      if (holding) await new Promise<void>((resolve) => held.push(resolve));
      step('find');
      // Um endpoint por projeto e modo (D-24): o de produção não aparece no modo teste.
      return endpoint?.mode === mode ? endpoint : null;
    },
    async create(projectId, mode, url) {
      step('create');
      seen.created.push({ projectId, mode, url });
      endpoint = fakeEndpoint(
        { id: nextId('wh'), projectId, mode, url, lastSuccessAt: null, secretPrefix: 'whsec_exem' },
        now(),
      );
      return { endpoint, secret: options.secret ?? FAKE_SECRET };
    },
    async updateUrl(_endpointId, url) {
      step('updateUrl');
      endpoint = { ...current(), url };
      return endpoint;
    },
    async setStatus(_endpointId, status) {
      step('setStatus');
      const paused = status === 'paused';
      endpoint = {
        ...current(),
        status,
        pauseReason: paused ? 'manual' : null,
        pausedAt: paused ? now().toISOString() : null,
      };
      return endpoint;
    },
    async rotateSecret() {
      step('rotateSecret');
      endpoint = { ...current(), secretPrefix: 'whsec_novo' };
      return { endpoint, secret: options.rotatedSecret ?? FAKE_ROTATED_SECRET };
    },
    async remove() {
      step('remove');
      endpoint = null;
      log = [];
      backlog = 0;
    },
    async deliveries(_endpointId, query = {}) {
      step('deliveries');
      const rows = query.failuresOnly ? log.filter(isFailure) : log;
      const start = query.startingAfter
        ? rows.findIndex((row) => row.id === query.startingAfter) + 1
        : 0;
      const page = rows.slice(start, start + pageSize);
      return { data: page.map(summaryOf), hasMore: start + pageSize < rows.length };
    },
    async delivery(_endpointId, deliveryId) {
      step('delivery');
      const found = log.find((row) => row.id === deliveryId);
      if (!found) throw new Error('fake: entrega não encontrada');
      return found;
    },
    async redeliver(_endpointId, deliveryId) {
      step('redeliver');
      const original = log.find((row) => row.id === deliveryId);
      if (!original) throw new Error('fake: entrega não encontrada');
      return deliverNow({
        eventId: original.eventId,
        eventType: original.eventType,
        kind: 'redelivery',
        redeliveryOf: original.id,
        payload: original.payload,
        ...(original.summary && { summary: original.summary }),
      });
    },
    async sendTest(_endpointId, type) {
      step('sendTest');
      seen.tests.push(type);
      const eventId = nextId('evt');
      const envelope = fakeEnvelope(
        type,
        eventId,
        now().toISOString(),
        'Contato de teste',
        'Evento de teste do Zapet',
      );
      return deliverNow({
        eventId,
        eventType: type,
        kind: 'test',
        redeliveryOf: null,
        payload: { ...envelope, data: { test: true, ...(envelope.data as object) } },
      });
    },
    async testUrl(_projectId, _mode, url) {
      calls.testUrl += 1;
      seen.urlTests.push(url);
      if (options.urlTest === 'unavailable') throw new Error('fake: rota de teste de URL ausente');
      return options.urlTest ?? { ok: true, statusCode: 200, latencyMs: 140, error: null };
    },
    async backlog() {
      calls.backlog += 1;
      return { count: backlog, expiresAt: backlog > 0 ? after(now(), 60 * 3600) : null };
    },
    async resolveBacklog(_endpointId, action, limit) {
      step('resolveBacklog');
      seen.backlog.push({ action, ...(limit !== undefined && { limit }) });
      const total = backlog;
      backlog = 0;
      if (action === 'discard') return { redelivered: 0, discarded: total, expired: 0 };
      const redelivered = action === 'redeliver_latest' ? Math.min(total, limit ?? total) : total;
      return { redelivered, discarded: total - redelivered, expired: 0 };
    },
    async simulateInbound(projectId) {
      step('simulateInbound');
      const eventId = nextId('evt');
      const createdAt = now().toISOString();
      fake.emit({
        id: eventId,
        type: 'message.received',
        createdAt,
        payload: {
          ...fakeEnvelope(
            'message.received',
            eventId,
            createdAt,
            'Maria Fernanda de Albuquerque Santos',
            'Oi, meu pedido já saiu?',
          ),
          project_id: projectId,
          livemode: false,
        },
      });
    },
    listen(_projectId, onEvent) {
      listeners.add(onEvent);
      return () => {
        listeners.delete(onEvent);
      };
    },
  };
  return fake;
}

function isOk(status: number | null): boolean {
  return status !== null && status >= 200 && status < 300;
}
