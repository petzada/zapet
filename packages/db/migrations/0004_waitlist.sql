-- 0004_waitlist: lista de espera do site (F1-03, D-66 fase 1, D-99, D-101).
--
-- Só o e-mail (D-99) e o aceite LGPD, com versão e data (D-60). Quem entra na lista ainda não
-- tem conta, então a tabela não é de tenant: fica fechada para a aplicação (RLS ligada, sem
-- política e sem GRANT), que só grava pela função abaixo. Ler a lista (convites do beta, D-97)
-- fica para o admin (F6-06).

CREATE TABLE public.waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Sempre em minúsculas: o dedupe é pelo e-mail.
  email text NOT NULL UNIQUE CHECK (length(email) BETWEEN 3 AND 320 AND email = lower(email)),
  -- Versão do texto de aceite mostrado no formulário e a data do clique (D-60).
  consent_version text NOT NULL CHECK (length(consent_version) BETWEEN 1 AND 40),
  consent_accepted_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.waitlist_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.waitlist_entries FROM PUBLIC;

-- Entra na lista ou devolve a inscrição que já existe (dedupe: nunca cria uma segunda nem
-- troca o aceite já gravado). `created` diz qual dos dois aconteceu; `joined_at` é a data de
-- entrada, mostrada no "Você já está na lista desde ...". Não devolve nem lista e-mails.
CREATE FUNCTION app.join_waitlist(p_email text, p_consent_version text)
  RETURNS TABLE (joined_at timestamptz, created boolean)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    WITH inserted AS (
      INSERT INTO public.waitlist_entries (email, consent_version)
      VALUES (lower(p_email), p_consent_version)
      ON CONFLICT (email) DO NOTHING
      RETURNING created_at
    )
    SELECT i.created_at, true FROM inserted i
    UNION ALL
    SELECT w.created_at, false FROM public.waitlist_entries w
     WHERE w.email = lower(p_email) AND NOT EXISTS (SELECT 1 FROM inserted)
  $$;

REVOKE ALL ON FUNCTION app.join_waitlist(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.join_waitlist(text, text) TO zapet_app;
