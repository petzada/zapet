// Dados da Entrada que não dependem de tela: as duas perguntas (D-32), o que este navegador
// lembra (último jeito de entrar, respostas do 1º acesso) e as conferências de e-mail e telefone.

/** Validade do link mágico dita nos textos (entrada.html). */
export const MAGIC_LINK_MINUTES = 15;
/** Espera para pedir outro link ou outro código. */
export const RESEND_SECONDS = 60;
export const OTHER_MAX_LENGTH = 80;
export const CODE_LENGTH = 6;

export const BUILDING_OPTIONS = [
  { id: 'crm', title: 'CRM ou atendimento humano', hint: 'Inbox, histórico, vários atendentes' },
  { id: 'bot', title: 'Bot de atendimento', hint: 'Respostas automáticas e menus' },
  { id: 'notifications', title: 'Notificações', hint: 'Confirmação, lembrete, cobrança' },
  { id: 'ai_agent', title: 'Agente de IA', hint: 'Um agente que conversa sozinho' },
  { id: 'other', title: 'Outro', hint: 'Conte em uma linha' },
] as const;

export const TOOL_OPTIONS = [
  { id: 'lovable', title: 'Lovable' },
  { id: 'cursor', title: 'Cursor' },
  { id: 'bolt', title: 'Bolt' },
  { id: 'claude_code', title: 'Claude Code' },
  { id: 'n8n', title: 'n8n' },
  { id: 'own_code', title: 'Código próprio' },
] as const;

export type BuildingId = (typeof BUILDING_OPTIONS)[number]['id'];
export type ToolId = (typeof TOOL_OPTIONS)[number]['id'];

/** Respostas do 1º acesso. O Início (F2-22) lê daqui para montar o checklist. */
export interface OnboardingAnswers {
  readonly building: BuildingId;
  /** Só com `building: 'other'`. */
  readonly buildingOther?: string;
  readonly tool: ToolId;
}

export const ANSWERS_STORAGE_KEY = 'zapet-onboarding';
export const LAST_LOGIN_STORAGE_KEY = 'zapet-last-login';

export type LoginMethod = 'google' | 'email';

/** Último jeito de entrar neste navegador (entrada.html, quadro 02). */
export interface LastLogin {
  readonly method: LoginMethod;
  readonly email?: string;
}

function read(key: string): unknown {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // Storage bloqueado: vale só para esta página.
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export function getAnswers(): OnboardingAnswers | null {
  const saved = read(ANSWERS_STORAGE_KEY);
  if (!isRecord(saved)) return null;
  const building = BUILDING_OPTIONS.find((option) => option.id === saved.building)?.id;
  const tool = TOOL_OPTIONS.find((option) => option.id === saved.tool)?.id;
  if (!building || !tool) return null;
  return {
    building,
    tool,
    ...(typeof saved.buildingOther === 'string' && { buildingOther: saved.buildingOther }),
  };
}

export function saveAnswers(answers: OnboardingAnswers): void {
  write(ANSWERS_STORAGE_KEY, answers);
}

export function getLastLogin(): LastLogin | null {
  const saved = read(LAST_LOGIN_STORAGE_KEY);
  if (!isRecord(saved) || (saved.method !== 'google' && saved.method !== 'email')) return null;
  return {
    method: saved.method,
    ...(typeof saved.email === 'string' && { email: saved.email }),
  };
}

export function saveLastLogin(last: LastLogin): void {
  write(LAST_LOGIN_STORAGE_KEY, last);
}

/**
 * Domínios de e-mail temporário recusados no campo (sinal antiabuso, constante no código
 * pela regra 8 do PLANO). A lista é curta de propósito: o resto é barrado no servidor.
 */
export const DISPOSABLE_EMAIL_DOMAINS: readonly string[] = [
  '10minutemail.com',
  'guerrillamail.com',
  'mailinator.com',
  'sharklasers.com',
  'temp-mail.org',
  'tempmail.com',
  'throwawaymail.com',
  'trashmail.com',
  'yopmail.com',
];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_EMAIL_LENGTH = 320;

/** Texto do erro do campo de e-mail, ou `null` quando o endereço serve. */
export function emailProblem(value: string): string | null {
  const email = value.trim().toLowerCase();
  if (!email) return 'Digite seu e-mail para receber o link.';
  const at = email.indexOf('@');
  if (at < 1 || /\s/.test(email) || email.length > MAX_EMAIL_LENGTH) {
    return 'Esse e-mail não parece completo. Confira o endereço, com o @.';
  }
  const domain = email.slice(at + 1);
  if (!EMAIL.test(email)) {
    return domain.includes('.') && !domain.endsWith('.')
      ? 'Esse e-mail não parece completo. Confira o endereço, com o @.'
      : 'Falta o final do endereço, por exemplo .com.br.';
  }
  if (DISPOSABLE_EMAIL_DOMAINS.some((item) => domain === item || domain.endsWith(`.${item}`))) {
    return 'Esse endereço é temporário. Use um e-mail que você vai continuar lendo: é por ele que avisamos sobre cobrança e número caído.';
  }
  return null;
}

export const onlyDigits = (value: string): string => value.replace(/\D/g, '');

/** Número nacional (DDD + telefone) a partir do que a pessoa digitou ou colou. */
export function nationalDigits(value: string): string {
  let digits = onlyDigits(value);
  if (digits.length > 11 && digits.startsWith('55')) digits = digits.slice(2);
  return digits.slice(0, 11);
}

/** `(11) 98765-4321` enquanto digita. */
export function formatPhone(digits: string): string {
  if (digits.length <= 2) return digits.length ? `(${digits}` : '';
  const ddd = digits.slice(0, 2);
  const rest = digits.slice(2);
  if (rest.length <= 4) return `(${ddd}) ${rest}`;
  const cut = rest.length > 8 ? 5 : 4;
  return `(${ddd}) ${rest.slice(0, cut)}-${rest.slice(cut)}`;
}

/** `+55 11 98765-4321`, para mostrar o número já enviado. */
export function displayPhone(digits: string): string {
  return `+55 ${formatPhone(digits).replace(/[()]/g, '')}`;
}

export function phoneProblem(digits: string): string | null {
  if (digits.length < 10) return 'Digite o número com DDD, por exemplo (11) 98765-4321.';
  if (digits.length === 10) return 'Este número parece um fixo. Use o celular, com o 9 na frente.';
  if (digits[2] !== '9') return 'Celular começa com 9 depois do DDD. Confira o número.';
  return null;
}

/** `0:45`, `14:32`. */
export function clock(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
}

/** "4 minutos", "1 minuto", "30 segundos": a espera em linguagem de gente. */
export function humanWait(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.ceil(seconds))} segundos`;
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? '1 minuto' : `${minutes} minutos`;
}
