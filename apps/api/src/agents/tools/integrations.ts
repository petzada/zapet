// Integrações do agente (F8-05, D-135): configuração das ferramentas que falam com fora ou usam
// lista fechada, em `agent_integrations` (migration 0025).
//
// - `customer_api`: URL `https` pública do sistema do cliente (mesma regra anti-SSRF dos
//   webhooks), descrição para o modelo e o schema que a resposta precisa seguir. O token vai
//   cifrado (`AGENT_SECRETS_KEY`) e nunca volta.
// - `labels`: lista fechada de etiquetas. O agente nunca cria etiqueta fora dela.
// - `google_calendar`: agenda, duração e horário; a autorização do Google vem pelo OAuth
//   (`calendar.ts`) e o refresh token fica cifrado.
//
// Gravar exige o plano que libera a ferramenta (D-135, `402 plan_upgrade_required`); apagar
// funciona em qualquer plano. Tenant, projeto e modo da key em toda consulta.
import type {
  AgentGoogleCalendar,
  AgentIntegrations,
  AgentSchedule,
  AgentTool,
} from '@zapet/contracts';
import { type Db, lockPlan, type TenantTx } from '@zapet/db';
import { ApiError } from '../../errors.js';
import { toPublicId } from '../../ids.js';
import type { ApiKeyAuth } from '../../keys/middleware.js';
import { checkWebhookUrl, type UrlRejection } from '../../webhooks/url.js';
import { requireAgents, requireTools } from '../policy.js';
import { findAgentForKey } from '../store.js';
import { parseSchedule } from '../validate.js';
import { type ResponseSchema, schemaProblem } from './json-schema.js';
import { sealSecret } from './secrets.js';

export type IntegrationKind = 'customer_api' | 'google_calendar' | 'labels';

export const MAX_LABELS = 20;
export const MAX_LABEL_LENGTH = 40;
export const DEFAULT_SLOT_MINUTES = 60;
export const DEFAULT_CALENDAR_SCHEDULE: AgentSchedule = {
  timezone: 'America/Sao_Paulo',
  windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], start: '08:00', end: '18:00' }],
};

export interface CustomerApiConfig {
  readonly url: string;
  readonly description: string;
  readonly response_schema: ResponseSchema;
}

export interface CalendarConfig {
  readonly calendar_id: string;
  readonly slot_minutes: number;
  readonly schedule: AgentSchedule;
}

export interface LabelsConfig {
  readonly labels: string[];
}

export type IntegrationRow = {
  kind: IntegrationKind;
  config: Record<string, unknown>;
  secret_ciphertext: string | null;
  status: 'pending' | 'connected';
  oauth_nonce: string | null;
  updated_at: Date | string;
};

/** O que a execução precisa saber de cada integração de um agente. */
export interface RuntimeIntegrations {
  readonly customerApi: { config: CustomerApiConfig; secret: string | null } | null;
  readonly calendar: { config: CalendarConfig; secret: string } | null;
  readonly labels: readonly string[];
}

export async function loadIntegrations(
  tx: TenantTx,
  tenantId: string,
  agentId: string,
): Promise<IntegrationRow[]> {
  return tx.query<IntegrationRow>(
    `SELECT kind, config, secret_ciphertext, status, oauth_nonce, updated_at
       FROM agent_integrations WHERE tenant_id = $1 AND agent_id = $2`,
    [tenantId, agentId],
  );
}

/** Integrações prontas para uso (calendário só conectado). */
export function runtimeIntegrations(rows: readonly IntegrationRow[]): RuntimeIntegrations {
  const api = rows.find((r) => r.kind === 'customer_api');
  const calendar = rows.find(
    (r) => r.kind === 'google_calendar' && r.status === 'connected' && r.secret_ciphertext,
  );
  const labels = rows.find((r) => r.kind === 'labels');
  return {
    customerApi: api
      ? { config: api.config as unknown as CustomerApiConfig, secret: api.secret_ciphertext }
      : null,
    calendar:
      calendar?.secret_ciphertext != null
        ? {
            config: calendar.config as unknown as CalendarConfig,
            secret: calendar.secret_ciphertext,
          }
        : null,
    labels: labels ? ((labels.config as unknown as LabelsConfig).labels ?? []) : [],
  };
}

export async function getIntegrations(
  db: Db,
  auth: ApiKeyAuth,
  agentId: string,
): Promise<AgentIntegrations> {
  return db.withTenant(auth.tenantId, async (tx) => {
    const agent = await findAgentForKey(tx, auth, agentId);
    return integrationsBody(agent.id, await loadIntegrations(tx, auth.tenantId, agent.id));
  });
}

export interface CustomerApiInput {
  readonly url: string;
  readonly description: string;
  /** `undefined` mantém o guardado; `null` apaga. */
  readonly authToken: string | null | undefined;
  readonly responseSchema: ResponseSchema;
}

export function parseCustomerApi(body: Record<string, unknown>): CustomerApiInput {
  rejectUnknown(body, ['url', 'description', 'auth_token', 'response_schema']);
  const url = checkWebhookUrl(body.url);
  if (!url.ok) invalid(urlDetail(url.reason));
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (description.length < 1 || description.length > 1000) {
    invalid(
      '`description` precisa ter de 1 a 1000 caracteres.',
      'Diga ao agente o que o seu sistema responde e quando consultar.',
    );
  }
  let authToken: string | null | undefined;
  if (body.auth_token === undefined || body.auth_token === null) {
    authToken = body.auth_token as null | undefined;
  } else if (
    typeof body.auth_token === 'string' &&
    body.auth_token.length >= 1 &&
    body.auth_token.length <= 2000 &&
    !/[\r\n]/.test(body.auth_token)
  ) {
    authToken = body.auth_token;
  } else {
    invalid(
      '`auth_token` precisa ser texto de 1 a 2000 caracteres, sem quebra de linha, ou `null`.',
    );
  }
  const responseSchema = (body.response_schema ?? { type: 'object' }) as ResponseSchema;
  const problem = schemaProblem(responseSchema);
  if (problem) invalid(problem, 'Ex.: {"type": "object", "required": ["status"]}.');
  return { url: url.url, description, authToken, responseSchema };
}

export async function setCustomerApi(
  db: Db,
  auth: ApiKeyAuth,
  agentId: string,
  input: CustomerApiInput,
  secretsKey: string | null,
): Promise<AgentIntegrations> {
  return db.withTenant(auth.tenantId, async (tx) => {
    const agent = await lockedAgent(tx, auth, agentId, 'customer_api');
    let secret: string | null | undefined;
    if (typeof input.authToken === 'string') {
      if (!secretsKey) throw secretsUnavailable();
      secret = await sealSecret(secretsKey, input.authToken, {
        tenantId: auth.tenantId,
        agentId: agent,
        kind: 'customer_api',
      });
    } else {
      secret = input.authToken;
    }
    const config: CustomerApiConfig = {
      url: input.url,
      description: input.description,
      response_schema: input.responseSchema,
    };
    await tx.query(
      `INSERT INTO agent_integrations (tenant_id, agent_id, kind, config, secret_ciphertext)
       VALUES ($1, $2, 'customer_api', $3::text::jsonb, $4)
       ON CONFLICT (agent_id, kind) DO UPDATE
         SET config = EXCLUDED.config,
             secret_ciphertext = CASE WHEN $5 THEN agent_integrations.secret_ciphertext
                                      ELSE EXCLUDED.secret_ciphertext END,
             updated_at = now()`,
      [auth.tenantId, agent, JSON.stringify(config), secret ?? null, secret === undefined],
    );
    return integrationsBody(agent, await loadIntegrations(tx, auth.tenantId, agent));
  });
}

export function parseLabels(body: Record<string, unknown>): string[] {
  rejectUnknown(body, ['labels']);
  const raw = body.labels;
  if (!Array.isArray(raw) || raw.length > MAX_LABELS) {
    invalid(`\`labels\` precisa ser uma lista de até ${MAX_LABELS} etiquetas.`);
  }
  const labels: string[] = [];
  for (const item of raw) {
    const label = typeof item === 'string' ? item.trim() : '';
    if (label.length < 1 || label.length > MAX_LABEL_LENGTH || /[\r\n]/.test(label)) {
      invalid(`Cada etiqueta precisa ter de 1 a ${MAX_LABEL_LENGTH} caracteres, numa linha.`);
    }
    if (labels.includes(label)) invalid('`labels` repete uma etiqueta.');
    labels.push(label);
  }
  return labels;
}

export async function setLabels(
  db: Db,
  auth: ApiKeyAuth,
  agentId: string,
  labels: readonly string[],
): Promise<AgentIntegrations> {
  return db.withTenant(auth.tenantId, async (tx) => {
    const agent = await lockedAgent(tx, auth, agentId, 'labels');
    await tx.query(
      `INSERT INTO agent_integrations (tenant_id, agent_id, kind, config)
       VALUES ($1, $2, 'labels', $3::text::jsonb)
       ON CONFLICT (agent_id, kind) DO UPDATE SET config = EXCLUDED.config, updated_at = now()`,
      [auth.tenantId, agent, JSON.stringify({ labels })],
    );
    return integrationsBody(agent, await loadIntegrations(tx, auth.tenantId, agent));
  });
}

export function parseCalendar(body: Record<string, unknown>): CalendarConfig {
  rejectUnknown(body, ['calendar_id', 'slot_minutes', 'schedule']);
  const calendarId = body.calendar_id ?? 'primary';
  if (typeof calendarId !== 'string' || calendarId.length < 1 || calendarId.length > 200) {
    invalid('`calendar_id` precisa ter de 1 a 200 caracteres. Padrão: `primary`.');
  }
  const slot = body.slot_minutes ?? DEFAULT_SLOT_MINUTES;
  if (!Number.isInteger(slot) || (slot as number) < 15 || (slot as number) > 240) {
    invalid('`slot_minutes` precisa ser um inteiro de 15 a 240.');
  }
  const schedule =
    body.schedule === undefined ? DEFAULT_CALENDAR_SCHEDULE : parseSchedule(body.schedule);
  if (schedule === null) invalid('`schedule` precisa ser um horário (não `null`).');
  return { calendar_id: calendarId, slot_minutes: slot as number, schedule };
}

/** Apaga a integração (qualquer plano). `404` se não havia. */
export async function deleteIntegration(
  db: Db,
  auth: ApiKeyAuth,
  agentId: string,
  kind: IntegrationKind,
): Promise<IntegrationRow | null> {
  return db.withTenant(auth.tenantId, async (tx) => {
    const agent = await findAgentForKey(tx, auth, agentId);
    const [row] = await tx.query<IntegrationRow>(
      `DELETE FROM agent_integrations WHERE tenant_id = $1 AND agent_id = $2 AND kind = $3
       RETURNING kind, config, secret_ciphertext, status, oauth_nonce, updated_at`,
      [auth.tenantId, agent.id, kind],
    );
    if (!row) {
      throw new ApiError('not_found', {
        detail: 'Este agente não tem essa integração configurada.',
        hint: 'Confira em GET /v1/agents/{agent_id}/integrations.',
      });
    }
    return row;
  });
}

/**
 * Agente da key com o plano travado, conferindo o degrau da ferramenta. Devolve o uuid.
 * Id errado responde 404 antes do 402.
 */
export async function lockedAgent(
  tx: TenantTx,
  auth: ApiKeyAuth,
  agentId: string,
  tool: AgentTool,
): Promise<string> {
  const plan = (await lockPlan(tx, auth.tenantId))?.state.plan ?? null;
  const agent = await findAgentForKey(tx, auth, agentId, true);
  requireAgents(plan);
  requireTools(plan, [tool]);
  return agent.id;
}

export function integrationsBody(
  agentId: string,
  rows: readonly IntegrationRow[],
): AgentIntegrations {
  const api = rows.find((r) => r.kind === 'customer_api');
  const calendar = rows.find((r) => r.kind === 'google_calendar');
  const labels = rows.find((r) => r.kind === 'labels');
  const apiConfig = api?.config as unknown as CustomerApiConfig | undefined;
  const calendarConfig = calendar?.config as unknown as CalendarConfig | undefined;
  return {
    agent_id: toPublicId('agt', agentId),
    customer_api:
      api && apiConfig
        ? {
            url: apiConfig.url,
            description: apiConfig.description,
            auth_token_set: api.secret_ciphertext !== null,
            response_schema: apiConfig.response_schema as Record<string, unknown>,
            updated_at: new Date(api.updated_at).toISOString(),
          }
        : null,
    google_calendar:
      calendar && calendarConfig
        ? ({
            status: calendar.status,
            calendar_id: calendarConfig.calendar_id,
            slot_minutes: calendarConfig.slot_minutes,
            schedule: calendarConfig.schedule,
            updated_at: new Date(calendar.updated_at).toISOString(),
          } satisfies AgentGoogleCalendar)
        : null,
    labels: labels ? [...((labels.config as unknown as LabelsConfig).labels ?? [])] : [],
  };
}

export function secretsUnavailable(): ApiError {
  return new ApiError('not_found', {
    detail: 'Guardar tokens de integração ainda não está disponível neste ambiente.',
    hint: 'Configure sem `auth_token` por enquanto, ou fale com o suporte.',
  });
}

function urlDetail(reason: UrlRejection): string {
  switch (reason) {
    case 'invalid':
      return '`url` não é uma URL válida.';
    case 'not_https':
      return '`url` precisa começar com https://.';
    case 'credentials':
      return '`url` não pode ter usuário ou senha. Use `auth_token`.';
    case 'port':
      return '`url` precisa usar a porta padrão do https (443).';
    case 'too_long':
      return '`url` pode ter até 2048 caracteres.';
    case 'private_host':
      return '`url` precisa ser um endereço público na internet (nada de rede interna).';
  }
}

function rejectUnknown(body: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      invalid(`O campo \`${key.slice(0, 40)}\` não existe.`, `Campos: ${allowed.join(', ')}.`);
    }
  }
}

function invalid(detail: string, hint?: string): never {
  throw new ApiError('validation_failed', { detail, ...(hint !== undefined && { hint }) });
}
