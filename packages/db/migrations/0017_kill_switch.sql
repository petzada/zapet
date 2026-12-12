-- 0017_kill_switch: kill-switch automático por tenant (F6-05, D-87, D-142).
--
-- - `abuse_signals`: os sinais de disparo que contam para a pausa automática.
--     new_number       envio a um contato que nunca mandou mensagem para a instância. Uma linha
--                      por (instância, conversa); `occurred_at` é o último envio. Contar as
--                      linhas da janela é contar números distintos.
--     group_broadcast  envio de texto a um grupo. Uma linha por (texto, instância, grupo); o
--                      texto entra só como hash (`content_hash`), nunca em claro (D-40).
--     logged_out       queda `instance.disconnected` com `reason: logged_out`, uma por evento.
--     phone_changed    `instance.phone_changed`, uma por evento.
--   `dedupe_key` deixa a gravação idempotente: a fila reprocessa a mesma entrega com os mesmos
--   `evt_...`, e reenviar ao mesmo número só move `occurred_at`. Não há FK para a instância:
--   apagar a instância não zera os sinais (seria o jeito de escapar da pausa).
-- - `abuse_pauses`: cada pausa automática, com o sinal, o número observado e o limiar. No
--   máximo uma aberta por tenant. Despausar (admin, F6-06) fecha a linha: os sinais de antes
--   de `resumed_at` deixam de contar.
--
-- A pausa em si é `tenants.status = 'suspended'`, que a API já trata como `403
-- account_suspended` no envio de produção (D-93.13). Nenhuma coluna guarda telefone ou conteúdo
-- de mensagem: a conversa vai pelo `chat_...` opaco e o texto pelo SHA-256 (D-40, D-73).
CREATE TABLE public.abuse_signals (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  kind text NOT NULL
    CHECK (kind IN ('new_number', 'group_broadcast', 'logged_out', 'phone_changed')),
  dedupe_key text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 300),
  instance_id uuid NOT NULL,
  -- Só no `group_broadcast`: SHA-256 (hex) do texto normalizado, com o tenant no meio.
  content_hash text CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  -- Origem do envio (D-93.6) nos sinais de envio; `NULL` nos de conexão.
  source text CHECK (source IN ('api', 'phone', 'playground', 'mcp')),
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, kind, dedupe_key),
  CHECK ((kind = 'group_broadcast') = (content_hash IS NOT NULL))
);
-- Contagem da janela por tipo.
CREATE INDEX abuse_signals_window_idx ON public.abuse_signals (tenant_id, kind, occurred_at);

CREATE TABLE public.abuse_pauses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  signal text NOT NULL
    CHECK (signal IN ('new_number', 'group_broadcast', 'logged_out', 'phone_changed')),
  observed integer NOT NULL CHECK (observed >= 0),
  threshold integer NOT NULL CHECK (threshold > 0),
  window_seconds integer NOT NULL CHECK (window_seconds > 0),
  paused_at timestamptz NOT NULL DEFAULT now(),
  resumed_at timestamptz,
  -- Quem despausou (id do operador do admin); nunca e-mail de cliente.
  resumed_by text CHECK (length(resumed_by) BETWEEN 1 AND 200),
  CHECK (resumed_at IS NULL OR resumed_at >= paused_at),
  CHECK ((resumed_at IS NULL) = (resumed_by IS NULL))
);
CREATE UNIQUE INDEX abuse_pauses_one_open ON public.abuse_pauses (tenant_id) WHERE resumed_at IS NULL;
CREATE INDEX abuse_pauses_tenant_idx ON public.abuse_pauses (tenant_id, paused_at DESC);

ALTER TABLE public.abuse_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.abuse_pauses ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.abuse_signals
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.abuse_pauses
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.abuse_signals TO zapet_app;
GRANT SELECT, INSERT, UPDATE ON public.abuse_pauses TO zapet_app;
