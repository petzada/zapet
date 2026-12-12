// Normalização do `to` (D-19) e leitura do corpo do envio (D-22), sem banco nem rede.
import { describe, expect, it } from 'vitest';
import { ApiError } from '../errors.js';
import { parseSendBody } from './content.js';
import { normalizePhone, normalizeRecipient } from './recipient.js';

function caught(fn: () => unknown): ApiError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('não lançou');
}

describe('normalização do telefone (D-19)', () => {
  it.each([
    ['(11) 99999-9999', '+5511999999999'],
    ['11999999999', '+5511999999999'],
    ['+55 11 99999-9999', '+5511999999999'],
    ['5511999999999', '+5511999999999'],
    ['011 99999-9999', '+5511999999999'],
    ['11 3333-4444', '+551133334444'],
    ['0055 (21) 98888.7777', '+5521988887777'],
    ['+1 415 555 2671', '+14155552671'],
    ['+44 20 7946 0958', '+442079460958'],
  ])('%s → %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each([
    ['9999-000', /não parece um telefone/, /DDD \+ número/],
    ['99999-9999', /não tem DDD/, /Faltou o DDD/],
    ['abc', /não parece um telefone/, /DDD/],
    ['(20) 99999-9999', /DDD que não existe/, /Confira o DDD/],
    ['11 89999-9999', /começa com 9/, /DDD \+ 9/],
    ['+0 123', /internacional/, /DDI/],
    ['+55 11 9999', /Brasil/, /DDD/],
    ['123456789012345', /não parece um telefone/, /DDI/],
  ])('%s é invalid_phone com hint', (input, detail, hint) => {
    const error = caught(() => normalizePhone(input));
    expect(error.code).toBe('invalid_phone');
    expect(error.detail).toMatch(detail);
    expect(error.hint).toMatch(hint);
  });

  it('`chat_...` passa como chat_id; malformado ou vazio é validation_failed', () => {
    expect(normalizeRecipient('chat_5V8kQ2')).toEqual({ kind: 'chat', chatId: 'chat_5V8kQ2' });
    expect(normalizeRecipient(' 11 99999-9999 ')).toEqual({
      kind: 'phone',
      phone: '+5511999999999',
    });
    expect(caught(() => normalizeRecipient('chat_x-y')).code).toBe('validation_failed');
    expect(caught(() => normalizeRecipient('')).code).toBe('validation_failed');
    expect(caught(() => normalizeRecipient(5511999999999)).code).toBe('validation_failed');
  });
});

describe('corpo do envio (D-22)', () => {
  const to = '11999999999';

  it('a chave presente define o tipo', () => {
    expect(parseSendBody({ to, text: 'Olá' })).toEqual({
      type: 'text',
      to,
      content: { type: 'text', text: 'Olá' },
      media: null,
    });
    expect(
      parseSendBody({ to, image: { url: 'https://x.com.br/a.jpg', caption: 'Oi' } }).content,
    ).toEqual({ type: 'image', media: { url: 'https://x.com.br/a.jpg' }, caption: 'Oi' });
    expect(
      parseSendBody({ to, document: { url: 'https://x.com.br/a.pdf', filename: 'a.pdf' } }).content,
    ).toEqual({ type: 'document', media: { url: 'https://x.com.br/a.pdf' }, filename: 'a.pdf' });
    expect(
      parseSendBody({ to, audio: { url: 'https://x.com.br/a.ogg', voice: true } }).content,
    ).toEqual({ type: 'audio', media: { url: 'https://x.com.br/a.ogg' }, voice: true });
    expect(parseSendBody({ to, location: { latitude: -23.5, longitude: -46.6 } }).content).toEqual({
      type: 'location',
      latitude: -23.5,
      longitude: -46.6,
    });
    expect(
      parseSendBody({ to, contact: { name: 'Ana', phone: '(21) 98888-7777' } }).content,
    ).toEqual({ type: 'contact', name: 'Ana', phone: '+5521988887777' });
    expect(
      parseSendBody({ to, reaction: { message_id: 'msg_abc', emoji: '👍' }, type: 'reaction' })
        .content,
    ).toEqual({ type: 'reaction', messageId: 'msg_abc', emoji: '👍' });
  });

  it.each([
    [{ to }, /nenhuma chave de tipo/],
    [{ to, text: 'a', image: { url: 'https://x.com.br/a' } }, /mais de uma chave/],
    [{ to, text: 'a', type: 'image' }, /`type`/],
    [{ to, buttons: [] }, /`buttons` ainda não está liberado/],
    [{ to, poll: {} }, /`poll` ainda não está liberado/],
    [{ to, text: '   ' }, /`text`/],
    [{ to, text: 'x'.repeat(4097) }, /`text`/],
    [{ to, image: { url: 'http://x.com.br/a.jpg' } }, /https/],
    [{ to, image: { base64: 'AAAA' } }, /base64/],
    [{ to, image: 'https://x.com.br/a.jpg' }, /objeto/],
    [{ to, document: { url: 'https://x.com.br/a.pdf' } }, /filename/],
    [{ to, location: { latitude: 91, longitude: 0 } }, /latitude/],
    [{ to, reaction: { message_id: 'abc', emoji: '👍' } }, /message_id/],
  ])('%j é validation_failed', (body, detail) => {
    const error = caught(() => parseSendBody(body));
    expect(error.code).toBe('validation_failed');
    expect(error.detail).toMatch(detail);
  });

  it('erro de conteúdo nunca copia o texto da mensagem (D-40)', () => {
    const secret = 'segredo do paciente';
    const error = caught(() => parseSendBody({ to, text: secret.repeat(400) }));
    expect(`${error.detail} ${error.hint ?? ''}`).not.toContain('segredo');
  });

  it('telefone do contato inválido vira invalid_phone', () => {
    expect(caught(() => parseSendBody({ to, contact: { name: 'A', phone: '123' } })).code).toBe(
      'invalid_phone',
    );
  });
});
