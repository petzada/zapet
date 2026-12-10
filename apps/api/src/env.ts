// Bindings do Worker da API (wrangler.jsonc). Segredo nunca entra no código nem no
// wrangler.jsonc (D-110): tudo o que é opcional aqui chega por `wrangler secret put`.

export interface Env {
  /** DSN do Sentry (secret). Sem ele, o Sentry fica desligado e valem só os logs da Cloudflare. */
  readonly SENTRY_DSN?: string;
  /** Ids dos tenants internos da equipe, separados por vírgula (secret, D-109). */
  readonly INTERNAL_TENANT_IDS?: string;
  /**
   * Token da rota interna `/_debug/sentry` (secret). Sem ele a rota responde 404. Serve só
   * para provar em produção que um erro chega ao Sentry com `request_id`.
   */
  readonly DEBUG_TOKEN?: string;
  /** Metadados da versão publicada (binding `version_metadata`); vira o `release` do Sentry. */
  readonly CF_VERSION_METADATA?: { readonly id: string; readonly tag?: string };
}
