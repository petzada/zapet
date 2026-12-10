// Cobrança no cartão sem repetir depois de timeout (D-114, D-127).
//
// O AbacatePay não tem idempotência na cobrança de cartão. Por isso:
// 1. a tentativa é gravada ANTES do envio, com a chave que vai em `metadata`;
// 2. só quem acabou de gravar a tentativa envia;
// 3. resposta perdida (tempo esgotado, rede, 5xx) deixa a tentativa `unknown`, e ninguém cobra de
//    novo com essa chave: a conciliação pela listagem descobre se ela saiu;
// 4. só a prova de que não saiu (`not_sent`) libera outra tentativa, com chave nova.
import { isDefinitive, isGatewayError } from './errors.js';
import { findChargesByKey, MAX_PAGES_INTERACTIVE } from './reconcile.js';
import type { BillingGateway, Charge, ChargeRequest } from './types.js';

/**
 * - `sending`: gravada, envio em curso (ou o processo morreu no meio).
 * - `sent`: o gateway devolveu a cobrança (`chargeId`).
 * - `rejected`: recusa definitiva; nada foi cobrado.
 * - `unknown`: sem resposta; espera a conciliação.
 * - `not_sent`: a conciliação provou que não saiu.
 */
export type AttemptState = 'sending' | 'sent' | 'rejected' | 'unknown' | 'not_sent';

export interface ChargeAttempt {
  readonly key: string;
  readonly amountCents: number;
  /** Quando foi gravada, em ms. */
  readonly createdAt: number;
  readonly state: AttemptState;
  readonly chargeId: string | null;
  /** Motivo da recusa (mensagem genérica do gateway). */
  readonly reason: string | null;
}

export type AttemptPatch = Partial<Pick<ChargeAttempt, 'state' | 'chargeId' | 'reason'>>;

/**
 * Onde as tentativas ficam. Em produção, uma tabela com índice único na chave (fatia do banco);
 * aqui, a `MemoryAttemptStore`.
 */
export interface AttemptStore {
  /** Grava a tentativa. `false` se a chave já existe (outro processo chegou antes). */
  insert(attempt: ChargeAttempt): Promise<boolean>;
  get(key: string): Promise<ChargeAttempt | null>;
  update(key: string, patch: AttemptPatch): Promise<void>;
}

export class MemoryAttemptStore implements AttemptStore {
  readonly attempts = new Map<string, ChargeAttempt>();

  async insert(attempt: ChargeAttempt): Promise<boolean> {
    if (this.attempts.has(attempt.key)) return false;
    this.attempts.set(attempt.key, { ...attempt });
    return true;
  }

  async get(key: string): Promise<ChargeAttempt | null> {
    const attempt = this.attempts.get(key);
    return attempt ? { ...attempt } : null;
  }

  async update(key: string, patch: AttemptPatch): Promise<void> {
    const attempt = this.attempts.get(key);
    if (attempt) this.attempts.set(key, { ...attempt, ...patch });
  }
}

/**
 * Sem resposta e fora da listagem por mais que isto: a cobrança não saiu. Bem acima do tempo
 * limite do pedido (25 s), para não concluir enquanto outro processo ainda envia.
 */
export const NO_RESPONSE_AFTER_MS = 10 * 60_000;

/**
 * - `charged`: a cobrança existe no gateway (pendente, aprovada ou liquidada).
 * - `rejected`: recusada; nada foi cobrado.
 * - `processing`: não dá para saber agora. Nunca repetir: esperar a conciliação ou o webhook.
 * - `not_sent`: provado que não saiu; pode tentar de novo com chave nova.
 */
export type ChargeOutcome =
  | { readonly outcome: 'charged'; readonly charge: Charge }
  | { readonly outcome: 'rejected'; readonly reason: string }
  | { readonly outcome: 'processing' }
  | { readonly outcome: 'not_sent' };

export interface ChargeDeps {
  readonly gateway: BillingGateway;
  readonly store: AttemptStore;
  readonly now?: () => number;
  /** Teto de páginas da conciliação. Padrão: o interativo. */
  readonly maxPages?: number;
}

const PROCESSING: ChargeOutcome = { outcome: 'processing' };

function outcomeOf(charge: Charge): ChargeOutcome {
  return charge.status === 'failed'
    ? { outcome: 'rejected', reason: 'Cobrança recusada pelo cartão.' }
    : { outcome: 'charged', charge };
}

/**
 * Cobra uma vez por chave. Chamar de novo com a mesma chave nunca envia outra cobrança: devolve o
 * que se sabe da tentativa (conciliando, se ela ficou sem resposta).
 */
export async function chargeOnce(deps: ChargeDeps, request: ChargeRequest): Promise<ChargeOutcome> {
  const now = deps.now ?? Date.now;
  const existing = await deps.store.get(request.key);
  if (existing) return resolveAttempt(deps, existing);

  const attempt: ChargeAttempt = {
    key: request.key,
    amountCents: request.amountCents,
    createdAt: now(),
    state: 'sending',
    chargeId: null,
    reason: null,
  };
  if (!(await deps.store.insert(attempt))) {
    const winner = await deps.store.get(request.key);
    return winner ? resolveAttempt(deps, winner) : PROCESSING;
  }

  let charge: Charge;
  try {
    charge = await deps.gateway.chargeCard(request);
  } catch (error) {
    if (isDefinitive(error)) {
      const reason = isGatewayError(error) ? error.message : 'Cobrança recusada.';
      await deps.store.update(request.key, { state: 'rejected', reason });
      return { outcome: 'rejected', reason };
    }
    await deps.store.update(request.key, { state: 'unknown' });
    return PROCESSING;
  }
  const outcome = outcomeOf(charge);
  await deps.store.update(
    request.key,
    outcome.outcome === 'rejected'
      ? { state: 'rejected', chargeId: charge.id, reason: outcome.reason }
      : { state: 'sent', chargeId: charge.id },
  );
  return outcome;
}

/**
 * O que aconteceu com uma tentativa. Usada no novo clique e pela rotina de conciliação, que passa
 * por todas as tentativas `sending` e `unknown`.
 */
export async function resolveAttempt(
  deps: ChargeDeps,
  attempt: ChargeAttempt,
): Promise<ChargeOutcome> {
  const now = deps.now ?? Date.now;
  switch (attempt.state) {
    case 'rejected':
      return { outcome: 'rejected', reason: attempt.reason ?? 'Cobrança recusada.' };
    case 'not_sent':
      return { outcome: 'not_sent' };
    case 'sent': {
      if (!attempt.chargeId) return PROCESSING;
      try {
        return outcomeOf(await deps.gateway.getCharge(attempt.chargeId));
      } catch {
        return PROCESSING;
      }
    }
    case 'sending':
    case 'unknown': {
      try {
        const search = await findChargesByKey(
          deps.gateway,
          [{ key: attempt.key, createdAt: attempt.createdAt }],
          { maxPages: deps.maxPages ?? MAX_PAGES_INTERACTIVE },
        );
        const listed = search.found.get(attempt.key);
        if (listed) {
          // A listagem não traz o `cardToken`: a consulta traz.
          const charge = await deps.gateway.getCharge(listed.id);
          if (charge.key !== attempt.key) return PROCESSING;
          const outcome = outcomeOf(charge);
          await deps.store.update(
            attempt.key,
            outcome.outcome === 'rejected'
              ? { state: 'rejected', chargeId: charge.id, reason: outcome.reason }
              : { state: 'sent', chargeId: charge.id },
          );
          return outcome;
        }
        if (search.notSent(attempt.key) && now() - attempt.createdAt >= NO_RESPONSE_AFTER_MS) {
          await deps.store.update(attempt.key, { state: 'not_sent' });
          return { outcome: 'not_sent' };
        }
        return PROCESSING;
      } catch {
        // Sem resposta do gateway não dá para saber: não cobra de novo.
        return PROCESSING;
      }
    }
  }
}
