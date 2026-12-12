// Leitura dos corpos das rotas de grupo (contrato: `GroupCreateRequest`, `GroupUpdateRequest`,
// `GroupParticipantsUpdateRequest`, `CommunityCreateRequest`, `CommunityUpdateRequest`,
// `CommunityGroupCreateRequest`, `CommunityJoinRequestsAnswer`). Campo fora do contrato ou valor
// inválido: `422 validation_failed` com o campo no `detail` (nunca o valor: pode ser telefone).
import {
  type DisappearingSeconds,
  type GroupAccess,
  isDisappearingSeconds,
  type ParticipantAction,
} from '@zapet/provider';
import { ApiError } from '../errors.js';

export const GROUP_NAME_MAX = 25;
export const DESCRIPTION_MAX = 2048;
export const MEMBERS_MAX = 256;
export const PICTURE_BASE64_MAX = 4_000_000;
const CHAT_ID_RE = /^chat_[A-Za-z0-9]+$/;

type Body = Record<string, unknown>;

export interface CreateGroupBody {
  readonly name: string;
  readonly description?: string;
  readonly participants: readonly string[];
  readonly admins?: boolean;
}

/** Uma mudança do `PATCH`, na ordem em que veio no corpo. */
export type GroupChange =
  | { readonly kind: 'name'; readonly name: string }
  | { readonly kind: 'description'; readonly description: string }
  | { readonly kind: 'picture'; readonly picture: { url: string } | { base64: string } }
  | {
      readonly kind: 'settings';
      readonly settings: {
        sendMessages?: GroupAccess;
        editInfo?: GroupAccess;
        addMembers?: GroupAccess;
      };
    }
  | { readonly kind: 'disappearing'; readonly seconds: DisappearingSeconds };

export interface CommunityChange {
  readonly joinApproval?: boolean;
  readonly addGroups?: GroupAccess;
}

export async function readBody(request: Request, optional = false): Promise<Body> {
  const text = await request.text().catch(() => '');
  if (optional && text.trim() === '') return {};
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json` com um objeto, ex.: {"name": "Clientes VIP"}.',
    });
  }
  return body as Body;
}

export function parseCreateGroup(body: Body): CreateGroupBody {
  only(body, ['name', 'description', 'participants', 'admins']);
  const description = optionalDescription(body.description);
  const admins = optionalBoolean(body, 'admins');
  return {
    name: groupName(body.name),
    ...(description !== undefined && { description }),
    participants: members(body.participants, 'participants', true),
    ...(admins !== undefined && { admins }),
  };
}

export function parseCreateCommunity(body: Body): { name: string; description?: string } {
  only(body, ['name', 'description']);
  const description = optionalDescription(body.description);
  return { name: groupName(body.name), ...(description !== undefined && { description }) };
}

export function parseCommunityGroup(body: Body): { name: string; participants: string[] } {
  only(body, ['name', 'participants']);
  return {
    name: groupName(body.name),
    participants: members(body.participants, 'participants', true),
  };
}

export function parseGroupUpdate(body: Body): GroupChange[] {
  only(body, ['name', 'description', 'picture', 'settings', 'disappearing_messages']);
  const changes: GroupChange[] = [];
  for (const field of Object.keys(body)) {
    const value = body[field];
    switch (field) {
      case 'name':
        changes.push({ kind: 'name', name: groupName(value) });
        break;
      case 'description': {
        const description = optionalDescription(value);
        changes.push({ kind: 'description', description: description ?? '' });
        break;
      }
      case 'picture':
        changes.push({ kind: 'picture', picture: picture(value) });
        break;
      case 'settings':
        changes.push({ kind: 'settings', settings: settings(value) });
        break;
      case 'disappearing_messages':
        if (!isDisappearingSeconds(value)) {
          throw invalid(
            '`disappearing_messages` só aceita 0, 86400, 604800 ou 7776000.',
            'Use 0 para desligar, 86400 (24 h), 604800 (7 dias) ou 7776000 (90 dias).',
          );
        }
        changes.push({ kind: 'disappearing', seconds: value });
        break;
    }
  }
  if (changes.length === 0) {
    throw invalid(
      'Mande pelo menos um campo para mudar.',
      'Campos: name, description, picture, settings, disappearing_messages.',
    );
  }
  return changes;
}

export function parseParticipantsUpdate(body: Body): {
  action: ParticipantAction;
  participants: string[];
} {
  only(body, ['action', 'participants']);
  const action = body.action;
  if (action !== 'add' && action !== 'remove' && action !== 'promote' && action !== 'demote') {
    throw invalid(
      '`action` precisa ser add, remove, promote ou demote.',
      'Ex.: {"action": "add", "participants": ["11 99999-9999"]}.',
    );
  }
  const participants = members(body.participants, 'participants', false);
  return { action, participants };
}

export function parseCommunityUpdate(body: Body): CommunityChange {
  only(body, ['join_approval', 'add_groups']);
  const joinApproval = optionalBoolean(body, 'join_approval');
  let addGroups: GroupAccess | undefined;
  if (body.add_groups !== undefined) {
    if (body.add_groups !== 'all' && body.add_groups !== 'admins') {
      throw invalid('`add_groups` precisa ser all ou admins.', 'Ex.: {"add_groups": "admins"}.');
    }
    addGroups = body.add_groups;
  }
  if (joinApproval === undefined && addGroups === undefined) {
    throw invalid('Mande pelo menos um campo para mudar.', 'Campos: join_approval, add_groups.');
  }
  return {
    ...(joinApproval !== undefined && { joinApproval }),
    ...(addGroups !== undefined && { addGroups }),
  };
}

export function parseJoinAnswer(body: Body): {
  action: 'approve' | 'reject';
  participants?: string[];
} {
  only(body, ['action', 'participants']);
  if (body.action !== 'approve' && body.action !== 'reject') {
    throw invalid('`action` precisa ser approve ou reject.', 'Ex.: {"action": "approve"}.');
  }
  if (body.participants === undefined) return { action: body.action };
  const list = members(body.participants, 'participants', false);
  for (const item of list) {
    if (!CHAT_ID_RE.test(item)) {
      throw invalid(
        '`participants` aceita só `chat_id` vindos da lista de pedidos.',
        'Liste os pedidos com GET .../join-requests e use o `chat.chat_id` de cada um.',
      );
    }
  }
  return { action: body.action, participants: list };
}

// ---- Apoio ----

function only(body: Body, fields: readonly string[]): void {
  for (const field of Object.keys(body)) {
    if (!fields.includes(field)) {
      throw invalid(
        `O campo \`${field}\` não existe aqui.`,
        `Campos aceitos: ${fields.join(', ')}.`,
      );
    }
  }
}

function groupName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  const length = [...name].length;
  if (length < 1 || length > GROUP_NAME_MAX) {
    throw invalid(
      `\`name\` precisa ter de 1 a ${GROUP_NAME_MAX} caracteres.`,
      'O WhatsApp limita o nome de grupo e de comunidade a 25 caracteres.',
    );
  }
  return name;
}

function optionalDescription(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > DESCRIPTION_MAX) {
    throw invalid(
      `\`description\` precisa ser texto de até ${DESCRIPTION_MAX} caracteres.`,
      'Para remover a descrição, mande "description": "".',
    );
  }
  return value;
}

function optionalBoolean(body: Body, field: string): boolean | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw invalid(`\`${field}\` precisa ser true ou false.`, '');
  return value;
}

function members(value: unknown, field: string, optional: boolean): string[] {
  if (value === undefined && optional) return [];
  if (!Array.isArray(value) || value.length === 0 || value.length > MEMBERS_MAX) {
    throw invalid(
      `\`${field}\` precisa ser uma lista com 1 a ${MEMBERS_MAX} itens.`,
      'Cada item é um telefone (ex.: "11 99999-9999") ou um `chat_id` de contato.',
    );
  }
  const list: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim() === '' || item.length > 64) {
      throw invalid(
        `Cada item de \`${field}\` precisa ser texto.`,
        'Cada item é um telefone (ex.: "11 99999-9999") ou um `chat_id` de contato.',
      );
    }
    list.push(item.trim());
  }
  return [...new Set(list)];
}

function picture(value: unknown): { url: string } | { base64: string } {
  const hint = 'Mande {"url": "https://..."} ou {"base64": "..."} com um JPEG.';
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid('`picture` precisa ser um objeto com `url` ou `base64`.', hint);
  }
  const keys = Object.keys(value);
  const raw = value as Body;
  if (keys.length !== 1) throw invalid('`picture` leva só um de `url` ou `base64`.', hint);
  if (keys[0] === 'url') {
    if (typeof raw.url !== 'string' || raw.url.length > 2048 || !/^https:\/\/\S+$/i.test(raw.url)) {
      throw invalid('`picture.url` precisa ser uma URL https pública.', hint);
    }
    return { url: raw.url };
  }
  if (keys[0] === 'base64') {
    const data =
      typeof raw.base64 === 'string'
        ? raw.base64.replace(/^data:image\/[a-z+.-]+;base64,/i, '')
        : '';
    if (
      data.length < 4 ||
      (raw.base64 as string).length > PICTURE_BASE64_MAX ||
      !/^[A-Za-z0-9+/]+=*$/.test(data)
    ) {
      throw invalid('`picture.base64` precisa ser um JPEG em base64 de até 4 MB de texto.', hint);
    }
    return { base64: raw.base64 as string };
  }
  throw invalid('`picture` leva só um de `url` ou `base64`.', hint);
}

function settings(value: unknown): Extract<GroupChange, { kind: 'settings' }>['settings'] {
  const hint = 'Ex.: {"settings": {"send_messages": "admins"}}. Valores: all ou admins.';
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid('`settings` precisa ser um objeto.', hint);
  }
  const raw = value as Body;
  const fields = {
    send_messages: 'sendMessages',
    edit_info: 'editInfo',
    add_members: 'addMembers',
  };
  const out: { sendMessages?: GroupAccess; editInfo?: GroupAccess; addMembers?: GroupAccess } = {};
  for (const [field, item] of Object.entries(raw)) {
    const target = fields[field as keyof typeof fields];
    if (!target) throw invalid(`O campo \`settings.${field}\` não existe.`, hint);
    if (item !== 'all' && item !== 'admins') {
      throw invalid(`\`settings.${field}\` precisa ser all ou admins.`, hint);
    }
    out[target as keyof typeof out] = item;
  }
  if (Object.keys(out).length === 0) throw invalid('`settings` veio vazio.', hint);
  return out;
}

function invalid(detail: string, hint: string): ApiError {
  return new ApiError('validation_failed', hint ? { detail, hint } : { detail });
}
