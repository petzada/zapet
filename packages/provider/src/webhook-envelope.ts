// Leitura mínima do envelope do webhook do fornecedor (`fornecedores/wm-webhooks.md` §3 e §4),
// para o Worker de entrada (apps/ingress). Mora aqui porque só este pacote conhece o formato do
// WhatsMiau (D-02, PLANO §1.2 regra 2). O ingress só precisa de três coisas para rotear: o nome
// do evento, a instância e as URLs de mídia a copiar (W12). O resto do corpo segue opaco para a
// fila; quem traduz para os eventos Zapet é a F3-03.
// Nada daqui vai para log: o corpo pode ter texto de mensagem e telefone (D-40).

export type WebhookConnectionSignal = 'open' | 'close';

export interface WebhookMediaRef {
  readonly url: string;
  readonly mimeType?: string;
}

export interface WebhookEnvelope {
  readonly event: string;
  readonly instanceRef: string;
  /** Estado da conexão, só em `connection.update`. */
  readonly connection?: WebhookConnectionSignal;
  readonly media: readonly WebhookMediaRef[];
}

/** Nome de evento: `messages.upsert`, `group-participants.update`, `call`... */
const EVENT_NAME = /^[a-z][a-z0-9._-]{0,63}$/i;
/** Ref da instância: vai em chave do R2 e nome de Durable Object; o Zapet cria `zp_<ulid>`. */
const INSTANCE_REF = /^[A-Za-z0-9_-]{1,128}$/;
/**
 * Nos eventos, o fornecedor acrescenta um sufixo ao nome que o Zapet criou (visto em produção:
 * `zp_<ulid>_df138d13`), mas a API dele e o nosso banco usam só `zp_<ulid>`.
 */
const SUFFIXED_REF = /^(zp_[0-7][0-9A-HJKMNP-TV-Z]{25})_[A-Za-z0-9]+$/;
/** Teto de mídias copiadas por evento (um lote de `messages.set` pode trazer muitas). */
export const WEBHOOK_MAX_MEDIA_PER_EVENT = 50;

/** Lê o envelope; `null` se faltar `event` ou `instance` válidos. */
export function readWebhookEnvelope(payload: unknown): WebhookEnvelope | null {
  if (!isRecord(payload)) return null;
  const { event, instance, data } = payload;
  if (typeof event !== 'string' || !EVENT_NAME.test(event)) return null;
  if (typeof instance !== 'string' || !INSTANCE_REF.test(instance)) return null;

  const connection = event === 'connection.update' ? connectionOf(data) : undefined;
  return {
    event,
    instanceRef: SUFFIXED_REF.exec(instance)?.[1] ?? instance,
    ...(connection && { connection }),
    media: mediaOf(event, data),
  };
}

function connectionOf(data: unknown): WebhookConnectionSignal | undefined {
  if (!isRecord(data)) return undefined;
  return data.state === 'open' || data.state === 'close' ? data.state : undefined;
}

function mediaOf(event: string, data: unknown): WebhookMediaRef[] {
  // `mediaUrl` chega dentro de `data.message` (`messages.upsert`) e em cada item do lote de
  // `messages.set`, que segue o mesmo formato (§4.1, §4.5).
  let messages: unknown[];
  if (event === 'messages.upsert') messages = [data];
  else if (event === 'messages.set' && Array.isArray(data)) messages = data;
  else return [];

  const refs: WebhookMediaRef[] = [];
  for (const item of messages) {
    if (refs.length >= WEBHOOK_MAX_MEDIA_PER_EVENT) break;
    if (!isRecord(item) || !isRecord(item.message)) continue;
    const url = item.message.mediaUrl;
    if (typeof url !== 'string' || !isHttpsUrl(url)) continue;
    const mimeType = mimeTypeOf(item.message);
    refs.push(mimeType ? { url, mimeType } : { url });
  }
  return refs;
}

/** O `mimetype` vem no objeto do tipo da mensagem (`imageMessage`, `audioMessage`...). */
function mimeTypeOf(message: Record<string, unknown>): string | undefined {
  for (const value of Object.values(message)) {
    if (isRecord(value) && typeof value.mimetype === 'string' && value.mimetype.length <= 255) {
      return value.mimetype;
    }
  }
  return undefined;
}

function isHttpsUrl(value: string): boolean {
  if (value.length > 2048) return false;
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
