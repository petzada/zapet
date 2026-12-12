-- 0014_plan_ladder: escada nova de planos (D-133, D-134, D-140).
--
-- Degraus: `api` (R$ 37 por número, quantidade livre), `agents_1`, `agents_3`, `agents_10` e
-- `agency` (contrato). Preço, franquia e unitário continuam fora do banco: vêm de `@zapet/pricing`.
--
-- Migração dos planos antigos de API (D-133): o de 1 número vira `api` com 1; os de 3 e 10
-- números viram `api` com a mesma quantidade (3 e 10). Os extras pagos continuam como estão; a
-- partir daqui cada extra custa o unitário do plano (D-134).

ALTER TABLE public.subscriptions DROP CONSTRAINT IF EXISTS subscriptions_plan_check;

-- Só no `api`: números contratados, em quantidade livre.
ALTER TABLE public.subscriptions ADD COLUMN quantity integer CHECK (quantity > 0);

-- Histórico de todos os números do plano (D-140): 7 dias de base; 30 ou 90 com add-on mensal.
ALTER TABLE public.subscriptions
  ADD COLUMN retention_days smallint NOT NULL DEFAULT 7 CHECK (retention_days IN (7, 30, 90));

UPDATE public.subscriptions
   SET quantity = CASE plan WHEN 'solo' THEN 1 WHEN 'builder' THEN 3 WHEN 'constructor' THEN 10 END,
       plan = 'api',
       updated_at = now()
 WHERE plan IN ('solo', 'builder', 'constructor');

ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_plan_check
    CHECK (plan IN ('api', 'agents_1', 'agents_3', 'agents_10', 'agency')),
  ADD CONSTRAINT subscriptions_quantity_check_api CHECK ((plan = 'api') = (quantity IS NOT NULL));

COMMENT ON COLUMN public.extra_purchases.amount_cents IS
  'Pró-rata do unitário do plano (D-134), calculado em @zapet/billing. Mínimo dos gateways: R$ 1,00.';
