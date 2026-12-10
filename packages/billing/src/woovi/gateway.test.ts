import { describe, expect, it } from 'vitest';
import { isGatewayError } from '../errors.js';
import { chargeKey, correlationIdFor } from '../key.js';
import { refundCharge } from '../refund.js';
import { SYNTHETIC_PIX_PAYER } from '../testing/payer.js';
import {
  dayAskedByWoovi,
  readInstallment,
  readMandate,
  safeReason,
  WOOVI_USER_AGENT,
  WooviGateway,
  wooviFromEnv,
} from './gateway.js';

const NOW = Date.parse('2027-03-10T23:30:00.000Z'); // 20h30 em Brasília: dia 10 nos dois.
const LATE = Date.parse('2027-03-11T01:30:00.000Z'); // 22h30 do dia 10 em Brasília, dia 11 em UTC.
const KEY = chargeKey({ purpose: 'monthly', ref: 'sub_1', attempt: '2027-03:1' });
const CORRELATION = correlationIdFor(KEY);

interface Call {
  url: URL;
  init: RequestInit;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function gateway(responses: Response[], now = NOW) {
  const calls: Call[] = [];
  const waits: number[] = [];
  const g = new WooviGateway({
    appId: 'app-id-de-teste',
    fetch: async (input, init) => {
      calls.push({ url: new URL(String(input)), init: init ?? {} });
      const next = responses.shift();
      if (!next) throw new Error('sem resposta simulada');
      return next;
    },
    wait: async (ms) => {
      waits.push(ms);
    },
    now: () => now,
  });
  return { gateway: g, calls, waits };
}

interface SentBody {
  readonly [field: string]: unknown;
  readonly comment?: string;
  readonly pixRecurringOptions?: Record<string, unknown>;
}

const body = (call: Call | undefined) => JSON.parse(String(call?.init.body)) as SentBody;

const RAW_SUBSCRIPTION = {
  subscription: {
    globalID: 'UGF5bWVudFN1YnNjcmlwdGlvbjox',
    correlationID: CORRELATION,
    value: 9_700,
    status: 'ACTIVE',
    paymentLinkUrl: 'https://woovi.com/pay/x',
    pixRecurring: { journey: 'ONLY_RECURRENCY', status: 'CREATED', emv: '000201...' },
  },
};

describe('WooviGateway: Pix Automático', () => {
  it('trial na jornada 2: 1ª cobrança em D+7 (ISO), valor fixo, sem minimumValue, comment curto', async () => {
    const { gateway: g, calls } = gateway([json({}, 404), json(RAW_SUBSCRIPTION)]);
    const mandate = await g.createMandate({
      key: KEY,
      amountCents: 9_700,
      payer: SYNTHETIC_PIX_PAYER,
      journey: 'ONLY_RECURRENCY',
      firstChargeAt: NOW + 7 * 24 * 60 * 60_000,
      comment: 'Zapet — assinatura mensal do plano Solo 🐾',
    });
    expect(mandate).toMatchObject({
      id: 'UGF5bWVudFN1YnNjcmlwdGlvbjox',
      key: KEY,
      status: 'pending',
      journey: 'ONLY_RECURRENCY',
      emv: '000201...',
      live: true,
    });
    // Idempotência: consulta pela chave antes de criar.
    expect(calls[0]?.url.pathname).toBe(`/api/v1/subscriptions/${encodeURIComponent(CORRELATION)}`);
    expect(calls[1]?.url.href).toBe('https://api.woovi.com/api/v1/subscriptions');
    const sent = body(calls[1]);
    expect(sent).toMatchObject({
      value: 9_700,
      correlationID: CORRELATION,
      type: 'PIX_RECURRING',
      frequency: 'MONTHLY',
      dayGenerateCharge: '2027-03-17T23:30:00.000Z',
      pixRecurringOptions: { journey: 'ONLY_RECURRENCY', retryPolicy: 'THREE_RETRIES_7_DAYS' },
      customer: {
        taxID: SYNTHETIC_PIX_PAYER.taxId,
        phone: '5511999990000',
        address: { zipcode: '01001000', state: 'SP', number: 's/n' },
      },
    });
    expect(sent.pixRecurringOptions?.minimumValue).toBeUndefined();
    expect(sent.comment?.length).toBeLessThan(30);
    expect(sent.comment).not.toMatch(/[—🐾]/u);
    const headers = new Headers(calls[1]?.init.headers);
    expect(headers.get('authorization')).toBe('app-id-de-teste');
    expect(headers.get('user-agent')).toBe(WOOVI_USER_AGENT);
  });

  it('mesma chave: devolve o mandato já criado, sem criar outro', async () => {
    const { gateway: g, calls } = gateway([json(RAW_SUBSCRIPTION)]);
    const mandate = await g.createMandate({
      key: KEY,
      amountCents: 9_700,
      payer: SYNTHETIC_PIX_PAYER,
      journey: 'ONLY_RECURRENCY',
      firstChargeAt: NOW + 7 * 24 * 60 * 60_000,
    });
    expect(mandate.id).toBe('UGF5bWVudFN1YnNjcmlwdGlvbjox');
    expect(calls).toHaveLength(1);
  });

  it('jornada 3 manda o dia de hoje em UTC e repete com o dia que a Woovi pedir', async () => {
    const { gateway: g, calls } = gateway(
      [
        json({}, 404),
        json({ error: 'dayGenerateCharge deve ser 10 se a viagem for PAYMENT_ON_APPROVAL' }, 400),
        json(RAW_SUBSCRIPTION),
      ],
      LATE,
    );
    await g.createMandate({
      key: KEY,
      amountCents: 9_700,
      payer: SYNTHETIC_PIX_PAYER,
      journey: 'PAYMENT_ON_APPROVAL',
    });
    expect(body(calls[1]).dayGenerateCharge).toBe(11);
    expect(body(calls[1]).pixRecurringOptions?.journey).toBe('PAYMENT_ON_APPROVAL');
    expect(body(calls[2]).dayGenerateCharge).toBe(10);
  });

  it('repete o pedido desafiado pela borda da Cloudflare com 400 e 1.200 ms', async () => {
    const challenge = () =>
      new Response('<html><title>Just a moment...</title></html>', {
        status: 403,
        headers: { 'cf-mitigated': 'challenge' },
      });
    const { gateway: g, waits } = gateway([challenge(), challenge(), json(RAW_SUBSCRIPTION)]);
    expect((await g.getMandate('UGF5bWVudFN1YnNjcmlwdGlvbjox')).key).toBe(KEY);
    expect(waits).toEqual([400, 1_200]);

    const { gateway: g2 } = gateway([challenge(), challenge(), challenge()]);
    const error = await g2.getMandate('x').catch((e: unknown) => e);
    expect(isGatewayError(error) && error.kind).toBe('unknown');
  });

  it('cancela só o mandato vivo; o já cancelado não chama a Woovi', async () => {
    const canceled = {
      subscription: { ...RAW_SUBSCRIPTION.subscription, status: 'INACTIVE' },
    };
    const { gateway: g, calls } = gateway([json(RAW_SUBSCRIPTION), json({}), json(canceled)]);
    await g.cancelMandate(KEY);
    expect(calls[1]?.init.method).toBe('PUT');
    expect(calls[1]?.url.pathname).toBe(
      '/api/v1/subscriptions/UGF5bWVudFN1YnNjcmlwdGlvbjox/cancel',
    );
    await g.cancelMandate(KEY);
    expect(calls).toHaveLength(3);
  });

  it('lê o mandato com pixRecurring ou pixRecurringOptions e normaliza o status', () => {
    const read = (
      sub: Record<string, unknown>,
      recurring: Record<string, unknown>,
      field: string,
    ) =>
      readMandate({ globalID: 'g1', correlationID: CORRELATION, ...sub, [field]: recurring }, true)
        ?.status;
    expect(read({ status: 'ACTIVE' }, { status: 'APPROVED' }, 'pixRecurring')).toBe('approved');
    expect(read({ status: 'ACTIVE' }, { status: 'APPROVED' }, 'pixRecurringOptions')).toBe(
      'approved',
    );
    expect(read({ status: 'ACTIVE' }, { status: 'REJECTED' }, 'pixRecurring')).toBe('rejected');
    expect(read({ status: 'INACTIVE' }, { status: 'APPROVED' }, 'pixRecurring')).toBe('canceled');
    expect(read({ status: 'EXPIRED' }, { status: 'CREATED' }, 'pixRecurring')).toBe('expired');
    expect(readMandate({ correlationID: 'garimpo-1' }, true)).toBeNull();
    expect(readMandate({ globalID: 'g2', correlationID: 'garimpo-1' }, true)?.key).toBeNull();
  });

  it('parcela paga pela cobr; a chave vem do mandato quando a parcela não traz', () => {
    const paid = readInstallment(
      {
        globalID: 'i1',
        value: 9_700,
        status: 'ACTIVE',
        cobr: { status: 'CONCLUDED', endToEndId: 'E1' },
      },
      true,
      { mandateId: 'g1', key: KEY },
    );
    expect(paid).toMatchObject({
      id: 'installment:i1',
      status: 'paid',
      key: KEY,
      endToEndId: 'E1',
      mandateId: 'g1',
    });
    expect(
      readInstallment({ globalID: 'i2', status: 'ACTIVE', cobr: { status: 'REJECTED' } }, true)
        ?.status,
    ).toBe('failed');
  });

  it('reembolsa a parcela pelo endToEndId em /api/v1/refund (D-123), parcial e idempotente', async () => {
    const installment = {
      installment: {
        globalID: 'i1',
        correlationID: CORRELATION,
        paymentSubscriptionGlobalID: 'g1',
        value: 9_700,
        status: 'COMPLETED',
        cobr: { status: 'CONCLUDED', endToEndId: 'E123' },
      },
    };
    const refundKey = chargeKey({ purpose: 'upgrade', ref: 'sub_1', attempt: 'credito-1' });
    const { gateway: g, calls } = gateway([
      json(installment),
      json({ refunds: [] }),
      json({
        refund: {
          value: 3_000,
          status: 'IN_PROCESSING',
          correlationID: correlationIdFor(refundKey),
        },
      }),
    ]);
    const receipt = await g.refundPix({
      chargeId: 'installment:i1',
      amountCents: 3_000,
      key: refundKey,
      reason: 'Crédito do upgrade — dias não usados',
    });
    expect(receipt.status).toBe('IN_PROCESSING');
    expect(calls[1]?.url.pathname).toBe('/api/v1/transaction/E123/refund');
    expect(calls[2]?.url.pathname).toBe('/api/v1/refund');
    expect(body(calls[2])).toEqual({
      transactionEndToEndId: 'E123',
      correlationID: correlationIdFor(refundKey),
      value: 3_000,
      comment: 'Crédito do upgrade - dias não usados',
    });

    // Repetir com a mesma chave devolve o mesmo reembolso, sem pedir outro.
    const again = gateway([
      json(installment),
      json({
        refunds: [
          { value: 3_000, status: 'IN_PROCESSING', correlationID: correlationIdFor(refundKey) },
        ],
      }),
    ]);
    expect(
      (
        await again.gateway.refundPix({
          chargeId: 'installment:i1',
          amountCents: 3_000,
          key: refundKey,
        })
      ).status,
    ).toBe('IN_PROCESSING');
    expect(again.calls).toHaveLength(2);
  });
});

describe('WooviGateway: Pix avulso', () => {
  const RAW_CHARGE = {
    charge: {
      correlationID: CORRELATION,
      globalID: 'Q2hhcmdlOjE=',
      value: 2_900,
      status: 'ACTIVE',
      brCode: '000201010212...',
      paymentLinkUrl: 'https://woovi.com/pay/c',
      expiresDate: '2027-03-11T23:30:00.000Z',
      createdAt: '2027-03-10T23:30:00.000Z',
      customer: { taxID: { taxID: '***' } },
    },
  };

  it('cria o QR com return_existing (idempotência pelo correlationID) e a validade pedida', async () => {
    const { gateway: g, calls } = gateway([json(RAW_CHARGE)]);
    const charge = await g.createPixCharge({
      key: KEY,
      amountCents: 2_900,
      expiresInSeconds: 86_400,
    });
    expect(calls[0]?.url.pathname).toBe('/api/v1/charge');
    expect(calls[0]?.url.searchParams.get('return_existing')).toBe('true');
    expect(body(calls[0])).toEqual({ correlationID: CORRELATION, value: 2_900, expiresIn: 86_400 });
    expect(charge).toMatchObject({
      id: `charge:${CORRELATION}`,
      method: 'pix',
      status: 'pending',
      key: KEY,
      brCode: '000201010212...',
      expiresAt: Date.parse('2027-03-11T23:30:00.000Z'),
    });
  });

  it('barra antes de enviar: validade abaixo de 5 min, valor baixo, chave sem a marca', async () => {
    const { gateway: g, calls } = gateway([]);
    for (const request of [
      { key: KEY, amountCents: 2_900, expiresInSeconds: 299 },
      { key: KEY, amountCents: 99 },
      { key: 'garimpo-1', amountCents: 2_900 },
    ]) {
      const error = await g.createPixCharge(request).catch((e: unknown) => e);
      expect(isGatewayError(error) && error.kind).toBe('invalid_input');
    }
    expect(calls).toHaveLength(0);
  });

  it('reembolso total da cobrança paga; o repetido vira already_refunded', async () => {
    const paid = { charge: { ...RAW_CHARGE.charge, status: 'COMPLETED' } };
    const { gateway: g, calls } = gateway([
      json(paid),
      json({ refunds: [] }),
      json({
        refund: { value: 2_900, status: 'IN_PROCESSING', correlationID: `${CORRELATION}:refund` },
      }),
      json(paid),
      json({ refunds: [{ value: 2_900, status: 'IN_PROCESSING' }] }),
    ]);
    expect(await refundCharge(g, `charge:${CORRELATION}`)).toBe('refunded');
    expect(calls[2]?.url.pathname).toBe(`/api/v1/charge/${encodeURIComponent(CORRELATION)}/refund`);
    expect(body(calls[2])).toMatchObject({ correlationID: `${CORRELATION}:refund`, value: 2_900 });
    expect(await refundCharge(g, `charge:${CORRELATION}`)).toBe('already_refunded');
  });

  it('reembolso total já pedido e ainda fora do total: devolve o mesmo recibo, sem pedir outro', async () => {
    const paid = { charge: { ...RAW_CHARGE.charge, status: 'COMPLETED' } };
    const { gateway: g, calls } = gateway([
      json(paid),
      json({
        refunds: [
          {
            value: 2_900,
            status: 'PENDING',
            correlationID: `${CORRELATION}:refund`,
            refundId: 'r1',
          },
        ],
      }),
    ]);
    expect(await g.refundCharge(`charge:${CORRELATION}`)).toEqual({ ref: 'r1', status: 'PENDING' });
    expect(calls).toHaveLength(2);
  });

  it('lista com skip/limit e só dá fim com pageInfo.hasNextPage false', async () => {
    const { gateway: g, calls } = gateway([
      json({ charges: [RAW_CHARGE.charge], pageInfo: { hasNextPage: true } }),
      json({ charges: [] }),
    ]);
    const page = await g.listCharges({ since: '2027-03-09' });
    expect(Object.fromEntries(calls[0]?.url.searchParams ?? [])).toEqual({
      skip: '0',
      limit: '100',
      start: '2027-03-09T03:00:00.000Z',
    });
    expect(page).toMatchObject({ next: '1', last: false });
    expect(page.charges[0]?.key).toBe(KEY);
    expect(await g.listCharges({ after: '1' })).toEqual({ charges: [], next: null, last: false });
  });

  it('erro sem dado pessoal: e-mail e números mascarados; 5xx é desconhecido', async () => {
    const { gateway: g } = gateway([
      json({ errors: [{ message: 'CPF 000.000.000-00 de fulano@example.com inválido' }] }, 400),
      json({}, 503),
    ]);
    const rejected = await g.getCharge(`charge:${CORRELATION}`).catch((e: unknown) => e);
    expect(isGatewayError(rejected) && rejected.kind).toBe('rejected');
    expect(String((rejected as Error).message)).not.toMatch(/000.000|fulano/);
    const unknown = await g.getCharge(`charge:${CORRELATION}`).catch((e: unknown) => e);
    expect(isGatewayError(unknown) && unknown.kind).toBe('unknown');
  });
});

describe('Woovi: utilitários', () => {
  it('safeReason lê os formatos de erro da Woovi e tira as marcas de HTML', () => {
    expect(safeReason('{"error":"appID inválido"}')).toBe('appID inválido');
    expect(safeReason('{"error":{"message":"x"}}')).toBe('x');
    expect(safeReason('<html><body>Bloqueado</body></html>')).toBe('não é JSON: Bloqueado');
    expect(safeReason('')).toBeNull();
  });

  it('dayAskedByWoovi só lê o dia de um 400', async () => {
    const { gateway: g } = gateway([json({ error: 'dayGenerateCharge deve ser 25' }, 400)]);
    const error = await g.getMandate('x').catch((e: unknown) => e);
    expect(dayAskedByWoovi(error)).toBe(25);
    expect(dayAskedByWoovi(new Error('dayGenerateCharge 25'))).toBeNull();
  });

  it('wooviFromEnv exige WOOVI_APP_ID (falha fechada)', () => {
    const error = (() => {
      try {
        return wooviFromEnv({});
      } catch (e) {
        return e;
      }
    })();
    expect(isGatewayError(error) && error.kind).toBe('not_configured');
    expect(wooviFromEnv({ WOOVI_APP_ID: 'x' }).live).toBe(true);
    expect(
      wooviFromEnv({ WOOVI_APP_ID: 'x', WOOVI_API_URL: 'https://api.woovi-sandbox.com' }).live,
    ).toBe(false);
  });
});
