// Preferências de aviso (D-83): número desconectado, webhook pausado e exportação pronta vêm
// ligados por padrão; a pessoa desliga em Perfil → Notificações ou pelo link do rodapé.
// E-mails de conta (link mágico, boas-vindas) e de pagamento (teste, recibo, régua) não desligam.
//
// O link "Desligar avisos de …" abre uma página sem login (DESIGN.md: descadastro pelo e-mail,
// com Desfazer). Ele leva um token assinado com HMAC-SHA256 (`EMAIL_UNSUBSCRIBE_SECRET`): só
// desliga aquele aviso daquela pessoa e não expira (link de descadastro precisa continuar valendo).

import { type EmailConfig, panelPaths, panelUrl } from './config.js';

export const noticeKinds = ['instance_disconnected', 'webhook_paused', 'export_ready'] as const;
export type NoticeKind = (typeof noticeKinds)[number];

/** Como o aviso aparece no rodapé ("Desligar avisos de …") e na tela de Notificações. */
export const noticeLabels: Record<NoticeKind, string> = {
  instance_disconnected: 'número desconectado',
  webhook_paused: 'webhook pausado',
  export_ready: 'exportação pronta',
};

/** Escolha da pessoa por aviso. Ausente vale ligado (D-83). */
export type NoticePreferences = Partial<Record<NoticeKind, boolean>>;

export function isNoticeKind(value: unknown): value is NoticeKind {
  return typeof value === 'string' && (noticeKinds as readonly string[]).includes(value);
}

export function noticeEnabled(
  preferences: NoticePreferences | undefined,
  kind: NoticeKind,
): boolean {
  return preferences?.[kind] !== false;
}

// ------------------------------------------------------------------------------------------------
// Token do "Desligar avisos"
// ------------------------------------------------------------------------------------------------

export const UNSUBSCRIBE_SECRET_MIN_LENGTH = 32;
const TOKEN_VERSION = 1;

export interface UnsubscribeClaim {
  /** Id do usuário (não o e-mail: o token vai na URL). */
  readonly userId: string;
  readonly kind: NoticeKind;
}

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  try {
    const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  if (secret.length < UNSUBSCRIBE_SECRET_MIN_LENGTH) {
    throw new RangeError(
      `EMAIL_UNSUBSCRIBE_SECRET precisa de ${UNSUBSCRIBE_SECRET_MIN_LENGTH}+ caracteres`,
    );
  }
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function createUnsubscribeToken(
  secret: string,
  claim: UnsubscribeClaim,
): Promise<string> {
  if (!claim.userId) throw new RangeError('userId vazio');
  const payload = base64url(
    encoder.encode(JSON.stringify({ v: TOKEN_VERSION, u: claim.userId, k: claim.kind })),
  );
  const key = await hmacKey(secret);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload)));
  return `${payload}.${base64url(signature)}`;
}

/** Devolve o pedido assinado, ou `null` se o token foi alterado ou não é deste segredo. */
export async function verifyUnsubscribeToken(
  secret: string,
  token: string,
): Promise<UnsubscribeClaim | null> {
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  const sig = fromBase64url(signature);
  if (!sig) return null;
  const key = await hmacKey(secret);
  const ok = await crypto.subtle.verify('HMAC', key, sig, encoder.encode(payload));
  if (!ok) return null;
  const raw = fromBase64url(payload);
  if (!raw) return null;
  try {
    const body = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
    if (body.v !== TOKEN_VERSION || typeof body.u !== 'string' || !body.u) return null;
    if (!isNoticeKind(body.k)) return null;
    return { userId: body.u, kind: body.k };
  } catch {
    return null;
  }
}

/** URL da página sem login que desliga o aviso. */
export function unsubscribeUrl(config: EmailConfig, token: string): string {
  return `${panelUrl(config, panelPaths.desligarAviso)}?t=${encodeURIComponent(token)}`;
}
