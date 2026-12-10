-- 0009_funnel: funil de ativação em tabela própria (F2-13, D-70, D-104).
--
-- Um marco por conta e por passo: só o PRIMEIRO de cada passo conta (chave primária + `ON
-- CONFLICT DO NOTHING`). Nada de dado pessoal aqui (sem e-mail, sem telefone, sem conteúdo):
-- só o tenant, o passo, a data e por onde ele aconteceu. O tempo até a 1ª mensagem (North Star,
-- D-70) é `first_message.occurred_at - signup.occurred_at`.
--
-- Passos:
--   signup         cadastro: a conta nasceu (trigger em `tenants`, abaixo).
--   test_instance  1ª instância de teste criada (API do app, painel ou MCP).
--   first_message  1ª mensagem enviada pelo sandbox (D-26; real ou simulada, D-82).
--   first_webhook  1º webhook entregue ao app (F2-10 chama o registro).
--   real_number    1ª instância de produção conectada a um número real (trigger em `instances`).
--   live_message   1ª mensagem enviada por uma instância de produção (passo "produção" do Início).
--   paid           1º pagamento confirmado (o checkout chama o registro, F4).
--
-- O Início (F2-15) lê esta tabela para montar o checklist: data, canal (`via`) e agente do MCP.

CREATE TABLE public.funnel_events (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  step text NOT NULL CHECK (step IN (
    'signup', 'test_instance', 'first_message', 'first_webhook', 'real_number', 'live_message',
    'paid'
  )),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  -- Projeto onde o passo aconteceu, quando houver. Informativo: sem FK, o funil é da conta.
  project_id uuid,
  -- Por onde: tela do painel, API do app ou agente pelo MCP. `NULL` quando não se sabe (trigger).
  via text CHECK (via IN ('panel', 'api', 'mcp')),
  -- Nome da ferramenta que agiu pelo MCP (ex.: "Cursor"). Nunca dado de pessoa.
  agent text CHECK (length(agent) BETWEEN 1 AND 60),
  -- Só na 1ª mensagem: entregue num WhatsApp de verdade (D-82) ou só simulada no sandbox.
  delivery text CHECK (delivery IN ('real', 'simulated')),
  PRIMARY KEY (tenant_id, step),
  CHECK (agent IS NULL OR via = 'mcp'),
  CHECK (delivery IS NULL OR step = 'first_message')
);
-- Relatório do admin por janela de cadastro.
CREATE INDEX funnel_events_step_time_idx ON public.funnel_events (step, occurred_at);

ALTER TABLE public.funnel_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.funnel_events
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

-- Marco gravado não muda nem some (só junto com a conta): a aplicação só lê e insere.
GRANT SELECT, INSERT ON public.funnel_events TO zapet_app;

-- Passos que o banco já sabe sozinho, na mesma transação de quem muda o dado.
--
-- SECURITY DEFINER (dona das tabelas, search_path fixo): o marco é gravado mesmo quando quem muda
-- `instances` não está com o tenant da linha no `SET LOCAL` (worker de entrada, admin). Só grava
-- `NEW.id`/`NEW.tenant_id` da própria linha; não lê nada de fora.
--
-- Falha de dado (constraint, concorrência, falta de recurso) não derruba o cadastro nem a conexão
-- da instância: vira WARNING no log do Postgres, só com o código do erro. Erro de schema ou de
-- privilégio (classe 42: tabela/coluna que sumiu, GRANT faltando) NÃO é engolido: é bug de
-- migration e tem de aparecer no CI, não virar um funil vazio em silêncio.
CREATE FUNCTION app.funnel_from_tenant() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  BEGIN
    INSERT INTO public.funnel_events (tenant_id, step, occurred_at, via)
    VALUES (NEW.id, 'signup', NEW.created_at, 'panel')
    ON CONFLICT (tenant_id, step) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE LIKE '42%' THEN
      RAISE;
    END IF;
    RAISE WARNING 'funnel_record_failed step=% sqlstate=%', 'signup', SQLSTATE;
  END;
  RETURN NULL;
END
$$;

CREATE FUNCTION app.funnel_from_instance() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  BEGIN
    INSERT INTO public.funnel_events (tenant_id, step, project_id)
    VALUES (NEW.tenant_id, 'real_number', NEW.project_id)
    ON CONFLICT (tenant_id, step) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE LIKE '42%' THEN
      RAISE;
    END IF;
    RAISE WARNING 'funnel_record_failed step=% sqlstate=%', 'real_number', SQLSTATE;
  END;
  RETURN NULL;
END
$$;

CREATE TRIGGER tenants_funnel_signup AFTER INSERT ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION app.funnel_from_tenant();
CREATE TRIGGER instances_funnel_real_number AFTER INSERT OR UPDATE OF status ON public.instances
  FOR EACH ROW WHEN (NEW.mode = 'live' AND NEW.status = 'connected')
  EXECUTE FUNCTION app.funnel_from_instance();

-- Contas que já existiam: o cadastro e a 1ª instância de teste saem do que está gravado.
INSERT INTO public.funnel_events (tenant_id, step, occurred_at, via)
SELECT id, 'signup', created_at, 'panel' FROM public.tenants
ON CONFLICT DO NOTHING;
INSERT INTO public.funnel_events (tenant_id, step, occurred_at, project_id)
SELECT DISTINCT ON (tenant_id) tenant_id, 'test_instance', created_at, project_id
  FROM public.instances WHERE mode = 'test'
 ORDER BY tenant_id, created_at
ON CONFLICT DO NOTHING;
INSERT INTO public.funnel_events (tenant_id, step, occurred_at, project_id)
SELECT DISTINCT ON (tenant_id) tenant_id, 'real_number', updated_at, project_id
  FROM public.instances WHERE mode = 'live' AND status = 'connected'
 ORDER BY tenant_id, updated_at
ON CONFLICT DO NOTHING;

-- Funil agregado do admin (D-104): das contas cadastradas em [p_from, p_to), quantas chegaram a
-- cada passo, a mediana do tempo desde o cadastro e quantas chegaram em até `p_target_seconds`
-- (a meta da D-70 é 50% com a 1ª mensagem em < 5 min). Só números: nenhum id de conta sai daqui.
CREATE FUNCTION app.funnel_summary(p_from timestamptz, p_to timestamptz, p_target_seconds integer)
  RETURNS TABLE (step text, reached bigint, median_seconds double precision, within_target bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    WITH cohort AS (
      SELECT tenant_id, occurred_at AS signup_at FROM public.funnel_events
       WHERE step = 'signup' AND occurred_at >= p_from AND occurred_at < p_to
    ),
    steps(step, ord) AS (
      VALUES ('signup', 1), ('test_instance', 2), ('first_message', 3), ('first_webhook', 4),
             ('real_number', 5), ('live_message', 6), ('paid', 7)
    ),
    reached AS (
      SELECT e.step, extract(epoch FROM e.occurred_at - c.signup_at)::double precision AS secs
        FROM cohort c JOIN public.funnel_events e ON e.tenant_id = c.tenant_id
    )
    SELECT s.step,
           count(r.secs),
           percentile_cont(0.5) WITHIN GROUP (ORDER BY r.secs),
           count(r.secs) FILTER (WHERE r.secs <= p_target_seconds)
      FROM steps s LEFT JOIN reached r ON r.step = s.step
     GROUP BY s.step, s.ord
     ORDER BY s.ord
  $$;

REVOKE ALL ON FUNCTION app.funnel_from_tenant() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.funnel_from_instance() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.funnel_summary(timestamptz, timestamptz, integer) FROM PUBLIC;
-- Funções de trigger: o Postgres não confere EXECUTE ao disparar, então a aplicação não precisa
-- (nem deve) poder chamá-las.
GRANT EXECUTE ON FUNCTION app.funnel_summary(timestamptz, timestamptz, integer) TO zapet_app;
