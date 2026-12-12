// Leitura neutra dos webhooks do WhatsMiau contra os corpos gravados (fixtures de
// `fornecedores/wm-webhooks.md`, com dados fictícios).
import { describe, expect, it } from 'vitest';
import { type InboundEvent, readInboundEvents } from './inbound.js';
import { whatsMiauFixture } from './testing/fixtures.js';

function only(name: string): InboundEvent {
  const events = readInboundEvents(whatsMiauFixture(name));
  expect(events).toHaveLength(1);
  return events[0] as InboundEvent;
}

const CONTACT = {
  address: '5511900001111@s.whatsapp.net',
  kind: 'user',
  phone: '+5511900001111',
  lid: null,
};

describe('readInboundEvents', () => {
  it('texto recebido: chat com telefone em E.164, nome e horário', () => {
    expect(only('messages.upsert.text')).toEqual({
      kind: 'message',
      messageId: '3EB0EXEMPLO0000000001',
      chat: { ...CONTACT, name: 'Contato Exemplo' },
      fromMe: false,
      sender: null,
      timestamp: '2025-03-30T15:52:00.000Z',
      content: { type: 'text', text: 'Olá! Gostaria de saber o status do meu pedido.' },
      quotedMessageId: null,
      recovered: false,
      history: false,
      mentions: [],
    });
  });

  it('imagem e áudio: tipo, mime, legenda e voz', () => {
    expect(only('messages.upsert.image')).toMatchObject({
      content: {
        type: 'image',
        mimeType: 'image/jpeg',
        caption: 'Foto do produto',
        voice: false,
      },
    });
    expect(only('messages.upsert.audio')).toMatchObject({
      content: { type: 'audio', mimeType: 'audio/ogg; codecs=opus', seconds: 12, voice: true },
    });
  });

  it('reação aponta para o id da mensagem alvo', () => {
    expect(only('messages.upsert.reaction')).toMatchObject({
      content: { type: 'reaction', targetMessageId: '3EB0EXEMPLOENVIADA0001', emoji: '👍' },
    });
  });

  it('eco da própria instância: fromMe sem nome do contato', () => {
    expect(only('messages.upsert.from-me')).toMatchObject({
      fromMe: true,
      chat: { ...CONTACT, name: null },
    });
  });

  it('LID sozinho fica opaco e nunca vira telefone', () => {
    expect(only('messages.upsert.lid-only')).toMatchObject({
      chat: { address: '100000000000001@lid', phone: null, lid: '100000000000001@lid' },
    });
  });

  it('LID e telefone juntos no mesmo evento viram uma parte só', () => {
    expect(only('messages.upsert.lid-with-phone')).toMatchObject({
      chat: {
        address: '5511900002222@s.whatsapp.net',
        phone: '+5511900002222',
        lid: '100000000000001@lid',
      },
    });
  });

  it('grupo: chat é o grupo, autor em sender e resposta em quotedMessageId', () => {
    expect(only('messages.upsert.group')).toMatchObject({
      chat: { address: '120363000000000001@g.us', kind: 'group', phone: null, name: null },
      sender: { phone: '+5511900003333', name: 'Participante Exemplo' },
      content: { type: 'text', text: 'Bom dia, grupo!' },
      quotedMessageId: '3EB0EXEMPLO0000000001',
    });
  });

  it('indecifrável e a cópia recuperada têm o mesmo id', () => {
    const notice = only('messages.undecryptable');
    const copy = only('messages.upsert.recovered');
    expect(notice).toMatchObject({ kind: 'message_undecryptable' });
    expect(copy).toMatchObject({ kind: 'message', recovered: true });
    expect(copy.kind === 'message' && copy.messageId).toBe(
      notice.kind === 'message_undecryptable' && notice.messageId,
    );
  });

  it('status: DELIVERY_ACK vira delivered e READ vira read', () => {
    expect(only('messages.update.delivered')).toMatchObject({
      kind: 'message_status',
      messageId: '3EB0EXEMPLOENVIADA0001',
      fromMe: true,
      status: 'delivered',
    });
    expect(only('messages.update.read')).toMatchObject({ status: 'read' });
  });

  it('edição e apagar', () => {
    expect(only('messages.edited')).toMatchObject({
      kind: 'message_edited',
      messageId: '3EB0EXEMPLO0000000001',
      content: { type: 'text', text: 'Texto editado' },
    });
    expect(only('messages.delete')).toMatchObject({
      kind: 'message_deleted',
      messageId: '3EB0EXEMPLO0000000001',
      chat: CONTACT,
    });
  });

  it('histórico: cada item do lote vira mensagem com history; lote final vazio', () => {
    const events = readInboundEvents(whatsMiauFixture('messages.set'));
    expect(events).toHaveLength(2);
    for (const event of events) expect(event).toMatchObject({ kind: 'message', history: true });
    expect(readInboundEvents(whatsMiauFixture('messages.set.latest'))).toEqual([]);
  });

  it('conexão: número do wuid (sem o aparelho) e queda sem tabela vira unknown', () => {
    expect(only('connection.update.open')).toEqual({
      kind: 'connected',
      phone: '+5511900009999',
      lid: null,
    });
    expect(only('connection.update.open-other-number')).toEqual({
      kind: 'connected',
      phone: '+5511900008888',
      lid: null,
    });
    expect(only('connection.update.close')).toEqual({
      kind: 'disconnected',
      reason: 'unknown',
      code: 408,
    });
  });

  it('contatos: telefone e LID do mesmo contato; grupo à parte', () => {
    expect(only('contacts.upsert')).toEqual({
      kind: 'contacts',
      contacts: [
        {
          address: '5511900002222@s.whatsapp.net',
          kind: 'user',
          phone: '+5511900002222',
          lid: '100000000000001@lid',
          name: 'Contato Sem Número',
        },
        {
          address: '120363000000000001@g.us',
          kind: 'group',
          phone: null,
          lid: null,
          name: 'Grupo de Vendas',
        },
      ],
    });
  });

  it('participantes de grupo: LID e telefone juntos; autor só por LID', () => {
    expect(only('group-participants.update')).toMatchObject({
      kind: 'group_participants',
      action: 'promote',
      group: { kind: 'group' },
      participants: [{ phone: '+5511900003333', lid: '100000000000003@lid' }],
      author: { phone: null, lid: '100000000000009@lid' },
    });
  });

  it('ligação (D-119), evento desconhecido e corpo quebrado não geram nada', () => {
    expect(readInboundEvents(whatsMiauFixture('call.offer'))).toEqual([]);
    expect(readInboundEvents({ event: 'qrcode.updated', instance: 'zp_x', data: {} })).toEqual([]);
    expect(readInboundEvents(null)).toEqual([]);
    expect(
      readInboundEvents({ event: 'messages.upsert', instance: 'zp_x', data: { key: {} } }),
    ).toEqual([]);
  });

  it('status do WhatsApp (stories) é ignorado', () => {
    const body = whatsMiauFixture('messages.upsert.text');
    const data = body.data as { key: { remoteJid: string } };
    data.key.remoteJid = 'status@broadcast';
    expect(readInboundEvents(body)).toEqual([]);
  });

  describe('menção em grupo (F8-06, D-138)', () => {
    it('mentionedJid por telefone vira menção com o número em E.164', () => {
      expect(only('messages.upsert.group-mention')).toMatchObject({
        kind: 'message',
        chat: { kind: 'group', address: '120363000000000001@g.us' },
        mentions: [
          {
            address: '5511900009999@s.whatsapp.net',
            kind: 'user',
            phone: '+5511900009999',
            lid: null,
          },
        ],
      });
    });

    it('mentionedJid como @lid fica opaco (nunca vira telefone), sem repetidos', () => {
      const event = only('messages.upsert.group-mention-lid');
      expect(event).toMatchObject({
        sender: { kind: 'user', phone: null, lid: '100000000000002@lid' },
        mentions: [
          { address: '100000000000009@lid', kind: 'user', phone: null, lid: '100000000000009@lid' },
          { address: '100000000000002@lid', kind: 'user', phone: null, lid: '100000000000002@lid' },
        ],
      });
    });

    it('mensagem sem contextInfo.mentionedJid não menciona ninguém', () => {
      expect(only('messages.upsert.group')).toMatchObject({ mentions: [] });
    });

    it('eco do próprio número num grupo traz o LID dele como autor', () => {
      expect(only('messages.upsert.group-from-me-lid')).toMatchObject({
        fromMe: true,
        sender: { phone: null, lid: '100000000000009@lid' },
      });
    });

    it('connection.update com o LID do próprio número (campo assumido) tira o aparelho', () => {
      expect(only('connection.update.open-with-lid')).toEqual({
        kind: 'connected',
        phone: '+5511900009999',
        lid: '100000000000009@lid',
      });
    });
  });
});
