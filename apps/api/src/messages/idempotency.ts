// Repetição segura do envio (F2-08, D-47, D-93.4).
//
// - Com `Idempotency-Key`: a mesma key (por tenant) com o mesmo corpo devolve a mesma resposta
//   por 24 h, sem enviar de novo; com corpo diferente, `422 idempotency_key_reused`.
// - Sem key: dedupe de 10 s por instância + destinatário + conteúdo. A repetição volta `200` com
//   a mensagem original e o header `Zapet-Duplicate-Of`. `Zapet-Dedupe: off` desliga.
// - Só sucesso (`201`/`202`) fica guardado. Erro libera a vaga: timeout ou `503` se repetem com a
//   mesma key (D-93.4). Repetição que chega com a primeira em andamento espera por ela.
//
// Nada do corpo é guardado nem logado: só o hash SHA-256 dele (PLANO §1.2 regra 5). A resposta
// guardada também sai sem dado pessoal: `chat.phone` e `chat.name` ficam de fora, porque o DO
// não é o banco com RLS, não fica preso ao Brasil (D-62) e não é alcançado pelo apagamento de
// contato (D-63). Na repetição eles voltam do pedido (o `to` é o mesmo, o hash garante) ou de
// nova consulta do `chat_id`; contato apagado nesse meio volta com `phone` e `name` nulos.
import type { Chat } from '@zapet/contracts';
import { ApiError } from '../errors.js';
import type { IdempotencyClient } from './idempotency-store.js';
import type { NormalizedRecipient } from './recipient.js';
import type { SentMessage } from './send.js';

/** Validade da `Idempotency-Key` depois da resposta (D-47). */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
/** Janela do dedupe sem key, contada da primeira requisição (D-47). */
export const DEDUPE_WINDOW_MS = 10_000;
/**
 * Quanto uma reserva segura a vaga sem resposta. Maior que o envio mais longo (espera de 8 s da
 * D-78 mais as consultas); se o Worker morrer no meio, a vaga se solta sozinha depois disso.
 */
export const LEASE_MS = 30_000;
/** Intervalo entre as consultas de quem espera uma requisição igual em andamento. */
export const PENDING_POLL_MS = 100;
/** Tamanho aceito da key (OpenAPI, parâmetro `IdempotencyKey`). */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

export const DUPLICATE_OF_HEADER = 'Zapet-Duplicate-Of';

export interface GuardInput {
  readonly tenantId: string;
  /** Uuid interno da instância do path. */
  readonly instanceId: string;
  readonly idempotencyKey: string | undefined;
  readonly dedupeHeader: string | undefined;
  /** Corpo JSON como chegou (só entra no hash). */
  readonly body: Record<string, unknown>;
  readonly to: NormalizedRecipient;
  /** Conteúdo já lido (`type` + campos), para a assinatura do dedupe. */
  readonly content: unknown;
}

/** Resposta pronta da repetição, sem envio. */
export interface Replay {
  readonly status: 200 | 201 | 202;
  readonly body: SentMessage['body'];
  /** Só no dedupe: o `msg_...` original, para o header `Zapet-Duplicate-Of`. */
  readonly duplicateOf: string | null;
}

export interface Guard {
  /** Repetição: devolva isto e não envie. */
  readonly replay: Replay | null;
  /** Envio deu certo: guarda a resposta para as repetições. */
  complete(sent: SentMessage): Promise<void>;
  /** Envio falhou: solta a vaga para a repetição tentar de novo. */
  release(): Promise<void>;
}

const NO_GUARD: Guard = { replay: null, complete: async () => {}, release: async () => {} };

/** O que fica guardado do `chat`: só o id opaco e o tipo, nunca telefone ou nome. */
export type StoredChat = Pick<Chat, 'chat_id' | 'type'>;

export interface GuardDeps {
  readonly store: IdempotencyClient | null;
  /**
   * Repetição com `to` = `chat_id`: consulta o contato de novo (telefone e nome). `null` se ele
   * não existe mais. Sem ela, a repetição volta com `phone` e `name` nulos.
   */
  readonly findChat?: (chatId: string) => Promise<Chat | null>;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Abre a guarda do envio: valida os headers e reserva a vaga (ou devolve a repetição). */
export async function openGuard(deps: GuardDeps, input: GuardInput): Promise<Guard> {
  const key = parseIdempotencyKey(input.idempotencyKey);
  const dedupe = parseDedupe(input.dedupeHeader);
  const store = deps.store;
  if (!store || (key === null && !dedupe)) return NO_GUARD;

  const slot =
    key !== null
      ? `key:${await sha256(key)}`
      : `dedupe:${await sha256(canonical([input.instanceId, input.to, input.content]))}`;
  const fp = key !== null ? await sha256(canonical([input.instanceId, input.body])) : slot;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  for (;;) {
    const result = await store.begin(input.tenantId, { slot, fp, leaseMs: LEASE_MS });
    switch (result.outcome) {
      case 'mismatch':
        throw new ApiError('idempotency_key_reused', {
          detail: 'Esta Idempotency-Key já foi usada com outro corpo nas últimas 24 h.',
          hint: 'Gere uma key nova para cada mensagem diferente e reuse a mesma só ao repetir a mesma requisição.',
        });
      case 'replay': {
        const stored = result.body as StoredBody;
        const body: SentMessage['body'] = {
          ...stored,
          chat: await restoreChat(deps, input.to, stored.chat),
        };
        return {
          replay:
            key !== null
              ? { status: result.status === 202 ? 202 : 201, body, duplicateOf: null }
              : { status: 200, body, duplicateOf: body.id },
          complete: async () => {},
          release: async () => {},
        };
      }
      case 'pending':
        // A primeira ainda está enviando: espera a resposta dela (ou a reserva vencer).
        await sleep(PENDING_POLL_MS);
        continue;
      case 'proceed': {
        const token = result.token;
        return {
          replay: null,
          complete: (sent) =>
            store
              .complete(input.tenantId, {
                slot,
                token,
                status: sent.httpStatus,
                body: storedBody(sent.body),
                ttlMs: key !== null ? IDEMPOTENCY_TTL_MS : DEDUPE_WINDOW_MS,
                ttlFrom: key !== null ? 'completion' : 'start',
              })
              // A mensagem já saiu: falha ao guardar não vira erro para o cliente. A reserva
              // vence sozinha (`LEASE_MS`).
              .catch(() => undefined),
          release: () => store.release(input.tenantId, { slot, token }).catch(() => undefined),
        };
      }
    }
  }
}

/** Resposta guardada no DO: a de sucesso, sem o telefone e o nome do `chat`. */
export type StoredBody = Omit<SentMessage['body'], 'chat'> & { readonly chat: StoredChat };

export function storedBody(body: SentMessage['body']): StoredBody {
  return { ...body, chat: { chat_id: body.chat.chat_id, type: body.chat.type } };
}

/** Telefone e nome de volta na repetição, sem nunca terem sido guardados. */
async function restoreChat(
  deps: GuardDeps,
  to: NormalizedRecipient,
  stored: StoredChat,
): Promise<Chat> {
  if (to.kind === 'phone') {
    // O envio por telefone responde sempre com o telefone do `to` e sem nome (`userChat`).
    return { ...stored, phone: to.phone, name: null };
  }
  const found = await (deps.findChat?.(to.chatId) ?? Promise.resolve(null)).catch(() => null);
  if (found && found.chat_id === stored.chat_id) return found;
  return { ...stored, phone: null, name: null };
}

function parseIdempotencyKey(value: string | undefined): string | null {
  if (value === undefined) return null;
  if (value.length === 0 || value.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new ApiError('invalid_request', {
      detail: `O header Idempotency-Key precisa ter de 1 a ${MAX_IDEMPOTENCY_KEY_LENGTH} caracteres.`,
      hint: 'Use um UUID novo por mensagem, ex.: crypto.randomUUID(), e o mesmo só ao repetir.',
    });
  }
  return value;
}

/** `true` se o dedupe vale nesta requisição. */
function parseDedupe(value: string | undefined): boolean {
  if (value === undefined) return true;
  if (value.trim().toLowerCase() === 'off') return false;
  throw new ApiError('invalid_request', {
    detail: 'O header Zapet-Dedupe só aceita o valor `off`.',
    hint: 'Mande `Zapet-Dedupe: off` para repetir a mesma mensagem em menos de 10 s, ou tire o header.',
  });
}

/** JSON com as chaves em ordem: o mesmo corpo dá o mesmo hash, seja qual for a ordem. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
