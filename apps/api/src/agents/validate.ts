// Leitura dos corpos de `POST /v1/agents` e `PATCH /v1/agents/:id` (schemas `AgentCreateRequest`
// e `AgentUpdateRequest` da OpenAPI). Campo desconhecido ou fora do formato: `422
// validation_failed` com o campo no `detail`. Os limites do degrau ficam em `policy.ts`.
// Instruções e assuntos são texto do cliente: nunca entram em log nem no `detail`.
import {
  type AgentRouting,
  type AgentSchedule,
  type AgentScheduleWindow,
  type AgentTemplate,
  type AgentTool,
  type AgentWeekday,
  AgentWeekdayValues,
} from '@zapet/contracts';
import { ApiError } from '../errors.js';
import { AGENT_TEMPLATE_IDS, AGENT_TOOLS } from './catalog.js';

export const MAX_AGENT_NAME_LENGTH = 100;
/** Mesmo limite do `CHECK` de `agents.instructions` na migration 0019. */
export const MAX_INSTRUCTIONS_LENGTH = 20_000;
export const MAX_SCHEDULE_WINDOWS = 14;
export const MAX_TOPICS = 20;
export const MAX_TOPIC_LENGTH = 100;
export const DEFAULT_TIMEZONE = 'America/Sao_Paulo';

/** Campos de agente que podem vir no corpo (`undefined` = não veio). */
export interface AgentFields {
  instanceId?: string | undefined;
  name?: string | undefined;
  instructions?: string | undefined;
  schedule?: AgentSchedule | null | undefined;
  tools?: AgentTool[] | undefined;
  routing?: AgentRouting | null | undefined;
}

export interface AgentCreateInput extends AgentFields {
  instanceId: string;
  template: AgentTemplate;
}

export interface AgentUpdateInput extends AgentFields {
  enabled?: boolean | undefined;
}

const COMMON_KEYS = ['instance_id', 'name', 'instructions', 'schedule', 'tools', 'routing'];
const CREATE_KEYS = new Set([...COMMON_KEYS, 'template']);
const UPDATE_KEYS = new Set([...COMMON_KEYS, 'enabled']);

export function parseCreate(body: Record<string, unknown>): AgentCreateInput {
  rejectUnknown(body, CREATE_KEYS);
  if (body.instance_id === undefined) invalid('`instance_id` é obrigatório.', HINT_INSTANCE);
  if (body.template === undefined) {
    invalid('`template` é obrigatório.', `Use um destes: ${list(AGENT_TEMPLATE_IDS)}.`);
  }
  return {
    ...parseFields(body),
    instanceId: parseInstanceRef(body.instance_id),
    template: parseTemplate(body.template),
  };
}

export function parseUpdate(body: Record<string, unknown>): AgentUpdateInput {
  rejectUnknown(body, UPDATE_KEYS);
  if (Object.keys(body).length === 0) {
    invalid('Mande pelo menos um campo para mudar.', 'Ex.: {"enabled": true} liga o agente.');
  }
  const input: AgentUpdateInput = parseFields(body);
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') invalid('`enabled` precisa ser `true` ou `false`.');
    input.enabled = body.enabled;
  }
  return input;
}

function parseFields(body: Record<string, unknown>): AgentFields {
  const fields: AgentFields = {};
  if (body.instance_id !== undefined) fields.instanceId = parseInstanceRef(body.instance_id);
  if (body.name !== undefined) fields.name = parseName(body.name);
  if (body.instructions !== undefined) fields.instructions = parseInstructions(body.instructions);
  if (body.schedule !== undefined) fields.schedule = parseSchedule(body.schedule);
  if (body.tools !== undefined) fields.tools = parseTools(body.tools);
  if (body.routing !== undefined) fields.routing = parseRouting(body.routing);
  return fields;
}

const HINT_INSTANCE = 'Use o `id` de uma instância deste projeto, ex.: "inst_7Kx2...".';

/** O id público como veio; quem resolve (e responde 404/409) é o store. */
function parseInstanceRef(raw: unknown): string {
  if (typeof raw !== 'string' || !/^inst_[A-Za-z0-9]+$/.test(raw)) {
    invalid('`instance_id` precisa ser o id de uma instância (`inst_...`).', HINT_INSTANCE);
  }
  return raw;
}

function parseTemplate(raw: unknown): AgentTemplate {
  if (typeof raw !== 'string' || !(AGENT_TEMPLATE_IDS as string[]).includes(raw)) {
    invalid('`template` não é um modelo de agente.', `Use um destes: ${list(AGENT_TEMPLATE_IDS)}.`);
  }
  return raw as AgentTemplate;
}

function parseName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (name.length < 1 || [...name].length > MAX_AGENT_NAME_LENGTH) {
    invalid(`\`name\` precisa ter de 1 a ${MAX_AGENT_NAME_LENGTH} caracteres.`);
  }
  return name;
}

function parseInstructions(raw: unknown): string {
  if (typeof raw !== 'string') invalid('`instructions` precisa ser um texto.');
  const text = raw.trim();
  if (text.length > MAX_INSTRUCTIONS_LENGTH) {
    invalid(
      `\`instructions\` passa de ${MAX_INSTRUCTIONS_LENGTH} caracteres.`,
      'Mova o que é consulta para a base de conhecimento.',
    );
  }
  return text;
}

function parseTools(raw: unknown): AgentTool[] {
  if (!Array.isArray(raw))
    invalid('`tools` precisa ser uma lista.', `Itens possíveis: ${list(AGENT_TOOLS)}.`);
  const tools: AgentTool[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !(AGENT_TOOLS as string[]).includes(item)) {
      invalid(
        '`tools` tem um item que não é ferramenta do agente.',
        `Itens possíveis: ${list(AGENT_TOOLS)}.`,
      );
    }
    if (tools.includes(item as AgentTool)) invalid('`tools` repete uma ferramenta.');
    tools.push(item as AgentTool);
  }
  return tools;
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const END_RE = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;
const SCHEDULE_HINT =
  'Ex.: {"timezone": "America/Sao_Paulo", "windows": [{"days": ["mon","tue","wed","thu","fri"], "start": "08:00", "end": "19:00"}]}. `null` é o tempo todo.';

export function parseSchedule(raw: unknown): AgentSchedule | null {
  if (raw === null) return null;
  if (!isObject(raw)) invalid('`schedule` precisa ser um objeto ou `null`.', SCHEDULE_HINT);
  rejectUnknown(raw, new Set(['timezone', 'windows']), 'schedule.');
  const timezone = raw.timezone === undefined ? DEFAULT_TIMEZONE : raw.timezone;
  if (typeof timezone !== 'string' || timezone.length > 64 || !isTimeZone(timezone)) {
    invalid('`schedule.timezone` precisa ser um fuso IANA, ex.: "America/Sao_Paulo".');
  }
  const windows = raw.windows;
  if (!Array.isArray(windows) || windows.length < 1 || windows.length > MAX_SCHEDULE_WINDOWS) {
    invalid(
      `\`schedule.windows\` precisa ter de 1 a ${MAX_SCHEDULE_WINDOWS} faixas.`,
      SCHEDULE_HINT,
    );
  }
  return { timezone, windows: windows.map((w, i) => parseWindow(w, i)) };
}

function parseWindow(raw: unknown, index: number): AgentScheduleWindow {
  const at = `schedule.windows[${index}]`;
  if (!isObject(raw)) invalid(`\`${at}\` precisa ser um objeto.`, SCHEDULE_HINT);
  rejectUnknown(raw, new Set(['days', 'start', 'end']), `${at}.`);
  const days = raw.days;
  if (!Array.isArray(days) || days.length < 1 || days.length > 7) {
    invalid(`\`${at}.days\` precisa ter de 1 a 7 dias.`, `Dias: ${list(AgentWeekdayValues)}.`);
  }
  const seen: AgentWeekday[] = [];
  for (const day of days) {
    if (typeof day !== 'string' || !(AgentWeekdayValues as readonly string[]).includes(day)) {
      invalid(`\`${at}.days\` tem um dia inválido.`, `Dias: ${list(AgentWeekdayValues)}.`);
    }
    if (seen.includes(day as AgentWeekday)) invalid(`\`${at}.days\` repete um dia.`);
    seen.push(day as AgentWeekday);
  }
  const { start, end } = raw;
  if (typeof start !== 'string' || !TIME_RE.test(start)) {
    invalid(`\`${at}.start\` precisa ser HH:MM, ex.: "08:00".`);
  }
  if (typeof end !== 'string' || !END_RE.test(end)) {
    invalid(`\`${at}.end\` precisa ser HH:MM, ex.: "19:00".`);
  }
  if (minutes(end) <= minutes(start)) {
    invalid(
      `\`${at}.end\` precisa ser depois de \`start\`.`,
      'Para passar da meia-noite, use duas faixas.',
    );
  }
  return { days: seen, start, end };
}

function parseRouting(raw: unknown): AgentRouting | null {
  if (raw === null) return null;
  const hint =
    'Ex.: {"by": "topic", "topics": ["vendas"], "fallback": false}. `null` é atender sozinho.';
  if (!isObject(raw)) invalid('`routing` precisa ser um objeto ou `null`.', hint);
  rejectUnknown(raw, new Set(['by', 'topics', 'fallback']), 'routing.');
  if (raw.by !== 'schedule' && raw.by !== 'topic') {
    invalid('`routing.by` precisa ser `schedule` ou `topic`.', hint);
  }
  if (typeof raw.fallback !== 'boolean')
    invalid('`routing.fallback` precisa ser `true` ou `false`.', hint);
  const routing: AgentRouting = { by: raw.by, fallback: raw.fallback };
  if (raw.topics !== undefined) {
    if (!Array.isArray(raw.topics) || raw.topics.length > MAX_TOPICS) {
      invalid(`\`routing.topics\` precisa ser uma lista de até ${MAX_TOPICS} assuntos.`, hint);
    }
    const topics = raw.topics.map((t) => (typeof t === 'string' ? t.trim() : ''));
    if (topics.some((t) => t.length < 1 || [...t].length > MAX_TOPIC_LENGTH)) {
      invalid(
        `Cada assunto de \`routing.topics\` precisa ter de 1 a ${MAX_TOPIC_LENGTH} caracteres.`,
      );
    }
    routing.topics = topics;
  }
  if (routing.by === 'topic' && !routing.fallback && (routing.topics ?? []).length === 0) {
    invalid('Com `routing.by` = `topic`, mande os assuntos do agente em `routing.topics`.', hint);
  }
  if (routing.by === 'schedule' && routing.topics !== undefined) {
    invalid('`routing.topics` só vale com `routing.by` = `topic`.', hint);
  }
  return routing;
}

function rejectUnknown(body: Record<string, unknown>, allowed: Set<string>, prefix = ''): void {
  const extra = Object.keys(body).find((key) => !allowed.has(key));
  if (extra !== undefined) {
    invalid(
      `O campo \`${prefix}${extra.slice(0, 64)}\` não existe.`,
      `Campos aceitos: ${list([...allowed])}.`,
    );
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone });
    return true;
  } catch {
    return false;
  }
}

function minutes(hhmm: string): number {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

function list(values: readonly string[]): string {
  return values.map((v) => `\`${v}\``).join(', ');
}

function invalid(detail: string, hint?: string): never {
  throw new ApiError('validation_failed', { detail, ...(hint !== undefined && { hint }) });
}
