// Guarda da idempotência do envio (F2-08, D-47, D-93.4): um Durable Object por tenant
// (`idempotency:<tenant>`), então a mesma key em outro tenant nunca colide (PLANO §1.2 regra 3).
// Cada vaga (`slot`) é uma `Idempotency-Key` (24 h) ou uma assinatura de dedupe (10 s).
//
// Nada aqui guarda o corpo da requisição: só o hash dele (`fp`). A resposta de sucesso fica
// guardada para devolver igual na repetição; erro nunca fica (repita com a mesma key, D-93.4).
//
// Protocolo interno Worker → DO: `POST /<op>` com JSON, como o sandbox (F2-06). O DO nunca é
// exposto ao cliente; só é alcançado pelo binding `IDEMPOTENCY`.

/** Vaga ocupada por um envio em andamento ou concluído. */
export interface IdempotencyEntry {
  /** Hash do pedido (corpo + instância). Outro hash na mesma key é `422`. */
  readonly fp: string;
  readonly state: 'pending' | 'done';
  /** Quem reservou a vaga: só ele conclui ou libera. */
  readonly token: string;
  /** Quando a reserva começou (ms). A janela do dedupe conta daqui. */
  readonly started: number;
  /** Até quando a vaga vale (ms). Pendente: fim da reserva; concluída: fim do TTL. */
  readonly until: number;
  readonly status: number | null;
  /** Resposta de sucesso em JSON (só em `done`). */
  readonly body: string | null;
}

/**
 * Storage do DO, síncrono de propósito: ler e gravar a vaga sem `await` no meio deixa o
 * `begin` atômico no DO. No Worker é SQLite (`idempotency-object.ts`); em teste, memória.
 */
export interface IdempotencyStorage {
  get(slot: string): IdempotencyEntry | undefined;
  put(slot: string, entry: IdempotencyEntry): void;
  delete(slot: string): void;
  /** Apaga as vagas vencidas e devolve quantas sobraram. */
  purge(now: number): number;
  getAlarm(): Promise<number | null>;
  setAlarm(time: number): Promise<void>;
}

export type BeginResult =
  | { readonly outcome: 'proceed'; readonly token: string }
  | { readonly outcome: 'replay'; readonly status: number; readonly body: unknown }
  | { readonly outcome: 'mismatch' }
  | { readonly outcome: 'pending' };

export interface BeginInput {
  readonly slot: string;
  readonly fp: string;
  /** Quanto a reserva segura a vaga se o envio sumir sem concluir (ms). */
  readonly leaseMs: number;
}

export interface CompleteInput {
  readonly slot: string;
  readonly token: string;
  readonly status: number;
  readonly body: unknown;
  readonly ttlMs: number;
  /** A validade conta do início da reserva (dedupe) ou da conclusão (key). */
  readonly ttlFrom: 'start' | 'completion';
}

export interface ReleaseInput {
  readonly slot: string;
  readonly token: string;
}

/** Varredura das vagas vencidas: no máximo de hora em hora, só enquanto houver vaga. */
export const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

export class IdempotencyEngine {
  readonly #storage: IdempotencyStorage;
  readonly #now: () => number;

  constructor(storage: IdempotencyStorage, now: () => number = Date.now) {
    this.#storage = storage;
    this.#now = now;
  }

  /** Reserva a vaga, ou diz por que não: repetição, corpo diferente ou envio em andamento. */
  begin(input: BeginInput): BeginResult {
    const now = this.#now();
    const entry = this.#storage.get(input.slot);
    if (entry && entry.until > now) {
      if (entry.fp !== input.fp) return { outcome: 'mismatch' };
      if (entry.state === 'pending') return { outcome: 'pending' };
      return {
        outcome: 'replay',
        status: entry.status ?? 200,
        body: entry.body === null ? null : JSON.parse(entry.body),
      };
    }
    const token = crypto.randomUUID();
    this.#storage.put(input.slot, {
      fp: input.fp,
      state: 'pending',
      token,
      started: now,
      until: now + input.leaseMs,
      status: null,
      body: null,
    });
    return { outcome: 'proceed', token };
  }

  /** Grava a resposta de sucesso. Reserva de outro (vencida e retomada) não é tocada. */
  complete(input: CompleteInput): boolean {
    const entry = this.#storage.get(input.slot);
    if (entry?.state !== 'pending' || entry.token !== input.token) return false;
    const from = input.ttlFrom === 'start' ? entry.started : this.#now();
    this.#storage.put(input.slot, {
      ...entry,
      state: 'done',
      until: from + input.ttlMs,
      status: input.status,
      body: JSON.stringify(input.body),
    });
    return true;
  }

  /** Envio falhou: a vaga volta a ficar livre para a repetição tentar de novo. */
  release(input: ReleaseInput): boolean {
    const entry = this.#storage.get(input.slot);
    if (entry?.state !== 'pending' || entry.token !== input.token) return false;
    this.#storage.delete(input.slot);
    return true;
  }

  /** Garante uma varredura agendada (chamado depois de reservar uma vaga). */
  async ensureSweep(): Promise<void> {
    if ((await this.#storage.getAlarm()) === null) {
      await this.#storage.setAlarm(this.#now() + SWEEP_INTERVAL_MS);
    }
  }

  /** Alarme do DO: apaga o que venceu e reagenda enquanto sobrar vaga. */
  async alarm(): Promise<void> {
    const now = this.#now();
    if (this.#storage.purge(now) > 0) await this.#storage.setAlarm(now + SWEEP_INTERVAL_MS);
  }
}

/** Storage em memória com o mesmo comportamento do DO, para os testes em Node. */
export class MemoryIdempotencyStorage implements IdempotencyStorage {
  readonly data = new Map<string, IdempotencyEntry>();
  alarmAt: number | null = null;

  get(slot: string): IdempotencyEntry | undefined {
    const entry = this.data.get(slot);
    return entry ? { ...entry } : undefined;
  }
  put(slot: string, entry: IdempotencyEntry): void {
    this.data.set(slot, { ...entry });
  }
  delete(slot: string): void {
    this.data.delete(slot);
  }
  purge(now: number): number {
    for (const [slot, entry] of this.data) if (entry.until <= now) this.data.delete(slot);
    return this.data.size;
  }
  async getAlarm(): Promise<number | null> {
    return this.alarmAt;
  }
  async setAlarm(time: number): Promise<void> {
    this.alarmAt = time;
  }
}

// --- Protocolo Worker → DO ---------------------------------------------------------------

/** Origem fictícia das requisições ao DO (só o path importa). */
export const IDEMPOTENCY_ORIGIN = 'https://idempotency.internal';

type Op = 'begin' | 'complete' | 'release';

/** Atende uma requisição do protocolo com o engine do DO. */
export async function handleIdempotencyRequest(
  engine: IdempotencyEngine,
  request: Request,
): Promise<Response> {
  const op = new URL(request.url).pathname.slice(1);
  let body: Record<string, unknown> | null = null;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (request.method !== 'POST' || body === null || typeof body.slot !== 'string') {
    return Response.json({ error: 'requisição inválida' }, { status: 400 });
  }
  switch (op) {
    case 'begin': {
      const result = engine.begin(body as unknown as BeginInput);
      if (result.outcome === 'proceed') await engine.ensureSweep();
      return Response.json(result);
    }
    case 'complete':
      return Response.json({ ok: engine.complete(body as unknown as CompleteInput) });
    case 'release':
      return Response.json({ ok: engine.release(body as unknown as ReleaseInput) });
    default:
      return Response.json({ error: 'operação inexistente' }, { status: 404 });
  }
}

/** O que o cliente usa do binding `DurableObjectNamespace` (e o fake dos testes). */
export interface IdempotencyNamespace {
  idFromName(name: string): unknown;
  get(id: never): { fetch(request: Request): Promise<Response> };
}

/** Nome do DO de idempotência de um tenant. */
export function idempotencyObjectName(tenantId: string): string {
  return `idempotency:${tenantId}`;
}

/** Cliente do binding `IDEMPOTENCY`, ou `null` se o Worker rodar sem ele (testes de rota). */
export function idempotencyFromEnv(
  env: { readonly IDEMPOTENCY?: IdempotencyNamespace } | undefined,
): IdempotencyClient | null {
  return env?.IDEMPOTENCY ? new IdempotencyClient(env.IDEMPOTENCY) : null;
}

export class IdempotencyClient {
  readonly #namespace: IdempotencyNamespace;

  constructor(namespace: IdempotencyNamespace) {
    this.#namespace = namespace;
  }

  begin(tenantId: string, input: BeginInput): Promise<BeginResult> {
    return this.#call(tenantId, 'begin', input);
  }

  async complete(tenantId: string, input: CompleteInput): Promise<void> {
    await this.#call(tenantId, 'complete', input);
  }

  async release(tenantId: string, input: ReleaseInput): Promise<void> {
    await this.#call(tenantId, 'release', input);
  }

  async #call<T>(tenantId: string, op: Op, body: unknown): Promise<T> {
    const id = this.#namespace.idFromName(idempotencyObjectName(tenantId));
    const stub = this.#namespace.get(id as never);
    const response = await stub.fetch(
      new Request(`${IDEMPOTENCY_ORIGIN}/${op}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    if (!response.ok) throw new Error(`idempotency: ${op} respondeu ${response.status}`);
    return (await response.json()) as T;
  }
}
