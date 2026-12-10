// Suítes de contrato dos gateways. Roda contra os fakes no CI e contra o gateway real quando a
// chave está no ambiente (rodada manual, no tenant interno, D-109).
//
// - `describeCoreContract`: a MESMA suíte para o cartão (AbacatePay) e para o Pix (Woovi). Confere
//   o núcleo `GatewayCore`: a cobrança nasce com a marca do Zapet, a mesma chave nunca cobra duas
//   vezes, a consulta e a listagem acham pela chave, o reembolso total e o repetido, o que é barrado
//   antes de sair, e a triagem do webhook (aplicar só o do Zapet, lido da API; 401 sem prova; 200
//   para outro sistema da mesma conta, D-126).
// - `describeGatewayContract`: o núcleo + o que é só do cartão (validação de R$ 1,00, `cardToken`).
// - `describePixGatewayContract` (`pix-contract.ts`): o núcleo + o que é só do Pix (mandatos).
//
// Fica fora do build (só testes importam), porque depende do Vitest.
//
// Custo na rodada real: no cartão, cada cobrança é estornada no fim, mas a taxa não volta (D-114);
// por isso a suíte cobra o mínimo possível (os valores vêm do harness).
import { afterAll, describe, expect, it } from 'vitest';
import type { SimulatedDelivery } from '../abacatepay/webhook.js';
import { chargeOnce, MemoryAttemptStore } from '../charge.js';
import { GatewayError, isDefinitive, isGatewayError } from '../errors.js';
import { chargeKey, randomChargeKey } from '../key.js';
import { findChargesByKey } from '../reconcile.js';
import { refundCharge } from '../refund.js';
import {
  type BillingGateway,
  type CardSource,
  CHARGED_STATUSES,
  type Charge,
  type GatewayCore,
  type Payer,
  type WebhookRequest,
} from '../types.js';
import { validateCard } from '../validation.js';
import { screenWebhook } from '../webhook.js';

export interface GatewayContractOptions {
  /** Pula a suíte inteira (ex.: sem a chave do gateway real no ambiente). */
  readonly skip?: boolean;
  /** Tempo máximo por teste, em ms. O real precisa de mais. */
  readonly timeout?: number;
}

// ------------------------------------------------------------------------------------------------
// Núcleo comum
// ------------------------------------------------------------------------------------------------

export interface CoreContractHarness {
  readonly gateway: GatewayCore;
  /** Dono das cobranças de teste no Zapet (sem dado pessoal). */
  readonly ref: string;
  /** Valores, em centavos, da mensalidade, do extra e do upgrade. */
  readonly amounts: { readonly monthly: number; readonly extra: number; readonly upgrade: number };
  /** Menor valor aceito (R$ 1,00 nos dois meios). */
  readonly minimumCents: number;
  /**
   * Cria a cobrança da chave pelo caminho idempotente do meio de pagamento (cartão: `chargeOnce`
   * com o `cardToken`; Pix: QR avulso). Recusa ou barreira sai como `GatewayError`.
   */
  create(key: string, amountCents: number): Promise<Charge>;
  /** `create` já recebe o dinheiro (cartão). No Pix, o dinheiro só entra quando alguém paga. */
  readonly collectsOnCreate: boolean;
  /**
   * Faz o dinheiro entrar (o fake do Pix paga o QR). Ausente, e sem `collectsOnCreate`, o teste de
   * reembolso é pulado (a rodada real do Pix precisaria de alguém pagando o QR).
   */
  readonly collect?: (charge: Charge) => Promise<void>;
  /** Desfaz o que a suíte criou: estorna o recebido, apaga o QR em aberto. */
  cleanup(charge: Charge): Promise<void>;
  /** Webhook de cobrança paga, assinado como o gateway assina, para a cobrança dada. */
  paidWebhook(deliveryId: string, charge: Charge): Promise<WebhookRequest>;
  /** Webhook assinado de uma cobrança de outro sistema da mesma conta (sem a marca do Zapet). */
  foreignWebhook(deliveryId: string): Promise<WebhookRequest>;
  /** A mesma entrega sem a prova de origem (segredo ou assinatura). */
  withoutProof(request: WebhookRequest): WebhookRequest;
}

export function describeCoreContract(
  name: string,
  setup: () => CoreContractHarness,
  options: GatewayContractOptions = {},
): void {
  describe.skipIf(options.skip ?? false)(`contrato comum de gateway: ${name}`, () => {
    const timeout = options.timeout ?? 5_000;
    // Criado sob demanda: com a suíte pulada, `setup` nunca roda (e não exige chave).
    let harness: CoreContractHarness | undefined;
    const h = () => {
      harness ??= setup();
      return harness;
    };
    const created = new Map<string, Charge>();
    const track = (charge: Charge) => {
      created.set(charge.id, charge);
      return charge;
    };

    afterAll(async () => {
      if (!harness) return;
      for (const charge of created.values()) await harness.cleanup(charge);
    }, timeout * 4);

    it(
      'cria a cobrança com a marca do Zapet: mensalidade, extra e upgrade',
      async () => {
        for (const purpose of ['monthly', 'extra', 'upgrade'] as const) {
          const key = randomChargeKey(purpose, h().ref);
          const amountCents = h().amounts[purpose];
          const charge = track(await h().create(key, amountCents));
          expect(charge.key, purpose).toBe(key);
          expect(charge.amountCents, purpose).toBe(amountCents);
          expect(CHARGED_STATUSES, purpose).toContain(charge.status);
        }
      },
      timeout * 3,
    );

    it(
      'a mesma chave nunca cobra duas vezes',
      async () => {
        const key = chargeKey({
          purpose: 'monthly',
          ref: h().ref,
          attempt: `contrato-${Date.now()}`,
        });
        const first = track(await h().create(key, h().amounts.monthly));
        const second = await h().create(key, h().amounts.monthly);
        expect(second.id).toBe(first.id);
      },
      timeout * 2,
    );

    it(
      'consulta a cobrança com a marca e a acha na listagem pela chave',
      async () => {
        const key = randomChargeKey('extra', h().ref);
        const charge = track(await h().create(key, h().amounts.extra));
        const read = await h().gateway.getCharge(charge.id);
        expect(read.id).toBe(charge.id);
        expect(read.key).toBe(key);
        expect(read.amountCents).toBe(h().amounts.extra);

        const search = await findChargesByKey(h().gateway, [
          { key, createdAt: Date.now() - 60_000 },
        ]);
        expect(search.found.get(key)?.id).toBe(charge.id);
        expect(search.notSent(key)).toBe(false);
      },
      timeout * 3,
    );

    it(
      'reembolsa pela API e reconhece o reembolso repetido',
      async (ctx) => {
        const collect = h().collect;
        if (!h().collectsOnCreate && !collect) ctx.skip();
        const charge = track(
          await h().create(randomChargeKey('upgrade', h().ref), h().amounts.upgrade),
        );
        if (collect) await collect(charge);
        expect(await refundCharge(h().gateway, charge.id, 'Teste de contrato')).toBe('refunded');
        expect(await refundCharge(h().gateway, charge.id)).toBe('already_refunded');
        expect((await h().gateway.getCharge(charge.id)).status).toBe('refunded');
      },
      timeout * 2,
    );

    it(
      'barra antes de enviar: valor abaixo do mínimo e chave sem a marca do Zapet',
      async () => {
        const below = await h()
          .create(randomChargeKey('extra', h().ref), h().minimumCents - 1)
          .catch((e: unknown) => e);
        expect(isDefinitive(below), 'abaixo do mínimo').toBe(true);
        const unmarked = await h()
          .create('garimpo:cartao:x', h().minimumCents)
          .catch((e: unknown) => e);
        expect(isDefinitive(unmarked), 'sem a marca').toBe(true);
      },
      timeout,
    );

    it(
      'webhook assinado da cobrança do Zapet é aplicado com a cobrança lida da API',
      async () => {
        const [charge] = created.values();
        expect(charge, 'precisa de uma cobrança criada antes').toBeDefined();
        if (!charge) return;
        const request = await h().paidWebhook(`contrato_${Date.now()}`, charge);
        const decision = await screenWebhook(h().gateway, request);
        expect(decision.action).toBe('apply');
        if (decision.action !== 'apply') return;
        expect(decision.event.kind).toBe('charge.paid');
        expect(decision.event.id.length).toBeGreaterThan(0);
        expect(decision.charge.id).toBe(charge.id);
        expect(decision.charge.key).toBe(charge.key);
      },
      timeout,
    );

    it(
      'webhook adulterado ou sem a prova de origem é recusado com 401',
      async () => {
        const [charge] = created.values();
        if (!charge) return;
        const request = await h().paidWebhook('contrato_adulterado', charge);
        const tampered = { ...request, rawBody: `${request.rawBody} ` };
        expect(await screenWebhook(h().gateway, tampered)).toEqual({
          action: 'reject',
          status: 401,
        });
        expect(await screenWebhook(h().gateway, h().withoutProof(request))).toEqual({
          action: 'reject',
          status: 401,
        });
      },
      timeout,
    );

    it(
      'webhook de outro sistema da mesma conta é descartado com 200 (D-126)',
      async () => {
        const request = await h().foreignWebhook('contrato_outro_sistema');
        expect(await screenWebhook(h().gateway, request)).toEqual({
          action: 'discard',
          status: 200,
          reason: 'foreign',
        });
      },
      timeout,
    );
  });
}

// ------------------------------------------------------------------------------------------------
// Cartão
// ------------------------------------------------------------------------------------------------

export interface GatewayContractHarness {
  readonly gateway: BillingGateway;
  readonly payer: Payer;
  /** Dono das cobranças de teste no Zapet (sem dado pessoal). */
  readonly ref: string;
  /** Fonte aprovada para a primeira cobrança (validação). */
  readonly approvedSource: CardSource;
  /** Fonte que o gateway recusa. Ausente (produção), o teste de recusa é pulado. */
  readonly declinedSource?: CardSource;
  /** Valores, em centavos, da mensalidade, do extra e do upgrade. */
  readonly amounts: { readonly monthly: number; readonly extra: number; readonly upgrade: number };
  /** Entrega de webhook assinada como o gateway assina, com o segredo configurado. */
  signedWebhook(delivery: SimulatedDelivery): Promise<WebhookRequest>;
}

/** Contrato do gateway de cartão: o núcleo comum e o que é só do cartão. */
export function describeGatewayContract(
  name: string,
  setup: () => GatewayContractHarness,
  options: GatewayContractOptions = {},
): void {
  let harness: GatewayContractHarness | undefined;
  const h = () => {
    harness ??= setup();
    return harness;
  };
  const store = new MemoryAttemptStore();
  const deps = () => ({ gateway: h().gateway, store });
  /** Validação feita uma vez: o `cardToken` que as outras cobranças usam. */
  let validation: Promise<{ cardToken: string; chargeId: string }> | undefined;
  const validated = () => {
    validation ??= validateCard(deps(), {
      key: randomChargeKey('validation', h().ref),
      source: h().approvedSource,
      payer: h().payer,
    }).then((result) => {
      if (result.outcome !== 'valid') {
        throw new Error(`a validação do cartão não passou: ${result.outcome}`);
      }
      return { cardToken: result.cardToken, chargeId: result.chargeId };
    });
    return validation;
  };

  describeCoreContract(
    name,
    () => ({
      gateway: h().gateway,
      ref: h().ref,
      amounts: h().amounts,
      minimumCents: 100,
      collectsOnCreate: true,
      async create(key, amountCents) {
        const { cardToken } = await validated();
        const result = await chargeOnce(deps(), {
          key,
          amountCents,
          source: { cardToken },
          payer: h().payer,
        });
        if (result.outcome === 'charged') return result.charge;
        if (result.outcome === 'rejected') throw new GatewayError('rejected', result.reason);
        throw new GatewayError('unknown', `cobrança sem conclusão: ${result.outcome}`);
      },
      async cleanup(charge) {
        await refundCharge(h().gateway, charge.id, 'Teste de contrato');
      },
      paidWebhook: (id, charge) =>
        h().signedWebhook({
          id: `log_${id}`,
          event: 'transparent.completed',
          chargeId: charge.id,
          metadata: { zapet_cobranca: charge.key ?? '' },
        }),
      foreignWebhook: (id) =>
        h().signedWebhook({
          id: `log_${id}`,
          event: 'transparent.completed',
          chargeId: 'card_de_outro_sistema',
          metadata: { garimpo_cobranca: 'cartao:x:adesao:y' },
        }),
      withoutProof(request) {
        const headers = new Headers(request.headers);
        headers.delete('x-webhook-secret');
        return { ...request, headers };
      },
    }),
    options,
  );

  describe.skipIf(options.skip ?? false)(`contrato do cartão: ${name}`, () => {
    const timeout = options.timeout ?? 5_000;

    afterAll(async () => {
      if (!harness || !validation) return;
      const done = await validation.catch(() => null);
      if (done) await refundCharge(harness.gateway, done.chargeId, 'Teste de contrato');
    }, timeout * 2);

    it(
      'valida o cartão com R$ 1,00, devolve o cardToken e estorna na hora',
      async () => {
        const { cardToken, chargeId } = await validated();
        expect(cardToken.length).toBeGreaterThan(0);
        const charge = await h().gateway.getCharge(chargeId);
        expect(charge.method).toBe('card');
        expect(charge.amountCents).toBe(100);
        expect(charge.status).toBe('refunded');
      },
      timeout,
    );

    it(
      'a cobrança sem o cliente presente traz o cardToken na consulta',
      async () => {
        const { cardToken } = await validated();
        const result = await chargeOnce(deps(), {
          key: randomChargeKey('monthly', h().ref),
          amountCents: h().amounts.monthly,
          source: { cardToken },
          payer: h().payer,
        });
        expect(result.outcome).toBe('charged');
        if (result.outcome !== 'charged') return;
        try {
          expect((await h().gateway.getCharge(result.charge.id)).cardToken).toBeTruthy();
        } finally {
          await refundCharge(h().gateway, result.charge.id, 'Teste de contrato');
        }
      },
      timeout * 3,
    );

    it(
      'recusa do cartão não cobra nada',
      async (ctx) => {
        const declined = h().declinedSource;
        if (!declined) ctx.skip();
        if (!declined) return;
        const result = await chargeOnce(deps(), {
          key: randomChargeKey('validation', h().ref),
          amountCents: 100,
          source: declined,
          payer: h().payer,
        });
        expect(result.outcome).toBe('rejected');
      },
      timeout,
    );

    it(
      'cardToken desconhecido é recusa definitiva',
      async () => {
        const result = await chargeOnce(deps(), {
          key: randomChargeKey('monthly', h().ref),
          amountCents: h().amounts.monthly,
          source: { cardToken: 'zapet_contrato_cartao_inexistente' },
          payer: h().payer,
        });
        expect(result.outcome).toBe('rejected');
      },
      timeout,
    );

    it(
      'chave sem a marca do Zapet é barrada no gateway, antes de sair',
      async () => {
        const { cardToken } = await validated();
        const error = await h()
          .gateway.chargeCard({
            key: 'garimpo:cartao:x',
            amountCents: 100,
            source: { cardToken },
            payer: h().payer,
          })
          .catch((e: unknown) => e);
        expect(isGatewayError(error) && error.kind).toBe('invalid_input');
      },
      timeout,
    );
  });
}
