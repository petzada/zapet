-- 0002_auth: login do painel com Better Auth (D-30, D-57), aceite dos termos (clickwrap, D-60,
-- D-93.16) e ligação entre a identidade de login e o membro da conta (D-13, D-80).
--
-- Identidade de login é global (uma pessoa, um e-mail), não é dado de tenant: as tabelas do
-- Better Auth ficam no schema `auth`, sem RLS, e são lidas antes de se saber o tenant. Dado de
-- tenant continua em `public`, com RLS (D-56, D-121).

CREATE SCHEMA IF NOT EXISTS auth;

-- Tabelas do Better Auth (modelos user, session, account, verification e rateLimit), com os
-- nomes de coluna em snake_case mapeados em apps/api/src/auth/better-auth.ts.
CREATE TABLE auth.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL DEFAULT '',
  email text NOT NULL UNIQUE CHECK (length(email) BETWEEN 3 AND 320),
  email_verified boolean NOT NULL DEFAULT false,
  image text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expires_at timestamptz NOT NULL,
  token text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  ip_address text,
  user_agent text,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE
);
CREATE INDEX sessions_user_id_idx ON auth.sessions (user_id);

CREATE TABLE auth.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL,
  provider_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  -- Tokens do Google chegam cifrados pelo Better Auth (`encryptOAuthTokens`).
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  -- Sem senha no Zapet (D-30): fica sempre NULL.
  password text CHECK (password IS NULL),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, account_id)
);
CREATE INDEX accounts_user_id_idx ON auth.accounts (user_id);

-- Tokens do link mágico (gravados como hash) e estado do OAuth.
CREATE TABLE auth.verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier text NOT NULL,
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verifications_identifier_idx ON auth.verifications (identifier);

-- Limite de tentativas do Better Auth. No Worker a instância de auth é criada por requisição,
-- então o contador precisa morar no banco, não na memória.
CREATE TABLE auth.rate_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  count integer NOT NULL,
  last_request bigint NOT NULL
);

-- Aceite dado no cadastro, antes de existir conta (D-60, D-93.16). Guardado aqui e copiado para
-- `public.terms_acceptances` no 1º login, com a data original do clique. A aplicação não lê nem
-- escreve esta tabela direto: só pelas funções abaixo.
CREATE TABLE auth.signup_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- E-mail em minúsculas (link mágico). NULL no Google, em que o vínculo é pelo cookie com o id.
  email text CHECK (email IS NULL OR email = lower(email)),
  terms_version text NOT NULL CHECK (length(terms_version) BETWEEN 1 AND 40),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz,
  claimed_by uuid REFERENCES auth.users (id) ON DELETE SET NULL
);
CREATE INDEX signup_consents_email_idx ON auth.signup_consents (email) WHERE claimed_at IS NULL;

-- Membro da conta ligado à identidade de login. Uma identidade, uma conta no MVP; organizações
-- com vários membros (D-16, D-57) trocam este índice quando chegarem.
ALTER TABLE public.users ADD COLUMN auth_user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL;
CREATE UNIQUE INDEX users_auth_user_id_key ON public.users (auth_user_id);
-- Alvo da FK composta de terms_acceptances: aceite e membro sempre do mesmo tenant.
ALTER TABLE public.users ADD CONSTRAINT users_id_tenant_key UNIQUE (id, tenant_id);

-- Aceites dos termos (clickwrap, D-60, D-93.16): versão e data. Só cresce: a aplicação não tem
-- UPDATE nem DELETE aqui.
CREATE TABLE public.terms_acceptances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  terms_version text NOT NULL CHECK (length(terms_version) BETWEEN 1 AND 40),
  accepted_at timestamptz NOT NULL,
  context text NOT NULL CHECK (context IN ('signup', 'checkout', 'reacceptance')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id, tenant_id) REFERENCES public.users (id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX terms_acceptances_tenant_idx ON public.terms_acceptances (tenant_id, accepted_at DESC);

ALTER TABLE public.terms_acceptances ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.terms_acceptances
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

-- Login → conta. Roda antes de se saber o tenant (como resolve_api_key), com os direitos da dona
-- das tabelas, e devolve só o necessário para abrir a transação do tenant certo.
CREATE FUNCTION app.resolve_auth_user(p_auth_user_id uuid)
  RETURNS TABLE (user_id uuid, tenant_id uuid, role text, tenant_status text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT u.id, u.tenant_id, u.role, t.status
      FROM public.users u
      JOIN public.tenants t ON t.id = u.tenant_id
     WHERE u.auth_user_id = p_auth_user_id
  $$;

-- Grava o aceite do cadastro e devolve o id (vai no cookie, no caso do Google).
CREATE FUNCTION app.record_signup_consent(p_email text, p_terms_version text, p_ttl_seconds integer)
  RETURNS uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    INSERT INTO auth.signup_consents (email, terms_version, expires_at)
    VALUES (lower(p_email), p_terms_version,
            now() + make_interval(secs => greatest(1, least(p_ttl_seconds, 86400))))
    RETURNING id
  $$;

-- Consome o aceite do cadastro mais recente desta pessoa: pelo e-mail já verificado ou pelo id
-- do cookie. Roda dentro da transação que cria a conta; se ela desfizer, o aceite volta a valer.
CREATE FUNCTION app.claim_signup_consent(p_auth_user_id uuid, p_email text, p_consent_id uuid)
  RETURNS TABLE (terms_version text, accepted_at timestamptz)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    UPDATE auth.signup_consents c
       SET claimed_at = now(), claimed_by = p_auth_user_id
     WHERE c.id = (
       SELECT s.id FROM auth.signup_consents s
        WHERE s.claimed_at IS NULL
          AND s.expires_at > now()
          AND ((p_email IS NOT NULL AND s.email = lower(p_email))
               OR (p_consent_id IS NOT NULL AND s.id = p_consent_id))
        ORDER BY s.accepted_at DESC
        LIMIT 1
        FOR UPDATE SKIP LOCKED)
    RETURNING c.terms_version, c.accepted_at
  $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_auth_user(uuid) TO zapet_app;
GRANT EXECUTE ON FUNCTION app.record_signup_consent(text, text, integer) TO zapet_app;
GRANT EXECUTE ON FUNCTION app.claim_signup_consent(uuid, text, uuid) TO zapet_app;

-- O Better Auth (conectado como a aplicação) lê e escreve as próprias tabelas.
REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM PUBLIC;
GRANT USAGE ON SCHEMA auth TO zapet_app;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON auth.users, auth.sessions, auth.accounts, auth.verifications, auth.rate_limits TO zapet_app;
GRANT SELECT, INSERT ON public.terms_acceptances TO zapet_app;
