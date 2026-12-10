-- 0001_base: tabelas base, role da aplicação e RLS por tenant_id (D-13, D-56, D-80, D-121).
--
-- Roda com a role DONA das tabelas (a de migration, via DATABASE_URL no CI).
-- A aplicação conecta (Hyperdrive) com uma role de LOGIN que é membro de `zapet_app`:
-- não é dona de nada, não é superuser e não tem BYPASSRLS, então a RLS vale para ela.

-- Role sem login que concentra os privilégios da aplicação.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'zapet_app') THEN
    CREATE ROLE zapet_app NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS app;

-- Tenant da transação atual. Lido do `SET LOCAL app.tenant_id` (set_config com is_local = true).
-- Sem tenant definido devolve NULL, e as políticas não deixam passar nenhuma linha (falha fechada).
CREATE FUNCTION app.current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(pg_catalog.current_setting('app.tenant_id', true), '')::uuid $$;

-- Conta (D-13). A franquia do plano é da conta inteira.
CREATE TABLE public.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Membros da conta. O login (Better Auth, D-57) chega na fatia de auth e se liga a esta tabela.
CREATE TABLE public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
  name text,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_tenant_email_key ON public.users (tenant_id, lower(email));

-- Projetos (D-13, D-80). Todo cadastro nasce com um projeto padrão: no máximo um por conta.
CREATE TABLE public.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Alvo das FKs compostas: filho e projeto sempre do mesmo tenant.
  UNIQUE (id, tenant_id)
);
CREATE INDEX projects_tenant_idx ON public.projects (tenant_id);
CREATE UNIQUE INDEX projects_one_default_per_tenant ON public.projects (tenant_id) WHERE is_default;

-- API keys do projeto (D-57): só o hash fica gravado; o prefixo é visível no painel.
CREATE TABLE public.api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('live', 'test')),
  name text,
  prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (prefix LIKE 'zp\_' || mode || '\_%'),
  FOREIGN KEY (project_id, tenant_id) REFERENCES public.projects (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX api_keys_tenant_project_idx ON public.api_keys (tenant_id, project_id);

-- Instâncias (D-13). Não mudam de projeto no MVP (D-105).
CREATE TABLE public.instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('live', 'test')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  -- Nome opaco no fornecedor, `zp_<ulid>` (SPEC §1). Instância de teste (sandbox) não tem.
  provider_instance_name text UNIQUE CHECK (provider_instance_name ~ '^zp_[A-Za-z0-9._-]{1,37}$'),
  status text NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'connecting', 'connected', 'disconnected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, tenant_id) REFERENCES public.projects (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX instances_tenant_project_idx ON public.instances (tenant_id, project_id);

CREATE FUNCTION app.forbid_project_change() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.project_id IS DISTINCT FROM OLD.project_id THEN
    RAISE EXCEPTION 'project_id is immutable on %', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER instances_project_immutable BEFORE UPDATE OF project_id ON public.instances
  FOR EACH ROW EXECUTE FUNCTION app.forbid_project_change();
CREATE TRIGGER api_keys_project_immutable BEFORE UPDATE OF project_id ON public.api_keys
  FOR EACH ROW EXECUTE FUNCTION app.forbid_project_change();

-- RLS: segunda barreira, além do filtro por tenant_id na aplicação (D-56, D-121).
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.instances ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.tenants
  USING (id = app.current_tenant_id()) WITH CHECK (id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.users
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.projects
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.api_keys
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.instances
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

-- Autenticação por API key: acontece antes de se saber o tenant, então a RLS esconderia a key.
-- Esta função roda com os direitos da dona das tabelas e devolve só o necessário para abrir a
-- transação do tenant certo. Recebe o hash, nunca a key.
CREATE FUNCTION app.resolve_api_key(p_key_hash text)
  RETURNS TABLE (api_key_id uuid, tenant_id uuid, project_id uuid, mode text, tenant_status text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT k.id, k.tenant_id, k.project_id, k.mode, t.status
      FROM public.api_keys k
      JOIN public.tenants t ON t.id = k.tenant_id
     WHERE k.key_hash = p_key_hash
       AND k.revoked_at IS NULL
  $$;

-- Privilégios da aplicação: só DML nas tabelas de tenant, nada de DDL nem de schema_migrations.
-- No Postgres < 15, PUBLIC ainda pode criar objetos em `public`: fecha isso explicitamente.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA public, app TO zapet_app;
GRANT EXECUTE ON FUNCTION app.current_tenant_id() TO zapet_app;
GRANT EXECUTE ON FUNCTION app.resolve_api_key(text) TO zapet_app;
GRANT EXECUTE ON FUNCTION app.forbid_project_change() TO zapet_app;
GRANT SELECT, INSERT, UPDATE ON public.tenants TO zapet_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.users, public.projects, public.api_keys, public.instances
  TO zapet_app;
