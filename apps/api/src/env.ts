import type { EmailEnv } from '@zapet/emails';
import type { AgentQueueMessage } from './agents/runtime/queue.js';
import type { WebhookQueueMessage } from './webhooks/queue.js';

// Bindings do Worker da API (wrangler.jsonc). Segredo nunca entra no código nem no
// wrangler.jsonc (D-110): tudo o que é opcional aqui chega por `wrangler secret put`.
//
// E-mail (`EmailEnv` do @zapet/emails): MILLIONSEND_API_KEY, MILLIONSEND_API_URL, EMAIL_FROM,
// EMAIL_REPLY_TO, EMAIL_APP_URL, EMAIL_MASCOT_URL, EMAIL_UNSUBSCRIBE_SECRET.

export interface Env extends EmailEnv {
  /** DSN do Sentry (secret). Sem ele, o Sentry fica desligado e valem só os logs da Cloudflare. */
  readonly SENTRY_DSN?: string;
  /**
   * Ids dos tenants internos da equipe, separados por vírgula (secret, D-109). Liga as flags em
   * modo `internal`, como a `instances.live` da F3-04.
   */
  readonly INTERNAL_TENANT_IDS?: string;
  /**
   * Ids das contas do piloto (secret, vírgula). Liga só as flags em modo `pilot`: conexão real,
   * operações e grupos. As flags `internal` (agente de IA) continuam fechadas para elas.
   */
  readonly PILOT_TENANT_IDS?: string;

  // Fornecedor do WhatsApp das instâncias de produção (F3-04, D-02, D-110). Todos secrets. Sem os
  // três obrigatórios, a produção responde `503 provider_unavailable` (o sandbox não usa).
  /** Chave da conta mestre no fornecedor (secret, obrigatório). */
  readonly WHATSMIAU_API_KEY?: string;
  /** URL https pública do `apps/ingress`, destino dos webhooks do fornecedor (obrigatório). */
  readonly WHATSMIAU_INGRESS_URL?: string;
  /** Segredo de 32+ caracteres que o ingress confere em toda entrega (secret, obrigatório). */
  readonly WHATSMIAU_INGRESS_SECRET?: string;
  /** Base da API do fornecedor (opcional; sem ele, o padrão do adapter). */
  readonly WHATSMIAU_API_URL?: string;
  /**
   * Token da rota interna `/_debug/sentry` (secret). Sem ele a rota responde 404. Serve só
   * para provar em produção que um erro chega ao Sentry com `request_id`.
   */
  readonly DEBUG_TOKEN?: string;
  /**
   * Token da rota interna `POST /_internal/pilot-plan` (secret). Grave só na hora de criar ou
   * mudar o plano de uma conta do piloto e apague depois: sem ele a rota responde 404.
   */
  readonly PILOT_ADMIN_TOKEN?: string;
  /** Metadados da versão publicada (binding `version_metadata`); vira o `release` do Sentry. */
  readonly CF_VERSION_METADATA?: { readonly id: string; readonly tag?: string };

  // Banco (D-56): Hyperdrive no Worker publicado; `DATABASE_URL` só fora dele (dev local, E2E).
  readonly HYPERDRIVE?: { readonly connectionString: string };
  readonly DATABASE_URL?: string;

  /** Sandbox das instâncias de teste (F2-06, D-26): Durable Object `SandboxInstance`. */
  readonly SANDBOX?: DurableObjectNamespace;
  /** `Idempotency-Key` e dedupe do envio (F2-08, D-47): Durable Object `IdempotencyStore`. */
  readonly IDEMPOTENCY?: DurableObjectNamespace;
  /** Rate limit (F2-09, D-49): Durable Object `RateLimiter`, um por balde. */
  readonly RATE_LIMIT?: DurableObjectNamespace;
  /** Inspetor ao vivo do painel (F2-12, D-27): Durable Object `LiveInspector`, um por projeto. */
  readonly LIVE_INSPECTOR?: DurableObjectNamespace;
  /** Login do CLI (F5-02, D-94): Durable Object `CliLogin`, um por código de confirmação. */
  readonly CLI_LOGIN?: DurableObjectNamespace;
  /**
   * Página do painel onde a pessoa confere o código do `npx zapet login` (configuração, não
   * segredo). Sem ela, `/cli` na primeira origem de `AUTH_TRUSTED_ORIGINS`.
   */
  readonly CLI_VERIFY_URL?: string;

  // Webhooks de saída (F2-10, D-24). Sem os dois, `/dashboard/webhooks` responde 404 e a fila
  // devolve as mensagens.
  /** Fila de entrega `zapet-webhook-deliveries` (produtor e consumidor no wrangler.jsonc). */
  readonly WEBHOOK_DELIVERIES?: Queue<WebhookQueueMessage>;
  /** Chave que cifra os segredos dos endpoints no banco, 32+ caracteres (secret). */
  readonly WEBHOOK_SECRETS_KEY?: string;

  // Agente de IA (F8-04, D-132, D-133). Sem a fila, o agente não responde; sem a chave ou o
  // modelo, a execução registra um aviso sem dado pessoal e não responde.
  /** Fila `zapet-agent-runs` (produtor e consumidor no wrangler.jsonc). */
  readonly AGENT_RUNS?: Queue<AgentQueueMessage>;
  /** Chave da API da Anthropic (secret). */
  readonly ANTHROPIC_API_KEY?: string;
  /** Id do modelo da linha Agentes (variável `vars` do wrangler.jsonc). */
  readonly AGENT_MODEL?: string;
  /** Id do modelo de ponta do degrau Agência: só variável/secret, nunca no código. */
  readonly AGENT_PREMIUM_MODEL?: string;
  /**
   * Chave que cifra os tokens das integrações do agente no banco (token do sistema do cliente,
   * refresh token da Google Agenda), 32+ caracteres (secret, F8-05). Sem ela, nada é guardado.
   * Rotação: várias chaves separadas por vírgula; a primeira cifra, todas abrem.
   * A Google Agenda usa o mesmo cliente OAuth do login (`GOOGLE_CLIENT_ID`/`SECRET`).
   */
  readonly AGENT_SECRETS_KEY?: string;

  /**
   * R2 `zapet-media` (F3-03): o consumidor da fila `zapet-ingress-events` lê dali os corpos de
   * webhook grandes demais para a fila (`ingress-payloads/`) e apaga depois de consumir. Na F3-07,
   * também os uploads de 24 h (`uploads/`) e a mídia recebida (`inbound-media/`), servidos por
   * URL assinada e apagados pelo Cron no fim do prazo.
   */
  readonly MEDIA_BUCKET?: R2Bucket;
  /**
   * Segredo das URLs assinadas da mídia, 32+ caracteres (secret, F3-07). Sem ele, `/v1/media`
   * responde 404 e o envio por `base64`/`media_id` fica indisponível. Trocar invalida as URLs já
   * entregues (o `GET /v1/media/{id}` dá uma nova).
   */
  readonly MEDIA_URL_SECRET?: string;
  /**
   * Origem das URLs assinadas (ex.: `https://media.zapet.dev`, ALINHAMENTO S6), apontada para
   * este Worker. Sem ela, a origem da requisição (`https://api.zapet.dev`).
   */
  readonly MEDIA_BASE_URL?: string;

  // Login do painel (F2-01, D-30, D-57, D-101). Sem os obrigatórios, `/auth/*` responde 404.
  /** Segredo do Better Auth, 32+ caracteres (secret, obrigatório). */
  readonly BETTER_AUTH_SECRET?: string;
  /** Secret do Cloudflare Turnstile (secret, obrigatório). */
  readonly TURNSTILE_SECRET_KEY?: string;
  /** Origem pública da API, ex.: `https://api.zapet.dev`. Sem ele, usa a origem da requisição. */
  readonly BETTER_AUTH_URL?: string;
  /** Origens do painel aceitas no login e nos redirects, separadas por vírgula. */
  readonly AUTH_TRUSTED_ORIGINS?: string;
  /**
   * Domínio do cookie de sessão antigo (ex.: `zapet.dev`), só para apagá-lo na transição para o
   * cookie host-only da API. Apagar o secret 30 dias depois do deploy.
   */
  readonly AUTH_COOKIE_DOMAIN?: string;
  /** OAuth do Google (secrets). Sem os dois, o Google fica desligado. */
  readonly GOOGLE_CLIENT_ID?: string;
  readonly GOOGLE_CLIENT_SECRET?: string;

  // MCP remoto (F5-03, D-94). Configuração, não segredo.
  /**
   * Página de autorização das ferramentas de IA (painel). Sem ela, `/autorizar` na primeira
   * origem de `AUTH_TRUSTED_ORIGINS` que não é a da API.
   */
  readonly MCP_AUTHORIZE_URL?: string;

  // Link de conexão (F3-05, D-14). Configuração, não segredo (mas por `wrangler secret put`, como
  // as origens do painel, para o deploy não sobrescrever).
  /** Origens da página de conexão que chamam `/connect/*` do navegador, separadas por vírgula. */
  readonly CONNECT_ORIGINS?: string;
  /** Origem pública da página, base da URL do link. Sem ela, `https://conectar.zapet.dev`. */
  readonly CONNECT_BASE_URL?: string;

  // Lista de espera do site (F1-03). Usa o `TURNSTILE_SECRET_KEY` e o banco acima.
  /** Origens do site que chamam `POST /v1/waitlist` do navegador, separadas por vírgula. */
  readonly SITE_ORIGINS?: string;
  /**
   * UUID do segmento "Zapet — lista de espera" no MillionSend (F1-04). Com `MILLIONSEND_API_KEY`
   * (chave `full_access`: contatos não aceitam `sending_access`), cada lead vira contato nele.
   * Sem os dois, o contato não é sincronizado; a lista no banco segue igual.
   */
  readonly MILLIONSEND_WAITLIST_SEGMENT_ID?: string;
  /** Limite por IP da lista de espera (binding `ratelimits` do wrangler.jsonc, não é secret). */
  readonly WAITLIST_RATE_LIMITER?: {
    limit(options: { key: string }): Promise<{ success: boolean }>;
  };
}
