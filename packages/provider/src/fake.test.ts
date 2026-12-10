import { ERROR_CATALOG } from '@zapet/contracts';
import { describe, expect, it } from 'vitest';
import {
  FakeProvider,
  type OutgoingMessage,
  PROVIDER_ERROR_CODES,
  ProviderError,
} from './index.js';
import { describeProviderContract, expectProviderError } from './testing/contract.js';

const RECIPIENT = { phone: '+5511988887777' };

describeProviderContract('FakeProvider', () => {
  const provider = new FakeProvider();
  return {
    provider,
    recipient: RECIPIENT,
    bringOnline: async (ref) => provider.simulateScan(ref, '+5511900001111'),
  };
});

const hello: OutgoingMessage = { to: RECIPIENT, content: { type: 'text', text: 'oi' } };

describe('FakeProvider', () => {
  it('autoConnect conecta na hora, sem QR (sandbox, D-26)', async () => {
    const provider = new FakeProvider({ autoConnect: { phone: '+5511900002222' } });
    const { ref } = await provider.create();

    expect(await provider.connect(ref)).toEqual({
      state: 'connected',
      qr: null,
      pairingCode: null,
    });
    expect(await provider.status(ref)).toEqual({ state: 'connected', phone: '+5511900002222' });
    await expect(provider.send(ref, hello)).resolves.toBeDefined();
  });

  it('recusa autoConnect com número fora de E.164', () => {
    expect(() => new FakeProvider({ autoConnect: { phone: '11900002222' } })).toThrow(TypeError);
  });

  it('outbox guarda as mensagens aceitas, na ordem, com o relógio injetado', async () => {
    const now = new Date('2026-12-10T12:00:00.000Z');
    const provider = new FakeProvider({
      autoConnect: { phone: '+5511900002222' },
      now: () => now,
    });
    const { ref } = await provider.create();
    await provider.connect(ref);

    const a = await provider.send(ref, hello);
    const reaction: OutgoingMessage = {
      to: RECIPIENT,
      content: { type: 'reaction', messageId: a.providerMessageId, emoji: '👍' },
    };
    await provider.send(ref, reaction);

    const outbox = provider.outbox(ref);
    expect(outbox.map((m) => m.message)).toEqual([hello, reaction]);
    expect(outbox[0]?.acceptedAt).toBe('2026-12-10T12:00:00.000Z');
    expect(a.acceptedAt).toBe('2026-12-10T12:00:00.000Z');
  });

  it('aceita todos os tipos de conteúdo da interface', async () => {
    const provider = new FakeProvider({ autoConnect: { phone: '+5511900002222' } });
    const { ref } = await provider.create();
    await provider.connect(ref);
    const media = { url: 'https://media.zapet.com.br/x' };
    const contents: OutgoingMessage['content'][] = [
      { type: 'text', text: 'oi', linkPreview: false },
      { type: 'image', media, caption: 'legenda' },
      { type: 'video', media },
      { type: 'audio', media, voice: true },
      { type: 'document', media: { ...media, mimeType: 'application/pdf' }, filename: 'a.pdf' },
      { type: 'sticker', media },
      { type: 'location', latitude: -23.55, longitude: -46.63, name: 'SP' },
      { type: 'contact', name: 'Fulano', phone: '+5511977776666' },
    ];
    for (const content of contents) {
      await provider.send(ref, { to: { address: 'chat-opaco' }, content });
    }
    expect(provider.outbox(ref)).toHaveLength(contents.length);
  });

  it('valida mídia, documento, localização e contato', async () => {
    const provider = new FakeProvider({ autoConnect: { phone: '+5511900002222' } });
    const { ref } = await provider.create();
    await provider.connect(ref);
    const send = (content: OutgoingMessage['content'], to: OutgoingMessage['to'] = RECIPIENT) =>
      provider.send(ref, { to, content });

    await expectProviderError(
      send({ type: 'image', media: { url: 'não é url' } }),
      'validation_failed',
    );
    await expectProviderError(
      send({ type: 'document', media: { url: 'https://x.com/a' }, filename: ' ' }),
      'validation_failed',
    );
    await expectProviderError(
      send({ type: 'location', latitude: 91, longitude: 0 }),
      'validation_failed',
    );
    await expectProviderError(send({ type: 'contact', name: 'X', phone: '123' }), 'invalid_phone');
    await expectProviderError(
      send({ type: 'reaction', messageId: '', emoji: '👍' }),
      'validation_failed',
    );
    await expectProviderError(
      send({ type: 'text', text: 'oi' }, { address: '' }),
      'validation_failed',
    );
    expect(provider.outbox(ref)).toHaveLength(0);
  });

  it('simulateDisconnect derruba a sessão como o celular faria', async () => {
    const provider = new FakeProvider({ autoConnect: { phone: '+5511900002222' } });
    const { ref } = await provider.create();
    await provider.connect(ref);
    provider.simulateDisconnect(ref);

    expect(await provider.status(ref)).toEqual({ state: 'disconnected', phone: null });
    await expectProviderError(provider.send(ref, hello), 'instance_disconnected');
  });

  it('simulateScan exige instância esperando leitura e número E.164', async () => {
    const provider = new FakeProvider();
    const { ref } = await provider.create();
    expect(() => provider.simulateScan(ref, '+5511900001111')).toThrow(TypeError);
    await provider.connect(ref);
    expect(() => provider.simulateScan(ref, '119')).toThrow(TypeError);
  });

  it('failNext injeta uma falha única na operação escolhida', async () => {
    const provider = new FakeProvider({ autoConnect: { phone: '+5511900002222' } });
    const { ref } = await provider.create();
    await provider.connect(ref);
    provider.failNext(
      'send',
      new ProviderError('provider_unavailable', 'fornecedor fora', { retryAfter: 30 }),
    );

    const error = await provider.send(ref, hello).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe('provider_unavailable');
    expect((error as ProviderError).retryAfter).toBe(30);
    expect(provider.outbox(ref)).toHaveLength(0);

    await expect(provider.send(ref, hello)).resolves.toBeDefined();
  });

  it('refs lista só as instâncias vivas', async () => {
    const provider = new FakeProvider();
    const a = await provider.create();
    const b = await provider.create();
    await provider.delete(a.ref);
    expect(provider.refs()).toEqual([b.ref]);
  });
});

describe('ProviderError', () => {
  it('todo code do provider está no catálogo de @zapet/contracts', () => {
    for (const code of PROVIDER_ERROR_CODES) {
      expect(ERROR_CATALOG[code]).toBeDefined();
    }
  });

  it('guarda code, retryAfter e cause', () => {
    const cause = new Error('origem');
    const error = new ProviderError('rate_limited', 'devagar', { retryAfter: 5, cause });
    expect(error.name).toBe('ProviderError');
    expect(error.code).toBe('rate_limited');
    expect(error.retryAfter).toBe(5);
    expect(error.cause).toBe(cause);
    expect(new ProviderError('not_found', 'x').retryAfter).toBeUndefined();
  });
});
