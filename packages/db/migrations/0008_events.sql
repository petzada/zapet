-- 0008_events: tradução dos eventos do fornecedor para os eventos Zapet (F3-03, D-19, D-24,
-- D-93.6, D-93.7, D-93.12, D-122.3).
--
-- - `chats`: o `chat_id` estável de cada contato ou grupo por instância. LID e telefone do mesmo
--   contato ficam na mesma linha (D-19); quando os dois já tinham virado conversas separadas, a
--   mais nova é fundida na mais antiga (`merged_into`) e o `chat_id` dela continua resolvendo.
-- - `provider_messages`: id da mensagem no fornecedor (`key.id`) → `msg_...`. É o dedupe por
--   `key.id` (`undecryptable` + `recovered`, `messages.set`) e onde o eco `fromMe` confirma o
--   `sent` de um envio da API (D-122.3).
-- - `instance_connections`: último número conectado (`wuid`), para `instance.phone_changed`
--   (D-93.12), e se a sessão está aberta, para não repetir `connected`/`disconnected`.
--
-- Nenhuma coluna guarda conteúdo de mensagem. Telefone e nome de contato são dados pessoais:
-- nunca vão para log (D-40, D-73). Expurgo por retenção é da Inbox (F3-06, D-20).

-- Alvo das FKs compostas: filho e instância sempre do mesmo tenant.
CREATE UNIQUE INDEX IF NOT EXISTS instances_id_tenant_key ON public.instances (id, tenant_id);

-- O webhook do fornecedor só traz a referência opaca da instância (`zp_<ulid>`), antes de se
-- saber o tenant; a RLS esconderia a linha. Roda com os direitos da dona das tabelas e devolve
-- só o necessário para abrir a transação do tenant certo.
CREATE FUNCTION app.resolve_provider_instance(p_name text)
  RETURNS TABLE (instance_id uuid, tenant_id uuid, project_id uuid, mode text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT i.id, i.tenant_id, i.project_id, i.mode
      FROM public.instances i
     WHERE i.provider_instance_name = p_name
  $$;

CREATE TABLE public.chats (
  instance_id uuid NOT NULL,
  id text NOT NULL CHECK (id ~ '^chat_[A-Za-z0-9]{22}$'),
  tenant_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('user', 'group')),
  -- E.164; `NULL` enquanto o fornecedor só deu o LID (W8: nunca se converte LID em telefone).
  phone text CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  -- LID completo (`...@lid`), opaco.
  lid text CHECK (lid ~ '^[0-9]{1,32}@lid$'),
  -- Endereço opaco no fornecedor para responder (`Recipient.address`). Nunca vai para o cliente.
  address text NOT NULL CHECK (length(address) BETWEEN 3 AND 256),
  name text CHECK (length(name) <= 200),
  -- Conversa fundida em outra (LID e telefone descobertos como o mesmo contato).
  merged_into text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, id),
  CHECK (type = 'user' OR (phone IS NULL AND lid IS NULL)),
  CHECK (merged_into IS NULL OR (phone IS NULL AND lid IS NULL)),
  FOREIGN KEY (instance_id, tenant_id) REFERENCES public.instances (id, tenant_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX chats_instance_phone_key ON public.chats (instance_id, phone)
  WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX chats_instance_lid_key ON public.chats (instance_id, lid)
  WHERE lid IS NOT NULL;
CREATE UNIQUE INDEX chats_instance_group_key ON public.chats (instance_id, address)
  WHERE type = 'group';
CREATE INDEX chats_tenant_idx ON public.chats (tenant_id);

CREATE TABLE public.provider_messages (
  instance_id uuid NOT NULL,
  provider_message_id text NOT NULL CHECK (length(provider_message_id) BETWEEN 1 AND 128),
  tenant_id uuid NOT NULL,
  message_id text NOT NULL CHECK (message_id ~ '^msg_[A-Za-z0-9]{22}$'),
  chat_id text NOT NULL,
  from_me boolean NOT NULL,
  -- Origem do envio (D-93.6); `phone` para o que veio do celular ou do contato.
  source text NOT NULL CHECK (source IN ('api', 'phone', 'playground', 'mcp')),
  -- `pending_echo`: o fornecedor aceitou (2xx) e o eco `fromMe` ainda não veio (D-122.3).
  -- `undecryptable`: só o aviso chegou; a cópia `recovered` ainda pode vir.
  -- `history`: veio do histórico (`messages.set`), sem evento para o cliente.
  state text NOT NULL
    CHECK (state IN ('pending_echo', 'sent', 'failed', 'received', 'undecryptable', 'history')),
  -- Último status de entrega publicado (nunca volta de `read` para `delivered`).
  status text CHECK (status IN ('delivered', 'read')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, provider_message_id),
  UNIQUE (instance_id, message_id),
  FOREIGN KEY (instance_id, tenant_id) REFERENCES public.instances (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX provider_messages_tenant_idx ON public.provider_messages (tenant_id);
CREATE INDEX provider_messages_pending_idx ON public.provider_messages (created_at)
  WHERE state = 'pending_echo';

CREATE TABLE public.instance_connections (
  instance_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  connected boolean NOT NULL,
  -- Último número conectado; fica depois da queda, para comparar com o próximo `wuid`.
  phone text CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (instance_id, tenant_id) REFERENCES public.instances (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX instance_connections_tenant_idx ON public.instance_connections (tenant_id);

ALTER TABLE public.chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provider_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instance_connections ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.chats
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.provider_messages
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.instance_connections
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

REVOKE ALL ON FUNCTION app.resolve_provider_instance(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_provider_instance(text) TO zapet_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.chats, public.provider_messages, public.instance_connections
  TO zapet_app;
