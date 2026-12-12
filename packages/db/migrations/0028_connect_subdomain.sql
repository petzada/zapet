-- 0028_connect_subdomain: subdomínio da agência na página de conexão (F7-02b, D-14, decisão do
-- fundador na issue #78).
--
-- Sai o domínio próprio da agência via Cloudflare for SaaS (Custom Hostnames, custo por hostname).
-- No lugar, cada agência (Agentes 3+) pode ter um endereço nosso, `<slug>.zapet.dev`, que abre a
-- página de conexão com a marca dela. O certificado é o Universal SSL da zona (cobre `*.zapet.dev`,
-- um nível), sem custo por endereço.
--
-- - O slug é único no Zapet inteiro (chave primária). Uma conta tem no máximo um atual
--   (`released_at IS NULL`).
-- - Trocar ou tirar o endereço não o libera na hora: a linha fica com `released_at` e só outra
--   conta pode usá-lo 30 dias depois (`app.purge_connect_subdomain`). Um link antigo não vira a
--   página de outra agência. O número 30 é o `CONNECT_SUBDOMAIN_QUARANTINE_DAYS` do
--   `@zapet/contracts`; fica fixo aqui para a aplicação não conseguir encurtar.
-- - Tudo com RLS por tenant (D-56, D-121); só a disponibilidade (que olha as outras contas) passa por
--   funções SECURITY DEFINER que recebem o slug e devolvem o mínimo.

-- ---------------------------------------------------------------------------------------------
-- Fora: domínio próprio (0027)

DROP FUNCTION app.resolve_connect_domain(text);
-- O índice único e o CHECK que juntava domínio e status caem junto com as colunas.
ALTER TABLE public.connect_brands
  DROP COLUMN custom_domain,
  DROP COLUMN domain_status,
  DROP COLUMN domain_hostname_id;

-- ---------------------------------------------------------------------------------------------
-- Subdomínio da agência

CREATE TABLE public.connect_subdomains (
  -- 3 a 30 de [a-z0-9-], sem hífen no começo, no fim nem dois seguidos. A lista de nomes
  -- reservados (api, app, docs...) é conferida pela aplicação.
  slug text PRIMARY KEY CHECK (
    length(slug) BETWEEN 3 AND 30
    AND slug ~ '^[a-z0-9][a-z0-9-]*[a-z0-9]$'
    AND position('--' IN slug) = 0),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Quando deixou de ser o endereço da conta (troca ou remoção). NULL: é o atual.
  released_at timestamptz,
  CHECK (released_at IS NULL OR released_at >= created_at)
);
-- Um endereço atual por conta.
CREATE UNIQUE INDEX connect_subdomains_current_key ON public.connect_subdomains (tenant_id)
  WHERE released_at IS NULL;
CREATE INDEX connect_subdomains_tenant_idx ON public.connect_subdomains (tenant_id, created_at DESC);

ALTER TABLE public.connect_subdomains ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.connect_subdomains
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

-- De quem é o endereço agora: a conta que o usa ou que o largou há menos de 30 dias. Sem linha:
-- livre. Usado pela consulta de disponibilidade do painel (o slug de outra conta não é visível pela
-- RLS).
CREATE FUNCTION app.connect_subdomain_holder(p_slug text)
  RETURNS TABLE (tenant_id uuid, is_current boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT s.tenant_id, s.released_at IS NULL
      FROM public.connect_subdomains s
     WHERE s.slug = lower(p_slug)
       AND (s.released_at IS NULL OR s.released_at > now() - interval '30 days')
  $$;

-- Apaga o registro de um endereço largado há mais de 30 dias, de qualquer conta, para ele poder ser
-- usado de novo. Não mexe em endereço atual nem em quarentena.
CREATE FUNCTION app.purge_connect_subdomain(p_slug text)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    DELETE FROM public.connect_subdomains s
     WHERE s.slug = lower(p_slug)
       AND s.released_at IS NOT NULL
       AND s.released_at <= now() - interval '30 days'
  $$;

REVOKE ALL ON FUNCTION app.connect_subdomain_holder(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.purge_connect_subdomain(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.connect_subdomain_holder(text) TO zapet_app;
GRANT EXECUTE ON FUNCTION app.purge_connect_subdomain(text) TO zapet_app;
GRANT SELECT, INSERT, UPDATE ON public.connect_subdomains TO zapet_app;
