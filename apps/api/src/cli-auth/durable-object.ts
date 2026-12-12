// Durable Object de um pedido de login do CLI (F5-02, D-94): um por código de confirmação
// (`cliLoginObjectName`). O DO é o juiz do pedido: uma requisição por vez, então "aprovar" e
// "entregar ao CLI" nunca correm entre si, e a entrega acontece uma vez só.
//
// Protocolo interno (o DO só é alcançado pelo binding `CLI_LOGIN`; corpos em JSON):
// - `POST /start`   `{ device_hash, device_name, origin, ttl_ms, interval_ms }` → `201`, ou `409` se o
//                   código já tem um pedido (o Worker sorteia outro).
// - `POST /poll`    `{ device_hash }` → `CliPollResult`. Aprovado: marca como entregue e devolve
//                   a autorização (o Worker cria a key). Segredo errado conta falha; na 5ª, o
//                   pedido é invalidado. Antes do intervalo: `slow_down`.
// - `POST /release` `{ device_hash }` → volta o pedido entregue para aprovado (a key falhou).
// - `GET  /view`    → `CliLoginView` (painel), ou `404`.
// - `POST /decide`  `{ decision: 'approve' | 'deny', grant? }` → `CliLoginView`. Só muda pedido
//                   pendente e dentro do prazo; nos outros casos, devolve como está.
//
// Guarda só hashes, o nome do aparelho, de onde veio o pedido (IP, país e cidade, para o painel
// mostrar contra phishing; some com o pedido) e a autorização (tenant, projeto, modo e e-mail): nunca a
// key, que nasce na entrega. Um alarme apaga tudo 1 h depois do vencimento. Nada de log.
// Classe sem herdar de `DurableObject`, como o `LiveInspector`: o módulo carrega no Node.
import {
  CLI_LOGIN_CLEANUP_MS,
  type CliGrant,
  type CliLoginOrigin,
  type CliLoginView,
  type CliPollResult,
  MAX_DEVICE_CODE_FAILURES,
} from './protocol.js';

/** Estado interno; `consumed` é o pedido já entregue ao CLI, `invalid` o de segredo errado. */
type Status = 'pending' | 'approved' | 'denied' | 'consumed' | 'invalid';

interface LoginRecord {
  readonly deviceHash: string;
  readonly deviceName: string | null;
  /** Ausente nos pedidos gravados antes deste campo existir. */
  readonly origin?: CliLoginOrigin;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly intervalMs: number;
  status: Status;
  lastPollAt: number | null;
  failures: number;
  grant: CliGrant | null;
}

/** O que o DO usa do `DurableObjectState` (e o fake dos testes). */
export interface CliLoginState {
  readonly storage: {
    get<T>(key: string): Promise<T | undefined>;
    put<T>(key: string, value: T): Promise<void>;
    deleteAll(): Promise<void>;
    setAlarm(scheduledTime: number): Promise<void>;
  };
}

const KEY = 'login';
const HASH_RE = /^[0-9a-f]{64}$/;

export class CliLogin {
  readonly #storage: CliLoginState['storage'];
  readonly #now: () => number;

  /** `now` só nos testes; o runtime passa dois argumentos. */
  constructor(ctx: CliLoginState, _env: unknown, now: () => number = Date.now) {
    this.#storage = ctx.storage;
    this.#now = now;
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method === 'GET' && path === '/view') return this.#view();
    if (request.method !== 'POST') return new Response(null, { status: 404 });
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return new Response(null, { status: 400 });
    switch (path) {
      case '/start':
        return this.#start(body);
      case '/poll':
        return this.#poll(body);
      case '/release':
        return this.#release(body);
      case '/decide':
        return this.#decide(body);
      default:
        return new Response(null, { status: 404 });
    }
  }

  async alarm(): Promise<void> {
    await this.#storage.deleteAll();
  }

  async #start(body: Record<string, unknown>): Promise<Response> {
    const deviceHash = body.device_hash;
    const ttl = body.ttl_ms;
    const interval = body.interval_ms;
    if (
      typeof deviceHash !== 'string' ||
      !HASH_RE.test(deviceHash) ||
      typeof ttl !== 'number' ||
      typeof interval !== 'number'
    ) {
      return new Response(null, { status: 400 });
    }
    const now = this.#now();
    const existing = await this.#storage.get<LoginRecord>(KEY);
    // Código ocupado até a limpeza: um pedido vencido ainda mostra "expirou" no painel.
    if (existing && now < existing.expiresAt + CLI_LOGIN_CLEANUP_MS) {
      return new Response(null, { status: 409 });
    }
    const record: LoginRecord = {
      deviceHash,
      deviceName: typeof body.device_name === 'string' ? body.device_name : null,
      origin: toOrigin(body.origin),
      createdAt: now,
      expiresAt: now + ttl,
      intervalMs: interval,
      status: 'pending',
      lastPollAt: null,
      failures: 0,
      grant: null,
    };
    await this.#storage.put(KEY, record);
    await this.#storage.setAlarm(record.expiresAt + CLI_LOGIN_CLEANUP_MS);
    return new Response(null, { status: 201 });
  }

  async #poll(body: Record<string, unknown>): Promise<Response> {
    const record = await this.#storage.get<LoginRecord>(KEY);
    if (!record) return json({ status: 'not_found' });
    if (!sameHash(body.device_hash, record.deviceHash)) {
      // Segredo errado para um código que existe: alguém tentando adivinhar.
      record.failures += 1;
      if (record.failures >= MAX_DEVICE_CODE_FAILURES) record.status = 'invalid';
      await this.#storage.put(KEY, record);
      return json({ status: 'not_found' });
    }
    // Uso único: depois de entregue, o pedido não existe mais para o CLI.
    if (record.status === 'consumed') return json({ status: 'not_found' });
    const now = this.#now();
    if (record.status === 'invalid' || now >= record.expiresAt) return json({ status: 'expired' });
    if (record.status === 'denied') return json({ status: 'denied' });

    // Folga de 1 s para o relógio e a latência do CLI.
    const minGap = Math.max(0, record.intervalMs - 1_000);
    if (record.lastPollAt !== null && now - record.lastPollAt < minGap) {
      const retryAfter = Math.max(1, Math.ceil((record.lastPollAt + minGap - now) / 1_000));
      return json({ status: 'slow_down', retryAfter });
    }
    record.lastPollAt = now;

    if (record.status === 'approved' && record.grant) {
      record.status = 'consumed';
      await this.#storage.put(KEY, record);
      return json({ status: 'approved', grant: record.grant, deviceName: record.deviceName });
    }
    await this.#storage.put(KEY, record);
    return json({ status: 'pending' });
  }

  async #release(body: Record<string, unknown>): Promise<Response> {
    const record = await this.#storage.get<LoginRecord>(KEY);
    if (!record || !sameHash(body.device_hash, record.deviceHash)) {
      return new Response(null, { status: 404 });
    }
    if (record.status === 'consumed') {
      record.status = 'approved';
      record.lastPollAt = null;
      await this.#storage.put(KEY, record);
    }
    return new Response(null, { status: 204 });
  }

  async #view(): Promise<Response> {
    const record = await this.#storage.get<LoginRecord>(KEY);
    if (!record) return new Response(null, { status: 404 });
    return json(this.#toView(record));
  }

  async #decide(body: Record<string, unknown>): Promise<Response> {
    const record = await this.#storage.get<LoginRecord>(KEY);
    if (!record) return new Response(null, { status: 404 });
    const view = this.#toView(record);
    if (view.status !== 'pending') return json(view);

    if (body.decision === 'deny') {
      record.status = 'denied';
    } else if (body.decision === 'approve' && isGrant(body.grant)) {
      record.status = 'approved';
      record.grant = body.grant;
    } else {
      return new Response(null, { status: 400 });
    }
    await this.#storage.put(KEY, record);
    return json(this.#toView(record));
  }

  #toView(record: LoginRecord): CliLoginView {
    return {
      status: viewStatus(record, this.#now()),
      deviceName: record.deviceName,
      origin: record.origin ?? NO_ORIGIN,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
    };
  }
}

function viewStatus(record: LoginRecord, now: number): CliLoginView['status'] {
  switch (record.status) {
    case 'consumed':
      return 'approved';
    case 'denied':
      return 'denied';
    case 'invalid':
      return 'expired';
    default:
      // Pendente ou aprovado sem ter sido buscado: depois do prazo, não vale mais.
      return now >= record.expiresAt ? 'expired' : record.status;
  }
}

const NO_ORIGIN: CliLoginOrigin = { ip: null, country: null, city: null };

function toOrigin(value: unknown): CliLoginOrigin {
  if (typeof value !== 'object' || value === null) return NO_ORIGIN;
  const o = value as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return { ip: text(o.ip), country: text(o.country), city: text(o.city) };
}

function isGrant(value: unknown): value is CliGrant {
  if (typeof value !== 'object' || value === null) return false;
  const grant = value as Record<string, unknown>;
  return (
    typeof grant.tenantId === 'string' &&
    typeof grant.projectId === 'string' &&
    (grant.mode === 'test' || grant.mode === 'live') &&
    typeof grant.email === 'string' &&
    (grant.userId === undefined || typeof grant.userId === 'string')
  );
}

/** Compara dois hashes hex em tempo constante. */
function sameHash(given: unknown, stored: string): boolean {
  if (typeof given !== 'string' || given.length !== stored.length) return false;
  let diff = 0;
  for (let i = 0; i < stored.length; i++) diff |= given.charCodeAt(i) ^ stored.charCodeAt(i);
  return diff === 0;
}

function json(body: CliPollResult | CliLoginView): Response {
  return Response.json(body);
}
