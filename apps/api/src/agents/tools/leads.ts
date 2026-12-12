// Leads e etiquetas do agente (F8-05, D-135): `save_lead` guarda o contato da conversa e
// `labels` põe ou tira etiquetas da lista fechada do agente. Um lead por conversa do número
// (`agent_leads`, migration 0025). A leitura é `GET /v1/agents/{id}/leads` (paginação D-50).
//
// São dados pessoais do contato, do cliente do Zapet: nunca vão para log (D-40), entram na
// exportação LGPD da conversa e saem junto quando ela é apagada (inbox/lgpd.ts).
import type { AgentLead } from '@zapet/contracts';
import { type Db, isUuid, type TenantTx } from '@zapet/db';
import { ApiError } from '../../errors.js';
import { fromPublicId, toPublicId } from '../../ids.js';
import type { ApiKeyAuth } from '../../keys/middleware.js';
import { findAgentForKey, LIST_LIMIT_DEFAULT, LIST_LIMIT_MAX } from '../store.js';

export const LEAD_LIMITS = { name: 200, email: 320, interest: 500, notes: 2000 } as const;

export interface LeadScope {
  readonly tenantId: string;
  readonly instanceId: string;
  readonly chatId: string;
  readonly agentId: string;
}

export interface LeadFields {
  readonly name: string | null;
  readonly email: string | null;
  readonly interest: string | null;
  readonly notes: string | null;
}

/** Grava (ou completa) o lead da conversa. Campo vazio não apaga o que já havia. */
export async function saveLead(tx: TenantTx, scope: LeadScope, fields: LeadFields): Promise<void> {
  await tx.query(
    `INSERT INTO agent_leads (tenant_id, instance_id, chat_id, agent_id, name, email, interest, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (instance_id, chat_id) DO UPDATE
       SET agent_id = EXCLUDED.agent_id,
           name = COALESCE(EXCLUDED.name, agent_leads.name),
           email = COALESCE(EXCLUDED.email, agent_leads.email),
           interest = COALESCE(EXCLUDED.interest, agent_leads.interest),
           notes = COALESCE(EXCLUDED.notes, agent_leads.notes),
           updated_at = now()`,
    [
      scope.tenantId,
      scope.instanceId,
      scope.chatId,
      scope.agentId,
      fields.name,
      fields.email,
      fields.interest,
      fields.notes,
    ],
  );
}

/** Põe e tira etiquetas (já filtradas pela lista do agente). Devolve as etiquetas finais. */
export async function applyLabels(
  tx: TenantTx,
  scope: LeadScope,
  add: readonly string[],
  remove: readonly string[],
): Promise<string[]> {
  const [current] = await tx.query<{ labels: string[] }>(
    `SELECT labels FROM agent_leads
      WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = $3 FOR UPDATE`,
    [scope.tenantId, scope.instanceId, scope.chatId],
  );
  const next = [...(current?.labels ?? [])].filter((l) => !remove.includes(l));
  for (const label of add) if (!next.includes(label)) next.push(label);
  await tx.query(
    `INSERT INTO agent_leads (tenant_id, instance_id, chat_id, agent_id, labels)
     VALUES ($1, $2, $3, $4, $5::text[])
     ON CONFLICT (instance_id, chat_id) DO UPDATE
       SET agent_id = EXCLUDED.agent_id, labels = EXCLUDED.labels, updated_at = now()`,
    [scope.tenantId, scope.instanceId, scope.chatId, scope.agentId, next],
  );
  return next;
}

export type LeadRow = {
  id: string;
  agent_id: string | null;
  instance_id: string;
  chat_id: string;
  phone: string | null;
  name: string | null;
  email: string | null;
  interest: string | null;
  notes: string | null;
  labels: string[];
  created_at: Date | string;
  updated_at: Date | string;
};

export async function listLeads(
  db: Db,
  auth: ApiKeyAuth,
  agentId: string,
  options: { limit?: string | null; startingAfter?: string | null; endingBefore?: string | null },
): Promise<{ data: AgentLead[]; hasMore: boolean }> {
  const limit = parseLimit(options.limit);
  const startingAfter = present(options.startingAfter);
  const endingBefore = present(options.endingBefore);
  if (startingAfter !== null && endingBefore !== null) {
    throw new ApiError('validation_failed', {
      detail: 'Use `starting_after` ou `ending_before`, não os dois juntos.',
      hint: 'Para a próxima página, mande só `starting_after` com o id do último item.',
    });
  }
  return db.withTenant(auth.tenantId, async (tx) => {
    const agent = await findAgentForKey(tx, auth, agentId);
    const params: unknown[] = [auth.tenantId, agent.id];
    const where = ['l.tenant_id = $1', 'l.agent_id = $2'];
    const cursorRaw = startingAfter ?? endingBefore;
    const newer = endingBefore !== null;
    if (cursorRaw !== null) {
      const uuid = fromPublicId('lead', cursorRaw);
      const [cursor] =
        uuid && isUuid(uuid)
          ? await tx.query<{ id: string }>(
              'SELECT id FROM agent_leads WHERE tenant_id = $1 AND agent_id = $2 AND id = $3',
              [auth.tenantId, agent.id, uuid],
            )
          : [];
      if (!cursor) {
        throw new ApiError('validation_failed', {
          detail: 'O cursor não é um lead desta lista.',
          hint: 'Use em `starting_after` ou `ending_before` o `id` de um item recebido nesta lista.',
        });
      }
      params.push(cursor.id);
      where.push(
        `(l.created_at, l.id) ${newer ? '>' : '<'} (SELECT c.created_at, c.id FROM agent_leads c
                                                      WHERE c.tenant_id = $1 AND c.id = $${params.length})`,
      );
    }
    params.push(limit + 1);
    const order = newer ? 'ASC' : 'DESC';
    const rows = await tx.query<LeadRow>(
      `SELECT l.id, l.agent_id, l.instance_id, l.chat_id, ch.phone, l.name, l.email, l.interest,
              l.notes, l.labels, l.created_at, l.updated_at
         FROM agent_leads l
         LEFT JOIN chats ch
           ON ch.tenant_id = l.tenant_id AND ch.instance_id = l.instance_id AND ch.id = l.chat_id
        WHERE ${where.join(' AND ')}
        ORDER BY l.created_at ${order}, l.id ${order}
        LIMIT $${params.length}`,
      params,
    );
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    if (newer) page.reverse();
    return { data: page.map(leadBody), hasMore };
  });
}

export function leadBody(row: LeadRow): AgentLead {
  return {
    id: toPublicId('lead', String(row.id)),
    agent_id: row.agent_id === null ? null : toPublicId('agt', String(row.agent_id)),
    instance_id: toPublicId('inst', String(row.instance_id)),
    chat_id: row.chat_id,
    phone: row.phone,
    name: row.name,
    email: row.email,
    interest: row.interest,
    notes: row.notes,
    labels: [...row.labels],
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

function parseLimit(raw: string | null | undefined): number {
  const value = present(raw);
  if (value === null) return LIST_LIMIT_DEFAULT;
  const n = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > LIST_LIMIT_MAX) {
    throw new ApiError('validation_failed', {
      detail: `\`limit\` precisa ser um número inteiro de 1 a ${LIST_LIMIT_MAX}.`,
      hint: `Omita \`limit\` para receber ${LIST_LIMIT_DEFAULT} itens.`,
    });
  }
  return n;
}

function present(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  return value ? value : null;
}
