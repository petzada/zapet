// Leitura das respostas de `/group/*` e `/community/*` do WhatsMiau (`fornecedores/wm-outros.md`
// §1 e §2) para os tipos neutros de `groups.ts` (D-02). Só o adapter (`whatsmiau.ts`) importa.
//
// A doc lista rotas e parâmetros, mas não mostra o corpo de nenhuma resposta. O formato abaixo é
// ASSUMIDO pelo padrão Evolution/Baileys (metadados `id`, `subject`, `desc`, `size`, `announce`,
// `restrict`, `ephemeralDuration`, `isCommunity`, `linkedParent`, participantes com `admin`) e
// precisa ser confirmado na prova real no tenant interno (F8-14, D-109). Onde há dúvida, aceita
// mais de um nome e, sem nada, devolve `null` em vez de inventar.
import {
  type DisappearingSeconds,
  type GroupAccess,
  type GroupInfo,
  type GroupInviteInfo,
  type GroupParticipantInfo,
  type GroupRole,
  isDisappearingSeconds,
  type JoinRequestInfo,
} from './groups.js';
import { type InboundParty, partyFromJid } from './inbound.js';

type Json = Record<string, unknown>;

function asJson(value: unknown): Json | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function count(value: unknown): number | null {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : null;
}

function bool(value: unknown): boolean | null {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return null;
}

/** Endereço de grupo (`...@g.us`). Qualquer outra coisa não é grupo. */
export function groupAddressOf(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9-]{1,64}@g\.us$/.test(value) ? value : null;
}

/** A lista do corpo: o próprio array, ou dentro de `data`/`groups`/`participants`/`subGroups`. */
export function listOf(body: unknown, ...fields: string[]): unknown[] {
  if (Array.isArray(body)) return body;
  const json = asJson(body);
  if (!json) return [];
  for (const field of [...fields, 'data']) {
    const value = json[field];
    if (Array.isArray(value)) return value;
  }
  return [];
}

/** Os metadados do grupo: o próprio corpo, ou dentro de `group`/`data`. */
function metadataOf(body: unknown): Json | null {
  const json = asJson(body);
  if (!json) return null;
  if (groupAddressOf(json.id) || groupAddressOf(json.groupJid)) return json;
  for (const field of ['group', 'data', 'groupMetadata']) {
    const inner = asJson(json[field]);
    if (inner && (groupAddressOf(inner.id) || groupAddressOf(inner.groupJid))) return inner;
  }
  return null;
}

function access(adminsOnly: unknown): GroupAccess | null {
  const value = bool(adminsOnly);
  return value === null ? null : value ? 'admins' : 'all';
}

/** `memberAddMode`: booleano (Baileys: `true` = todos adicionam) ou o texto do enum da doc. */
function addMode(value: unknown): GroupAccess | null {
  if (value === 'all_member_add' || value === true) return 'all';
  if (value === 'admin_add' || value === false) return 'admins';
  return null;
}

function disappearing(value: unknown): DisappearingSeconds | null {
  if (value === null || value === undefined || value === false) return 0;
  const n = count(value);
  return n !== null && isDisappearingSeconds(n) ? n : null;
}

/** Participante: `{ id, admin, phoneNumber?, lid? }` (Baileys) ou com `superAdmin` (doc). */
export function participantOf(raw: unknown): GroupParticipantInfo | null {
  const item = asJson(raw);
  const party = item
    ? partyFromJid(item.id ?? item.jid, [item.phoneNumber, item.lid, item.jid], text(item.name))
    : partyFromJid(raw, [], null);
  if (party?.kind !== 'user') return null;
  let role: GroupRole = 'member';
  if (item) {
    if (item.admin === 'superadmin' || item.superAdmin === true || item.isSuperAdmin === true) {
      role = 'owner';
    } else if (item.admin === 'admin' || item.admin === true || item.isAdmin === true) {
      role = 'admin';
    }
  }
  return { party, role };
}

export function participantsOf(body: unknown): GroupParticipantInfo[] {
  return listOf(body, 'participants').flatMap((item) => {
    const participant = participantOf(item);
    return participant ? [participant] : [];
  });
}

/** Metadados → `GroupInfo`. `fallback` cobre a criação, que pode devolver só o id. */
export function groupInfoOf(
  body: unknown,
  fallback: { address?: string | null; name?: string; isCommunity?: boolean } = {},
): GroupInfo | null {
  const meta = metadataOf(body);
  const address = groupAddressOf(meta?.id) ?? groupAddressOf(meta?.groupJid) ?? fallback.address;
  if (!address) return null;
  const participants = Array.isArray(meta?.participants) ? participantsOf(meta.participants) : null;
  return {
    address,
    name: text(meta?.subject) ?? fallback.name ?? null,
    description: text(meta?.desc) ?? text(meta?.description),
    isCommunity: bool(meta?.isCommunity) ?? fallback.isCommunity ?? false,
    communityAddress: groupAddressOf(meta?.linkedParent) ?? groupAddressOf(meta?.parentJid),
    size: count(meta?.size) ?? participants?.length ?? null,
    settings: {
      sendMessages: access(meta?.announce),
      editInfo: access(meta?.restrict),
      addMembers: addMode(meta?.memberAddMode),
      disappearingSeconds: meta ? disappearing(meta.ephemeralDuration) : null,
    },
    participants,
  };
}

export function groupListOf(body: unknown): GroupInfo[] {
  return listOf(body, 'groups', 'subGroups', 'linkedGroups').flatMap((item) => {
    const info = groupInfoOf(item);
    return info ? [info] : [];
  });
}

/** Código de convite: `inviteCode`, `code` ou o final de `inviteUrl`. */
export function inviteCodeOf(body: unknown): string | null {
  const json = asJson(body);
  if (!json) return null;
  const direct = text(json.inviteCode) ?? text(json.code);
  if (direct && /^[A-Za-z0-9]{1,64}$/.test(direct)) return direct;
  const url = text(json.inviteUrl) ?? text(json.url);
  const match = url ? /chat\.whatsapp\.com\/([A-Za-z0-9]{1,64})/.exec(url) : null;
  return match?.[1] ?? null;
}

export function inviteInfoOf(body: unknown): GroupInviteInfo {
  const meta = metadataOf(body) ?? asJson(body);
  return {
    name: text(meta?.subject) ?? text(meta?.name),
    description: text(meta?.desc) ?? text(meta?.description),
    size: count(meta?.size) ?? count(meta?.participantsCount),
  };
}

/** Endereço do grupo em que a instância entrou (`groupJid`, `id` ou `jid`). */
export function joinedAddressOf(body: unknown): string | null {
  const json = asJson(body);
  if (!json) return null;
  return (
    groupAddressOf(json.groupJid) ??
    groupAddressOf(json.id) ??
    groupAddressOf(json.jid) ??
    groupAddressOf(asJson(json.data)?.groupJid)
  );
}

export function joinRequestsOf(body: unknown): JoinRequestInfo[] {
  return listOf(body, 'participants', 'requests').flatMap((raw) => {
    const item = asJson(raw);
    const party: InboundParty | null = item
      ? partyFromJid(item.jid ?? item.id, [item.phoneNumber, item.lid], null)
      : partyFromJid(raw, [], null);
    if (party?.kind !== 'user') return [];
    const seconds = count(item?.request_time ?? item?.requestTime ?? item?.t);
    return [
      {
        party,
        requestedAt: seconds && seconds > 0 ? new Date(seconds * 1000).toISOString() : null,
      },
    ];
  });
}
