// Grupos e comunidades da API pública (F8-06, D-139) sobre a interface `GroupProvider` (D-02).
//
// - Grupo, comunidade e pessoa saem sempre pelo `chat_id` estável (D-19, `events/chats.ts`): o
//   endereço do fornecedor fica na tabela `chats` e nunca vai para o cliente. Entrada de pessoa
//   aceita telefone em qualquer formato ou `chat_id` de contato, como o `to` do envio.
// - Tenant em tudo (PLANO §1.2 regra 3): a instância vem da key (outro projeto `404`, outro modo
//   `409`), e toda leitura e gravação de `chats` é feita na transação do tenant, filtrada pela
//   instância. Um `chat_id` de outra conta ou de outra instância não existe aqui (`404`).
// - A chamada ao fornecedor acontece fora de transação; o resultado é traduzido numa transação
//   curta depois.
// - Nada aqui loga: telefone, nome e descrição de grupo são dados pessoais (D-40).
import type { Chat } from '@zapet/contracts';
import type { Db, TenantTx } from '@zapet/db';
import {
  type GroupInfo,
  type GroupProvider,
  type InboundParty,
  type Provider,
  ProviderError,
  type Recipient,
} from '@zapet/provider';
import { ApiError } from '../errors.js';
import { findChat, type InstanceContext, resolveChat } from '../events/chats.js';
import type { ApiKeyAuth } from '../keys/middleware.js';
import { normalizePhone } from '../messages/recipient.js';
import type { SendTarget } from '../messages/store.js';

const CHAT_ID_RE = /^chat_[A-Za-z0-9]+$/;
export const INVITE_BASE_URL = 'https://chat.whatsapp.com/';

/** Instância de produção pronta para falar com o fornecedor de grupos. */
export interface GroupTarget {
  readonly db: Db;
  readonly ctx: InstanceContext;
  readonly provider: Provider & GroupProvider;
  /** Referência opaca da instância no fornecedor. */
  readonly ref: string;
}

/** Corpo `Group` do contrato. */
export interface PublicGroup {
  chat_id: string;
  name: string | null;
  description: string | null;
  is_community: boolean;
  community_chat_id: string | null;
  size: number | null;
  settings: {
    send_messages: 'all' | 'admins' | null;
    edit_info: 'all' | 'admins' | null;
    add_members: 'all' | 'admins' | null;
    disappearing_messages: number | null;
  };
}

export function contextFor(auth: ApiKeyAuth, instance: SendTarget): InstanceContext {
  return {
    tenantId: auth.tenantId,
    instanceId: instance.id,
    projectId: instance.projectId,
    mode: instance.mode,
  };
}

// ---- chat_id ↔ endereço ----

/** Endereço do grupo (ou comunidade) de um `chat_id` desta instância. Senão, `404`. */
export async function groupAddress(target: GroupTarget, chatId: string): Promise<string> {
  const found = CHAT_ID_RE.test(chatId)
    ? await target.db.withTenant(target.ctx.tenantId, (tx) => findChat(tx, target.ctx, chatId))
    : null;
  if (found?.chat.type !== 'group') {
    throw new ApiError('not_found', {
      detail: CHAT_ID_RE.test(chatId)
        ? `O grupo ${chatId} não existe nesta instância.`
        : 'O `chat_id` do grupo está malformado.',
      hint: 'Use o `chat_id` de GET /v1/instances/{instance_id}/groups ou de um evento do grupo.',
    });
  }
  return found.address;
}

/**
 * Pessoas de entrada (telefone em qualquer formato ou `chat_id` de contato) → destino no
 * provider. Telefone inválido: `422 invalid_phone`; `chat_id` que não é contato: `404`.
 */
export async function memberRecipients(
  target: GroupTarget,
  inputs: readonly string[],
): Promise<Recipient[]> {
  const out: Recipient[] = [];
  const chatIds = inputs.filter((input) => input.startsWith('chat_'));
  const resolved = new Map<string, string | null>();
  if (chatIds.length > 0) {
    await target.db.withTenant(target.ctx.tenantId, async (tx) => {
      for (const chatId of chatIds) {
        const found = CHAT_ID_RE.test(chatId) ? await findChat(tx, target.ctx, chatId) : null;
        resolved.set(chatId, found?.chat.type === 'user' ? found.address : null);
      }
    });
  }
  for (const input of inputs) {
    if (input.startsWith('chat_')) {
      const address = resolved.get(input);
      if (!address) {
        throw new ApiError('not_found', {
          detail: 'Um `chat_id` de `participants` não é um contato desta instância.',
          hint: 'Use o `chat_id` de um contato (GET .../contacts) ou o telefone da pessoa.',
        });
      }
      out.push({ address });
    } else {
      out.push({ phone: normalizePhone(input) });
    }
  }
  return out;
}

/** Endereços de `chat_id` de contato (pedidos de entrada). Desconhecido: `422`. */
export async function contactAddresses(
  target: GroupTarget,
  chatIds: readonly string[],
): Promise<string[]> {
  return target.db.withTenant(target.ctx.tenantId, async (tx) => {
    const out: string[] = [];
    for (const chatId of chatIds) {
      const found = await findChat(tx, target.ctx, chatId);
      if (found?.chat.type !== 'user') {
        throw new ApiError('validation_failed', {
          detail: 'Um `chat_id` de `participants` não é de um pedido desta comunidade.',
          hint: 'Liste os pedidos com GET .../join-requests e use o `chat.chat_id` de cada um.',
        });
      }
      out.push(found.address);
    }
    return out;
  });
}

// ---- Saída no formato do Zapet ----

/** Grupos do fornecedor → `Group` do contrato, criando ou atualizando o `chat_id` de cada um. */
export async function publicGroups(
  target: GroupTarget,
  infos: readonly GroupInfo[],
): Promise<PublicGroup[]> {
  return target.db.withTenant(target.ctx.tenantId, async (tx) => {
    const out: PublicGroup[] = [];
    for (const info of infos) out.push(await toPublicGroup(tx, target.ctx, info));
    return out;
  });
}

export async function publicGroup(target: GroupTarget, info: GroupInfo): Promise<PublicGroup> {
  const [group] = await publicGroups(target, [info]);
  if (!group) throw new Error('groups: grupo sumiu na tradução');
  return group;
}

async function toPublicGroup(
  tx: TenantTx,
  ctx: InstanceContext,
  info: GroupInfo,
): Promise<PublicGroup> {
  const chat = await resolveChat(tx, ctx, groupParty(info.address, info.name));
  if (!chat) throw new Error('groups: grupo sem chat_id');
  const community = info.communityAddress
    ? await resolveChat(tx, ctx, groupParty(info.communityAddress, null))
    : null;
  return {
    chat_id: chat.chat_id,
    name: info.name ?? chat.name,
    description: info.description,
    is_community: info.isCommunity,
    community_chat_id: community?.chat_id ?? null,
    size: info.size,
    settings: {
      send_messages: info.settings.sendMessages,
      edit_info: info.settings.editInfo,
      add_members: info.settings.addMembers,
      disappearing_messages: info.settings.disappearingSeconds,
    },
  };
}

/** Pessoas do fornecedor → `Chat` do contrato (quem não tem telefone nem LID fica de fora). */
export async function publicPeople<T>(
  target: GroupTarget,
  items: readonly T[],
  partyOf: (item: T) => InboundParty,
  build: (chat: Chat, item: T) => Record<string, unknown>,
): Promise<Record<string, unknown>[]> {
  return target.db.withTenant(target.ctx.tenantId, async (tx) => {
    const out: Record<string, unknown>[] = [];
    for (const item of items) {
      const chat = await resolveChat(tx, target.ctx, partyOf(item));
      if (chat) out.push(build(chat, item));
    }
    return out;
  });
}

function groupParty(address: string, name: string | null): InboundParty {
  return { address, kind: 'group', phone: null, lid: null, name };
}

// ---- Erros do provider ----

/**
 * Falha do fornecedor em problem+json, sem texto nem payload dele (D-02). `not_found` aqui é do
 * grupo (a instância já foi conferida no banco).
 */
export async function call<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw fromProviderError(error);
  }
}

function fromProviderError(error: unknown): unknown {
  if (!(error instanceof ProviderError)) return error;
  switch (error.code) {
    case 'not_found':
      return new ApiError('not_found', {
        detail: 'O WhatsApp não encontrou o grupo, a comunidade ou o convite.',
        hint: 'Confira se o número da instância ainda participa do grupo e se o convite vale.',
      });
    case 'validation_failed':
      return new ApiError('validation_failed', {
        detail: 'O WhatsApp recusou o pedido.',
        hint: 'Várias operações exigem que o número da instância seja admin do grupo. Confira também se as pessoas estão no grupo.',
      });
    case 'invalid_phone':
      return new ApiError('invalid_phone', {
        detail: 'Um número de `participants` não está num formato válido.',
        hint: 'Use DDD + número, ex.: 11 99999-9999, ou +DDI para outros países.',
      });
    case 'instance_disconnected':
      return new ApiError('instance_disconnected', {
        detail: 'A instância não está conectada.',
        hint: 'Conecte de novo com POST /v1/instances/{instance_id}/connect.',
      });
    case 'rate_limited':
      return new ApiError('rate_limited', {
        detail: 'Muitas chamadas ao WhatsApp em pouco tempo.',
        hint: 'Espere o tempo do Retry-After e tente de novo.',
        retryAfter: error.retryAfter ?? 30,
      });
    case 'provider_unavailable':
      return new ApiError('provider_unavailable', {
        detail: 'O WhatsApp de produção não respondeu.',
        hint: 'Tente de novo em instantes. Numa criação, confira a lista de grupos antes de repetir.',
        retryAfter: error.retryAfter ?? 30,
      });
  }
}
