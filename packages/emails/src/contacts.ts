// Contatos e segmentos do MillionSend (F1-04): cada lead da lista de espera do site vira um
// contato no segmento "Zapet — lista de espera", de onde saem os convites do beta (D-66, D-97).
//
// - `POST /contacts/batch?on_conflict=upsert` com um item: cria o contato ou, se o e-mail já
//   existe, junta o segmento ao que ele já tinha (extensão do MillionSend; um contato que saiu
//   continua fora: o upsert nunca reinscreve ninguém). O e-mail vai no corpo, nunca na URL.
// - `POST /contacts/{id}/preferences-link`: a página de preferências do contato, com o "sair de
//   tudo". O link é uma credencial do contato (sem validade): só vai no e-mail dele.
//
// Mesmas regras do adapter de envio: nada de corpo em log, erro só com status e `name`.

import type { EmailEnv } from './config.js';
import {
  errorName,
  kindFor,
  MILLIONSEND_BASE_URL,
  MILLIONSEND_TIMEOUT_MS,
  retryAfter,
} from './millionsend.js';
import { EmailError, isEmailAddress } from './sender.js';

export interface ContactResult {
  /** Id (UUID) do contato no MillionSend. */
  readonly id: string;
  /** `true` se o contato foi criado agora; `false` se já existia e foi atualizado. */
  readonly created: boolean;
}

export interface ContactList {
  /** Cria o contato (ou acha o existente) e o coloca no segmento. */
  addToSegment(email: string, segmentId: string): Promise<ContactResult>;
  /** URL da página de preferências do contato (credencial: nunca registrar). */
  preferencesLink(contactId: string): Promise<string>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MillionSendContactsOptions {
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

export class MillionSendContacts implements ContactList {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(options: MillionSendContactsOptions) {
    const key = options.apiKey.trim();
    if (!key) throw new EmailError('not_configured', 'MILLIONSEND_API_KEY ausente');
    this.#apiKey = key;
    this.#baseUrl = (options.baseUrl?.trim() || MILLIONSEND_BASE_URL).replace(/\/+$/, '');
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#timeoutMs = options.timeoutMs ?? MILLIONSEND_TIMEOUT_MS;
  }

  async addToSegment(email: string, segmentId: string): Promise<ContactResult> {
    const address = email.trim();
    if (!isEmailAddress(address)) throw new EmailError('invalid', 'contato com e-mail inválido');
    if (!UUID.test(segmentId)) throw new EmailError('invalid', 'segmento precisa ser um UUID');
    const body = await this.#post('/contacts/batch?on_conflict=upsert', [
      { email: address, segments: [{ id: segmentId }] },
    ]);
    const item = (body as { data?: unknown[] } | null)?.data?.[0] as
      | { id?: unknown; status?: unknown }
      | undefined;
    if (!item || typeof item.id !== 'string' || !item.id) {
      throw new EmailError('unavailable', 'MillionSend contatos: resposta sem id');
    }
    return { id: item.id, created: item.status === 'created' };
  }

  async preferencesLink(contactId: string): Promise<string> {
    if (!UUID.test(contactId)) throw new EmailError('invalid', 'contato precisa ser um UUID');
    const body = await this.#post(`/contacts/${contactId}/preferences-link`, undefined);
    const url = (body as { url?: unknown } | null)?.url;
    if (typeof url !== 'string' || !url.startsWith('https://')) {
      throw new EmailError('unavailable', 'MillionSend contatos: resposta sem url');
    }
    return url;
  }

  async #post(path: string, payload: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.#apiKey}`,
          Accept: 'application/json',
          ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (cause) {
      // Sem `cause`: a mensagem de rede pode citar a URL.
      const timeout = cause instanceof Error && cause.name === 'TimeoutError';
      throw new EmailError(
        'unavailable',
        timeout ? 'MillionSend contatos: tempo esgotado' : 'MillionSend contatos: falha de rede',
      );
    }
    const raw = await response.text().catch(() => '');
    if (!response.ok) {
      const name = errorName(raw);
      const after = retryAfter(response);
      throw new EmailError(
        kindFor(response.status, name),
        `MillionSend contatos: HTTP ${response.status}${name ? ` ${name}` : ''}`,
        { status: response.status, ...(after === undefined ? {} : { retryAfterSeconds: after }) },
      );
    }
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new EmailError('unavailable', 'MillionSend contatos: resposta que não é JSON', {
        status: response.status,
      });
    }
  }
}

/** Contatos a partir do ambiente, ou `null` sem `MILLIONSEND_API_KEY`. */
export function millionSendContactsFromEnv(
  env: EmailEnv,
  options: { fetch?: typeof fetch } = {},
): MillionSendContacts | null {
  const apiKey = env.MILLIONSEND_API_KEY?.trim();
  if (!apiKey) return null;
  return new MillionSendContacts({
    apiKey,
    baseUrl: env.MILLIONSEND_API_URL,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
}

export interface FakeContact {
  readonly id: string;
  readonly email: string;
  readonly segments: Set<string>;
}

/** Contatos em memória para o CI e os testes (D-109), com falhas programáveis. */
export class FakeContactList implements ContactList {
  readonly contacts = new Map<string, FakeContact>();
  readonly #failures: EmailError[] = [];
  #next = 1;

  /** A próxima chamada (qualquer método) falha com este erro (uma vez cada, em ordem). */
  failNext(error: EmailError): void {
    this.#failures.push(error);
  }

  /** Contato pelo e-mail (sem diferença de maiúsculas). */
  find(email: string): FakeContact | undefined {
    return this.contacts.get(email.trim().toLowerCase());
  }

  async addToSegment(email: string, segmentId: string): Promise<ContactResult> {
    this.#fail();
    const key = email.trim().toLowerCase();
    const existing = this.contacts.get(key);
    if (existing) {
      existing.segments.add(segmentId);
      return { id: existing.id, created: false };
    }
    const id = `00000000-0000-4000-8000-${String(this.#next++).padStart(12, '0')}`;
    this.contacts.set(key, { id, email: email.trim(), segments: new Set([segmentId]) });
    return { id, created: true };
  }

  async preferencesLink(contactId: string): Promise<string> {
    this.#fail();
    return `https://app.millionsend.test/preferences/${contactId}`;
  }

  #fail(): void {
    const failure = this.#failures.shift();
    if (failure) throw failure;
  }
}
