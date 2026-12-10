import { describe, expect, it } from 'vitest';
import { MAX_MEDIA_PER_EVENT, readEnvelope } from './envelope.js';
import { imageMessage, textMessage } from './test/fakes.js';

const REF = 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK';

describe('readEnvelope', () => {
  it('lê evento e instância de uma mensagem de texto, sem mídia', () => {
    expect(readEnvelope(textMessage())).toEqual({
      event: 'messages.upsert',
      instanceRef: REF,
      media: [],
    });
  });

  it('acha o mediaUrl dentro de message, com o mimetype', () => {
    expect(readEnvelope(imageMessage())?.media).toEqual([
      {
        url: 'https://storage.fornecedor.example/media/3EB04B3C2E86.jpg',
        mimeType: 'image/jpeg',
      },
    ]);
  });

  it('acha as mídias de cada item de messages.set, até o teto', () => {
    const item = imageMessage().data;
    const envelope = readEnvelope({
      event: 'messages.set',
      instance: REF,
      data: Array.from({ length: MAX_MEDIA_PER_EVENT + 5 }, () => item),
    });
    expect(envelope?.media).toHaveLength(MAX_MEDIA_PER_EVENT);
  });

  it('ignora mediaUrl que não é https', () => {
    const payload = imageMessage();
    payload.data.message.mediaUrl = 'http://storage.fornecedor.example/x.jpg';
    expect(readEnvelope(payload)?.media).toEqual([]);
  });

  it('lê o estado de connection.update', () => {
    const envelope = readEnvelope({
      event: 'connection.update',
      instance: REF,
      data: { instance: REF, state: 'open', statusReason: 200 },
    });
    expect(envelope?.connection).toBe('open');
  });

  it('evento desconhecido passa adiante (nada se perde)', () => {
    expect(readEnvelope({ event: 'pollUpdateMessage', instance: REF, data: {} })).toEqual({
      event: 'pollUpdateMessage',
      instanceRef: REF,
      media: [],
    });
  });

  it('recusa envelope sem evento ou com instância fora do formato', () => {
    expect(readEnvelope(null)).toBeNull();
    expect(readEnvelope([])).toBeNull();
    expect(readEnvelope({ instance: REF })).toBeNull();
    expect(readEnvelope({ event: 'messages.upsert' })).toBeNull();
    expect(readEnvelope({ event: 'messages.upsert', instance: '../../etc' })).toBeNull();
    expect(readEnvelope({ event: 'messages.upsert', instance: 'a/b' })).toBeNull();
  });
});
