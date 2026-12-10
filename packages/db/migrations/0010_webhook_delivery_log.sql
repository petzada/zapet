-- 0010_webhook_delivery_log: log de entregas dos webhooks (F2-11, D-24, D-93.9, D-93.17).
--
-- - Partições mensais de `webhook_deliveries` (por `event_created_at`) e retenção de 30 dias:
--   `app.maintain_webhook_deliveries()` cria as partições do mês corrente e dos 2 seguintes,
--   derruba as que ficaram inteiras fora da janela de 30 dias (`DROP TABLE`, sem `DELETE` em
--   massa), apaga o resto que passou dos 30 dias e expira o backlog com mais de 72 h. Roda uma
--   vez por dia pelo Cron do Worker; sem ele, tudo cai na partição padrão e continua funcionando
--   (as consultas do log já filtram os 30 dias).
-- - Reenvio pelo painel e "Enviar evento de teste" viram entregas novas da mesma tabela
--   (`kind`), ligadas à original por `redelivery_of`. Só a entrega do evento (`kind = 'event'`)
--   é única por (endpoint, evento); reenvios do mesmo evento podem ser vários.
-- - Backlog de endpoint pausado (D-93.9): as entregas `paused` valem por 72 h; a pessoa escolhe
--   reenviar todas, só as N mais recentes (o resto é descartado) ou descartar. As reenviadas
--   saem com `redelivered: true` no envelope.

ALTER TABLE public.webhook_deliveries
  -- event: entrega normal de um evento; test: "Enviar evento de teste"; redelivery: reenvio de
  -- uma entrega pelo painel. test e redelivery têm uma tentativa só: a pessoa vê o resultado.
  ADD COLUMN kind text NOT NULL DEFAULT 'event' CHECK (kind IN ('event', 'test', 'redelivery')),
  -- Entrega de origem de um reenvio (sem FK: a linha de origem é da mesma partição e some junto).
  ADD COLUMN redelivery_of uuid,
  -- Reenvio do backlog de endpoint pausado: o envelope sai com `redelivered: true` (D-93.9).
  ADD COLUMN redelivered boolean NOT NULL DEFAULT false,
  -- Uma linha por tentativa (até 8): quando, status HTTP, latência e motivo da falha. Nada do
  -- corpo da resposta aqui; só o da última tentativa fica em `last_response_body`.
  ADD COLUMN attempt_log jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(attempt_log) = 'array' AND jsonb_array_length(attempt_log) <= 8),
  ADD CHECK ((kind = 'redelivery') = (redelivery_of IS NOT NULL)),
  ADD CHECK (NOT redelivered OR kind = 'event');

-- discarded: a pessoa descartou do backlog; expired: ficou mais de 72 h no backlog.
ALTER TABLE public.webhook_deliveries DROP CONSTRAINT webhook_deliveries_status_check;
ALTER TABLE public.webhook_deliveries ADD CONSTRAINT webhook_deliveries_status_check
  CHECK (status IN ('pending', 'sending', 'succeeded', 'failed', 'paused', 'discarded', 'expired'));

ALTER TABLE public.webhook_deliveries
  DROP CONSTRAINT webhook_deliveries_endpoint_id_event_id_event_created_at_key;
CREATE UNIQUE INDEX webhook_deliveries_event_key
  ON public.webhook_deliveries (endpoint_id, event_id, event_created_at)
  WHERE kind = 'event';

-- Backlog de um endpoint pausado, do mais novo para o mais antigo.
CREATE INDEX webhook_deliveries_backlog_idx
  ON public.webhook_deliveries (tenant_id, endpoint_id, event_created_at DESC)
  WHERE status = 'paused';

-- Manutenção com o relógio dado. Fica fechada para a aplicação (só o dono executa): com um
-- `p_now` no futuro, ela apagaria o log inteiro. A aplicação chama a versão sem argumento.
CREATE FUNCTION app.webhook_deliveries_maintenance_at(p_now timestamptz)
  RETURNS TABLE (
    created_partitions integer,
    dropped_partitions integer,
    purged_rows bigint,
    expired_rows bigint
  )
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    v_month date := date_trunc('month', p_now AT TIME ZONE 'UTC')::date;
    v_cutoff timestamptz := p_now - interval '30 days';
    v_start date;
    v_from timestamptz;
    v_to timestamptz;
    v_name text;
    v_rel record;
    v_count bigint;
  BEGIN
    created_partitions := 0;
    dropped_partitions := 0;
    purged_rows := 0;
    expired_rows := 0;

    -- 1. Partições do mês corrente e dos 2 seguintes (UTC). O que já estiver na partição padrão
    --    naquele intervalo muda para a partição nova antes de ela entrar.
    FOR i IN 0..2 LOOP
      v_start := (v_month + make_interval(months => i))::date;
      v_name := 'webhook_deliveries_' || to_char(v_start, 'YYYY_MM');
      CONTINUE WHEN to_regclass('public.' || v_name) IS NOT NULL;
      v_from := v_start::timestamp AT TIME ZONE 'UTC';
      v_to := (v_start + interval '1 month')::timestamp AT TIME ZONE 'UTC';
      EXECUTE format(
        'CREATE TABLE public.%I (LIKE public.webhook_deliveries INCLUDING CONSTRAINTS)', v_name);
      EXECUTE format(
        'WITH moved AS (DELETE FROM public.webhook_deliveries_default
                         WHERE event_created_at >= $1 AND event_created_at < $2 RETURNING *)
         INSERT INTO public.%I SELECT * FROM moved', v_name)
        USING v_from, v_to;
      EXECUTE format(
        'ALTER TABLE public.webhook_deliveries ATTACH PARTITION public.%I FOR VALUES FROM (%L) TO (%L)',
        v_name, v_from, v_to);
      -- Como a partição padrão: RLS ligada e nenhum GRANT (só se chega pela tabela-mãe).
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_name);
      EXECUTE format(
        'CREATE POLICY tenant_isolation ON public.%I
           USING (tenant_id = app.current_tenant_id())
           WITH CHECK (tenant_id = app.current_tenant_id())', v_name);
      created_partitions := created_partitions + 1;
    END LOOP;

    -- 2. Partições mensais que terminaram antes do corte dos 30 dias: DROP inteiro.
    FOR v_rel IN
      SELECT c.relname, to_date(substr(c.relname, 20), 'YYYY_MM') AS month_start
        FROM pg_catalog.pg_inherits i
        JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
       WHERE i.inhparent = 'public.webhook_deliveries'::regclass
         AND c.relname ~ '^webhook_deliveries_[0-9]{4}_[0-9]{2}$'
    LOOP
      IF ((v_rel.month_start + interval '1 month')::timestamp AT TIME ZONE 'UTC') <= v_cutoff THEN
        EXECUTE format('DROP TABLE public.%I', v_rel.relname);
        dropped_partitions := dropped_partitions + 1;
      END IF;
    END LOOP;

    -- 3. O resto que passou dos 30 dias (o começo do mês mais antigo e a partição padrão).
    DELETE FROM public.webhook_deliveries WHERE event_created_at < v_cutoff;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    purged_rows := v_count;

    -- 4. Backlog de endpoint pausado com mais de 72 h: expira (D-93.9).
    UPDATE public.webhook_deliveries
       SET status = 'expired', updated_at = p_now
     WHERE status = 'paused' AND created_at < p_now - interval '72 hours';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    expired_rows := v_count;

    RETURN NEXT;
  END
  $$;
REVOKE ALL ON FUNCTION app.webhook_deliveries_maintenance_at(timestamptz) FROM PUBLIC;

-- O que o Cron do Worker chama, uma vez por dia, com o relógio do banco.
CREATE FUNCTION app.maintain_webhook_deliveries()
  RETURNS TABLE (
    created_partitions integer,
    dropped_partitions integer,
    purged_rows bigint,
    expired_rows bigint
  )
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$ SELECT * FROM app.webhook_deliveries_maintenance_at(now()) $$;
REVOKE ALL ON FUNCTION app.maintain_webhook_deliveries() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.maintain_webhook_deliveries() TO zapet_app;

-- Partições do mês da migration e dos 2 seguintes já nascem aqui.
SELECT * FROM app.webhook_deliveries_maintenance_at(now());
