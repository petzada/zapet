-- 0027_team_brand: extras de agência (F7-02, D-135, D-14, D-68, D-57).
--
-- 1. Membros de time (Agentes 10 e Agência): convite por e-mail com link de uso único e validade
--    curta; o convidado entra na conta com o papel dado (admin ou member). Remover o membro
--    desliga a identidade de login da conta (`auth_user_id` NULL) e grava `removed_at`; as sessões
--    dele são apagadas pela aplicação na mesma hora.
-- 2. Marca do link de conexão (Agentes 3+): nome, cor (hex validado), logo no R2 (tipo e tamanho
--    validados, sem SVG) e domínio próprio (atrás de flag; o certificado é da Cloudflare for SaaS).
--
-- Nenhuma coluna guarda conteúdo de mensagem nem telefone (D-40, D-73). Tudo com RLS por tenant
-- (D-56, D-121); o que roda antes de se saber o tenant passa por funções SECURITY DEFINER que
-- recebem hash (nunca o token) e devolvem só o necessário.

-- ---------------------------------------------------------------------------------------------
-- Membros

ALTER TABLE public.users ADD COLUMN removed_at timestamptz;
-- Removido não tem login ligado: a identidade fica livre para outra conta.
ALTER TABLE public.users ADD CONSTRAINT users_removed_unlinked
  CHECK (removed_at IS NULL OR auth_user_id IS NULL);
-- Dono não sai da conta (há sempre exatamente um, o que criou).
ALTER TABLE public.users ADD CONSTRAINT users_owner_not_removed
  CHECK (removed_at IS NULL OR role <> 'owner');

-- Quem criou a key (painel ou aprovação do `npx zapet login`). Ao remover o membro, as keys de
-- origem `cli` dele são revogadas; as do painel ficam (são da integração da conta). Sem FK: o
-- membro removido continua na tabela (`removed_at`), e keys antigas ficam com NULL.
ALTER TABLE public.api_keys ADD COLUMN created_by uuid;
CREATE INDEX api_keys_created_by_idx ON public.api_keys (tenant_id, created_by)
  WHERE created_by IS NOT NULL AND revoked_at IS NULL;

CREATE TABLE public.team_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  -- E-mail em minúsculas: só a identidade de login com este e-mail aceita.
  email text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
  role text NOT NULL CHECK (role IN ('admin', 'member')),
  -- SHA-256 (hex) do token do link; o token em claro aparece uma vez, na criação.
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  invited_by uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_user_id uuid,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at),
  CHECK (accepted_at IS NULL OR revoked_at IS NULL),
  FOREIGN KEY (invited_by, tenant_id) REFERENCES public.users (id, tenant_id) ON DELETE CASCADE
);
-- Um convite em aberto por e-mail na conta: convidar de novo cancela o anterior antes.
CREATE UNIQUE INDEX team_invites_open_email_key
  ON public.team_invites (tenant_id, email) WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE INDEX team_invites_tenant_idx ON public.team_invites (tenant_id, created_at DESC);

ALTER TABLE public.team_invites ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.team_invites
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

-- O link do convite chega antes de se saber o tenant. Devolve também convite vencido, usado ou
-- cancelado: quem chama decide (o resto é lido dentro da transação do tenant, com a RLS).
CREATE FUNCTION app.resolve_team_invite(p_token_hash text)
  RETURNS TABLE (invite_id uuid, tenant_id uuid, tenant_status text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT i.id, i.tenant_id, t.status
      FROM public.team_invites i
      JOIN public.tenants t ON t.id = i.tenant_id
     WHERE i.token_hash = p_token_hash
  $$;

-- Beta fechado (F2-14): quem tem convite de time em aberto também pode criar a identidade de login
-- (o hook `user.create.before` do Better Auth). Só diz sim ou não.
CREATE FUNCTION app.has_open_team_invite(p_email text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.team_invites i
       WHERE i.email = lower(p_email)
         AND i.accepted_at IS NULL
         AND i.revoked_at IS NULL
         AND i.expires_at > now())
  $$;

-- ---------------------------------------------------------------------------------------------
-- Marca do link de conexão

CREATE TABLE public.connect_brands (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants (id) ON DELETE CASCADE,
  display_name text CHECK (display_name IS NULL OR length(display_name) BETWEEN 1 AND 60),
  -- Só hex de 6 dígitos, minúsculo: nada de CSS livre.
  accent_color text CHECK (accent_color IS NULL OR accent_color ~ '^#[0-9a-f]{6}$'),
  -- Objeto no R2 `zapet-media`, prefixo próprio (o expurgo da mídia não passa por ele).
  logo_key text CHECK (logo_key IS NULL OR logo_key ~ '^brand-logos/[0-9a-f-]{36}/[0-9a-f-]{36}$'),
  logo_type text CHECK (logo_type IS NULL OR logo_type IN ('image/png', 'image/jpeg', 'image/webp')),
  logo_size integer CHECK (logo_size IS NULL OR logo_size BETWEEN 1 AND 262144),
  logo_updated_at timestamptz,
  -- Domínio próprio da página de conexão (ex.: conectar.agencia.com.br), em minúsculas.
  custom_domain text CHECK (
    custom_domain IS NULL
    OR (length(custom_domain) BETWEEN 4 AND 253
        AND custom_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$')),
  domain_status text CHECK (domain_status IS NULL OR domain_status IN ('pending', 'active', 'failed')),
  -- Id do Custom Hostname na Cloudflare for SaaS, quando a integração está ligada.
  domain_hostname_id text CHECK (domain_hostname_id IS NULL OR length(domain_hostname_id) BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((logo_key IS NULL) = (logo_type IS NULL) AND (logo_key IS NULL) = (logo_size IS NULL)),
  CHECK ((custom_domain IS NULL) = (domain_status IS NULL))
);
-- Um domínio, uma conta.
CREATE UNIQUE INDEX connect_brands_domain_key ON public.connect_brands (custom_domain)
  WHERE custom_domain IS NOT NULL;

ALTER TABLE public.connect_brands ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.connect_brands
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

-- CORS da página aberta no domínio próprio: a API só sabe a origem. Devolve o tenant do domínio
-- ativo (a flag é conferida pela aplicação), nada mais.
CREATE FUNCTION app.resolve_connect_domain(p_hostname text)
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT b.tenant_id
      FROM public.connect_brands b
     WHERE b.custom_domain = lower(p_hostname)
       AND b.domain_status = 'active'
  $$;

REVOKE ALL ON FUNCTION app.resolve_team_invite(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.has_open_team_invite(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.resolve_connect_domain(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_team_invite(text) TO zapet_app;
GRANT EXECUTE ON FUNCTION app.has_open_team_invite(text) TO zapet_app;
GRANT EXECUTE ON FUNCTION app.resolve_connect_domain(text) TO zapet_app;
GRANT SELECT, INSERT, UPDATE ON public.team_invites TO zapet_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.connect_brands TO zapet_app;
