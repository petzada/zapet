// Bindings do Worker de entrada (wrangler.jsonc). Segredo nunca entra no código nem no
// wrangler.jsonc (D-110): o que é secret chega por `wrangler secret put`.
import type { IngressEvent, MediaJob } from './ingress-event.js';

export interface Env {
  /**
   * Segredo que o fornecedor repete no header `x-zapet-ingress-secret` em toda entrega
   * (D-122.2). O mesmo valor do `WHATSMIAU_INGRESS_SECRET` do Worker da API, que o grava em
   * `webhook.headers` ao criar a instância. Sem ele, o ingress recusa tudo com 500.
   */
  readonly WHATSMIAU_INGRESS_SECRET?: string;
  /** DSN do Sentry (secret). Sem ele, o Sentry fica desligado e valem só os Workers Logs. */
  readonly SENTRY_DSN?: string;
  /** Metadados da versão publicada (binding `version_metadata`); vira o `release` do Sentry. */
  readonly CF_VERSION_METADATA?: { readonly id: string; readonly tag?: string };

  /** Fila dos eventos recebidos (produtor). Quem consome é a API (F3-03). */
  readonly INGRESS_EVENTS: Queue<IngressEvent>;
  /** Fila das cópias de mídia (produtor e consumidor: este Worker). */
  readonly INGRESS_MEDIA: Queue<MediaJob>;
  /** Bucket da mídia recebida e dos corpos grandes demais para a fila. */
  readonly MEDIA_BUCKET: R2Bucket;
  /** Durable Object por instância que vigia o silêncio anormal (D-93.8). */
  readonly INSTANCE_ACTIVITY: DurableObjectNamespace;
}

/** Lê um secret opcional: vazio ou só espaços conta como ausente. */
export function secret(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}
