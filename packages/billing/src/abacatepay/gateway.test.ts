// O adapter do AbacatePay com `fetch` simulado: formato dos pedidos, leitura das respostas e
// classificação dos erros (recusa x resultado desconhecido).
import { describe, expect, it } from 'vitest';
import { GatewayError, isGatewayError } from '../errors.js';
import {
  ABACATEPAY_SIGNING_KEY,
  AbacatePayGateway,
  abacatePayFromEnv,
  parseAbacatePayWebhook,
  parseCreatedAt,
  signAbacatePayWebhook,
  tokenizationConfig,
  verifyAbacatePayWebhook,
} from '../index.js';
import { chargeKey, METADATA_MARK } from '../key.js';
import { SYNTHETIC_PAYER } from '../testing/payer.js';
import { hmacSha256Base64 } from '../webhook.js';

const KEY = chargeKey({ purpose: 'monthly', ref: 'sub_1', attempt: '2027-01:1' });

interface Call {
  url: URL;
  init: RequestInit;
}

function fakeFetch(responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: new URL(String(input)), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('sem resposta preparada');
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fn, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const RAW_CHARGE = {
  id: 'card_abc',
  amount: 9700,
  status: 'APPROVED',
  devMode: true,
  cardToken: 'tok_permanente',
  brand: 'VISA',
  lastFour: '4242',
  metadata: { [METADATA_MARK]: KEY },
  createdAt: '2027-01-04T12:00:00.000Z',
};

function gateway(responses: (Response | Error)[]) {
  const f = fakeFetch(responses);
  return {
    gateway: new AbacatePayGateway({ apiKey: 'abc_dev_teste', webhookSecret: 's', fetch: f.fn }),
    calls: f.calls,
  };
}

describe('AbacatePayGateway', () => {
  it('cobra o cardToken com a marca do Zapet em metadata e o titular normalizado', async () => {
    const { gateway: g, calls } = gateway([json({ data: RAW_CHARGE, error: null })]);
    const charge = await g.chargeCard({
      key: KEY,
      amountCents: 9700,
      source: { cardToken: 'tok_permanente' },
      payer: { ...SYNTHETIC_PAYER, name: 'Titular “Teste”', cellphone: '+55 (11) 99999-0000' },
    });
    expect(charge).toMatchObject({
      id: 'card_abc',
      amountCents: 9700,
      status: 'approved',
      key: KEY,
      cardToken: 'tok_permanente',
      live: false,
    });
    const call = calls[0];
    expect(call?.url.href).toBe('https://api.abacatepay.com/v2/transparents/create');
    expect(call?.init.method).toBe('POST');
    expect(new Headers(call?.init.headers).get('authorization')).toBe('Bearer abc_dev_teste');
    expect(JSON.parse(String(call?.init.body))).toEqual({
      method: 'CARD',
      data: {
        amount: 9700,
        cardToken: 'tok_permanente',
        customer: {
          name: 'Titular "Teste"',
          email: SYNTHETIC_PAYER.email,
          taxId: SYNTHETIC_PAYER.taxId,
          cellphone: '11999990000',
        },
        metadata: { [METADATA_MARK]: KEY },
      },
    });
  });

  it('barra antes de enviar: token e cardToken juntos, valor baixo, chave fora do formato', async () => {
    const { gateway: g, calls } = gateway([]);
    const base = { key: KEY, amountCents: 100, payer: SYNTHETIC_PAYER };
    const cases = [
      { ...base, source: { token: 'ctok_1', cardToken: 'x' } as never },
      { ...base, amountCents: 99, source: { cardToken: 'x' } },
      { ...base, amountCents: 100.5, source: { cardToken: 'x' } },
      { ...base, installments: 13, source: { cardToken: 'x' } },
      { ...base, key: 'garimpo_cobranca', source: { cardToken: 'x' } },
      { ...base, payer: { ...SYNTHETIC_PAYER, taxId: '11111111111' }, source: { cardToken: 'x' } },
    ];
    for (const request of cases) {
      const error = await g.chargeCard(request).catch((e: unknown) => e);
      expect(isGatewayError(error) && error.kind).toBe('invalid_input');
    }
    expect(calls).toHaveLength(0);
  });

  it('4xx é recusa; 408, 429, 5xx, rede e tempo esgotado são resultado desconhecido', async () => {
    const request = {
      key: KEY,
      amountCents: 100,
      source: { cardToken: 'x' },
      payer: SYNTHETIC_PAYER,
    };
    const cases: [Response | Error, string][] = [
      [json({ data: null, error: 'Card token not found' }, 400), 'rejected'],
      [json({ data: null, error: 'Unauthorized' }, 401), 'rejected'],
      [json({ data: null, error: 'Request Timeout' }, 408), 'unknown'],
      [json({ data: null, error: 'Too many requests' }, 429), 'unknown'],
      [json({ data: null, error: 'Internal' }, 502), 'unknown'],
      [new Response('<html>', { status: 200 }), 'unknown'],
      [new TypeError('fetch failed'), 'unknown'],
      [new DOMException('The operation was aborted due to timeout', 'TimeoutError'), 'unknown'],
    ];
    for (const [response, kind] of cases) {
      const { gateway: g } = gateway([response]);
      const error = await g.chargeCard(request).catch((e: unknown) => e);
      expect(isGatewayError(error) && error.kind, String(kind)).toBe(kind);
    }
  });

  it('a mensagem do erro é a do gateway, curta, sem corpo de resposta', async () => {
    const { gateway: g } = gateway([json({ data: null, error: 'x'.repeat(1000) }, 400)]);
    const error = await g.getCharge('card_1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GatewayError);
    expect((error as GatewayError).message.length).toBe(300);
    expect((error as GatewayError).status).toBe(400);
  });

  it('lista com cursor e filtro de data; sem pagination não afirma o fim', async () => {
    const { gateway: g, calls } = gateway([
      json({
        data: [{ ...RAW_CHARGE, cardToken: undefined }],
        error: null,
        pagination: { hasMore: true, next: 'cur_2' },
      }),
      json({ data: [], error: null }),
    ]);
    const page = await g.listCharges({ since: '2027-01-03', after: 'cur_1' });
    expect(page.next).toBe('cur_2');
    expect(page.last).toBe(false);
    expect(page.charges[0]?.key).toBe(KEY);
    expect(page.charges[0]?.cardToken).toBeNull();
    expect(Object.fromEntries(calls[0]?.url.searchParams ?? [])).toEqual({
      method: 'CARD',
      limit: '100',
      after: 'cur_1',
      startDate: '2027-01-03',
    });
    const empty = await g.listCharges();
    expect(empty).toEqual({ charges: [], next: null, last: false });
  });

  it('cobrança de outro sistema da conta vem sem chave do Zapet', async () => {
    const { gateway: g } = gateway([
      json({
        data: { ...RAW_CHARGE, metadata: { garimpo_cobranca: 'cartao:x:adesao:y' } },
        error: null,
      }),
    ]);
    expect((await g.getCharge('card_abc')).key).toBeNull();
  });

  it('mapeia os status do AbacatePay', async () => {
    const statuses = {
      PENDING: 'pending',
      APPROVED: 'approved',
      PAID: 'paid',
      FAILED: 'failed',
      REFUNDED: 'refunded',
      UNDER_DISPUTE: 'disputed',
      NOVO_STATUS: 'pending',
    };
    for (const [raw, status] of Object.entries(statuses)) {
      const { gateway: g } = gateway([json({ data: { ...RAW_CHARGE, status: raw }, error: null })]);
      expect((await g.getCharge('card_abc')).status).toBe(status);
    }
  });

  it('reembolsa pelo total, com motivo sem caracteres tipográficos', async () => {
    const { gateway: g, calls } = gateway([
      json({ data: { id: 'tran_1', status: 'COMPLETE' }, error: null }),
    ]);
    expect(await g.refundCharge('card_abc', 'Pedido do cliente — 1ª cobrança')).toEqual({
      ref: 'tran_1',
      status: 'COMPLETE',
    });
    expect(calls[0]?.url.pathname).toBe('/v2/transparents/refund');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      id: 'card_abc',
      reason: 'Pedido do cliente - 1ª cobrança',
    });
  });

  it('salva e lê o titular no gateway', async () => {
    const raw = { id: 'cust_1', ...SYNTHETIC_PAYER };
    const { gateway: g, calls } = gateway([
      json({ data: raw, error: null }),
      json({ data: raw, error: null }),
    ]);
    expect((await g.saveCustomer(SYNTHETIC_PAYER)).ref).toBe('cust_1');
    expect((await g.getCustomer('cust_1')).email).toBe(SYNTHETIC_PAYER.email);
    expect(calls.map((c) => c.url.pathname)).toEqual(['/v2/customers/create', '/v2/customers/get']);
  });

  it('createdAt sem fuso não vira instante (erraria 3 h no Worker)', () => {
    expect(parseCreatedAt('2027-01-04T12:00:00.000Z')).toBe(Date.parse('2027-01-04T12:00:00Z'));
    expect(parseCreatedAt('2027-01-04T09:00:00-03:00')).toBe(Date.parse('2027-01-04T12:00:00Z'));
    expect(parseCreatedAt('2027-01-04T12:00:00')).toBeNull();
    expect(parseCreatedAt(null)).toBeNull();
  });

  it('sem chave no ambiente, falha fechada', () => {
    const error = (() => {
      try {
        abacatePayFromEnv({});
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(isGatewayError(error) && error.kind).toBe('not_configured');
    expect(abacatePayFromEnv({ ABACATEPAY_API_KEY: 'abc_dev_x' }).testMode).toBe(true);
  });

  it('configura a tokenização do abacatepay.js', () => {
    expect(tokenizationConfig('pk_teste', 100)).toEqual({
      scriptUrl: 'https://abacatepay.com/abacatepay.js',
      publicKey: 'pk_teste',
      amountCents: 100,
    });
    expect(() => tokenizationConfig('abc_prod_x', 100)).toThrow(GatewayError);
    expect(() => tokenizationConfig('pk_teste', 50)).toThrow(GatewayError);
  });
});

describe('webhook do AbacatePay', () => {
  const secret = 'segredo-do-webhook-com-mais-de-32-caracteres';

  it('confere com a chave pública da documentação e o segredo, no header ou na query', async () => {
    const request = await signAbacatePayWebhook(
      { id: 'log_1', event: 'transparent.completed', chargeId: 'card_1' },
      secret,
    );
    expect(request.headers.get('x-webhook-signature')).toBe(
      await hmacSha256Base64(ABACATEPAY_SIGNING_KEY, request.rawBody),
    );
    expect(await verifyAbacatePayWebhook(request, secret)).toBe('authentic');

    const headers = new Headers(request.headers);
    headers.delete('x-webhook-secret');
    const viaQuery = {
      ...request,
      headers,
      url: new URL(`https://zapet.invalid/webhooks/abacatepay?webhookSecret=${secret}`),
    };
    expect(await verifyAbacatePayWebhook(viaQuery, secret)).toBe('authentic');
    expect(await verifyAbacatePayWebhook({ ...request, headers }, secret)).toBe('invalid');
    expect(await verifyAbacatePayWebhook(request, 'outro-segredo')).toBe('invalid');
    expect(await verifyAbacatePayWebhook(request, undefined)).toBe('not_configured');
    expect(await verifyAbacatePayWebhook(request, '  ')).toBe('not_configured');
  });

  it('assinatura de outra chave ou corpo alterado não passa', async () => {
    const request = await signAbacatePayWebhook(
      { id: 'log_1', event: 'transparent.completed', chargeId: 'card_1' },
      secret,
      'outra-chave',
    );
    expect(await verifyAbacatePayWebhook(request, secret)).toBe('invalid');
    const ok = await signAbacatePayWebhook(
      { id: 'log_1', event: 'transparent.completed', chargeId: 'card_1' },
      secret,
    );
    expect(await verifyAbacatePayWebhook({ ...ok, rawBody: `${ok.rawBody} ` }, secret)).toBe(
      'invalid',
    );
  });

  it('lê só o mínimo e classifica a marca (D-126)', () => {
    const body = (event: string, transparent: unknown, devMode = false) =>
      JSON.stringify({
        id: 'log_9',
        event,
        apiVersion: 2,
        devMode,
        data: { transparent, customer: { taxId: '529.***.247-**' } },
      });
    expect(
      parseAbacatePayWebhook(
        body('transparent.completed', { id: 'card_1', metadata: { [METADATA_MARK]: KEY } }),
      ),
    ).toEqual({
      id: 'log_9',
      type: 'transparent.completed',
      kind: 'charge.paid',
      chargeId: 'card_1',
      mandateId: null,
      reference: null,
      live: true,
      mark: 'ours',
    });
    expect(
      parseAbacatePayWebhook(
        body('transparent.refunded', { id: 'card_1', metadata: { outro: 'x' } }),
      ),
    ).toMatchObject({ kind: 'charge.refunded', mark: 'foreign' });
    expect(
      parseAbacatePayWebhook(body('transparent.disputed', { id: 'card_1' }, true)),
    ).toMatchObject({ kind: 'charge.disputed', mark: 'absent', live: false });
    expect(
      parseAbacatePayWebhook(body('transparent.completed', { id: 'pix_char_1' })),
    ).toMatchObject({ kind: 'other', chargeId: null });
    expect(parseAbacatePayWebhook(body('checkout.completed', { id: 'card_1' }))).toMatchObject({
      kind: 'other',
    });
    expect(parseAbacatePayWebhook('{')).toBeNull();
    expect(parseAbacatePayWebhook('{"event":"x"}')).toBeNull();
  });
});
