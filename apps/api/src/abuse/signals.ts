// Gravação dos sinais do kill-switch (F6-05, D-142) em `abuse_signals`. Tudo roda dentro de uma
// transação do tenant (`withTenant`), com `tenant_id` em toda consulta (PLANO §1.2 regra 3).
//
// - Envio (`recordSendSignals`): chamado pela rota de envio depois que o fornecedor aceitou.
//   Conversa individual com um contato que nunca mandou mensagem para a instância vira
//   `new_number`; texto para grupo vira `group_broadcast`, com o texto só como hash.
// - Conexão (`recordConnectionSignals`): chamado pelo consumidor da fila de eventos, na mesma
//   transação que traduziu a entrega: `instance.disconnected` com `logged_out` e
//   `instance.phone_changed`. Idempotente pelo `evt_...` (a fila reprocessa com os mesmos ids).
//
// Nada aqui guarda ou loga telefone ou conteúdo (D-40): a conversa é o `chat_...` opaco e o
// texto, o SHA-256 dele com o tenant junto (o mesmo texto em contas diferentes dá hashes
// diferentes).
import type { WebhookEvent, WebhookEventSource } from '@zapet/contracts';
import type { TenantTx } from '@zapet/db';
import type { OutgoingContent } from '@zapet/provider';
import { fromPublicId } from '../ids.js';
import type { KillSwitchConfig, SignalKind } from './config.js';

export interface SendSignalInput {
  readonly tenantId: string;
  readonly instanceId: string;
  /** Conversa do envio, como saiu na resposta (`chat.chat_id` e `chat.type`). */
  readonly chat: { readonly chat_id: string; readonly type: 'user' | 'group' };
  readonly content: OutgoingContent;
  readonly source: WebhookEventSource;
  readonly at: Date;
}

/** Quantos sinais novos (ou renovados) um envio gerou. */
export interface SendSignals {
  readonly newNumber: boolean;
  readonly groupBroadcast: boolean;
}

/** Sinais de um envio de produção aceito. Roda dentro de `withTenant(input.tenantId)`. */
export async function recordSendSignals(
  tx: TenantTx,
  config: KillSwitchConfig,
  input: SendSignalInput,
): Promise<SendSignals> {
  const none = { newNumber: false, groupBroadcast: false };
  if (!config.countedSources.includes(input.source)) return none;

  if (input.chat.type === 'group') {
    const text = textOf(input.content);
    if (text === null) return none;
    const hash = await contentHash(input.tenantId, text);
    await upsertSignal(
      tx,
      input,
      'group_broadcast',
      `${hash}:${input.instanceId}:${input.chat.chat_id}`,
      hash,
    );
    return { newNumber: false, groupBroadcast: true };
  }

  // Já falou com a instância: existe mensagem recebida nesta conversa (Inbox, F3-06).
  const [talked] = await tx.query<{ found: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM inbox_messages
        WHERE tenant_id = $1 AND instance_id = $2 AND chat_id = $3 AND NOT from_me
     ) AS found`,
    [input.tenantId, input.instanceId, input.chat.chat_id],
  );
  if (talked?.found) return none;
  await upsertSignal(tx, input, 'new_number', `${input.instanceId}:${input.chat.chat_id}`, null);
  return { newNumber: true, groupBroadcast: false };
}

/**
 * Sinais de conexão dos eventos de uma entrega do fornecedor. Roda dentro de
 * `withTenant(tenantId)`. Devolve quantos sinais novos entraram (repetição não conta).
 */
export async function recordConnectionSignals(
  tx: TenantTx,
  tenantId: string,
  events: readonly WebhookEvent[],
): Promise<number> {
  let recorded = 0;
  for (const event of events) {
    const kind = connectionSignalOf(event);
    if (!kind) continue;
    const instanceId = fromPublicId('inst', event.instance_id);
    if (!instanceId) continue;
    const rows = await tx.query(
      `INSERT INTO abuse_signals (tenant_id, kind, dedupe_key, instance_id, occurred_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, kind, dedupe_key) DO NOTHING
       RETURNING kind`,
      [tenantId, kind, event.id, instanceId, event.created_at],
    );
    recorded += rows.length;
  }
  return recorded;
}

function connectionSignalOf(event: WebhookEvent): SignalKind | null {
  if (event.type === 'instance.phone_changed') return 'phone_changed';
  if (event.type === 'instance.disconnected') {
    const reason = (event.data as { reason?: unknown } | null | undefined)?.reason;
    return reason === 'logged_out' ? 'logged_out' : null;
  }
  return null;
}

async function upsertSignal(
  tx: TenantTx,
  input: SendSignalInput,
  kind: SignalKind,
  dedupeKey: string,
  hash: string | null,
): Promise<void> {
  // Reenviar ao mesmo número (ou o mesmo texto ao mesmo grupo) só renova `occurred_at`: contar as
  // linhas da janela é contar números (ou grupos) distintos.
  await tx.query(
    `INSERT INTO abuse_signals
       (tenant_id, kind, dedupe_key, instance_id, content_hash, source, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (tenant_id, kind, dedupe_key)
     DO UPDATE SET occurred_at = GREATEST(abuse_signals.occurred_at, EXCLUDED.occurred_at),
                   source = EXCLUDED.source`,
    [input.tenantId, kind, dedupeKey, input.instanceId, hash, input.source, input.at.toISOString()],
  );
}

/** Texto que identifica um aviso: o texto da mensagem ou a legenda da mídia. */
export function textOf(content: OutgoingContent): string | null {
  switch (content.type) {
    case 'text':
      return normalizeText(content.text);
    case 'image':
    case 'video':
    case 'document':
      return content.caption === undefined ? null : normalizeText(content.caption);
    default:
      return null;
  }
}

/** "Mesmo texto": sem diferença de maiúsculas, espaços repetidos ou forma Unicode. */
function normalizeText(text: string): string | null {
  const normalized = text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
  return normalized === '' ? null : normalized;
}

/** SHA-256 (hex) do texto com o tenant: nunca o texto em claro no banco ou no log (D-40). */
export async function contentHash(tenantId: string, normalizedText: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${tenantId}\n${normalizedText}`),
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
