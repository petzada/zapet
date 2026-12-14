-- 0029_beta_entitlement: a conta própria (tenant com dono) também exige o convite do beta (F2-14,
-- D-97), e o convite de time só abre o login em conta ativa (F7-02).
--
-- Até aqui a trava do beta ficava só na criação da identidade de login (`auth.users`). Quem entrou
-- por convite de time e depois foi removido (ou nunca aceitou o convite) continuava com a
-- identidade: no login seguinte, o 1º login (`provisionAccount`) criava uma conta própria para ela,
-- sem convite do beta. Agora a conta própria só nasce para a identidade que usou um convite do
-- beta (ou com o cadastro aberto, ou com um convite do beta em aberto para o e-mail, que é
-- consumido na hora: `apps/api/src/invites/gate.ts`).

-- A identidade de login já usou um convite do beta? Só diz sim ou não.
CREATE OR REPLACE FUNCTION app.has_accepted_beta_invite(p_auth_user_id uuid)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.beta_invites i
       WHERE i.auth_user_id = p_auth_user_id AND i.accepted_at IS NOT NULL)
  $$;

-- Convite de time em conta suspensa ou encerrada não vale (o link já recusava, `resolve_team_invite`);
-- agora também não abre a criação da identidade de login.
CREATE OR REPLACE FUNCTION app.has_open_team_invite(p_email text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.team_invites i
        JOIN public.tenants t ON t.id = i.tenant_id
       WHERE i.email = lower(p_email)
         AND i.accepted_at IS NULL
         AND i.revoked_at IS NULL
         AND i.expires_at > now()
         AND t.status = 'active')
  $$;

REVOKE ALL ON FUNCTION app.has_accepted_beta_invite(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.has_accepted_beta_invite(uuid) TO zapet_app;
