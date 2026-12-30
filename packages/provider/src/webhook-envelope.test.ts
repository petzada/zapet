import { describe, expect, it } from 'vitest';
import {
  readWebhookEnvelope as readEnvelope,
  WEBHOOK_MAX_MEDIA_PER_EVENT,
} from './webhook-envelope.js';

const REF = 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK';
const ULID_REF = 'zp_01MB4B5680YR8EMYP7YQTTNCP4';

/** `messages.upsert` de texto no formato do fornecedor (wm-webhooks.md §4.1). */
function textMessage() {
  return {
    event: 'messages.upsert',
    instance: REF,
    date_time: '2026-03-30T14:32:00Z',
    data: {
      key: { remoteJid: '5511999999999@s.whatsapp.net', fromMe: false, id: '3EB04A2D1F75' },
      pushName: 'Maria Silva',
      status: 'received',
      message: { conversation: 'Olá! Gostaria de saber o status do meu pedido.' },
      messageType: 'conversation',
      messageTimestamp: 1743349920,
      instanceId: REF,
    },
  };
}

/** `messages.upsert` de imagem, com `mediaUrl` dentro de `message` (§4.1). */
function imageMessage() {
  return {
    event: 'messages.upsert',
    instance: REF,
    date_time: '2026-03-30T14:35:00Z',
    data: {
      key: { remoteJid: '5511999999999@s.whatsapp.net', fromMe: false, id: '3EB04B3C2E86' },
      pushName: 'Maria Silva',
      status: 'received',
      message: {
        imageMessage: { mimetype: 'image/jpeg', caption: 'Foto do produto', fileLength: '245832' },
        mediaUrl: 'https://storage.fornecedor.example/media/3EB04B3C2E86.jpg',
      },
      messageType: 'imageMessage',
      messageTimestamp: 1743350100,
      instanceId: REF,
    },
  };
}

describe('readWebhookEnvelope', () => {
  it('tira o sufixo que o fornecedor acrescenta ao nome da instância', () => {
    const suffixed = { ...textMessage(), instance: `${ULID_REF}_df138d13` };
    expect(readEnvelope(suffixed)?.instanceRef).toBe(ULID_REF);
    // Nome que não é nosso segue como veio.
    expect(readEnvelope({ ...textMessage(), instance: 'outra_abc' })?.instanceRef).toBe(
      'outra_abc',
    );
  });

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
      data: Array.from({ length: WEBHOOK_MAX_MEDIA_PER_EVENT + 5 }, () => item),
    });
    expect(envelope?.media).toHaveLength(WEBHOOK_MAX_MEDIA_PER_EVENT);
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
