-- 0011_inbox: Inbox da instância de produção (F3-06, D-15, D-20, D-93.14).
--
-- - `inbox_messages`: as mensagens recebidas e enviadas de cada instância, guardadas pelo
--   consumidor da fila `zapet-ingress-events` a partir dos eventos Zapet já traduzidos (F3-03).
--   O conteúdo fica como no `message` dos eventos (uma chave por tipo, D-22). Particionada por
--   mês na data da mensagem (`created_at`), com retenção de 90 dias (D-20): a manutenção diária
--   derruba a partição inteira que saiu da janela (`DROP TABLE`, sem `DELETE` em massa) e apaga
--   só o resto do mês mais antigo e da partição padrão.
-- - `chats.last_message_at`: última mensagem da conversa, para listar as conversas da mais
--   recente para a mais antiga.
-- - `provider_messages` (o dedupe por `key.id` da F3-03) também sai depois dos 90 dias: é
--   metadado da mensagem (D-20).
--
-- Conteúdo de mensagem, telefone e nome são dados pessoais: ficam só no banco, nunca em log
-- (D-40, D-73). Contatos e conversas (`chats`) são o mapa do `chat_id` estável (D-19) e não
-- expiram aqui; apagar por contato é da F3-08 (LGPD).

ALTER TABLE public.chats ADD COLUMN last_message_at timestamptz;

-- Conversas da instância, da última mensagem para a mais antiga (`GET .../chats`).
CREATE INDEX chats_inbox_idx
  ON public.chats (tenant_id, instance_id, last_message_at DESC, id DESC)
  WHERE merged_into IS NULL AND last_message_at IS NOT NULL;
-- Contatos da instância, do mais novo para o mais antigo (`GET .../contacts`).
CREATE INDEX chats_contacts_idx
  ON public.chats (tenant_id, instance_id, created_at DESC, id DESC)
  WHERE merged_into IS NULL AND type = 'user';

CREATE TABLE public.inbox_messages (
  tenant_id uuid NOT NULL,
  instance_id uuid NOT NULL,
  -- O mesmo `msg_...` dos eventos `message.*` (derivado do `key.id`, ou o do envio da API).
  id text NOT NULL CHECK (id ~ '^msg_[A-Za-z0-9]{22}$'),
  -- Conversa no momento da mensagem. Se ela for fundida depois (LID + telefone, D-19), a
  -- listagem por conversa segue `chats.merged_into`.
  chat_id text NOT NULL CHECK (chat_id ~ '^chat_[A-Za-z0-9]{22}$'),
  -- Em grupo, quem mandou (`chat_id` do participante); `NULL` na conversa individual.
  sender_chat_id text CHECK (sender_chat_id ~ '^chat_[A-Za-z0-9]{22}$'),
  from_me boolean NOT NULL,
  source text NOT NULL CHECK (source IN ('api', 'phone', 'playground', 'mcp')),
  type text NOT NULL CHECK (length(type) BETWEEN 1 AND 32),
  -- Só nas enviadas: `queued → sent → delivered → read | failed` (D-78). Recebida: `NULL`.
  status text CHECK (status IN ('queued', 'sent', 'delivered', 'read', 'failed')),
  -- `message` do evento sem o `id`: `{ "type": "text", "text": "..." }`, `reply_to` etc.
  -- `NULL` quando o conteúdo não chegou (envio da API confirmado só pelo eco) ou foi apagado.
  content jsonb CHECK (content IS NULL OR jsonb_typeof(content) = 'object'),
  edited_at timestamptz,
  deleted_at timestamptz,
  -- Data da mensagem (a do evento) e chave da partição: nunca muda para o mesmo `id`.
  created_at timestamptz NOT NULL,
  stored_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, id, created_at),
  FOREIGN KEY (instance_id, tenant_id) REFERENCES public.instances (id, tenant_id) ON DELETE CASCADE
) PARTITION BY RANGE (created_at);

CREATE TABLE public.inbox_messages_default PARTITION OF public.inbox_messages DEFAULT;

-- Mensagens da instância e de uma conversa, da mais nova para a mais antiga (cursor por
-- `(created_at, id)`). A busca de uma mensagem pelo `id` (status, edição, cursor) usa a PK.
CREATE INDEX inbox_messages_list_idx
  ON public.inbox_messages (tenant_id, instance_id, created_at DESC, id DESC);
CREATE INDEX inbox_messages_chat_idx
  ON public.inbox_messages (tenant_id, instance_id, chat_id, created_at DESC, id DESC);

-- O expurgo diário de `provider_messages` (90 dias) sem varrer a tabela inteira.
CREATE INDEX provider_messages_created_idx ON public.provider_messages (created_at);

ALTER TABLE public.inbox_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inbox_messages_default ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.inbox_messages
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.inbox_messages_default
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

-- Só pela tabela-mãe (as partições não recebem GRANT).
GRANT SELECT, INSERT, UPDATE, DELETE ON public.inbox_messages TO zapet_app;

-- Manutenção com o relógio dado. Fechada para a aplicação (só o dono executa): com um `p_now`
-- no futuro, ela apagaria a Inbox inteira. A aplicação chama a versão sem argumento.
CREATE FUNCTION app.inbox_maintenance_at(p_now timestamptz)
  RETURNS TABLE (
    created_partitions integer,
    dropped_partitions integer,
    purged_messages bigint,
    purged_provider_messages bigint
  )
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    v_month date := date_trunc('month', p_now AT TIME ZONE 'UTC')::date;
    v_cutoff timestamptz := p_now - interval '90 days';
    v_start date;
    v_from timestamptz;
    v_to timestamptz;
    v_name text;
    v_rel record;
    v_count bigint;
  BEGIN
    created_partitions := 0;
    dropped_partitions := 0;
    purged_messages := 0;
    purged_provider_messages := 0;

    -- 1. Partições do mês corrente e dos 2 seguintes (UTC). O que já estiver na partição padrão
    --    naquele intervalo muda para a partição nova antes de ela entrar.
    FOR i IN 0..2 LOOP
      v_start := (v_month + make_interval(months => i))::date;
      v_name := 'inbox_messages_' || to_char(v_start, 'YYYY_MM');
      CONTINUE WHEN to_regclass('public.' || v_name) IS NOT NULL;
      v_from := v_start::timestamp AT TIME ZONE 'UTC';
      v_to := (v_start + interval '1 month')::timestamp AT TIME ZONE 'UTC';
      EXECUTE format(
        'CREATE TABLE public.%I (LIKE public.inbox_messages INCLUDING CONSTRAINTS)', v_name);
      EXECUTE format(
        'WITH moved AS (DELETE FROM public.inbox_messages_default
                         WHERE created_at >= $1 AND created_at < $2 RETURNING *)
         INSERT INTO public.%I SELECT * FROM moved', v_name)
        USING v_from, v_to;
      EXECUTE format(
        'ALTER TABLE public.inbox_messages ATTACH PARTITION public.%I FOR VALUES FROM (%L) TO (%L)',
        v_name, v_from, v_to);
      -- Como a partição padrão: RLS ligada e nenhum GRANT (só se chega pela tabela-mãe).
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_name);
      EXECUTE format(
        'CREATE POLICY tenant_isolation ON public.%I
           USING (tenant_id = app.current_tenant_id())
           WITH CHECK (tenant_id = app.current_tenant_id())', v_name);
      created_partitions := created_partitions + 1;
    END LOOP;

    -- 2. Partições mensais que terminaram antes do corte dos 90 dias: DROP inteiro.
    FOR v_rel IN
      SELECT c.relname, to_date(substr(c.relname, 16), 'YYYY_MM') AS month_start
        FROM pg_catalog.pg_inherits i
        JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
       WHERE i.inhparent = 'public.inbox_messages'::regclass
         AND c.relname ~ '^inbox_messages_[0-9]{4}_[0-9]{2}$'
    LOOP
      IF ((v_rel.month_start + interval '1 month')::timestamp AT TIME ZONE 'UTC') <= v_cutoff THEN
        EXECUTE format('DROP TABLE public.%I', v_rel.relname);
        dropped_partitions := dropped_partitions + 1;
      END IF;
    END LOOP;

    -- 3. O resto que passou dos 90 dias (o começo do mês mais antigo e a partição padrão).
    DELETE FROM public.inbox_messages WHERE created_at < v_cutoff;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    purged_messages := v_count;

    -- 4. O dedupe por `key.id` (F3-03) das mensagens que já saíram da Inbox.
    DELETE FROM public.provider_messages WHERE created_at < v_cutoff;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    purged_provider_messages := v_count;

    RETURN NEXT;
  END
  $$;
REVOKE ALL ON FUNCTION app.inbox_maintenance_at(timestamptz) FROM PUBLIC;

-- O que o Cron do Worker chama, uma vez por dia, com o relógio do banco.
CREATE FUNCTION app.maintain_inbox()
  RETURNS TABLE (
    created_partitions integer,
    dropped_partitions integer,
    purged_messages bigint,
    purged_provider_messages bigint
  )
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$ SELECT * FROM app.inbox_maintenance_at(now()) $$;
REVOKE ALL ON FUNCTION app.maintain_inbox() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.maintain_inbox() TO zapet_app;

-- Partições do mês da migration e dos 2 seguintes já nascem aqui.
SELECT * FROM app.inbox_maintenance_at(now());
