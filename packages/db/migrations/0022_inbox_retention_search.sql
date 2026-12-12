-- 0022_inbox_retention_search: retenção por número (7/30/90) e busca de texto na Inbox
-- (F8-02, D-140, D-93.14, D-15).
--
-- Retenção (D-140): o add-on é do plano (`subscriptions.retention_days`, 0014) e vale para todos
-- os números dele. O corte efetivo fica gravado em cada instância (`instances.retention_days`),
-- para a leitura e a limpeza filtrarem pela própria linha da instância, sem juntar a assinatura:
--   - instância nova nasce com a retenção do plano (7 sem assinatura);
--   - mudar o add-on no plano repassa o valor para todas as instâncias do tenant;
--   - mudar a retenção da instância repassa o prazo para a mídia recebida dela (`media.expires_at`
--     = data da mídia + retenção): a mídia segue a retenção do texto (decisão de 12/12/2026). Ao
--     reduzir, o que passou do novo corte já vence (a API responde 404 e o Cron apaga do R2); ao
--     aumentar, o que ainda existe ganha o prazo novo (o que já saiu não volta).
-- As partições mensais da F3-06 continuam derrubando tudo depois de 90 dias (o teto). Abaixo do
-- teto, `app.purge_inbox_retention(limite)` apaga em lotes as mensagens que passaram do corte de
-- cada instância; o Cron diário chama em laço, uma transação curta por lote.
--
-- Busca de texto (D-140): `GET /v1/instances/{id}/messages?q=` acha por trecho (substring, sem
-- diferenciar maiúsculas) no texto e na legenda da mensagem. Técnica: índice GIN de trigramas
-- (`pg_trgm`) sobre `app.inbox_search_text(content)`, usado pelo `ILIKE '%trecho%'`.
--   - Trigrama e não `tsvector`: o pedido é "achar por trecho" (pedaço de palavra, número de
--     pedido, código), que o `tsvector` não acha (ele casa lexemas inteiros, com stemming); e a
--     Inbox mistura idiomas, gírias e abreviações em que o dicionário português erra.
--   - O índice é criado na tabela-mãe particionada: cada partição mensal ganha o seu (inclusive
--     as que a manutenção anexar depois; o `ATTACH PARTITION` cria o índice que faltar). A busca
--     filtra também por tenant, instância e o corte de retenção, então só as partições da janela
--     entram no plano.
--   - `pg_trgm` existe no Neon (extensão suportada) e no PGlite dos testes (contrib carregado na
--     criação do banco de teste).
-- O termo buscado nunca vai para log (D-40).
--
-- Reversão manual:
--   DROP FUNCTION IF EXISTS app.purge_inbox_retention(integer);
--   DROP FUNCTION IF EXISTS app.inbox_retention_purge_at(timestamptz, integer);
--   DROP INDEX IF EXISTS public.inbox_messages_search_idx;
--   DROP FUNCTION IF EXISTS app.inbox_search_text(jsonb);
--   DROP TRIGGER IF EXISTS instances_retention_media ON public.instances;
--   DROP TRIGGER IF EXISTS instances_retention_from_plan ON public.instances;
--   DROP TRIGGER IF EXISTS subscriptions_retention_to_instances ON public.subscriptions;
--   DROP FUNCTION IF EXISTS app.retention_media_follow();
--   DROP FUNCTION IF EXISTS app.retention_instance_default();
--   DROP FUNCTION IF EXISTS app.retention_plan_to_instances();
--   ALTER TABLE public.instances DROP COLUMN IF EXISTS retention_days;

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

-- 1. Retenção gravada por instância.
ALTER TABLE public.instances
  ADD COLUMN retention_days smallint NOT NULL DEFAULT 7 CHECK (retention_days IN (7, 30, 90));

UPDATE public.instances i
   SET retention_days = s.retention_days
  FROM public.subscriptions s
 WHERE s.tenant_id = i.tenant_id AND i.retention_days IS DISTINCT FROM s.retention_days;

-- Instância nova: a retenção do plano do tenant (7 sem assinatura).
CREATE FUNCTION app.retention_instance_default()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  BEGIN
    NEW.retention_days := coalesce(
      (SELECT s.retention_days FROM public.subscriptions s WHERE s.tenant_id = NEW.tenant_id),
      7);
    RETURN NEW;
  END
  $$;
REVOKE ALL ON FUNCTION app.retention_instance_default() FROM PUBLIC;

CREATE TRIGGER instances_retention_from_plan
  BEFORE INSERT ON public.instances
  FOR EACH ROW EXECUTE FUNCTION app.retention_instance_default();

-- Add-on do plano mudou (ou a assinatura nasceu): todas as instâncias do tenant seguem.
CREATE FUNCTION app.retention_plan_to_instances()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  BEGIN
    UPDATE public.instances
       SET retention_days = NEW.retention_days
     WHERE tenant_id = NEW.tenant_id AND retention_days IS DISTINCT FROM NEW.retention_days;
    RETURN NULL;
  END
  $$;
REVOKE ALL ON FUNCTION app.retention_plan_to_instances() FROM PUBLIC;

CREATE TRIGGER subscriptions_retention_to_instances
  AFTER INSERT OR UPDATE OF retention_days ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.retention_plan_to_instances();

-- Retenção da instância mudou: a mídia recebida dela passa a vencer no prazo novo.
CREATE FUNCTION app.retention_media_follow()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  BEGIN
    UPDATE public.media
       SET expires_at = created_at + make_interval(days => NEW.retention_days)
     WHERE tenant_id = NEW.tenant_id
       AND instance_id = NEW.id
       AND direction = 'received'
       AND expires_at > now();
    RETURN NULL;
  END
  $$;
REVOKE ALL ON FUNCTION app.retention_media_follow() FROM PUBLIC;

CREATE TRIGGER instances_retention_media
  AFTER UPDATE OF retention_days ON public.instances
  FOR EACH ROW
  WHEN (OLD.retention_days IS DISTINCT FROM NEW.retention_days)
  EXECUTE FUNCTION app.retention_media_follow();

-- A mídia recebida que já existe passa a seguir a retenção da instância (até aqui, 7 dias fixos).
UPDATE public.media m
   SET expires_at = m.created_at + make_interval(days => i.retention_days)
  FROM public.instances i
 WHERE i.tenant_id = m.tenant_id AND i.id = m.instance_id
   AND m.direction = 'received' AND m.expires_at > now()
   AND m.expires_at IS DISTINCT FROM m.created_at + make_interval(days => i.retention_days);

-- 2. Limpeza diária em lotes, abaixo do teto de 90 dias das partições.
-- Com o relógio dado: fechada para a aplicação (um `p_now` no futuro apagaria a Inbox inteira).
CREATE FUNCTION app.inbox_retention_purge_at(p_now timestamptz, p_limit integer)
  RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    v_limit integer := greatest(1, least(p_limit, 10000));
    v_count bigint;
  BEGIN
    -- Por instância de retenção menor que o teto, as mensagens mais antigas que o corte dela
    -- (índice `inbox_messages_list_idx`), até o limite do lote.
    WITH doomed AS (
      SELECT m.instance_id, m.id, m.created_at
        FROM public.instances i
        CROSS JOIN LATERAL (
          SELECT x.instance_id, x.id, x.created_at
            FROM public.inbox_messages x
           WHERE x.tenant_id = i.tenant_id
             AND x.instance_id = i.id
             AND x.created_at < p_now - make_interval(days => i.retention_days)
           LIMIT v_limit
        ) m
       WHERE i.retention_days < 90
       LIMIT v_limit
    )
    DELETE FROM public.inbox_messages t
     USING doomed d
     WHERE t.instance_id = d.instance_id AND t.id = d.id AND t.created_at = d.created_at;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
  END
  $$;
REVOKE ALL ON FUNCTION app.inbox_retention_purge_at(timestamptz, integer) FROM PUBLIC;

-- O que o Cron do Worker chama, em laço, com o relógio do banco. Devolve quantas apagou.
CREATE FUNCTION app.purge_inbox_retention(p_limit integer)
  RETURNS bigint
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$ SELECT app.inbox_retention_purge_at(now(), p_limit) $$;
REVOKE ALL ON FUNCTION app.purge_inbox_retention(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_inbox_retention(integer) TO zapet_app;

-- 3. Busca de texto: o texto pesquisável da mensagem (texto e legenda da mídia), em minúsculas.
-- `IMMUTABLE` para servir de expressão de índice; a aplicação usa a mesma expressão na consulta.
CREATE FUNCTION app.inbox_search_text(p_content jsonb)
  RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT lower(concat_ws(' ',
      p_content->>'text',
      p_content->(p_content->>'type')->>'caption'))
  $$;
GRANT EXECUTE ON FUNCTION app.inbox_search_text(jsonb) TO zapet_app;

CREATE INDEX inbox_messages_search_idx
  ON public.inbox_messages USING gin (app.inbox_search_text(content) public.gin_trgm_ops);
