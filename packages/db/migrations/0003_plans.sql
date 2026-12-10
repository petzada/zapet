-- 0003_plans: plano da conta, franquia e extras (D-09, D-10, D-45, D-85, D-86).
--
-- Preço e franquia dos planos de tabela NÃO ficam no banco: vêm de `@zapet/pricing`. Aqui fica só
-- o que é da conta: qual plano, quantos extras pagos, o teto de extras e, no Agência, o contrato.
-- O status da assinatura (trial, ativa, suspensa) e o ciclo chegam com o checkout e a régua
-- (F4-03, F4-04).

-- Uma assinatura por conta. A franquia é da conta inteira (D-13).
CREATE TABLE public.subscriptions (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants (id) ON DELETE CASCADE,
  plan text NOT NULL CHECK (plan IN ('solo', 'builder', 'constructor', 'agency')),
  -- Contrato do Agência (D-85): só nele, e obrigatório nele.
  agency_included integer CHECK (agency_included > 0),
  agency_monthly_cents integer CHECK (agency_monthly_cents > 0),
  -- Extras pagos e ativos: comprados (D-86) ou vindos de downgrade (D-45).
  extras integer NOT NULL DEFAULT 0 CHECK (extras >= 0),
  -- Teto de extras que a conta compra sozinha: 5 sem análise (D-86, MAX_EXTRAS_WITHOUT_REVIEW em
  -- @zapet/billing). Sobe pelo admin depois da análise.
  extras_limit integer NOT NULL DEFAULT 5 CHECK (extras_limit >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((plan = 'agency') = (agency_included IS NOT NULL AND agency_monthly_cents IS NOT NULL)),
  CHECK (plan = 'agency' OR (agency_included IS NULL AND agency_monthly_cents IS NULL))
);

-- Compra de extra (D-86): nasce `pending` com a chave da cobrança gravada antes do envio (D-126)
-- e só vira `paid` quando o pagamento cai; aí `subscriptions.extras` sobe e a instância pode ser
-- criada. Pendente vencida não ocupa lugar no teto.
CREATE TABLE public.extra_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.subscriptions (tenant_id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'canceled')),
  method text NOT NULL CHECK (method IN ('card', 'pix')),
  -- Pró-rata do R$ 39,90 (D-10), calculado em @zapet/billing. Mínimo dos gateways: R$ 1,00.
  amount_cents integer NOT NULL CHECK (amount_cents >= 100),
  -- `chargeKey()` de @zapet/billing, finalidade `extra`. Sem dado pessoal.
  charge_key text NOT NULL UNIQUE CHECK (charge_key LIKE 'zapet:extra:%'),
  expires_at timestamptz NOT NULL,
  paid_at timestamptz,
  canceled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
  CHECK ((status = 'canceled') = (canceled_at IS NOT NULL))
);
CREATE INDEX extra_purchases_tenant_pending_idx ON public.extra_purchases (tenant_id, expires_at)
  WHERE status = 'pending';

-- Instâncias reais por conta (a franquia conta só `live`; o sandbox é de graça).
CREATE INDEX instances_tenant_live_idx ON public.instances (tenant_id) WHERE mode = 'live';

ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.extra_purchases ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON public.subscriptions
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());
CREATE POLICY tenant_isolation ON public.extra_purchases
  USING (tenant_id = app.current_tenant_id()) WITH CHECK (tenant_id = app.current_tenant_id());

-- A compra de extra é histórico de cobrança: a aplicação não apaga.
GRANT SELECT, INSERT, UPDATE ON public.subscriptions, public.extra_purchases TO zapet_app;
