-- 0006_webhooks: webhooks de saída (F2-10, D-24, D-80, D-93.6, D-93.17).
--
-- Um endpoint por projeto e modo (D-80). O segredo da assinatura HMAC precisa voltar em claro
-- para assinar cada entrega, então não pode ser hash: fica cifrado pela aplicação (AES-GCM com
-- a chave do secret `WEBHOOK_SECRETS_KEY` do Worker) e o banco só vê o texto cifrado.
--
-- As entregas ficam em `webhook_deliveries`, particionada por mês do evento (D-56): a retenção
-- de 30 dias (D-93.17) vira `DROP PARTITION`. Aqui nasce só a partição padrão; as partições
-- mensais e o expurgo chegam com o log de entregas (F2-11).

CREATE TABLE public.webhook_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('live', 'test')),
  url text NOT NULL CHECK (url LIKE 'https://%' AND length(url) <= 2048),
  -- `v1:<iv base64>:<cifrado base64>`. Nunca o segredo em claro.
  secret_ciphertext text NOT NULL CHECK (secret_ciphertext LIKE 'v1:%'),
  -- Começo visível do segredo (`whsec_xxxx`), para reconhecer no painel.
  secret_prefix text NOT NULL CHECK (secret_prefix LIKE 'whsec\_%'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  -- Pausa automática depois de falhas contínuas (D-24) ou manual pelo painel.
  paused_at timestamptz,
  pause_reason text CHECK (pause_reason IN ('failing', 'manual')),
  last_success_at timestamptz,
  last_failure_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  CHECK ((status = 'paused') = (paused_at IS NOT NULL AND pause_reason IS NOT NULL)),
  FOREIGN KEY (project_id, tenant_id) REFERENCES public.projects (id, tenant_id) ON DELETE CASCADE
);
-- Um endpoint por projeto e modo (D-80).
CREATE UNIQUE INDEX webhook_endpoints_project_mode_key
  ON public.webhook_endpoints (tenant_id, project_id, mode);

CREATE TRIGGER webhook_endpoints_project_immutable BEFORE UPDATE OF project_id
  ON public.webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION app.forbid_project_change();

-- Uma linha por (endpoint, evento): o mesmo evento nunca é enfileirado duas vezes para o mesmo
-- endpoint. A chave de partição é a data do evento, que nunca muda para o mesmo `event_id`.
CREATE TABLE public.webhook_deliveries (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  endpoint_id uuid NOT NULL,
  event_id text NOT NULL CHECK (event_id ~ '^evt_[A-Za-z0-9]+$'),
  event_type text NOT NULL CHECK (length(event_type) BETWEEN 1 AND 100),
  event_created_at timestamptz NOT NULL,
  -- Envelope público do evento (D-93.6). `json`, não `jsonb`: guarda o texto como veio, na
  -- ordem do envelope, e o corpo enviado é sempre o mesmo em todas as tentativas.
  payload json NOT NULL,
  -- pending: na fila; sending: tentativa em curso; succeeded: 2xx; failed: esgotou as
  -- tentativas; paused: chegou com o endpoint pausado (backlog, D-93.9).
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'succeeded', 'failed', 'paused')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8),
  claimed_at timestamptz,
  next_attempt_at timestamptz,
  -- Resultado da última tentativa: status HTTP do cliente, latência, motivo da falha (código
  -- curto, nunca texto de exceção) e o começo do corpo da resposta do cliente.
  last_status_code integer,
  last_latency_ms integer,
  last_error text CHECK (last_error IN ('timeout', 'network', 'http_status', 'redirect', 'blocked_url')),
  last_response_body text CHECK (length(last_response_body) <= 1024),
  last_attempt_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, event_created_at),
  UNIQUE (endpoint_id, event_id, event_created_at),
  FOREIGN KEY (endpoint_id, tenant_id)
    REFERENCES public.webhook_endpoints (id, tenant_id) ON DELETE CASCADE
) PARTITION BY RANGE (event_created_at);

CREATE TABLE public.webhook_deliveries_default PARTITION OF public.webhook_deliveries DEFAULT;

CREATE INDEX webhook_deliveries_tenant_endpoint_idx
  ON public.webhook_deliveries (tenant_id, endpoint_id, created_at DESC);

ALTER TABLE public.webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_deliveries_default ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.webhook_endpoints
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.webhook_deliveries
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.webhook_deliveries_default
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.webhook_endpoints, public.webhook_deliveries
  TO zapet_app;
