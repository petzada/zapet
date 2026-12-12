-- 0019_agents: cadastro do agente de IA da linha Agentes (F8-03, D-132, D-135, D-137, D-138).
--
-- Um agente é do projeto e do modo da key que o criou e responde num número (`instance_id`).
-- Guarda só a configuração: modelo de partida (`template`), instruções, horário, ferramentas
-- ligadas e o roteamento entre agentes do mesmo número (Agentes 3+). Quem executa é a F8-04.
--
-- Limites do degrau (agente sim ou não, agentes por número, ferramentas, roteamento) vêm de
-- `@zapet/pricing` e são conferidos no servidor, com a assinatura travada; o banco não repete
-- nenhum número de plano.
--
-- Estados (`status`):
--   - `draft`: nasceu desligado e nunca foi ligado (o painel diz "Rascunho");
--   - `enabled` / `disabled`: ligado ou desligado por quem usa;
--   - `kept`: desligado pelo plano (D-137): a conta voltou para o API (ou desceu para um degrau
--     com menos agentes por número). A configuração fica inteira; `kept_at` diz desde quando.
--
-- `instance_id` vira `NULL` se o número for excluído: o agente fica guardado, sem responder (a API
-- só liga agente com número; sem número, a execução da F8-04 não tem onde responder).
-- Nenhuma coluna guarda conteúdo de mensagem nem telefone (D-40). As instruções são texto do
-- cliente: nunca vão para log.
--
-- Reversão manual: DROP TABLE public.agents;
CREATE TABLE public.agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('live', 'test')),
  instance_id uuid,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  template text NOT NULL
    CHECK (template IN ('support', 'scheduling', 'reminders', 'lead_qualification', 'post_sale', 'blank')),
  instructions text NOT NULL DEFAULT '' CHECK (length(instructions) <= 20000),
  -- Janelas da semana em que responde (`{timezone, windows: [{days, start, end}]}`); `NULL` é o
  -- tempo todo. O formato é validado na API.
  schedule jsonb CHECK (schedule IS NULL OR jsonb_typeof(schedule) = 'object'),
  tools text[] NOT NULL DEFAULT '{}'
    CHECK (tools <@ ARRAY['knowledge_base', 'handoff', 'customer_api', 'google_calendar', 'save_lead', 'labels']::text[]),
  -- Divisão do número entre agentes (`{by: 'schedule'|'topic', topics, fallback}`), só no
  -- Agentes 3+. `NULL`: o agente atende sozinho.
  routing jsonb CHECK (routing IS NULL OR jsonb_typeof(routing) = 'object'),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'enabled', 'disabled', 'kept')),
  kept_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'kept') = (kept_at IS NOT NULL)),
  FOREIGN KEY (project_id, tenant_id) REFERENCES public.projects (id, tenant_id) ON DELETE CASCADE,
  -- Número do mesmo tenant (chave composta, como nas outras tabelas); excluído, só `instance_id`
  -- vira `NULL` e o `tenant_id` fica.
  FOREIGN KEY (instance_id, tenant_id) REFERENCES public.instances (id, tenant_id)
    ON DELETE SET NULL (instance_id)
);
-- Lista da key (projeto e modo), da mais nova para a mais antiga (D-50, D-93.14).
CREATE INDEX agents_tenant_project_idx
  ON public.agents (tenant_id, project_id, mode, created_at DESC, id DESC);
-- Agentes de um número: o limite por número e o roteamento (F8-04 lê por aqui).
CREATE INDEX agents_instance_idx ON public.agents (instance_id) WHERE instance_id IS NOT NULL;

CREATE TRIGGER agents_project_immutable
  BEFORE UPDATE ON public.agents
  FOR EACH ROW EXECUTE FUNCTION app.forbid_project_change();

ALTER TABLE public.agents ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.agents
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.agents TO zapet_app;
