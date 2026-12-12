-- 0015_media: mídia hospedada pelo Zapet (F3-07, D-23, D-93.17, D-129, D-140).
--
-- Uma linha por arquivo no R2 (`MEDIA_BUCKET`) que o cliente alcança por `med_...`:
--   - `upload`: enviado em `POST /v1/media` ou em `base64` no envio; fica 24 h (D-23);
--   - `received`: mídia recebida, copiada pelo `apps/ingress` (`inbound-media/`); fica pelo prazo
--     de retenção da instância (D-140: 7, 30 ou 90 dias; até a F8-02, 7 dias).
-- `expires_at` é o fim do prazo: depois dele a API responde 404 e o Cron diário apaga o objeto no
-- R2 e a linha (`app.expired_media` lista os vencidos de todos os tenants).
--
-- Sem FK para projeto e instância de propósito: apagar um deles não pode apagar a linha antes do
-- objeto no R2 (ficaria órfão). A linha sai só pelo expurgo, junto do objeto.
-- Nenhuma coluna guarda telefone nem conteúdo (D-40); `filename` é o nome que o cliente mandou.
CREATE TABLE public.media (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  project_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('live', 'test')),
  -- Instância da mídia recebida; `null` no upload.
  instance_id uuid,
  direction text NOT NULL CHECK (direction IN ('upload', 'received')),
  kind text NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'document', 'sticker')),
  r2_key text NOT NULL UNIQUE CHECK (length(r2_key) BETWEEN 1 AND 512),
  mime_type text CHECK (mime_type IS NULL OR length(mime_type) BETWEEN 1 AND 255),
  size_bytes bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  filename text CHECK (filename IS NULL OR length(filename) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > created_at),
  CHECK ((direction = 'received') = (instance_id IS NOT NULL))
);
-- Leitura por id, sempre com tenant e projeto (regra 3).
CREATE INDEX media_tenant_project_idx ON public.media (tenant_id, project_id, id);
-- Expurgo: os vencidos primeiro.
CREATE INDEX media_expires_idx ON public.media (expires_at);

ALTER TABLE public.media ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.media
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.media TO zapet_app;

-- O expurgo do Cron roda para todos os tenants, antes de se saber qual: a RLS esconderia as
-- linhas. Devolve só o necessário para apagar o objeto no R2 e, depois, a linha dentro da
-- transação do tenant (com a RLS valendo). Não apaga nada.
CREATE FUNCTION app.expired_media(p_limit integer)
  RETURNS TABLE (media_id uuid, tenant_id uuid, r2_key text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT m.id, m.tenant_id, m.r2_key
      FROM public.media m
     WHERE m.expires_at <= now()
     ORDER BY m.expires_at
     LIMIT greatest(1, least(p_limit, 1000))
  $$;

REVOKE ALL ON FUNCTION app.expired_media(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.expired_media(integer) TO zapet_app;
