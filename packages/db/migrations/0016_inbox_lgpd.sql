-- 0016_inbox_lgpd: LGPD por contato e Inbox desligada por instância (F3-08, D-63, D-93.11).
--
-- - `instances.inbox_enabled`: com `false` a instância fica no modo "só relay": o consumidor da
--   fila não grava mais mensagens na Inbox (os eventos continuam indo para o webhook) e o log de
--   entregas mascara o payload depois da entrega. As conversas (`chats`) continuam: são o mapa
--   do `chat_id` estável (D-19) e o endereço para responder.
-- - Máscara do log (D-93.11): um gatilho em `webhook_deliveries` troca o `data` do envelope por
--   `{"masked": true}` quando a entrega chega a um estado final (`succeeded`, `failed`,
--   `discarded`, `expired`) e a instância do evento está com a Inbox desligada. Antes disso o
--   payload precisa ficar inteiro para as novas tentativas. Gatilho, e não código da entrega,
--   para valer em todo caminho (entrega, reenvio, descarte e expiração do backlog).
-- - Apagar os dados de um contato e desligar a Inbox apagando o que já estava guardado usam a
--   mesma máscara nas entregas já terminadas (código em `apps/api/src/inbox/lgpd.ts`).
-- - Mídia recebida (`media`, 0015) ganha a conversa (`chat_id`) e, em grupo, quem mandou
--   (`sender_chat_id`): apagar um contato apaga também as mídias dele (linha e objeto no R2),
--   inclusive no modo "só relay", em que a Inbox não guarda a mensagem que levava o `media_id`.
--   São os `chat_...` estáveis (D-19), nunca o telefone (D-40). `null` no upload.

ALTER TABLE public.instances ADD COLUMN inbox_enabled boolean NOT NULL DEFAULT true;

ALTER TABLE public.media
  ADD COLUMN chat_id text CHECK (chat_id IS NULL OR chat_id ~ '^chat_[0-9A-Za-z]{22}$'),
  ADD COLUMN sender_chat_id text
    CHECK (sender_chat_id IS NULL OR sender_chat_id ~ '^chat_[0-9A-Za-z]{22}$');
-- Apagar os dados de um contato: as mídias da instância por conversa ou por remetente.
CREATE INDEX media_instance_chat_idx ON public.media (tenant_id, instance_id, chat_id)
  WHERE chat_id IS NOT NULL;
CREATE INDEX media_instance_sender_idx ON public.media (tenant_id, instance_id, sender_chat_id)
  WHERE sender_chat_id IS NOT NULL;

-- Uuid interno de um id público (`inst_...`, D-18): o mesmo base62 de largura fixa de
-- `apps/api/src/ids.ts`. `NULL` para id malformado, de outro prefixo ou fora de 128 bits.
CREATE FUNCTION app.uuid_from_public_id(p_prefix text, p_id text)
  RETURNS uuid
  LANGUAGE plpgsql IMMUTABLE STRICT
  SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    v_alphabet constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
    v_body text;
    v_n numeric := 0;
    v_hex text := '';
  BEGIN
    IF p_id !~ ('^' || p_prefix || '_[0-9A-Za-z]{22}$') THEN
      RETURN NULL;
    END IF;
    v_body := substr(p_id, length(p_prefix) + 2);
    FOR i IN 1..22 LOOP
      v_n := v_n * 62 + (strpos(v_alphabet, substr(v_body, i, 1)) - 1);
    END LOOP;
    IF v_n >= 340282366920938463463374607431768211456 THEN
      RETURN NULL;
    END IF;
    FOR i IN 1..32 LOOP
      v_hex := substr('0123456789abcdef', mod(v_n, 16)::integer + 1, 1) || v_hex;
      v_n := div(v_n, 16);
    END LOOP;
    RETURN v_hex::uuid;
  END
  $$;

-- O envelope de uma entrega como objeto. A aplicação grava o envelope como texto JSON (o
-- `payload` guarda uma string JSON com o corpo exato enviado); um objeto JSON também vale.
CREATE FUNCTION app.event_payload(p_payload json)
  RETURNS jsonb
  LANGUAGE sql IMMUTABLE STRICT
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT CASE WHEN json_typeof(p_payload) = 'string' THEN (p_payload #>> '{}')::jsonb
                ELSE p_payload::jsonb END
  $$;
GRANT EXECUTE ON FUNCTION app.event_payload(json) TO zapet_app;

-- O envelope com o `data` trocado por `{"masked": true}`: ficam só os metadados do envelope
-- (id, tipo, datas, ids do projeto e da instância), no mesmo formato em que estava guardado.
-- Aplicar duas vezes dá o mesmo resultado.
CREATE FUNCTION app.mask_event_payload(p_payload json)
  RETURNS json
  LANGUAGE sql IMMUTABLE STRICT
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT CASE WHEN json_typeof(p_payload) = 'string'
                THEN to_json((app.event_payload(p_payload)
                              || jsonb_build_object('data', jsonb_build_object('masked', true)))::text)
                ELSE (app.event_payload(p_payload)
                      || jsonb_build_object('data', jsonb_build_object('masked', true)))::json
           END
  $$;
GRANT EXECUTE ON FUNCTION app.mask_event_payload(json) TO zapet_app;

-- Gatilho da máscara. `SECURITY DEFINER` para ler `instances` com o `tenant_id` da própria linha,
-- seja quem for que mude o status (entrega, painel, manutenção).
CREATE FUNCTION app.mask_relay_only_delivery()
  RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  BEGIN
    IF EXISTS (
      SELECT 1 FROM public.instances i
       WHERE i.tenant_id = NEW.tenant_id
         AND i.id = app.uuid_from_public_id('inst', app.event_payload(NEW.payload)->>'instance_id')
         AND NOT i.inbox_enabled
    ) THEN
      NEW.payload := app.mask_event_payload(NEW.payload);
    END IF;
    RETURN NEW;
  END
  $$;
REVOKE ALL ON FUNCTION app.mask_relay_only_delivery() FROM PUBLIC;

-- Na tabela-mãe: vale para a partição padrão, as mensais que já existem e as que a manutenção
-- anexar depois (o `ATTACH PARTITION` copia o gatilho).
CREATE TRIGGER webhook_deliveries_relay_only_mask
  BEFORE UPDATE OF status ON public.webhook_deliveries
  FOR EACH ROW
  WHEN (NEW.status IN ('succeeded', 'failed', 'discarded', 'expired')
        AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION app.mask_relay_only_delivery();
