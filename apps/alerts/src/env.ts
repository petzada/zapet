// Bindings do Worker de alertas (wrangler.jsonc). Segredo nunca entra no código nem no
// wrangler.jsonc (D-110): tudo chega por `wrangler secret put`. Sem um secret, a parte que
// depende dele fica desligada e o Worker diz isso no log, sem quebrar o resto.

import type { HealthMonitor } from './monitor-do.js';

export interface Env {
  /** Vigia da API e do banco: Durable Object `HealthMonitor`, um só (nome fixo). */
  readonly HEALTH_MONITOR?: DurableObjectNamespace<HealthMonitor>;
  /**
   * Client Secret da integração interna do Sentry que chama o webhook. Assina o corpo em
   * HMAC-SHA256 (`Sentry-Hook-Signature`). Sem ele, `POST /webhooks/sentry` responde 503.
   */
  readonly SENTRY_WEBHOOK_SECRET?: string;
  /** Token do bot do Telegram (#88). Sem ele (ou sem o chat), nenhum alerta é repassado. */
  readonly TELEGRAM_BOT_TOKEN?: string;
  /** Id do chat que recebe os alertas críticos (#88). */
  readonly TELEGRAM_CHAT_ID?: string;
  /** Slug da organização no Sentry, para o resumo diário ler as issues novas. */
  readonly SENTRY_ORG?: string;
  /** Token da API do Sentry com escopo `event:read` (só leitura), para o resumo diário. */
  readonly SENTRY_API_TOKEN?: string;
  /** Chave `sending_access` do MillionSend (D-96), para o resumo diário e a reserva do vigia. */
  readonly MILLIONSEND_API_KEY?: string;
  /** Destinatário do resumo diário e da reserva do vigia (e-mail do fundador). */
  readonly ALERTS_EMAIL_TO?: string;
}

/** Lê um secret opcional: vazio ou só espaços conta como ausente. */
export function secret(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}
