// Grupos e comunidades na interface do provider (F8-06, D-139), sobre `/group/*` e `/community/*`
// do fornecedor (`fornecedores/wm-outros.md` §1 e §2). Como no resto do pacote, nada aqui tem
// nome, rota, estado ou erro do fornecedor (D-02): grupo e pessoa são `address` opacos (o mesmo
// `InboundParty.address` dos eventos), e a API traduz isso para `chat_id` (D-19).
//
// É uma capacidade à parte de `Provider` (`GroupProvider`): quem não implementa (o sandbox, por
// exemplo) simplesmente não tem grupos, e a API responde de acordo.
//
// Validações baratas feitas aqui, antes de ir à rede (wm-outros.md, "Pontos que importam" §5):
// nome de 1 a 25 caracteres, enums literais e `expiration` só nos quatro valores aceitos.
import { ProviderError } from './errors.js';
import type { InboundParty } from './inbound.js';
import type { Provider, Recipient } from './types.js';
import { isE164 } from './validation.js';

/** Limite do WhatsApp para nome de grupo e de comunidade. */
export const GROUP_NAME_MAX_LENGTH = 25;

/** Únicos prazos de mensagens temporárias aceitos (segundos; `0` desliga). */
export const DISAPPEARING_SECONDS = [0, 86_400, 604_800, 7_776_000] as const;
export type DisappearingSeconds = (typeof DISAPPEARING_SECONDS)[number];

/** Quem pode fazer algo no grupo. */
export type GroupAccess = 'all' | 'admins';

export type GroupRole = 'member' | 'admin' | 'owner';

export type ParticipantAction = 'add' | 'remove' | 'promote' | 'demote';

export interface GroupSettingsInfo {
  /** Quem envia mensagens (`admins` = só avisos). */
  readonly sendMessages: GroupAccess | null;
  /** Quem muda nome, descrição e foto. */
  readonly editInfo: GroupAccess | null;
  /** Quem adiciona participantes. */
  readonly addMembers: GroupAccess | null;
  readonly disappearingSeconds: DisappearingSeconds | null;
}

export interface GroupParticipantInfo {
  readonly party: InboundParty;
  readonly role: GroupRole;
}

/** Grupo ou comunidade como o fornecedor descreve, já neutro. */
export interface GroupInfo {
  /** Endereço opaco do grupo (o mesmo de `InboundParty.address` e `Recipient.address`). */
  readonly address: string;
  readonly name: string | null;
  readonly description: string | null;
  /** Comunidade (o grupo pai dos subgrupos). */
  readonly isCommunity: boolean;
  /** Endereço da comunidade a que o grupo pertence, se houver. */
  readonly communityAddress: string | null;
  readonly size: number | null;
  readonly settings: GroupSettingsInfo;
  /** Participantes, quando o fornecedor mandou junto. */
  readonly participants: readonly GroupParticipantInfo[] | null;
}

export interface GroupInviteInfo {
  readonly name: string | null;
  readonly description: string | null;
  readonly size: number | null;
}

export interface JoinRequestInfo {
  readonly party: InboundParty;
  /** ISO 8601 (UTC), se o fornecedor disser. */
  readonly requestedAt: string | null;
}

export interface CreateGroupInput {
  readonly name: string;
  readonly description?: string;
  readonly participants?: readonly Recipient[];
  /** Participantes já entram como admins. */
  readonly admins?: boolean;
}

/** Foto em JPEG: URL https pública ou base64 (com ou sem `data:`). */
export type GroupPictureInput = { readonly url: string } | { readonly base64: string };

export interface GroupSettingsChange {
  readonly sendMessages?: GroupAccess;
  readonly editInfo?: GroupAccess;
  readonly addMembers?: GroupAccess;
}

/**
 * Grupos e comunidades. Toda operação exige a instância `connected` (`instance_disconnected`
 * fora disso) e devolve `ProviderError` do catálogo:
 * - grupo, comunidade ou convite que o fornecedor não conhece: `not_found`;
 * - pedido recusado pelo WhatsApp (nome inválido, número que não é admin): `validation_failed`.
 * Nenhuma operação é repetida sozinha: criar duas vezes cria dois grupos.
 */
export interface GroupProvider {
  listGroups(ref: string, options?: { readonly participants?: boolean }): Promise<GroupInfo[]>;
  createGroup(ref: string, input: CreateGroupInput): Promise<GroupInfo>;
  getGroup(ref: string, group: string): Promise<GroupInfo>;
  setGroupName(ref: string, group: string, name: string): Promise<void>;
  /** String vazia remove a descrição. */
  setGroupDescription(ref: string, group: string, description: string): Promise<void>;
  setGroupPicture(ref: string, group: string, picture: GroupPictureInput): Promise<void>;
  setGroupSettings(ref: string, group: string, change: GroupSettingsChange): Promise<void>;
  setDisappearing(ref: string, group: string, seconds: DisappearingSeconds): Promise<void>;
  groupParticipants(ref: string, group: string): Promise<GroupParticipantInfo[]>;
  updateParticipants(
    ref: string,
    group: string,
    action: ParticipantAction,
    participants: readonly Recipient[],
  ): Promise<void>;
  /** Código de convite atual (gera um, se não houver). */
  inviteCode(ref: string, group: string): Promise<string>;
  /** Invalida o código atual e devolve o novo. */
  revokeInvite(ref: string, group: string): Promise<string>;
  inviteInfo(ref: string, code: string): Promise<GroupInviteInfo>;
  /** Entra no grupo do convite e devolve o endereço dele. */
  acceptInvite(ref: string, code: string): Promise<string>;
  leaveGroup(ref: string, group: string): Promise<void>;

  createCommunity(
    ref: string,
    input: { readonly name: string; readonly description?: string },
  ): Promise<GroupInfo>;
  createCommunityGroup(
    ref: string,
    community: string,
    input: { readonly name: string; readonly participants?: readonly Recipient[] },
  ): Promise<GroupInfo>;
  linkGroup(ref: string, community: string, group: string): Promise<void>;
  unlinkGroup(ref: string, community: string, group: string): Promise<void>;
  communityGroups(ref: string, community: string): Promise<GroupInfo[]>;
  setJoinApproval(ref: string, community: string, enabled: boolean): Promise<void>;
  /** Quem pode vincular grupos à comunidade (não afeta quem adiciona pessoas). */
  setCommunityAddGroups(ref: string, community: string, access: GroupAccess): Promise<void>;
  joinRequests(ref: string, community: string): Promise<JoinRequestInfo[]>;
  /** Sem `participants`, vale para todos os pedidos pendentes. */
  answerJoinRequests(
    ref: string,
    community: string,
    action: 'approve' | 'reject',
    participants?: readonly string[],
  ): Promise<void>;
}

/** O provider tem grupos? */
export function hasGroups(provider: Provider): provider is Provider & GroupProvider {
  const candidate = provider as Partial<GroupProvider>;
  return typeof candidate.createGroup === 'function' && typeof candidate.getGroup === 'function';
}

// ---- Validação local (sem rede) ----

export function assertGroupName(name: string): void {
  const length = [...name.trim()].length;
  if (length < 1 || length > GROUP_NAME_MAX_LENGTH) {
    throw new ProviderError(
      'validation_failed',
      `Nome de grupo precisa ter de 1 a ${GROUP_NAME_MAX_LENGTH} caracteres.`,
    );
  }
}

export function isDisappearingSeconds(value: unknown): value is DisappearingSeconds {
  return (DISAPPEARING_SECONDS as readonly unknown[]).includes(value);
}

export function assertDisappearing(value: unknown): asserts value is DisappearingSeconds {
  if (!isDisappearingSeconds(value)) {
    throw new ProviderError(
      'validation_failed',
      'Mensagens temporárias só aceitam 0, 86400, 604800 ou 7776000 segundos.',
    );
  }
}

export function assertMembers(participants: readonly Recipient[] | undefined): void {
  for (const participant of participants ?? []) {
    if ('phone' in participant && !isE164(participant.phone)) {
      throw new ProviderError('invalid_phone', 'Participante fora do formato E.164.');
    }
    if ('address' in participant && participant.address.trim() === '') {
      throw new ProviderError('validation_failed', 'Participante sem endereço.');
    }
  }
}

export function assertPicture(picture: GroupPictureInput): void {
  if ('url' in picture) {
    if (!/^https:\/\/\S+$/i.test(picture.url)) {
      throw new ProviderError('validation_failed', 'Foto do grupo precisa de URL https.');
    }
    return;
  }
  const raw = picture.base64.replace(/^data:image\/[a-z+.-]+;base64,/i, '');
  if (raw.length === 0 || !/^[A-Za-z0-9+/]+=*$/.test(raw)) {
    throw new ProviderError('validation_failed', 'Foto do grupo em base64 inválido.');
  }
}

/** Código de convite: só letras e números (o final de `chat.whatsapp.com/<código>`). */
export function assertInviteCode(code: string): void {
  if (!/^[A-Za-z0-9]{1,64}$/.test(code)) {
    throw new ProviderError('validation_failed', 'Código de convite inválido.');
  }
}
