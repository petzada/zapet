// Login do CLI (F5-02, D-94): códigos e o que viaja entre o Worker e o Durable Object `CliLogin`.
//
// - Código de confirmação (`user_code`): 8 letras de 20 consoantes (≈ 34,6 bits), mostrado como
//   `WDJB-MJHT`. É o que a pessoa confere no navegador e também o nome do DO do pedido
//   (`cli-login:<código>`): um pedido por código, sem tabela no banco.
// - Segredo do CLI (`device_code`): `zpcli_<código>_<40 base62>` (≈ 238 bits). Carrega o código
//   para o Worker achar o DO; o DO guarda só o SHA-256 dele. Nunca vai para log.
// - O pedido vale `CLI_LOGIN_TTL_SECONDS`; depois de entregue ao CLI, não serve mais (uso único).
import {
  CLI_DEVICE_NAME_MAX_LENGTH,
  CLI_USER_CODE_ALPHABET,
  CLI_USER_CODE_LENGTH,
  type CliMode,
} from '@zapet/contracts';
import { randomBase62 } from '../keys/token.js';

/** Origem fictícia das requisições internas ao DO (só o path importa). */
export const CLI_LOGIN_ORIGIN = 'https://cli-login.internal';

/** Perguntas com o segredo errado para o mesmo código antes de o pedido ser invalidado. */
export const MAX_DEVICE_CODE_FAILURES = 5;
/** O DO apaga o pedido 1 h depois de vencer (o painel ainda mostra "Este pedido expirou"). */
export const CLI_LOGIN_CLEANUP_MS = 60 * 60 * 1_000;

const DEVICE_CODE_PREFIX = 'zpcli_';
const DEVICE_SECRET_LENGTH = 40;
/** Maior múltiplo de 20 que cabe num byte: acima dele o byte é descartado (sem viés). */
const UNBIASED_LIMIT = 240;
const USER_CODE_RE = new RegExp(`^[${CLI_USER_CODE_ALPHABET}]{${CLI_USER_CODE_LENGTH}}$`);
const DEVICE_CODE_RE = new RegExp(
  `^${DEVICE_CODE_PREFIX}([${CLI_USER_CODE_ALPHABET}]{${CLI_USER_CODE_LENGTH}})_[0-9A-Za-z]{${DEVICE_SECRET_LENGTH}}$`,
);

/** Código novo, sem hífen (`WDJBMJHT`). */
export function generateUserCode(): string {
  let out = '';
  while (out.length < CLI_USER_CODE_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(CLI_USER_CODE_LENGTH * 2))) {
      if (byte >= UNBIASED_LIMIT) continue;
      out += CLI_USER_CODE_ALPHABET[byte % CLI_USER_CODE_ALPHABET.length];
      if (out.length === CLI_USER_CODE_LENGTH) break;
    }
  }
  return out;
}

/** `WDJBMJHT` → `WDJB-MJHT`, como a pessoa vê. */
export function displayUserCode(code: string): string {
  const half = CLI_USER_CODE_LENGTH / 2;
  return `${code.slice(0, half)}-${code.slice(half)}`;
}

/**
 * O que a pessoa digitou (ou o path do painel) → código sem hífen, ou `null` se não tem o
 * formato. Aceita minúsculas, espaços e hífen.
 */
export function normalizeUserCode(raw: string | null | undefined): string | null {
  const code = (raw ?? '').toUpperCase().replace(/[\s-]/g, '');
  return USER_CODE_RE.test(code) ? code : null;
}

/** Segredo do CLI para um código. */
export function generateDeviceCode(userCode: string): string {
  return `${DEVICE_CODE_PREFIX}${userCode}_${randomBase62(DEVICE_SECRET_LENGTH)}`;
}

/** Código de dentro do segredo do CLI, ou `null` se o texto não tem o formato. */
export function userCodeOfDeviceCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return DEVICE_CODE_RE.exec(raw)?.[1] ?? null;
}

/** SHA-256 em hex minúsculo (o DO guarda só isto do segredo do CLI). */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  let hex = '';
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/**
 * Nome do aparelho mandado pelo CLI: sem caractere de controle, espaços juntos, até 60
 * caracteres. Vazio ou inválido vira `null`.
 */
export function cleanDeviceName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const visible = [...raw].filter((ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return code >= 0x20 && code !== 0x7f;
  });
  const name = visible.join('').trim().replace(/\s+/g, ' ');
  return name ? [...name].slice(0, CLI_DEVICE_NAME_MAX_LENGTH).join('') : null;
}

/** Texto curto vindo de header ou de `request.cf`: só visível, até `max` caracteres. */
export function cleanShortText(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const text = [...raw]
    .filter((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      return code >= 0x20 && code !== 0x7f;
    })
    .join('')
    .trim();
  return text ? [...text].slice(0, max).join('') : null;
}

/** Nome do DO de um pedido. */
export function cliLoginObjectName(userCode: string): string {
  return `cli-login:${userCode}`;
}

/** O que a autorização do painel grava no pedido: a key nasce só quando o CLI busca. */
export interface CliGrant {
  readonly tenantId: string;
  /** Uuid interno do projeto. */
  readonly projectId: string;
  readonly mode: CliMode;
  readonly email: string;
  /**
   * Membro que aprovou (`public.users.id`, F7-02): a key do CLI fica presa a ele e cai quando ele
   * sai do time. Opcional só para pedidos aprovados antes desta versão.
   */
  readonly userId?: string;
}

/** Situação do pedido vista de fora (o CLI e o painel). */
export type CliLoginViewStatus = 'pending' | 'approved' | 'denied' | 'expired';

/** De onde veio o pedido (mostrado no painel contra phishing do código). */
export interface CliLoginOrigin {
  readonly ip: string | null;
  readonly country: string | null;
  readonly city: string | null;
}

export interface CliLoginView {
  readonly status: CliLoginViewStatus;
  readonly deviceName: string | null;
  readonly origin: CliLoginOrigin;
  readonly createdAt: number;
  readonly expiresAt: number;
}

/** Resposta do `/poll` do DO. */
export type CliPollResult =
  | { readonly status: 'not_found' }
  | { readonly status: 'pending' }
  | { readonly status: 'slow_down'; readonly retryAfter: number }
  | { readonly status: 'denied' }
  | { readonly status: 'expired' }
  | {
      readonly status: 'approved';
      readonly grant: CliGrant;
      readonly deviceName: string | null;
    };

/** O que o código usa do binding `CLI_LOGIN` (e o fake dos testes). */
export interface CliLoginNamespace {
  idFromName(name: string): unknown;
  get(id: never): { fetch(request: Request): Promise<Response> };
}

export function cliLoginStub(
  namespace: CliLoginNamespace,
  userCode: string,
): { fetch(request: Request): Promise<Response> } {
  return namespace.get(namespace.idFromName(cliLoginObjectName(userCode)) as never);
}
