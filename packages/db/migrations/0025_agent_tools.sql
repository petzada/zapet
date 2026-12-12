-- 0025_agent_tools: ferramentas do agente de IA (F8-05, D-135, D-138, D-37).
--
-- O LLM pede, o servidor decide (D-37): estas tabelas guardam só o que o servidor usa para
-- decidir e executar cada ferramenta. Que degrau libera cada uma vem de `@zapet/pricing`, nunca
-- do banco.
--
-- - `agent_knowledge_documents` e `agent_knowledge_chunks`: base de conhecimento do agente
--   (texto colado ou arquivo de texto). O documento é cortado em trechos na gravação; a busca é
--   por texto (`tsvector` em português, sem serviço pago), sempre filtrada por tenant e agente.
--   Os limites de tamanho (por documento, por agente, quantidade) ficam no código.
-- - `agent_integrations`: configuração por agente das ferramentas que falam com fora ou que
--   precisam de lista fechada: `customer_api` (URL do sistema do cliente, descrição e schema da
--   resposta), `google_calendar` (agenda, fuso, duração e horário) e `labels` (etiquetas que o
--   agente pode usar). Segredo de terceiro (token do sistema do cliente, refresh token do Google)
--   fica só cifrado pela aplicação (AES-GCM, chave HKDF do secret `AGENT_SECRETS_KEY` do Worker,
--   amarrado a tenant, agente e tipo); o banco nunca vê o valor em claro.
-- - `agent_leads`: o contato salvo pelo agente (`save_lead`) e as etiquetas da conversa
--   (`labels`), um por conversa do número. É dado do cliente do Zapet: sai junto quando a
--   conversa é apagada pela LGPD (inbox/lgpd.ts) e quando o número é excluído.
--
-- Nenhuma coluna vai para log (D-40). A base de conhecimento é texto do cliente, não de contato.
--
-- Reversão manual:
--   DROP TABLE public.agent_leads, public.agent_integrations, public.agent_knowledge_chunks,
--     public.agent_knowledge_documents;

CREATE TABLE public.agent_knowledge_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  source text NOT NULL CHECK (source IN ('text', 'file')),
  filename text CHECK (length(filename) BETWEEN 1 AND 200),
  -- Tamanho do texto, em caracteres (o limite por agente soma esta coluna).
  characters integer NOT NULL CHECK (characters > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id),
  CHECK ((source = 'file') = (filename IS NOT NULL)),
  FOREIGN KEY (agent_id) REFERENCES public.agents (id) ON DELETE CASCADE
);
CREATE INDEX agent_knowledge_documents_agent_idx
  ON public.agent_knowledge_documents (tenant_id, agent_id, created_at DESC, id DESC);

CREATE TABLE public.agent_knowledge_chunks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  document_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  content text NOT NULL CHECK (length(content) BETWEEN 1 AND 4000),
  -- Busca em português: título do documento + trecho, com stemming.
  search tsvector NOT NULL,
  UNIQUE (document_id, position),
  FOREIGN KEY (document_id, tenant_id)
    REFERENCES public.agent_knowledge_documents (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX agent_knowledge_chunks_search_idx
  ON public.agent_knowledge_chunks USING gin (search);
CREATE INDEX agent_knowledge_chunks_agent_idx
  ON public.agent_knowledge_chunks (tenant_id, agent_id);

CREATE TABLE public.agent_integrations (
  tenant_id uuid NOT NULL,
  agent_id uuid NOT NULL REFERENCES public.agents (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('customer_api', 'google_calendar', 'labels')),
  -- Configuração validada na API (sem segredo): URL, descrição, schema, agenda, etiquetas.
  config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  -- `v1:<id da chave>:<iv base64>:<cifrado base64>` (id da chave para rotação). Nunca em claro.
  secret_ciphertext text CHECK (secret_ciphertext LIKE 'v1:%'),
  -- Google Agenda: `pending` até o OAuth voltar; `connected` com o refresh token cifrado.
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('pending', 'connected')),
  -- Uso único do `state` do OAuth (só em `pending`).
  oauth_nonce text CHECK (length(oauth_nonce) BETWEEN 16 AND 64),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, kind),
  CHECK (status = 'connected' OR (kind = 'google_calendar' AND oauth_nonce IS NOT NULL))
);
CREATE INDEX agent_integrations_tenant_idx ON public.agent_integrations (tenant_id);

CREATE TABLE public.agent_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  instance_id uuid NOT NULL,
  chat_id text NOT NULL CHECK (chat_id ~ '^chat_[A-Za-z0-9]{22}$'),
  -- Último agente que salvou; excluído, o lead fica (é do cliente).
  agent_id uuid REFERENCES public.agents (id) ON DELETE SET NULL,
  name text CHECK (length(name) <= 200),
  email text CHECK (length(email) <= 320),
  interest text CHECK (length(interest) <= 500),
  notes text CHECK (length(notes) <= 2000),
  labels text[] NOT NULL DEFAULT '{}' CHECK (cardinality(labels) <= 20),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (instance_id, chat_id),
  FOREIGN KEY (instance_id, tenant_id) REFERENCES public.instances (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX agent_leads_agent_idx
  ON public.agent_leads (tenant_id, agent_id, created_at DESC, id DESC);

ALTER TABLE public.agent_knowledge_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_knowledge_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_leads ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.agent_knowledge_documents
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.agent_knowledge_chunks
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.agent_integrations
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.agent_leads
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

GRANT SELECT, INSERT, DELETE ON public.agent_knowledge_documents TO zapet_app;
GRANT SELECT, INSERT, DELETE ON public.agent_knowledge_chunks TO zapet_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_integrations TO zapet_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_leads TO zapet_app;
