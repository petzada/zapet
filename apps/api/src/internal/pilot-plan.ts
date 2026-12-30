// `POST /_internal/pilot-plan`: grava o plano de uma conta do piloto, com o limite de números.
// Sem assinatura, a conta não cria número real (402). O plano é o Agência (D-85) com franquia
// fixa: acima dela a criação é recusada e não há compra de extra, então `numbers` é o teto.
//
// Trava dupla: o token (`PILOT_ADMIN_TOKEN`, conferido em app.ts) e a conta, que precisa estar em
// `PILOT_TENANT_IDS` ou `INTERNAL_TENANT_IDS`. Repetir a chamada atualiza o mesmo plano.
import {
  changePlan,
  connectionStringFromEnv,
  createDb,
  createSubscription,
  isUuid,
  loadPlan,
} from '@zapet/db';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { liveInstancesEnabled } from '../instances/live.js';

/** Teto de números que esta rota aceita. Mais que isso é contrato, não piloto. */
export const PILOT_MAX_NUMBERS = 20;

export interface PilotPlanResult {
  readonly tenant_id: string;
  readonly plan: 'agency';
  /** Limite de números depois da gravação (franquia mais o excedente que já existia). */
  readonly numbers_allowed: number;
  readonly numbers_in_use: number;
}

interface PilotPlanInput {
  readonly tenantId: string;
  readonly numbers: number;
  readonly monthlyCents: number;
}

export async function savePilotPlan(env: Env, rawBody: string): Promise<PilotPlanResult> {
  const input = parseInput(rawBody);
  if (!liveInstancesEnabled(env, input.tenantId)) {
    throw invalid('A conta não está em PILOT_TENANT_IDS nem em INTERNAL_TENANT_IDS.');
  }
  const agency = { included: input.numbers, monthlyCents: input.monthlyCents };
  const db = createDb({ connectionString: connectionStringFromEnv(env), max: 1 });
  try {
    const changed = await changePlan(db, input.tenantId, { plan: 'agency', agency });
    if (!changed) await createSubscription(db, input.tenantId, { plan: 'agency', agency });
    const saved = await loadPlan(db, input.tenantId);
    if (!saved) throw new Error('piloto: assinatura não gravada');
    return {
      tenant_id: input.tenantId,
      plan: 'agency',
      numbers_allowed: input.numbers + saved.state.extras,
      numbers_in_use: saved.usage.liveInstances,
    };
  } finally {
    await db.end();
  }
}

function parseInput(rawBody: string): PilotPlanInput {
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    throw invalid('O corpo precisa ser um JSON.');
  }
  if (typeof body !== 'object' || body === null) throw invalid('O corpo precisa ser um objeto.');
  const { tenant_id: tenantId, numbers, monthly_cents: cents } = body as Record<string, unknown>;
  if (typeof tenantId !== 'string' || !isUuid(tenantId)) {
    throw invalid('`tenant_id` precisa ser um uuid.');
  }
  if (!isIntegerIn(numbers, 1, PILOT_MAX_NUMBERS)) {
    throw invalid(`\`numbers\` precisa ser um inteiro de 1 a ${PILOT_MAX_NUMBERS}.`);
  }
  if (!isIntegerIn(cents, 1, 10_000_000)) {
    throw invalid('`monthly_cents` precisa ser um inteiro positivo, em centavos.');
  }
  return { tenantId, numbers, monthlyCents: cents };
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function invalid(detail: string): ApiError {
  return new ApiError('invalid_request', { detail });
}
