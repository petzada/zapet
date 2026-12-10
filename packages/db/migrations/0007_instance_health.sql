-- 0007_instance_health: health check das instâncias de produção por Cron e aviso de número
-- desconectado (F3-10, D-83, D-95).
--
-- O Cron pergunta ao fornecedor o estado das instâncias que o Zapet acha conectadas. Quando uma
-- delas caiu sem ninguém pedir (o `disconnect` da API já grava `disconnected` antes, então não
-- abre episódio), nasce um episódio de queda nestas colunas:
--   down_since        quando o Cron viu a queda (início do episódio);
--   down_phone        o número que caiu (o `connected_phone` vira NULL fora de `connected`);
--   down_notified_at  quando o aviso por e-mail deste episódio saiu (um aviso por episódio).
-- Voltou a conectar: o episódio fecha (as três colunas voltam a NULL). Cair de novo abre outro.
-- `health_checked_at` é a última vez que o Cron conferiu a instância: as menos recentes vão
-- primeiro, para o lote limitado por execução girar entre todas.
-- O número é dado de conta, não de mensagem: nunca vai para log (D-40, D-73).
ALTER TABLE public.instances
  ADD COLUMN health_checked_at timestamptz,
  ADD COLUMN down_since timestamptz,
  ADD COLUMN down_phone text CHECK (down_phone ~ '^\+[1-9][0-9]{7,14}$'),
  ADD COLUMN down_notified_at timestamptz,
  ADD CONSTRAINT instances_down_episode
    CHECK (
      (down_since IS NULL AND down_phone IS NULL AND down_notified_at IS NULL)
      OR (down_since IS NOT NULL AND mode = 'live')
    );

-- Fila do Cron: instâncias de produção a conferir, por tenant, das menos recentes primeiro.
CREATE INDEX instances_health_queue_idx ON public.instances (tenant_id, health_checked_at)
  WHERE mode = 'live' AND provider_instance_name IS NOT NULL
    AND (status = 'connected' OR down_since IS NOT NULL);

-- Quedas ainda sem aviso, por tenant.
CREATE INDEX instances_down_pending_idx ON public.instances (tenant_id)
  WHERE down_since IS NOT NULL AND down_notified_at IS NULL;
