// Suíte de contrato do `BillingGateway`. Roda contra o `FakeGateway` no CI e contra o AbacatePay
// real quando `ABACATEPAY_API_KEY` está no ambiente (rodada manual, no tenant interno). Toda
// implementação passa nela sem ajuste. A Woovi (F4-10) roda a mesma suíte.
//
// Fica fora do build (só testes importam), porque depende do Vitest.
//
// Custo na rodada real: cada cobrança é estornada no fim, mas a taxa não volta (D-114). Por isso
// a suíte cobra o mínimo possível (os valores vêm do harness).
import { afterAll, describe, expect, it } from 'vitest';
import type { SimulatedDelivery } from '../abacatepay/webhook.js';
import { chargeOnce, MemoryAttemptStore } from '../charge.js';
import { isGatewayError } from '../errors.js';
import { chargeKey, METADATA_MARK, randomChargeKey } from '../key.js';
import { findChargesByKey } from '../reconcile.js';
import { refundCharge } from '../refund.js';
import {
  type BillingGateway,
  type CardSource,
  CHARGED_STATUSES,
  type Payer,
  type WebhookRequest,
} from '../types.js';
import { validateCard } from '../validation.js';
import { screenWebhook } from '../webhook.js';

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

export interface GatewayContractOptions {
  /** Pula a suíte inteira (ex.: sem a chave do gateway real no ambiente). */
  readonly skip?: boolean;
  /** Tempo máximo por teste, em ms. O real precisa de mais. */
  readonly timeout?: number;
}

export function describeGatewayContract(
  name: string,
  setup: () => GatewayContractHarness,
  options: GatewayContractOptions = {},
): void {
  describe.skipIf(options.skip ?? false)(`contrato do BillingGateway: ${name}`, () => {
    const timeout = options.timeout ?? 5_000;
    // Criado sob demanda: com a suíte pulada, `setup` nunca roda (e não exige chave).
    let harness: GatewayContractHarness | undefined;
    const h = () => {
      harness ??= setup();
      return harness;
    };
    const store = new MemoryAttemptStore();
    const deps = () => ({ gateway: h().gateway, store });
    /** Cobranças criadas pela suíte: estornadas no fim (o dinheiro volta; a taxa, não). */
    const created = new Set<string>();
    let cardToken: string | undefined;

    afterAll(async () => {
      if (!harness) return;
      for (const id of created) await refundCharge(harness.gateway, id, 'Teste de contrato');
    }, timeout * 4);

    it(
      'valida o cartão com R$ 1,00, devolve o cardToken e estorna na hora',
      async () => {
        const result = await validateCard(deps(), {
          key: randomChargeKey('validation', h().ref),
          source: h().approvedSource,
          payer: h().payer,
        });
        expect(result.outcome).toBe('valid');
        if (result.outcome !== 'valid') return;
        created.add(result.chargeId);
        expect(result.cardToken.length).toBeGreaterThan(0);
        expect(result.refund).toBe('refunded');
        cardToken = result.cardToken;
        const charge = await h().gateway.getCharge(result.chargeId);
        expect(charge.amountCents).toBe(100);
        expect(charge.status).toBe('refunded');
      },
      timeout,
    );

    it(
      'cobra o cardToken sem o cliente presente: mensalidade, extra e upgrade',
      async () => {
        expect(cardToken, 'a validação precisa ter passado').toBeDefined();
        if (!cardToken) return;
        for (const purpose of ['monthly', 'extra', 'upgrade'] as const) {
          const key = randomChargeKey(purpose, h().ref);
          const amountCents = h().amounts[purpose];
          const result = await chargeOnce(deps(), {
            key,
            amountCents,
            source: { cardToken },
            payer: h().payer,
          });
          expect(result.outcome, purpose).toBe('charged');
          if (result.outcome !== 'charged') continue;
          created.add(result.charge.id);
          expect(result.charge.key).toBe(key);
          expect(result.charge.amountCents).toBe(amountCents);
          expect(CHARGED_STATUSES).toContain(result.charge.status);
        }
      },
      timeout * 3,
    );

    it(
      'a mesma chave nunca cobra duas vezes',
      async () => {
        if (!cardToken) return;
        const key = chargeKey({
          purpose: 'monthly',
          ref: h().ref,
          attempt: `contrato-${Date.now()}`,
        });
        const request = {
          key,
          amountCents: h().amounts.monthly,
          source: { cardToken },
          payer: h().payer,
        };
        const first = await chargeOnce(deps(), request);
        const second = await chargeOnce(deps(), request);
        expect(first.outcome).toBe('charged');
        expect(second.outcome).toBe('charged');
        if (first.outcome !== 'charged' || second.outcome !== 'charged') return;
        created.add(first.charge.id);
        expect(second.charge.id).toBe(first.charge.id);
      },
      timeout * 2,
    );

    it(
      'consulta a cobrança com a marca e a acha na listagem pela chave',
      async () => {
        if (!cardToken) return;
        const key = randomChargeKey('extra', h().ref);
        const result = await chargeOnce(deps(), {
          key,
          amountCents: h().amounts.extra,
          source: { cardToken },
          payer: h().payer,
        });
        expect(result.outcome).toBe('charged');
        if (result.outcome !== 'charged') return;
        created.add(result.charge.id);

        const read = await h().gateway.getCharge(result.charge.id);
        expect(read.key).toBe(key);
        expect(read.cardToken).toBeTruthy();

        const search = await findChargesByKey(h().gateway, [
          { key, createdAt: Date.now() - 60_000 },
        ]);
        expect(search.found.get(key)?.id).toBe(result.charge.id);
        expect(search.notSent(key)).toBe(false);
      },
      timeout * 3,
    );

    it(
      'reembolsa pela API e reconhece o reembolso repetido',
      async () => {
        if (!cardToken) return;
        const result = await chargeOnce(deps(), {
          key: randomChargeKey('upgrade', h().ref),
          amountCents: h().amounts.upgrade,
          source: { cardToken },
          payer: h().payer,
        });
        expect(result.outcome).toBe('charged');
        if (result.outcome !== 'charged') return;
        created.add(result.charge.id);
        expect(await refundCharge(h().gateway, result.charge.id, 'Teste de contrato')).toBe(
          'refunded',
        );
        expect(await refundCharge(h().gateway, result.charge.id)).toBe('already_refunded');
        expect((await h().gateway.getCharge(result.charge.id)).status).toBe('refunded');
      },
      timeout * 2,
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
      'barra antes de enviar: valor abaixo de R$ 1,00 e cobrança sem a marca do Zapet',
      async () => {
        if (!cardToken) return;
        const below = await chargeOnce(deps(), {
          key: randomChargeKey('extra', h().ref),
          amountCents: 99,
          source: { cardToken },
          payer: h().payer,
        });
        expect(below.outcome).toBe('rejected');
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

    it(
      'webhook assinado da cobrança do Zapet é aplicado com a cobrança lida da API',
      async () => {
        const [chargeId] = created;
        expect(chargeId, 'precisa de uma cobrança criada antes').toBeDefined();
        if (!chargeId) return;
        const charge = await h().gateway.getCharge(chargeId);
        const request = await h().signedWebhook({
          id: `log_contrato_${Date.now()}`,
          event: 'transparent.completed',
          chargeId,
          metadata: { [METADATA_MARK]: charge.key ?? '' },
        });
        const decision = await screenWebhook(h().gateway, request);
        expect(decision.action).toBe('apply');
        if (decision.action !== 'apply') return;
        expect(decision.event.kind).toBe('charge.paid');
        expect(decision.charge.id).toBe(chargeId);
        expect(decision.charge.key).toBe(charge.key);
      },
      timeout,
    );

    it(
      'webhook adulterado ou sem segredo é recusado com 401',
      async () => {
        const request = await h().signedWebhook({
          id: 'log_contrato_adulterado',
          event: 'transparent.completed',
          chargeId: 'card_contrato',
        });
        const tampered = {
          ...request,
          rawBody: request.rawBody.replace('card_contrato', 'card_x'),
        };
        expect(await screenWebhook(h().gateway, tampered)).toEqual({
          action: 'reject',
          status: 401,
        });
        const headers = new Headers(request.headers);
        headers.delete('x-webhook-secret');
        expect(await screenWebhook(h().gateway, { ...request, headers })).toEqual({
          action: 'reject',
          status: 401,
        });
      },
      timeout,
    );

    it(
      'webhook de outro sistema da mesma conta é descartado com 200 (D-126)',
      async () => {
        const request = await h().signedWebhook({
          id: 'log_contrato_outro_sistema',
          event: 'transparent.completed',
          chargeId: 'card_de_outro_sistema',
          metadata: { garimpo_cobranca: 'cartao:x:adesao:y' },
        });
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
