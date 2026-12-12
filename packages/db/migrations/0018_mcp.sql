-- 0018_mcp: MCP remoto com OAuth (F5-03, D-28, D-94, D-122.7).
--
-- O servidor OAuth é o plugin `mcp()` do Better Auth (com o `jwt()` para assinar os access
-- tokens). As tabelas dele ficam no schema `auth`, como as do login (0002_auth): identidade e
-- credencial de ferramenta são lidas antes de se saber o tenant. Colunas em snake_case, mapeadas
-- em apps/api/src/mcp/oauth-schema.ts. Listas (`scopes`, `redirect_uris`...) em jsonb.
--
-- A autorização em si (qual projeto e qual modo a ferramenta alcança) é dado do tenant:
-- `public.mcp_authorizations`, com RLS. Cada autorização vale para um projeto e um modo (D-94) e
-- aparece em API keys › Ferramentas de IA, com desconexão imediata. Nenhuma coluna guarda
-- conteúdo de mensagem, token ou segredo em claro.

-- Chaves de assinatura dos access tokens (a privada vai cifrada pelo Better Auth).
CREATE TABLE auth.jwks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  public_key text NOT NULL,
  private_key text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz,
  alg text,
  crv text
);

-- Ferramentas registradas por registro dinâmico (RFC 7591): Claude, Cursor, Windsurf...
CREATE TABLE auth.oauth_clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id text NOT NULL UNIQUE,
  client_secret text,
  client_discovery_id text,
  disabled boolean,
  skip_consent boolean,
  enable_end_session boolean,
  subject_type text,
  scopes jsonb,
  client_credentials_scopes jsonb,
  user_id uuid REFERENCES auth.users (id) ON DELETE CASCADE,
  created_at timestamptz,
  updated_at timestamptz,
  name text,
  uri text,
  icon text,
  contacts jsonb,
  tos text,
  policy text,
  software_id text,
  software_version text,
  software_statement text,
  redirect_uris jsonb NOT NULL,
  post_logout_redirect_uris jsonb,
  backchannel_logout_uri text,
  backchannel_logout_session_required boolean,
  token_endpoint_auth_method text,
  application_type text,
  jwks text,
  jwks_uri text,
  grant_types jsonb,
  response_types jsonb,
  require_pkce boolean,
  dpop_bound_access_tokens boolean,
  reference_id text,
  metadata jsonb
);
CREATE INDEX oauth_clients_user_id_idx ON auth.oauth_clients (user_id);

-- Recurso protegido: o endpoint do MCP (`<api>/mcp`). Semeado pelo próprio plugin.
CREATE TABLE auth.oauth_resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier text NOT NULL UNIQUE,
  name text NOT NULL,
  access_token_ttl integer,
  refresh_token_ttl integer,
  signing_algorithm text,
  signing_key_id text,
  allowed_scopes jsonb,
  custom_claims jsonb,
  dpop_bound_access_tokens_required boolean,
  disabled boolean,
  created_at timestamptz,
  updated_at timestamptz,
  policy_version integer,
  metadata jsonb
);

CREATE TABLE auth.oauth_client_resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id text NOT NULL REFERENCES auth.oauth_clients (client_id) ON DELETE CASCADE,
  resource_id text NOT NULL REFERENCES auth.oauth_resources (identifier) ON DELETE CASCADE,
  metadata jsonb,
  created_at timestamptz
);
CREATE INDEX oauth_client_resources_client_id_idx ON auth.oauth_client_resources (client_id);
CREATE INDEX oauth_client_resources_resource_id_idx ON auth.oauth_client_resources (resource_id);
CREATE UNIQUE INDEX oauth_client_resources_client_id_resource_id_uidx
  ON auth.oauth_client_resources (client_id, resource_id);

-- Tokens guardados como hash pelo plugin (`storeTokens: "hashed"`). `reference_id` é o id da
-- autorização em `public.mcp_authorizations`.
CREATE TABLE auth.oauth_refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token text NOT NULL UNIQUE,
  client_id text NOT NULL REFERENCES auth.oauth_clients (client_id) ON DELETE CASCADE,
  session_id uuid REFERENCES auth.sessions (id) ON DELETE SET NULL,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  reference_id text,
  authorization_code_id text,
  resources jsonb,
  requested_user_info_claims jsonb,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  revoked timestamptz,
  rotated_at timestamptz,
  rotation_replay_response text,
  rotation_replay_expires_at timestamptz,
  auth_time timestamptz,
  confirmation jsonb,
  scopes jsonb NOT NULL
);
CREATE INDEX oauth_refresh_tokens_client_id_idx ON auth.oauth_refresh_tokens (client_id);
CREATE INDEX oauth_refresh_tokens_session_id_idx ON auth.oauth_refresh_tokens (session_id);
CREATE INDEX oauth_refresh_tokens_user_id_idx ON auth.oauth_refresh_tokens (user_id);
CREATE INDEX oauth_refresh_tokens_authorization_code_id_idx
  ON auth.oauth_refresh_tokens (authorization_code_id);
CREATE INDEX oauth_refresh_tokens_reference_id_idx ON auth.oauth_refresh_tokens (reference_id);

CREATE TABLE auth.oauth_access_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token text NOT NULL UNIQUE,
  client_id text NOT NULL REFERENCES auth.oauth_clients (client_id) ON DELETE CASCADE,
  session_id uuid REFERENCES auth.sessions (id) ON DELETE SET NULL,
  user_id uuid REFERENCES auth.users (id) ON DELETE CASCADE,
  reference_id text,
  authorization_code_id text,
  resources jsonb,
  requested_user_info_claims jsonb,
  refresh_id uuid REFERENCES auth.oauth_refresh_tokens (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  revoked timestamptz,
  confirmation jsonb,
  scopes jsonb NOT NULL
);
CREATE INDEX oauth_access_tokens_client_id_idx ON auth.oauth_access_tokens (client_id);
CREATE INDEX oauth_access_tokens_session_id_idx ON auth.oauth_access_tokens (session_id);
CREATE INDEX oauth_access_tokens_user_id_idx ON auth.oauth_access_tokens (user_id);
CREATE INDEX oauth_access_tokens_authorization_code_id_idx
  ON auth.oauth_access_tokens (authorization_code_id);
CREATE INDEX oauth_access_tokens_refresh_id_idx ON auth.oauth_access_tokens (refresh_id);
CREATE INDEX oauth_access_tokens_reference_id_idx ON auth.oauth_access_tokens (reference_id);

CREATE TABLE auth.oauth_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id text NOT NULL REFERENCES auth.oauth_clients (client_id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users (id) ON DELETE CASCADE,
  reference_id text,
  resources jsonb,
  requested_user_info_claims jsonb,
  scopes jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX oauth_consents_client_id_idx ON auth.oauth_consents (client_id);
CREATE INDEX oauth_consents_user_id_idx ON auth.oauth_consents (user_id);
CREATE INDEX oauth_consents_reference_id_idx ON auth.oauth_consents (reference_id);

CREATE TABLE auth.oauth_client_assertions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expires_at timestamptz NOT NULL
);

GRANT SELECT, INSERT, UPDATE, DELETE
  ON auth.jwks, auth.oauth_clients, auth.oauth_resources, auth.oauth_client_resources,
     auth.oauth_refresh_tokens, auth.oauth_access_tokens, auth.oauth_consents,
     auth.oauth_client_assertions
  TO zapet_app;

-- Autorização de uma ferramenta de IA: um projeto e um modo (D-94). Nasce na página de
-- autorização (`authorized_at` vazio, presa à sessão do painel que escolheu) e vale quando o
-- primeiro token sai. Desconectar grava `revoked_at`: o MCP confere a cada chamada.
CREATE TABLE public.mcp_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  project_id uuid NOT NULL,
  -- Membro da conta que autorizou (o dono vê todas; o membro, as dele).
  user_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('test', 'live')),
  -- Sessão do painel que escolheu o projeto e o modo, até o primeiro token sair.
  auth_session_id uuid,
  -- Ferramenta (cliente OAuth) e o nome que ela declarou no registro, para a lista.
  client_id text NOT NULL CHECK (length(client_id) BETWEEN 1 AND 200),
  client_name text CHECK (client_name IS NULL OR length(client_name) BETWEEN 1 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  authorized_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  FOREIGN KEY (project_id, tenant_id) REFERENCES public.projects (id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, tenant_id) REFERENCES public.users (id, tenant_id) ON DELETE CASCADE
);
-- Lista de Ferramentas de IA do projeto, da mais nova para a mais antiga.
CREATE INDEX mcp_authorizations_project_idx
  ON public.mcp_authorizations (tenant_id, project_id, created_at DESC);
-- Escolha pendente da sessão (a página de autorização → o primeiro token).
CREATE INDEX mcp_authorizations_pending_idx
  ON public.mcp_authorizations (tenant_id, auth_session_id)
  WHERE authorized_at IS NULL AND revoked_at IS NULL;

ALTER TABLE public.mcp_authorizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.mcp_authorizations
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON public.mcp_authorizations TO zapet_app;
