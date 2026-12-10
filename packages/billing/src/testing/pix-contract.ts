// Contrato do gateway Pix: o núcleo comum (`describeCoreContract`, a MESMA suíte do cartão) e o
// que é só do Pix (QR avulso, mandatos do Pix Automático, conferência das parcelas, reembolso
// parcial, webhooks de mandato). Roda contra o `FakePixGateway` no CI e contra a Woovi real quando
// `WOOVI_APP_ID` está no ambiente (rodada manual, em produção, na conta interna: D-109, D-123).
//
// Na rodada real ninguém paga o QR nem autoriza o mandato: os testes que dependem disso (os
// `controls`) são pulados, e tudo que a suíte cria é apagado ou cancelado no fim. Nenhum dinheiro
// se move.
import { afterAll, describe, expect, it } from 'vitest';
import { isGatewayError } from '../errors.js';
import { randomChargeKey } from '../key.js';
import { findUnrecordedPaidInstallments, replaceMandate } from '../mandate.js';
import {
  type Mandate,
  type PixCharge,
  type PixGateway,
  type PixPayer,
  parsePixRef,
  trialFirstChargeAt,
  utcDay,
} from '../pix.js';
import { screenPixWebhook } from '../pix-webhook.js';
import { refundCharge } from '../refund.js';
import type { WebhookRequest } from '../types.js';
import {
  simulatedChargeBody,
  simulatedInstallmentBody,
  simulatedMandateBody,
  WOOVI_SIGNATURE_HEADER,
} from '../woovi/webhook.js';
import { describeCoreContract, type GatewayContractOptions } from './contract.js';

const DAY_MS = 24 * 60 * 60_000;

/** O que o pagador e o banco fariam. Só o fake tem. */
export interface PixControls {
  payCharge(id: string): unknown;
  approveMandate(id: string): unknown;
  payInstallment(mandateId: string): PixCharge;
}

export interface PixContractHarness {
  readonly gateway: PixGateway;
  readonly payer: PixPayer;
  /** Dono das cobranças de teste no Zapet (sem dado pessoal). */
  readonly ref: string;
  /** Valores, em centavos, da mensalidade, do extra e do upgrade. */
  readonly amounts: { readonly monthly: number; readonly extra: number; readonly upgrade: number };
  /** Ausente na rodada real: os testes que dependem de pagamento ou autorização são pulados. */
  readonly controls?: PixControls;
  /** Assina um corpo como a Woovi assina, com a chave que o gateway confere. */
  signWebhook(body: Record<string, unknown>): Promise<WebhookRequest>;
}

export function describePixGatewayContract(
  name: string,
  setup: () => PixContractHarness,
  options: GatewayContractOptions = {},
): void {
  let harness: PixContractHarness | undefined;
  const h = () => {
    harness ??= setup();
    return harness;
  };

  describeCoreContract(
    name,
    () => {
      const controls = h().controls;
      return {
        gateway: h().gateway,
        ref: h().ref,
        amounts: h().amounts,
        minimumCents: 100,
        collectsOnCreate: false,
        ...(controls ? { collect: async (charge) => void controls.payCharge(charge.id) } : {}),
        create: (key, amountCents) => h().gateway.createPixCharge({ key, amountCents }),
        async cleanup(charge) {
          const now = await h()
            .gateway.getCharge(charge.id)
            .catch(() => null);
          if (now?.status === 'pending') await h().gateway.deleteCharge(charge.id);
          else if (now?.status === 'paid') await refundCharge(h().gateway, charge.id);
        },
        paidWebhook: (_id, charge) =>
          h().signWebhook(
            simulatedChargeBody('OPENPIX:CHARGE_COMPLETED', {
              correlationId: parsePixRef(charge.id).id,
            }),
          ),
        foreignWebhook: () =>
          h().signWebhook(
            simulatedChargeBody('OPENPIX:CHARGE_COMPLETED', {
              correlationId: 'garimpo-outro-sistema-1',
            }),
          ),
        withoutProof(request) {
          const headers = new Headers(request.headers);
          headers.delete(WOOVI_SIGNATURE_HEADER);
          return { ...request, headers };
        },
      };
    },
    options,
  );

  describe.skipIf(options.skip ?? false)(`contrato do Pix: ${name}`, () => {
    const timeout = options.timeout ?? 5_000;
    const mandates = new Set<string>();
    const qrs = new Set<string>();
    const trial = async (): Promise<Mandate> => {
      const mandate = await h().gateway.createMandate({
        key: randomChargeKey('monthly', h().ref),
        amountCents: h().amounts.monthly,
        payer: h().payer,
        journey: 'ONLY_RECURRENCY',
        firstChargeAt: trialFirstChargeAt(Date.now()),
      });
      mandates.add(mandate.id);
      return mandate;
    };
    const controlled = (ctx: { skip: () => void }): PixControls => {
      const controls = h().controls;
      if (!controls) ctx.skip();
      return controls as PixControls;
    };

    afterAll(async () => {
      if (!harness) return;
      for (const id of mandates) await harness.gateway.cancelMandate(id).catch(() => undefined);
      for (const id of qrs) await harness.gateway.deleteCharge(id).catch(() => undefined);
    }, timeout * 4);

    it(
      'QR avulso: copia e cola, link e validade de pelo menos 5 min',
      async () => {
        const before = Date.now();
        const charge = await h().gateway.createPixCharge({
          key: randomChargeKey('extra', h().ref),
          amountCents: h().amounts.extra,
          expiresInSeconds: 300,
        });
        qrs.add(charge.id);
        expect(charge.method).toBe('pix');
        expect(charge.status).toBe('pending');
        expect(charge.brCode).toBeTruthy();
        expect(charge.expiresAt).not.toBeNull();
        expect(charge.expiresAt ?? 0).toBeGreaterThanOrEqual(before + 299_000);
        const short = await h()
          .gateway.createPixCharge({
            key: randomChargeKey('extra', h().ref),
            amountCents: h().amounts.extra,
            expiresInSeconds: 299,
          })
          .catch((e: unknown) => e);
        expect(isGatewayError(short) && short.kind).toBe('invalid_input');
      },
      timeout * 2,
    );

    it(
      'mandato do trial: jornada 2, 1ª cobrança em D+7, valor fixo do plano, idempotente pela chave',
      async () => {
        const key = randomChargeKey('monthly', h().ref);
        const request = {
          key,
          amountCents: h().amounts.monthly,
          payer: h().payer,
          journey: 'ONLY_RECURRENCY' as const,
          firstChargeAt: trialFirstChargeAt(Date.now()),
        };
        const mandate = await h().gateway.createMandate(request);
        mandates.add(mandate.id);
        expect(mandate.key).toBe(key);
        expect(mandate.amountCents).toBe(h().amounts.monthly);
        expect(mandate.status).toBe('pending');
        expect(mandate.journey).toBe('ONLY_RECURRENCY');
        expect(mandate.emv ?? mandate.paymentLinkUrl).toBeTruthy();
        expect((await h().gateway.createMandate(request)).id).toBe(mandate.id);
        expect((await h().gateway.getMandate(mandate.id)).key).toBe(key);
        expect((await h().gateway.getMandate(key)).id).toBe(mandate.id);
      },
      timeout * 3,
    );

    it(
      'mandato com 1ª cobrança a menos de 3 dias, ou sem data, é barrado antes de sair',
      async () => {
        for (const firstChargeAt of [Date.now() + 2 * DAY_MS, undefined]) {
          const error = await h()
            .gateway.createMandate({
              key: randomChargeKey('monthly', h().ref),
              amountCents: h().amounts.monthly,
              payer: h().payer,
              journey: 'ONLY_RECURRENCY',
              ...(firstChargeAt === undefined ? {} : { firstChargeAt }),
            })
            .catch((e: unknown) => e);
          expect(isGatewayError(error) && error.kind).toBe('invalid_input');
        }
      },
      timeout,
    );

    it(
      'upgrade e extra: encerra a autorização antiga antes e abre a nova na jornada 3',
      async () => {
        const old = await trial();
        const next = await replaceMandate(h().gateway, old.id, {
          key: randomChargeKey('upgrade', h().ref),
          amountCents: h().amounts.upgrade,
          payer: h().payer,
        });
        mandates.add(next.id);
        expect(next.journey).toBe('PAYMENT_ON_APPROVAL');
        expect(next.status).toBe('pending');
        expect(next.amountCents).toBe(h().amounts.upgrade);
        expect((await h().gateway.getMandate(old.id)).status).toBe('canceled');
      },
      timeout * 4,
    );

    it(
      'cancela o mandato e repetir é seguro',
      async () => {
        const mandate = await trial();
        await h().gateway.cancelMandate(mandate.id);
        await h().gateway.cancelMandate(mandate.id);
        expect((await h().gateway.getMandate(mandate.id)).status).toBe('canceled');
      },
      timeout * 3,
    );

    it(
      'webhooks: mandato de outro sistema é descartado, teste de cadastro responde 200, sem assinatura 401',
      async () => {
        const foreign = await h().signWebhook(
          simulatedMandateBody('PIX_AUTOMATIC_APPROVED', {
            globalId: 'mandato_de_outro_sistema',
            correlationId: 'garimpo-outro-sistema-2',
          }),
        );
        expect(await screenPixWebhook(h().gateway, foreign)).toEqual({
          action: 'discard',
          status: 200,
          reason: 'foreign',
        });
        const ping = { ...foreign, rawBody: '', headers: new Headers() };
        expect(await screenPixWebhook(h().gateway, ping)).toEqual({
          action: 'discard',
          status: 200,
          reason: 'ping',
        });
        const headers = new Headers(foreign.headers);
        headers.delete(WOOVI_SIGNATURE_HEADER);
        expect(await screenPixWebhook(h().gateway, { ...foreign, headers })).toEqual({
          action: 'reject',
          status: 401,
        });
      },
      timeout,
    );

    it(
      'aprovado: o webhook do mandato é aplicado com o mandato lido da API',
      async (ctx) => {
        const controls = controlled(ctx);
        const mandate = await trial();
        controls.approveMandate(mandate.id);
        const request = await h().signWebhook(
          simulatedMandateBody('PIX_AUTOMATIC_APPROVED', {
            globalId: mandate.id,
            correlationId: null,
          }),
        );
        const decision = await screenPixWebhook(h().gateway, request);
        expect(decision.action).toBe('apply_mandate');
        if (decision.action !== 'apply_mandate') return;
        expect(decision.event.kind).toBe('mandate.approved');
        expect(decision.event.id).toBe(`PIX_AUTOMATIC_APPROVED:${mandate.id}`);
        expect(decision.mandate.status).toBe('approved');
        expect(decision.mandate.key).toBe(mandate.key);
      },
      timeout * 2,
    );

    it(
      'jornada 3 aprovada paga a 1ª parcela no mesmo QR, no dia de hoje em UTC',
      async (ctx) => {
        const controls = controlled(ctx);
        const mandate = await replaceMandate(h().gateway, null, {
          key: randomChargeKey('extra', h().ref),
          amountCents: h().amounts.extra,
          payer: h().payer,
        });
        mandates.add(mandate.id);
        controls.approveMandate(mandate.id);
        const [first, ...rest] = await h().gateway.listInstallments(mandate.id);
        expect(rest).toHaveLength(0);
        expect(first?.status).toBe('paid');
        expect(first?.amountCents).toBe(h().amounts.extra);
        expect(first?.key).toBe(mandate.key);
        expect(utcDay(first?.createdAt ?? 0)).toBe(utcDay(Date.now()));
      },
      timeout * 2,
    );

    it(
      'parcela paga: webhook aplicado, conferência acha a não registrada, crédito por reembolso parcial idempotente',
      async (ctx) => {
        const controls = controlled(ctx);
        const mandate = await trial();
        controls.approveMandate(mandate.id);
        const installment = controls.payInstallment(mandate.id);

        const request = await h().signWebhook(
          simulatedInstallmentBody('PIX_AUTOMATIC_COBR_COMPLETED', {
            globalId: parsePixRef(installment.id).id,
            mandateId: mandate.id,
            correlationId: null,
            value: installment.amountCents,
          }),
        );
        const decision = await screenPixWebhook(h().gateway, request);
        expect(decision.action).toBe('apply');
        if (decision.action === 'apply') {
          expect(decision.charge.id).toBe(installment.id);
          expect(decision.charge.key).toBe(mandate.key);
          expect(decision.event.mandateId).toBe(mandate.id);
        }

        const missing = await findUnrecordedPaidInstallments(
          h().gateway,
          [mandate.id],
          () => false,
        );
        expect(missing.paid.map((p) => p.id)).toEqual([installment.id]);
        const recorded = await findUnrecordedPaidInstallments(
          h().gateway,
          [mandate.id],
          () => true,
        );
        expect(recorded.paid).toHaveLength(0);

        const part = Math.floor(installment.amountCents / 3);
        const refundKey = randomChargeKey('upgrade', h().ref);
        const first = await h().gateway.refundPix({
          chargeId: installment.id,
          amountCents: part,
          key: refundKey,
        });
        const again = await h().gateway.refundPix({
          chargeId: installment.id,
          amountCents: part,
          key: refundKey,
        });
        expect(again.ref).toBe(first.ref);
        const read = await h().gateway.getCharge(installment.id);
        expect(read.refundedCents).toBe(part);
        expect(read.status).toBe('paid');
        const over = await h()
          .gateway.refundPix({
            chargeId: installment.id,
            amountCents: installment.amountCents,
            key: randomChargeKey('upgrade', h().ref),
          })
          .catch((e: unknown) => e);
        expect(isGatewayError(over) && over.kind).toBe('invalid_input');
        expect(await refundCharge(h().gateway, installment.id)).toBe('refunded');
        expect((await h().gateway.getCharge(installment.id)).status).toBe('refunded');
      },
      timeout * 3,
    );
  });
}
