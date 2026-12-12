-- 0024_agent_runtime: execução do agente de IA da linha Agentes (F8-04, D-136, D-138, D-37).
--
-- - `agent_conversations`: estado do agente em cada conversa de um número. Guarda o agente que
--   atende aquela conversa (roteamento grudado, Agentes 3+) e o transbordo: quando o dono
--   responde pelo celular (`message.sent` com `source: phone`) ou o agente passa para uma pessoa
--   (ferramenta `handoff`), o agente pausa naquela conversa até `paused_until`.
-- - `agent_runs`: cada execução do agente, única por mensagem recebida (`trigger_key` = o
--   `msg_...` da última mensagem da sequência) ou por gatilho (`POST /v1/agents/{id}/start`,
--   `trigger_key` = `start:<Idempotency-Key ou id>`). É a idempotência: a mesma mensagem nunca é
--   respondida duas vezes, nem com a fila repetindo a entrega. `context` (texto do gatilho) e
--   `recipient_phone` (destino do gatilho por telefone) só existem até a execução terminar.
-- - `agent_clients_served`: clientes atendidos no mês (D-136), um por (número, conversa). Sem FK
--   para a instância: excluir o número não devolve franquia.
-- - `agent_usage_monthly`: uso do mês por tenant: clientes atendidos (a franquia), chamadas e
--   tokens do modelo, e quando saíram os avisos de 80% e 100% (e-mail e banner, D-95) e a parada.
--
-- O mês é o de São Paulo (`month` = dia 1 do mês, calculado na aplicação). Nenhuma coluna guarda
-- conteúdo de mensagem; o telefone do gatilho é apagado ao fim da execução (D-40). Os limites
-- (franquia, tolerância, avisos) vêm de `@zapet/pricing`, nunca do banco.
--
-- Reversão manual:
--   DROP TABLE public.agent_usage_monthly, public.agent_clients_served, public.agent_runs,
--     public.agent_conversations;
CREATE TABLE public.agent_conversations (
  tenant_id uuid NOT NULL,
  instance_id uuid NOT NULL,
  chat_id text NOT NULL CHECK (chat_id ~ '^chat_[A-Za-z0-9]{22}$'),
  -- Agente que atende a conversa (roteamento). Excluído o agente, a conversa é roteada de novo.
  agent_id uuid REFERENCES public.agents (id) ON DELETE SET NULL,
  paused_until timestamptz,
  paused_reason text CHECK (paused_reason IN ('phone', 'handoff')),
  -- `msg_...` que pausou (eco do celular): desfaz a pausa se era o eco do próprio agente.
  paused_message_id text CHECK (paused_message_id ~ '^msg_[A-Za-z0-9]{22}$'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, chat_id),
  FOREIGN KEY (instance_id, tenant_id) REFERENCES public.instances (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX agent_conversations_tenant_idx ON public.agent_conversations (tenant_id);

CREATE TABLE public.agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  agent_id uuid REFERENCES public.agents (id) ON DELETE SET NULL,
  instance_id uuid NOT NULL,
  chat_id text NOT NULL CHECK (chat_id ~ '^chat_[A-Za-z0-9]{22}$'),
  kind text NOT NULL CHECK (kind IN ('reply', 'start')),
  trigger_key text NOT NULL CHECK (length(trigger_key) BETWEEN 1 AND 300),
  -- queued → (sending) → replied | skipped | failed. `sending` em diante nunca chama o
  -- fornecedor de novo: o envio não tem idempotência no fornecedor (D-122.3).
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sending', 'replied', 'skipped', 'failed')),
  -- Motivo de `skipped`/`failed` (código curto, ex.: `paused`, `allowance_exhausted`).
  outcome text CHECK (length(outcome) <= 40),
  context text CHECK (length(context) <= 2000),
  recipient_phone text CHECK (recipient_phone ~ '^\+[1-9][0-9]{7,14}$'),
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  reply_message_id text CHECK (reply_message_id ~ '^msg_[A-Za-z0-9]{22}$'),
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (instance_id, trigger_key),
  FOREIGN KEY (instance_id, tenant_id) REFERENCES public.instances (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX agent_runs_tenant_idx ON public.agent_runs (tenant_id, created_at DESC);

CREATE TABLE public.agent_clients_served (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  instance_id uuid NOT NULL,
  chat_id text NOT NULL CHECK (chat_id ~ '^chat_[A-Za-z0-9]{22}$'),
  served_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, month, instance_id, chat_id)
);

CREATE TABLE public.agent_usage_monthly (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  clients_served integer NOT NULL DEFAULT 0 CHECK (clients_served >= 0),
  model_calls integer NOT NULL DEFAULT 0,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  cache_read_tokens bigint NOT NULL DEFAULT 0,
  cache_write_tokens bigint NOT NULL DEFAULT 0,
  warned_80_at timestamptz,
  warned_100_at timestamptz,
  stopped_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, month)
);

ALTER TABLE public.agent_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_clients_served ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_usage_monthly ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.agent_conversations
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.agent_runs
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.agent_clients_served
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.agent_usage_monthly
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_conversations TO zapet_app;
GRANT SELECT, INSERT, UPDATE ON public.agent_runs TO zapet_app;
-- DELETE: execução que termina sem enviar nada devolve o contato à franquia (falha definitiva).
GRANT SELECT, INSERT, DELETE ON public.agent_clients_served TO zapet_app;
GRANT SELECT, INSERT, UPDATE ON public.agent_usage_monthly TO zapet_app;
