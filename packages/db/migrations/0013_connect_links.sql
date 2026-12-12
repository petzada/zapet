-- 0013_connect_links: link de conexão de uma instância (F3-05, D-14, D-107, D-128).
--
-- Quem tem a instância gera, pelo painel, um link público (`conectar.zapet.dev/<token>`) para a
-- pessoa com o celular conectar o WhatsApp sem criar conta. O link:
--   - guarda só o SHA-256 do token (o token em claro aparece uma vez, na criação);
--   - vale 24 h (`expires_at`) e uma conexão (`connected_at`): depois de usado, não gera QR;
--   - pode ser cancelado (`revoked_at`); gerar outro cancela o anterior na hora;
--   - marca quando foi aberto pela primeira vez (`opened_at`), para o painel mostrar.
-- `inviter_name` é o nome que a página mostra em "<nome> pediu para conectar": quem gera escolhe
-- (o nome da conta pode ser um e-mail, que não vai para página pública).
-- Nenhuma coluna guarda telefone nem conteúdo de mensagem (D-40, D-73).
CREATE TABLE public.connect_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  instance_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  inviter_name text CHECK (inviter_name IS NULL OR length(inviter_name) BETWEEN 1 AND 100),
  expires_at timestamptz NOT NULL,
  opened_at timestamptz,
  connected_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at),
  FOREIGN KEY (instance_id, tenant_id) REFERENCES public.instances (id, tenant_id) ON DELETE CASCADE
);
-- Links da instância, do mais novo para o mais antigo (painel e "cancela o anterior").
CREATE INDEX connect_links_instance_idx
  ON public.connect_links (tenant_id, instance_id, created_at DESC);

ALTER TABLE public.connect_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.connect_links
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

-- A página pública só tem o token, antes de se saber o tenant: a RLS esconderia a linha. Roda com
-- os direitos da dona das tabelas e devolve só o necessário para abrir a transação do tenant
-- certo (o resto é lido dentro dela, com a RLS). Recebe o hash, nunca o token. Devolve também o
-- link vencido ou cancelado: a página diz qual dos dois aconteceu.
CREATE FUNCTION app.resolve_connect_link(p_token_hash text)
  RETURNS TABLE (link_id uuid, tenant_id uuid, tenant_status text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT l.id, l.tenant_id, t.status
      FROM public.connect_links l
      JOIN public.tenants t ON t.id = l.tenant_id
     WHERE l.token_hash = p_token_hash
  $$;

REVOKE ALL ON FUNCTION app.resolve_connect_link(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_connect_link(text) TO zapet_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.connect_links TO zapet_app;
