// O adapter real contra o fornecedor simulado (`testing/whatsmiau-sim.ts`): a mesma suíte de
// contrato do `FakeProvider`, o formato dos pedidos e o mapa de erros. Sem rede.
import { describe, expect, it } from 'vitest';
import {
  INGRESS_SECRET_HEADER,
  INSTANCE_STATES,
  type OutgoingMessage,
  type ProviderAlert,
  ProviderError,
  WHATSMIAU_WEBHOOK_EVENTS,
  WhatsMiauProvider,
  whatsMiauFromEnv,
} from './index.js';
import { describeProviderContract, expectProviderError } from './testing/contract.js';
import { SimulatedWhatsMiau } from './testing/whatsmiau-sim.js';
import { ULID_PATTERN, ulid } from './ulid.js';

const INGRESS_URL = 'https://ingress.zapet.test/whatsapp';
const INGRESS_SECRET = 'segredo-de-teste-do-ingress-0123456789';
const RECIPIENT = { phone: '+5511988887777' };

function setup(options: { alerts?: ProviderAlert[]; fetch?: typeof fetch } = {}) {
  const sim = new SimulatedWhatsMiau();
  const waits: number[] = [];
  const provider = new WhatsMiauProvider({
    apiKey: sim.apiKey,
    ingressUrl: INGRESS_URL,
    ingressSecret: INGRESS_SECRET,
    fetch: options.fetch ?? sim.fetch,
    onAlert: (alert) => options.alerts?.push(alert),
    wait: async (ms) => {
      waits.push(ms);
    },
  });
  return { sim, provider, waits };
}

async function online(phone = '+5511900001111') {
  const ctx = setup();
  const { ref } = await ctx.provider.create();
  await ctx.provider.connect(ref);
  ctx.sim.scan(ref, phone);
  return { ...ctx, ref };
}

describeProviderContract('WhatsMiauProvider (fornecedor simulado)', () => {
  const { sim, provider } = setup();
  return {
    provider,
    recipient: RECIPIENT,
    bringOnline: async (ref) => sim.scan(ref, '+5511900001111'),
  };
});

describe('WhatsMiauProvider: criação', () => {
  it('nome opaco zp_<ulid>, todos os eventos, segredo no header e sem histórico', async () => {
    const { sim, provider } = setup();
    const created = await provider.create();

    expect(created.ref).toMatch(/^zp_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(created.ref).toHaveLength(29);
    expect(created.state).toBe('connecting');

    const request = sim.requests[0];
    expect(request?.method).toBe('POST');
    expect(request?.path).toBe('/instance/create');
    expect(request?.headers.get('apikey')).toBe(sim.apiKey);
    expect(sim.createBodyOf(created.ref)).toEqual({
      instanceName: created.ref,
      syncFullHistory: false,
      webhook: {
        enabled: true,
        url: INGRESS_URL,
        headers: { [INGRESS_SECRET_HEADER]: INGRESS_SECRET },
        events: [...WHATSMIAU_WEBHOOK_EVENTS],
        base64: false,
      },
    });
    expect(WHATSMIAU_WEBHOOK_EVENTS).toHaveLength(10);
  });

  it('recusa configuração incompleta ou insegura', () => {
    const base = { apiKey: 'k', ingressUrl: INGRESS_URL, ingressSecret: INGRESS_SECRET };
    expect(() => new WhatsMiauProvider({ ...base, apiKey: ' ' })).toThrow(TypeError);
    expect(() => new WhatsMiauProvider({ ...base, ingressUrl: 'http://x.test/a' })).toThrow(
      TypeError,
    );
    expect(() => new WhatsMiauProvider({ ...base, ingressSecret: 'curto' })).toThrow(TypeError);
    // URL só com o domínio: o ingress responderia 404 e todo evento se perderia.
    for (const ingressUrl of ['https://ingress.zapet.test', 'https://ingress.zapet.test/']) {
      expect(() => new WhatsMiauProvider({ ...base, ingressUrl })).toThrow(TypeError);
    }
  });

  it('whatsMiauFromEnv lê só os nomes documentados e falha fechado sem eles', () => {
    expect(() => whatsMiauFromEnv({})).toThrow(ProviderError);
    const provider = whatsMiauFromEnv({
      WHATSMIAU_API_KEY: 'chave',
      WHATSMIAU_INGRESS_URL: INGRESS_URL,
      WHATSMIAU_INGRESS_SECRET: INGRESS_SECRET,
    });
    expect(provider).toBeInstanceOf(WhatsMiauProvider);
  });
});

describe('WhatsMiauProvider: conexão', () => {
  it('connect regrava o webhook, e uma falha nisso não impede a conexão', async () => {
    const { sim, provider } = setup();
    const { ref } = await provider.create();
    expect(sim.webhookOf(ref)).toBeUndefined();
    await provider.connect(ref);
    expect(sim.webhookOf(ref)).toEqual({
      enabled: true,
      url: INGRESS_URL,
      headers: { [INGRESS_SECRET_HEADER]: INGRESS_SECRET },
      events: [...WHATSMIAU_WEBHOOK_EVENTS],
      base64: false,
    });

    sim.respondOnce(/^POST \/webhook\/set/, () => new Response('{}', { status: 500 }));
    expect((await provider.connect(ref)).state).toBe('awaiting_scan');
  });

  it('código de pareamento pede o número sem o + e normaliza o formato', async () => {
    const { sim, provider } = setup();
    const { ref } = await provider.create();
    sim.respondOnce(/^GET \/instance\/connect\/zp_/, () =>
      Response.json({ id: ref, connected: false, base64: 'iVBORw0KGgo=', pairingCode: 'abcd1234' }),
    );
    const result = await provider.connect(ref, { phone: '+5511999990000' });

    expect(sim.requests.at(-1)?.search).toBe('?number=5511999990000');
    expect(result).toEqual({
      state: 'awaiting_scan',
      qr: { image: 'data:image/png;base64,iVBORw0KGgo=' },
      pairingCode: 'ABCD-1234',
    });
  });

  it('qr lê o PNG puro e devolve null depois de conectar', async () => {
    const { sim, provider } = setup();
    const { ref } = await provider.create();
    expect(await provider.qr(ref)).toBeNull(); // ainda sem `connect`: não abre sessão
    expect(sim.requests.some((r) => r.path.endsWith('/image'))).toBe(false);

    await provider.connect(ref);
    expect((await provider.qr(ref))?.image).toMatch(/^data:image\/png;base64,iVBOR/);
    sim.scan(ref, '+5511900001111');
    expect(await provider.qr(ref)).toBeNull();
  });

  it('status conectado lê o número do JID (sem sufixo de aparelho) e ignora LID', async () => {
    const { sim, provider, ref } = await online('+5511900001111');
    expect(await provider.status(ref)).toEqual({ state: 'connected', phone: '+5511900001111' });

    sim.respondOnce(/connectionState/, () =>
      Response.json({ state: 'open', instance: { ownerJid: '5511922223333:12@s.whatsapp.net' } }),
    );
    expect((await provider.status(ref)).phone).toBe('+5511922223333');

    sim.respondOnce(/connectionState/, () => Response.json({ state: 'open', wuid: '1584@lid' }));
    sim.respondOnce(/fetchInstances/, () => Response.json({ data: [] }));
    expect(await provider.status(ref)).toEqual({ state: 'connected', phone: null });
  });

  it('todo estado do fornecedor vira um estado da interface', async () => {
    const { sim, provider } = setup();
    const { ref } = await provider.create();
    const states = ['open', 'closed', 'close', 'connecting', 'qr-code', 'estado-novo'];
    for (const state of states) {
      sim.respondOnce(/connectionState/, () => Response.json({ state }));
      sim.respondOnce(/fetchInstances/, () => Response.json([]));
      expect(INSTANCE_STATES).toContain((await provider.status(ref)).state);
    }
  });
});

describe('WhatsMiauProvider: envio', () => {
  const media = { url: 'https://media.zapet.test/x', mimeType: 'image/png' };
  const cases: [OutgoingMessage['content'], string, Record<string, unknown>][] = [
    [
      { type: 'text', text: 'oi', linkPreview: false },
      'sendText',
      { number: '5511988887777', text: 'oi', linkPreview: false },
    ],
    [
      { type: 'image', media, caption: 'legenda' },
      'sendMedia',
      { mediatype: 'image', media: media.url, mimetype: 'image/png', caption: 'legenda' },
    ],
    [{ type: 'video', media: { url: media.url } }, 'sendMedia', { mediatype: 'video' }],
    [
      { type: 'document', media, filename: 'a.pdf' },
      'sendMedia',
      { mediatype: 'document', fileName: 'a.pdf' },
    ],
    [{ type: 'audio', media, voice: true }, 'sendWhatsAppAudio', { audio: media.url }],
    [{ type: 'sticker', media }, 'sendSticker', { sticker: media.url }],
    [
      { type: 'location', latitude: -23.5, longitude: -46.6, name: 'SP' },
      'sendLocation',
      { latitude: -23.5, longitude: -46.6, name: 'SP' },
    ],
    [
      { type: 'contact', name: 'Fulano', phone: '+5511977776666' },
      'sendContact',
      { contact: [{ fullName: 'Fulano', phoneNumber: '5511977776666' }] },
    ],
    [
      { type: 'reaction', messageId: '3EB0ALVO', emoji: '👍' },
      'sendReaction',
      {
        reaction: '👍',
        key: { remoteJid: '5511988887777@s.whatsapp.net', id: '3EB0ALVO', fromMe: false },
      },
    ],
  ];

  it.each(cases)('%o sai pela rota documentada', async (content, route, expected) => {
    const { sim, provider, ref } = await online();
    const result = await provider.send(ref, { to: RECIPIENT, content });

    const request = sim.requests.at(-1);
    expect(request?.path).toBe(`/message/${route}/${ref}`);
    expect(request?.body).toMatchObject(expected);
    expect(result.providerMessageId).toMatch(/^3EB0SIM/);
  });

  it('citação e endereço opaco (grupo) vão como estão', async () => {
    const { sim, provider, ref } = await online();
    await provider.send(ref, {
      to: { address: '120363001234567890@g.us' },
      content: { type: 'text', text: 'oi' },
      quotedMessageId: '3EB0CITADA',
    });
    expect(sim.requests.at(-1)?.body).toEqual({
      number: '120363001234567890@g.us',
      text: 'oi',
      quoted: { key: { id: '3EB0CITADA' } },
    });
  });

  it('nunca repete o envio: falha ou tempo esgotado saem na primeira tentativa', async () => {
    const { sim, provider, ref } = await online();
    sim.respondOnce(/^POST \/message/, () => new Response('erro interno', { status: 500 }));
    await expectProviderError(
      provider.send(ref, { to: RECIPIENT, content: { type: 'text', text: 'oi' } }),
      'provider_unavailable',
    );
    expect(sim.requests.filter((r) => r.path.startsWith('/message/'))).toHaveLength(1);

    const timeout: typeof fetch = async (input, init) => {
      if (String(input).includes('/message/')) throw new DOMException('timeout', 'TimeoutError');
      return sim.fetch(input, init);
    };
    const slow = new WhatsMiauProvider({
      apiKey: sim.apiKey,
      ingressUrl: INGRESS_URL,
      ingressSecret: INGRESS_SECRET,
      fetch: timeout,
    });
    const error = await slow
      .send(ref, { to: RECIPIENT, content: { type: 'text', text: 'oi' } })
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe('provider_unavailable');
    expect((error as Error).message).toContain('não reenviar');
  });

  it('erro de envio não carrega telefone nem conteúdo da mensagem (D-40)', async () => {
    const { sim, provider, ref } = await online();
    const text = 'conteúdo sigiloso do cliente';
    const failures: (() => Response)[] = [
      () => Response.json({ error: 'bad request', text }, { status: 400 }),
      () => Response.json({ error: 'erro interno', number: RECIPIENT.phone }, { status: 500 }),
      () => Response.json({ status: 'PENDING' }),
    ];
    for (const failure of failures) {
      sim.respondOnce(/^POST \/message/, failure);
      const error = await provider
        .send(ref, { to: RECIPIENT, content: { type: 'text', text } })
        .catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(ProviderError);
      const message = (error as Error).message;
      expect(message).not.toContain(text);
      expect(message).not.toContain(RECIPIENT.phone.slice(1));
    }
  });

  it('2xx sem id de mensagem é erro (não inventa id para o eco)', async () => {
    const { sim, provider, ref } = await online();
    sim.respondOnce(/^POST \/message/, () => Response.json({ status: 'PENDING' }));
    await expectProviderError(
      provider.send(ref, { to: RECIPIENT, content: { type: 'text', text: 'oi' } }),
      'provider_unavailable',
    );
  });
});

describe('WhatsMiauProvider: erros do fornecedor viram o catálogo (D-02)', () => {
  const vendorWords = [
    'instance suspended',
    'billing_past_due',
    'suspension_reason',
    '/instance/',
    '/message/',
    'whatsmiau',
    'connectionState',
    'erro interno',
  ];

  function expectNoLeak(error: unknown) {
    expect(error).toBeInstanceOf(ProviderError);
    const text = `${(error as Error).message} ${(error as ProviderError).code}`.toLowerCase();
    for (const word of vendorWords) expect(text).not.toContain(word.toLowerCase());
  }

  it('423 (conta suspensa) vira provider_unavailable + alerta crítico normalizado', async () => {
    const alerts: ProviderAlert[] = [];
    const { sim, provider } = setup({ alerts });
    const { ref } = await provider.create();
    sim.suspend('billing_past_due');

    const error = await provider.connect(ref).catch((reason: unknown) => reason);
    expectNoLeak(error);
    expect((error as ProviderError).code).toBe('provider_unavailable');
    expect((error as ProviderError).retryAfter).toBe(300);
    expect(alerts).toEqual([
      { kind: 'account_suspended', operation: 'connect', reason: 'billing' },
    ]);

    expect(await provider.status(ref)).toEqual({ state: 'disconnected', phone: null });
    expect(alerts.at(-1)).toEqual({
      kind: 'account_suspended',
      operation: 'status',
      reason: 'billing',
    });

    sim.suspend('administrative');
    await provider.connect(ref).catch(() => undefined);
    expect(alerts.at(-1)).toMatchObject({ reason: 'administrative' });
  });

  it.each([
    [400, 'validation_failed'],
    [401, 'provider_unavailable'],
    [403, 'provider_unavailable'],
    [404, 'not_found'],
    [409, 'provider_unavailable'],
    [413, 'validation_failed'],
    [429, 'rate_limited'],
    [500, 'provider_unavailable'],
    [503, 'provider_unavailable'],
  ] as const)('HTTP %i vira %s, sem texto do fornecedor', async (status, code) => {
    const alerts: ProviderAlert[] = [];
    const { sim, provider } = setup({ alerts });
    const { ref } = await provider.create();
    sim.respondOnce(/connectionState/, () =>
      Response.json(
        { error: 'erro interno', suspension_reason: 'billing_past_due' },
        { status, headers: status === 429 ? { 'retry-after': '12' } : {} },
      ),
    );
    const error = await provider.status(ref).catch((reason: unknown) => reason);
    expectNoLeak(error);
    expect((error as ProviderError).code).toBe(code);
    if (status === 429) expect((error as ProviderError).retryAfter).toBe(12);
    if (status === 401 || status === 403) {
      expect(alerts).toEqual([{ kind: 'credentials_rejected', operation: 'status' }]);
    }
  });

  it('rede fora vira provider_unavailable', async () => {
    const { provider } = setup({
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    const error = await provider.create().catch((reason: unknown) => reason);
    expectNoLeak(error);
    expect((error as ProviderError).code).toBe('provider_unavailable');
  });

  it('chave errada é credencial recusada', async () => {
    const alerts: ProviderAlert[] = [];
    const sim = new SimulatedWhatsMiau();
    const provider = new WhatsMiauProvider({
      apiKey: 'outra-chave',
      ingressUrl: INGRESS_URL,
      ingressSecret: INGRESS_SECRET,
      fetch: sim.fetch,
      onAlert: (alert) => {
        alerts.push(alert);
        throw new Error('o alerta nunca derruba a operação');
      },
    });
    await expectProviderError(provider.create(), 'provider_unavailable');
    expect(alerts).toEqual([{ kind: 'credentials_rejected', operation: 'create' }]);
  });

  it('ref bem formada mas inexistente dá not_found pelo 404', async () => {
    const { provider } = setup();
    const ghost = `zp_${ulid()}`;
    await expectProviderError(provider.status(ghost), 'not_found');
    await expectProviderError(provider.disconnect(ghost), 'not_found');
    await expect(provider.delete(ghost)).resolves.toBeUndefined();
  });
});

describe('WhatsMiauProvider: desconectar e apagar', () => {
  it('logout que falha numa corrida com a queda conta como feito', async () => {
    const { sim, provider, ref } = await online();
    sim.respondOnce(/^DELETE \/instance\/logout/, () => {
      sim.respondOnce(/connectionState/, () => Response.json({ state: 'closed' }));
      return new Response('{}', { status: 400 });
    });
    await expect(provider.disconnect(ref)).resolves.toBeUndefined();
  });

  it('delete repete enquanto o fornecedor responde 502 e aceita 404 e 409', async () => {
    const { sim, provider, waits } = setup();
    const { ref } = await provider.create();
    sim.respondOnce(/^DELETE \/instance\/delete/, () => new Response('{}', { status: 502 }));
    sim.respondOnce(/^DELETE \/instance\/delete/, () => new Response('{}', { status: 502 }));
    await provider.delete(ref);
    expect(waits).toEqual([500, 1_500]);
    expect(sim.has(ref)).toBe(false);

    const again = await provider.create();
    sim.respondOnce(/^DELETE \/instance\/delete/, () => new Response('{}', { status: 409 }));
    await expect(provider.delete(again.ref)).resolves.toBeUndefined();
  });

  it('delete desiste depois de três 502 seguidos, com retryAfter', async () => {
    const { sim, provider } = setup();
    const { ref } = await provider.create();
    for (let i = 0; i < 3; i++) {
      sim.respondOnce(/^DELETE \/instance\/delete/, () => new Response('{}', { status: 502 }));
    }
    const error = await provider.delete(ref).catch((reason: unknown) => reason);
    expect((error as ProviderError).code).toBe('provider_unavailable');
    expect((error as ProviderError).retryAfter).toBe(30);
  });
});

describe('WhatsMiauProvider: operações além do envio (F3-11)', () => {
  const group = { address: '120363000000000001@g.us' };
  const member = { address: '5511977776666@s.whatsapp.net' };

  function last(sim: SimulatedWhatsMiau) {
    return sim.requests.at(-1);
  }

  it('editar manda número, texto e a chave com JID e fromMe', async () => {
    const { sim, provider, ref } = await online();
    await provider.editText(
      ref,
      { chat: RECIPIENT, providerMessageId: '3EB0A', fromMe: true },
      'novo',
    );
    expect(last(sim)).toMatchObject({
      method: 'POST',
      path: `/chat/updateMessage/${ref}`,
      body: {
        number: '5511988887777',
        text: 'novo',
        key: { remoteJid: '5511988887777@s.whatsapp.net', id: '3EB0A', fromMe: true },
      },
    });
  });

  it('apagar para todos é DELETE com corpo; em grupo leva o participante', async () => {
    const { sim, provider, ref } = await online();
    await provider.deleteForEveryone(ref, {
      chat: group,
      providerMessageId: '3EB0B',
      fromMe: false,
      sender: member,
    });
    expect(last(sim)).toMatchObject({
      method: 'DELETE',
      path: `/chat/deleteMessageForEveryone/${ref}`,
      body: {
        id: '3EB0B',
        remoteJid: group.address,
        fromMe: false,
        participant: member.address,
      },
    });
  });

  it('marcar como lida manda a lista com o remetente em grupo', async () => {
    const { sim, provider, ref } = await online();
    await provider.markRead(ref, [
      { chat: RECIPIENT, providerMessageId: '3EB0C', fromMe: false },
      { chat: group, providerMessageId: '3EB0D', fromMe: false, sender: member },
    ]);
    expect(last(sim)?.body).toEqual({
      readMessages: [
        { remoteJid: '5511988887777@s.whatsapp.net', id: '3EB0C' },
        { remoteJid: group.address, id: '3EB0D', sender: member.address },
      ],
    });
  });

  it('gravando é composing com type audio; digitando é type text', async () => {
    const { sim, provider, ref } = await online();
    await provider.sendPresence(ref, RECIPIENT, { kind: 'recording', durationMs: 4_000 });
    expect(last(sim)?.body).toEqual({
      number: '5511988887777',
      presence: 'composing',
      type: 'audio',
      delay: 4_000,
    });
    await provider.sendPresence(ref, group, { kind: 'typing', durationMs: 1_000 });
    expect(last(sim)?.body).toMatchObject({ number: group.address, type: 'text' });
  });

  it('verificar números: um por pedido, na ordem, com o número que o WhatsApp registrou', async () => {
    const { sim, provider, ref } = await online();
    sim.unregister('+5511900000000');
    sim.respondOnce(/^POST \/chat\/whatsappNumbers/, () =>
      Response.json([
        { exists: false, jid: '5511900000000@s.whatsapp.net', number: '5511900000000' },
        // 9º dígito (D-19): o WhatsApp registrou o número antigo, sem o 9.
        { exists: true, jid: '558188887777@s.whatsapp.net', number: '5581988887777' },
      ]),
    );
    const result = await provider.checkNumbers(ref, ['+5581988887777', '+5511900000000']);
    expect(result).toEqual([
      { phone: '+5581988887777', exists: true, whatsappPhone: '+558188887777' },
      { phone: '+5511900000000', exists: false, whatsappPhone: null },
    ]);
    expect(sim.requests.at(-1)?.body).toEqual({ numbers: ['5581988887777', '5511900000000'] });
  });

  it('verificar números sem lista na resposta é provider_unavailable', async () => {
    const { sim, provider, ref } = await online();
    // A doc não mostra o formato: lista dentro de um campo e item solto também valem.
    for (const wrap of [
      (item: object) => ({ numbers: [item] }),
      (item: object) => ({ data: { results: [item] } }),
      // Produção (30/12/2026): JSON dentro de um texto.
      (item: object) => ({ response: JSON.stringify([item]) }),
      (item: object) => ({ response: [item] }),
      (item: object) => ({ response: { '5511900001111': item } }),
      (item: object) => item,
    ]) {
      sim.respondOnce(/^POST \/chat\/whatsappNumbers/, () =>
        Response.json(wrap({ number: '5511900001111', exists: true })),
      );
      expect(await provider.checkNumbers(ref, ['+5511900001111'])).toEqual([
        { phone: '+5511900001111', exists: true, whatsappPhone: '+5511900001111' },
      ]);
    }
    // Item sem `exists`: erro com a estrutura, sem valores, e nunca "não tem WhatsApp".
    sim.respondOnce(/^POST \/chat\/whatsappNumbers/, () =>
      Response.json({ response: [{ number: '5511900001111', valid: true }] }),
    );
    const odd = await provider.checkNumbers(ref, ['+5511900001111']).catch((e: unknown) => e);
    expect((odd as ProviderError).message).toContain(
      '(response: [(number: string, valid: boolean)])',
    );
    expect((odd as ProviderError).message).not.toContain('5511');
    sim.respondOnce(/^POST \/chat\/whatsappNumbers/, () => Response.json({ ok: true }));
    await expectProviderError(
      provider.checkNumbers(ref, ['+5511988887777']),
      'provider_unavailable',
    );
  });

  it('foto de perfil: URL https ou null; nada que não seja https passa', async () => {
    const { sim, provider, ref } = await online();
    expect(await provider.profilePicture(ref, RECIPIENT)).toBeNull();
    sim.setPicture('5511988887777', 'https://pps.whatsapp.net/v/foto.jpg');
    expect(await provider.profilePicture(ref, RECIPIENT)).toBe(
      'https://pps.whatsapp.net/v/foto.jpg',
    );
    sim.setPicture(group.address, 'http://inseguro.example/foto.jpg');
    expect(await provider.profilePicture(ref, group)).toBeNull();
  });

  it('opções: PUT parcial com os nomes do fornecedor; null remove a mensagem', async () => {
    const { sim, provider } = setup();
    const { ref } = await provider.create();
    await provider.updateOptions(ref, {
      rejectCalls: true,
      rejectCallMessage: 'Só por mensagem.',
      ignoreGroups: true,
      alwaysOnline: false,
      autoRead: true,
    });
    expect(sim.optionsOf(ref)).toEqual({
      rejectCall: true,
      msgCall: 'Só por mensagem.',
      groupsIgnore: true,
      alwaysOnline: false,
      readMessages: true,
    });
    await provider.updateOptions(ref, { rejectCallMessage: null });
    expect(sim.optionsOf(ref)?.msgCall).toBe('');
    const before = sim.requests.length;
    await provider.updateOptions(ref, {});
    expect(sim.requests.length).toBe(before);
  });
});

describe('ulid', () => {
  it('26 caracteres de Crockford, tempo na frente e ordem por criação', () => {
    const zeros = () => new Uint8Array(10);
    expect(ulid(0, zeros)).toBe('00000000000000000000000000');
    expect(ulid(1_469_918_176_385, zeros)).toBe('01ARYZ6S410000000000000000');
    const ones = () => new Uint8Array(10).fill(255);
    expect(ulid(0, ones)).toBe('0000000000ZZZZZZZZZZZZZZZZ');
    expect(ulid()).toMatch(ULID_PATTERN);
    expect(ulid(1_000) < ulid(2_000)).toBe(true);
    expect(() => ulid(-1)).toThrow(RangeError);
  });
});
