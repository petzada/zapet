// Cobrança sem repetir depois de timeout, conciliação pela listagem, validação com estorno e
// triagem de webhooks, tudo contra o `FakeGateway`.
import { describe, expect, it } from 'vitest';
import {
  chargeKey,
  chargeOnce,
  FakeGateway,
  findChargesByKey,
  METADATA_MARK,
  MemoryAttemptStore,
  NO_RESPONSE_AFTER_MS,
  randomChargeKey,
  refundCharge,
  resolveAttempt,
  screenWebhook,
  validateCard,
} from './index.js';
import { SYNTHETIC_PAYER } from './testing/payer.js';

const SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';

function setup() {
  const gateway = new FakeGateway({ webhookSecret: SECRET });
  const store = new MemoryAttemptStore();
  let clock = Date.now();
  const deps = { gateway, store, now: () => clock };
  return {
    gateway,
    store,
    deps,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

async function savedCard(gateway: FakeGateway): Promise<string> {
  const charge = await gateway.chargeCard({
    key: randomChargeKey('validation', 'sub_1'),
    amountCents: 100,
    source: { token: 'ctok_ok' },
    payer: SYNTHETIC_PAYER,
  });
  return charge.cardToken ?? '';
}

const monthly = (cardToken: string, attempt = '2027-01:1') => ({
  key: chargeKey({ purpose: 'monthly', ref: 'sub_1', attempt }),
  amountCents: 9_700,
  source: { cardToken },
  payer: SYNTHETIC_PAYER,
});

describe('chargeOnce', () => {
  it('grava a tentativa antes de enviar', async () => {
    const { gateway, store, deps } = setup();
    const cardToken = await savedCard(gateway);
    const request = monthly(cardToken);
    const original = gateway.chargeCard.bind(gateway);
    gateway.chargeCard = async (r) => {
      expect((await store.get(r.key))?.state).toBe('sending');
      return original(r);
    };
    expect((await chargeOnce(deps, request)).outcome).toBe('charged');
    expect((await store.get(request.key))?.state).toBe('sent');
  });

  it('resposta perdida: não repete, e a conciliação acha a cobrança pela marca', async () => {
    const { gateway, store, deps } = setup();
    const cardToken = await savedCard(gateway);
    const request = monthly(cardToken);
    gateway.addForeignCharges(250);
    gateway.next.push({ type: 'lose_response' });

    expect(await chargeOnce(deps, request)).toEqual({ outcome: 'processing' });
    expect((await store.get(request.key))?.state).toBe('unknown');
    gateway.addForeignCharges(250);

    const again = await chargeOnce(deps, request);
    expect(again.outcome).toBe('charged');
    if (again.outcome !== 'charged') return;
    // A conciliação lê a cobrança completa (com o cardToken), não a da listagem.
    expect(again.charge.cardToken).toBe(cardToken);
    expect(gateway.recurringRequests).toHaveLength(1);
    expect((await store.get(request.key))?.state).toBe('sent');
  });

  it('gateway fora do ar: processando até provar que não saiu, depois libera chave nova', async () => {
    const { gateway, deps, advance } = setup();
    const cardToken = await savedCard(gateway);
    const request = monthly(cardToken);
    gateway.next.push({ type: 'down' });

    expect((await chargeOnce(deps, request)).outcome).toBe('processing');
    // A listagem prova que não saiu, mas ainda dentro da janela de outro envio em curso.
    expect((await chargeOnce(deps, request)).outcome).toBe('processing');
    advance(NO_RESPONSE_AFTER_MS);
    expect((await chargeOnce(deps, request)).outcome).toBe('not_sent');
    expect((await chargeOnce(deps, request)).outcome).toBe('not_sent');
    expect(gateway.recurringRequests).toHaveLength(1);

    const retry = await chargeOnce(deps, monthly(cardToken, '2027-01:2'));
    expect(retry.outcome).toBe('charged');
  });

  it('listagem falha no meio: não dá a cobrança por não enviada', async () => {
    const { gateway, deps, advance } = setup();
    const cardToken = await savedCard(gateway);
    const request = monthly(cardToken);
    gateway.next.push({ type: 'down' });
    await chargeOnce(deps, request);
    advance(NO_RESPONSE_AFTER_MS);
    gateway.addForeignCharges(300);
    let pages = 0;
    const list = gateway.listCharges.bind(gateway);
    gateway.listCharges = async (o) => {
      pages += 1;
      if (pages === 2) throw new Error('429');
      return list(o);
    };
    expect((await chargeOnce(deps, request)).outcome).toBe('processing');
  });

  it('recusa fica gravada e não é reenviada', async () => {
    const { gateway, store, deps } = setup();
    const cardToken = await savedCard(gateway);
    const request = monthly(cardToken);
    gateway.next.push({ type: 'decline' });
    const first = await chargeOnce(deps, request);
    expect(first.outcome).toBe('rejected');
    expect(await chargeOnce(deps, request)).toEqual(first);
    expect(gateway.recurringRequests).toHaveLength(1);
    expect((await store.get(request.key))?.state).toBe('rejected');
  });

  it('dois pedidos simultâneos com a mesma chave enviam uma vez só', async () => {
    const { gateway, deps } = setup();
    const cardToken = await savedCard(gateway);
    const request = monthly(cardToken);
    const [a, b] = await Promise.all([chargeOnce(deps, request), chargeOnce(deps, request)]);
    expect(gateway.recurringRequests).toHaveLength(1);
    const outcomes = [a.outcome, b.outcome].sort();
    expect(outcomes[0]).toBe('charged');
  });

  it('resolveAttempt de uma tentativa enviada relê o status no gateway', async () => {
    const { gateway, store, deps } = setup();
    const cardToken = await savedCard(gateway);
    const request = monthly(cardToken);
    const result = await chargeOnce(deps, request);
    if (result.outcome !== 'charged') throw new Error('esperava cobrança');
    gateway.setStatus(result.charge.id, 'paid');
    const attempt = await store.get(request.key);
    if (!attempt) throw new Error('sem tentativa');
    const resolved = await resolveAttempt(deps, attempt);
    expect(resolved.outcome === 'charged' && resolved.charge.status).toBe('paid');
  });
});

describe('findChargesByKey', () => {
  it('pagina a conta compartilhada e prova a ausência quando a listagem acaba', async () => {
    const gateway = new FakeGateway();
    gateway.pageSize = 10;
    const cardToken = await savedCard(gateway);
    const key = randomChargeKey('extra', 'sub_1');
    await gateway.chargeCard({
      key,
      amountCents: 2_900,
      source: { cardToken },
      payer: SYNTHETIC_PAYER,
    });
    gateway.addForeignCharges(35);
    const missing = randomChargeKey('extra', 'sub_1');
    const search = await findChargesByKey(gateway, [
      { key, createdAt: Date.now() - 1_000 },
      { key: missing, createdAt: Date.now() - 1_000 },
    ]);
    expect(search.found.get(key)?.key).toBe(key);
    expect(search.complete).toBe(true);
    expect(search.notSent(missing)).toBe(true);
    expect(search.notSent(key)).toBe(false);
  });

  it('teto de páginas: busca incompleta, sem prova de ausência', async () => {
    const gateway = new FakeGateway();
    gateway.pageSize = 5;
    gateway.addForeignCharges(30);
    const key = randomChargeKey('extra', 'sub_1');
    const search = await findChargesByKey(gateway, [{ key, createdAt: Date.now() }], {
      maxPages: 2,
    });
    expect(search.complete).toBe(false);
    expect(search.notSent(key)).toBe(false);
  });

  it('erro na primeira página sobe', async () => {
    const gateway = new FakeGateway();
    gateway.listCharges = async () => {
      throw new Error('fora do ar');
    };
    await expect(
      findChargesByKey(gateway, [
        { key: randomChargeKey('extra', 'sub_1'), createdAt: Date.now() },
      ]),
    ).rejects.toThrow('fora do ar');
  });
});

describe('validateCard', () => {
  it('cobra R$ 1,00 com o token da tokenização, guarda o cardToken e estorna', async () => {
    const { gateway, deps } = setup();
    const result = await validateCard(deps, {
      key: randomChargeKey('validation', 'sub_1'),
      source: { token: 'ctok_ok' },
      payer: SYNTHETIC_PAYER,
    });
    expect(result.outcome).toBe('valid');
    if (result.outcome !== 'valid') return;
    expect(result.refund).toBe('refunded');
    expect(gateway.chargeRequests[0]?.amountCents).toBe(100);
    expect((await gateway.getCharge(result.chargeId)).status).toBe('refunded');
    expect(gateway.cards.has(result.cardToken)).toBe(true);
  });

  it('venda já liquidada: o cartão vale e o estorno vira tarefa manual (D-115)', async () => {
    const { gateway, deps } = setup();
    gateway.refundRefusal =
      'Não é possível reembolsar pelo cartão porque essa venda já foi liquidada.';
    const result = await validateCard(deps, {
      key: randomChargeKey('validation', 'sub_1'),
      source: { token: 'ctok_ok' },
      payer: SYNTHETIC_PAYER,
    });
    expect(result.outcome === 'valid' && result.refund).toBe('settled');
  });

  it('resposta perdida: repetir conclui a validação e o estorno sem cobrar de novo', async () => {
    const { gateway, deps } = setup();
    const request = {
      key: randomChargeKey('validation', 'sub_1'),
      source: { token: 'ctok_ok' },
      payer: SYNTHETIC_PAYER,
    };
    gateway.next.push({ type: 'lose_response' });
    expect((await validateCard(deps, request)).outcome).toBe('processing');
    const done = await validateCard(deps, request);
    expect(done.outcome === 'valid' && done.refund).toBe('refunded');
    expect(gateway.chargeRequests).toHaveLength(1);
    const again = await validateCard(deps, request);
    expect(again.outcome === 'valid' && again.refund).toBe('already_refunded');
  });

  it('cobrança pendente não valida o cartão nem estorna; aprovada depois, valida', async () => {
    const { gateway, deps } = setup();
    const request = {
      key: randomChargeKey('validation', 'sub_1'),
      source: { token: 'ctok_ok' },
      payer: SYNTHETIC_PAYER,
    };
    gateway.next.push({ type: 'pending' });
    expect((await validateCard(deps, request)).outcome).toBe('processing');
    expect(gateway.refunds).toHaveLength(0);
    const chargeId = [...gateway.charges.keys()][0] ?? '';
    gateway.setStatus(chargeId, 'approved');
    const done = await validateCard(deps, request);
    expect(done.outcome === 'valid' && done.refund).toBe('refunded');
    expect(gateway.chargeRequests).toHaveLength(1);
  });

  it('cobrança em disputa não valida o cartão', async () => {
    const { gateway, deps } = setup();
    const request = {
      key: randomChargeKey('validation', 'sub_1'),
      source: { token: 'ctok_ok' },
      payer: SYNTHETIC_PAYER,
    };
    gateway.next.push({ type: 'lose_response', status: 'disputed' });
    expect((await validateCard(deps, request)).outcome).toBe('processing');
    expect((await validateCard(deps, request)).outcome).toBe('rejected');
    expect(gateway.refunds).toHaveLength(0);
  });

  it('cartão recusado não vale', async () => {
    const { deps } = setup();
    const result = await validateCard(deps, {
      key: randomChargeKey('validation', 'sub_1'),
      source: { token: 'ctok_fake_declined' },
      payer: SYNTHETIC_PAYER,
    });
    expect(result.outcome).toBe('rejected');
  });

  it('exige chave de validação', async () => {
    const { deps } = setup();
    await expect(
      validateCard(deps, {
        key: randomChargeKey('monthly', 'sub_1'),
        source: { token: 'ctok_ok' },
        payer: SYNTHETIC_PAYER,
      }),
    ).rejects.toThrow('validation');
  });
});

describe('refundCharge', () => {
  it('classifica as respostas do gateway', async () => {
    const gateway = new FakeGateway();
    const cardToken = await savedCard(gateway);
    const charge = await gateway.chargeCard(monthly(cardToken));
    expect(await refundCharge(gateway, charge.id)).toBe('refunded');
    expect(await refundCharge(gateway, charge.id)).toBe('already_refunded');
    expect(await refundCharge(gateway, 'card_inexistente')).toBe('refused');
    gateway.refundRefusal = 'Não é possível reembolsar esta cobrança porque o prazo expirou.';
    const other = await gateway.chargeCard(monthly(cardToken, '2027-02:1'));
    expect(await refundCharge(gateway, other.id)).toBe('refused');
    gateway.refundCharge = async () => {
      throw new Error('rede');
    };
    expect(await refundCharge(gateway, other.id)).toBe('unknown');
  });
});

describe('screenWebhook', () => {
  it('aplica só depois de ler a cobrança na API', async () => {
    const { gateway } = setup();
    const cardToken = await savedCard(gateway);
    const charge = await gateway.chargeCard(monthly(cardToken));
    // Corpo sem metadata: a API decide (e a cobrança tem a marca).
    const request = await gateway.webhook({
      id: 'log_1',
      event: 'transparent.completed',
      chargeId: charge.id,
    });
    const decision = await screenWebhook(gateway, request);
    expect(decision).toMatchObject({ action: 'apply', status: 200, charge: { id: charge.id } });
  });

  it('descarta com 200 o que não é do Zapet (D-126)', async () => {
    const { gateway } = setup();
    gateway.addForeignCharges(1);
    const [foreign] = gateway.charges.keys();
    const unmarked = await gateway.webhook({
      id: 'log_2',
      event: 'transparent.completed',
      chargeId: foreign ?? '',
    });
    expect(await screenWebhook(gateway, unmarked)).toEqual({
      action: 'discard',
      status: 200,
      reason: 'unmarked',
    });
    const other = await gateway.webhook({
      id: 'log_3',
      event: 'checkout.completed',
      chargeId: 'card_1',
      metadata: { [METADATA_MARK]: randomChargeKey('monthly', 'sub_1') },
    });
    expect(await screenWebhook(gateway, other)).toMatchObject({ reason: 'unsupported' });
  });

  it('API fora do ar na conferência: 503 para o gateway repetir', async () => {
    const { gateway } = setup();
    gateway.getCharge = async () => {
      throw new Error('rede');
    };
    const request = await gateway.webhook({
      id: 'log_4',
      event: 'transparent.completed',
      chargeId: 'card_1',
      metadata: { [METADATA_MARK]: randomChargeKey('monthly', 'sub_1') },
    });
    expect(await screenWebhook(gateway, request)).toEqual({ action: 'unavailable', status: 503 });
  });
});
