-- 0012_beta_invites: convites do beta fechado (F2-14, D-97).
--
-- O fundador escolhe pessoas da lista de espera no admin (F6-06) e cada uma recebe um link de
-- cadastro válido só para aquele e-mail. Enquanto o cadastro estiver fechado (flag
-- `signup.open` em apps/api/src/invites), só cria conta quem tem convite em aberto.
--
-- Como a lista de espera, a tabela não é de tenant (quem é convidado ainda não tem conta): fica
-- fechada para a aplicação (RLS ligada, sem política e sem GRANT), que só usa as funções abaixo.
-- O token do link nunca é gravado: só o SHA-256 em hex, como as API keys.

CREATE TABLE public.beta_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Sempre em minúsculas: o convite vale para este e-mail e só para ele.
  email text NOT NULL CHECK (length(email) BETWEEN 3 AND 320 AND email = lower(email)),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  -- Preenchidos quando a conta é criada com o convite.
  accepted_at timestamptz,
  auth_user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  -- Reenviar o convite revoga o anterior (o link velho para de valer).
  revoked_at timestamptz,
  CHECK (expires_at > created_at)
);

-- No máximo um convite em aberto por e-mail.
CREATE UNIQUE INDEX beta_invites_open_email_idx
  ON public.beta_invites (email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

ALTER TABLE public.beta_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.beta_invites FROM PUBLIC;

-- Emite (ou reemite) o convite de um e-mail: revoga o que estiver em aberto e grava o novo.
-- Quem chama gera o token e manda só o hash.
CREATE FUNCTION app.issue_beta_invite(p_email text, p_token_hash text, p_ttl_seconds integer)
  RETURNS TABLE (invite_id uuid, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    IF p_ttl_seconds IS NULL OR p_ttl_seconds < 60 THEN
      RAISE EXCEPTION 'issue_beta_invite: validade mínima de 60 s';
    END IF;
    UPDATE public.beta_invites i SET revoked_at = now()
     WHERE i.email = lower(p_email) AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
    RETURN QUERY
      INSERT INTO public.beta_invites (email, token_hash, expires_at)
      VALUES (lower(p_email), p_token_hash, now() + make_interval(secs => p_ttl_seconds))
      RETURNING id, beta_invites.expires_at;
  END
  $$;

-- Estado do convite do link. `p_email` NULL (cadastro pelo Google, e-mail ainda desconhecido)
-- pula a conferência do e-mail. Não devolve o e-mail convidado.
--   not_found | revoked | used | expired | email_mismatch | valid
CREATE FUNCTION app.check_beta_invite(p_token_hash text, p_email text)
  RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT coalesce((
      SELECT CASE
        WHEN i.revoked_at IS NOT NULL THEN 'revoked'
        WHEN i.accepted_at IS NOT NULL THEN 'used'
        WHEN i.expires_at <= now() THEN 'expired'
        WHEN p_email IS NOT NULL AND i.email <> lower(p_email) THEN 'email_mismatch'
        ELSE 'valid'
      END
        FROM public.beta_invites i
       WHERE i.token_hash = p_token_hash
    ), 'not_found')
  $$;

-- O e-mail tem convite em aberto e dentro da validade? É a trava da criação da conta.
CREATE FUNCTION app.has_open_beta_invite(p_email text)
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.beta_invites i
       WHERE i.email = lower(p_email)
         AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
    )
  $$;

-- Marca o convite em aberto do e-mail como usado pela identidade de login recém-criada.
-- Devolve se havia convite para marcar (com o cadastro aberto, pode não haver).
CREATE FUNCTION app.accept_beta_invite(p_email text, p_auth_user_id uuid)
  RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    WITH accepted AS (
      UPDATE public.beta_invites i
         SET accepted_at = now(), auth_user_id = p_auth_user_id
       WHERE i.email = lower(p_email)
         AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
      RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM accepted)
  $$;

REVOKE ALL ON FUNCTION app.issue_beta_invite(text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.check_beta_invite(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.has_open_beta_invite(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.accept_beta_invite(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.issue_beta_invite(text, text, integer) TO zapet_app;
GRANT EXECUTE ON FUNCTION app.check_beta_invite(text, text) TO zapet_app;
GRANT EXECUTE ON FUNCTION app.has_open_beta_invite(text) TO zapet_app;
GRANT EXECUTE ON FUNCTION app.accept_beta_invite(text, uuid) TO zapet_app;
