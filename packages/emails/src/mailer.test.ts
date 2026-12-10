import { describe, expect, it } from 'vitest';
import { checkEmailConfig } from './config.js';
import { FakeEmailSender } from './fake.js';
import { createMagicLinkSender, Mailer, magicLinkSenderFromEnv, mailerFromEnv } from './mailer.js';
import {
  createUnsubscribeToken,
  noticeEnabled,
  UNSUBSCRIBE_SECRET_MIN_LENGTH,
  verifyUnsubscribeToken,
} from './preferences.js';
import { noticeSamples } from './samples.js';
import { EmailError } from './sender.js';

const SECRET = 'teste-segredo-de-descadastro-com-32+chars';
const config = checkEmailConfig({
  from: 'Zapet <avisos@example.com>',
  appUrl: 'https://app.example.com',
  replyTo: 'suporte@example.com',
});

function setup() {
  const sender = new FakeEmailSender();
  const mailer = new Mailer({ sender, config, unsubscribeSecret: SECRET });
  return { sender, mailer };
}

describe('Mailer', () => {
  it('envia com remetente, resposta para o suporte e tag do tipo', async () => {
    const { sender, mailer } = setup();
    const result = await mailer.send('welcome', 'rafaela@example.com', {
      email: 'rafaela@example.com',
      firstName: 'Rafaela',
    });
    expect(result).toEqual({ status: 'sent', id: 'fake_1' });
    const sent = sender.last('rafaela@example.com');
    expect(sent?.from).toBe('Zapet <avisos@example.com>');
    expect(sent?.replyTo).toBe('suporte@example.com');
    expect(sent?.subject).toBe('Boas-vindas ao Zapet, Rafaela');
    expect(sent?.tags).toEqual([{ name: 'kind', value: 'welcome' }]);
    expect(sent?.html).toContain('https://app.example.com/playground');
  });

  it('avisos ligados por padrão; desligado não sai', async () => {
    const { sender, mailer } = setup();
    const data = noticeSamples(config).webhook_paused[0]?.[1];
    if (!data) throw new Error('sem amostra');
    expect(noticeEnabled(undefined, 'webhook_paused')).toBe(true);
    await expect(
      mailer.notify('webhook_paused', 'rafaela@example.com', data, {
        userId: 'usr_1',
        preferences: { webhook_paused: false },
      }),
    ).resolves.toEqual({ status: 'skipped', reason: 'notice_disabled' });
    expect(sender.outbox).toHaveLength(0);
    // Desligar um aviso não desliga os outros.
    await expect(
      mailer.notify('webhook_paused', 'rafaela@example.com', data, {
        userId: 'usr_1',
        preferences: { export_ready: false },
      }),
    ).resolves.toMatchObject({ status: 'sent' });
  });

  it('o link "Desligar avisos" leva um token que só desliga aquele aviso daquela pessoa', async () => {
    const { sender, mailer } = setup();
    const data = noticeSamples(config).export_ready[0]?.[1];
    if (!data) throw new Error('sem amostra');
    await mailer.notify('export_ready', 'rafaela@example.com', data, { userId: 'usr_42' });
    const text = sender.last('rafaela@example.com')?.text ?? '';
    const token = /\/avisos\/desligar\?t=([^)\s]+)/.exec(text)?.[1];
    expect(token).toBeTruthy();
    await expect(verifyUnsubscribeToken(SECRET, decodeURIComponent(token ?? ''))).resolves.toEqual({
      userId: 'usr_42',
      kind: 'export_ready',
    });
  });

  it('sem segredo, o rodapé aponta para Notificações no painel', async () => {
    const sender = new FakeEmailSender();
    const mailer = new Mailer({ sender, config });
    const data = noticeSamples(config).export_ready[0]?.[1];
    if (!data) throw new Error('sem amostra');
    await mailer.notify('export_ready', 'rafaela@example.com', data, { userId: 'usr_1' });
    expect(sender.outbox[0]?.text).toContain(
      'Desligar avisos de exportação pronta (https://app.example.com/conta/notificacoes)',
    );
  });

  it('idempotência: a mesma chave não manda duas vezes', async () => {
    const { sender, mailer } = setup();
    const data = { email: 'rafaela@example.com' };
    await mailer.send('welcome', 'rafaela@example.com', data, { idempotencyKey: 'k1' });
    await mailer.send('welcome', 'rafaela@example.com', data, { idempotencyKey: 'k1' });
    expect(sender.outbox).toHaveLength(1);
  });

  it('erro do envio sobe tipado', async () => {
    const { sender, mailer } = setup();
    sender.suppressed.add('bounce@example.com');
    await expect(
      mailer.send('welcome', 'bounce@example.com', { email: 'bounce@example.com' }),
    ).rejects.toMatchObject({ kind: 'suppressed' });
    sender.failNext(new EmailError('unavailable', 'fora'));
    await expect(
      mailer.send('welcome', 'rafaela@example.com', { email: 'rafaela@example.com' }),
    ).rejects.toMatchObject({ kind: 'unavailable' });
  });
});

describe('token de descadastro', () => {
  it('recusa token alterado, de outro segredo ou malformado', async () => {
    const token = await createUnsubscribeToken(SECRET, {
      userId: 'usr_1',
      kind: 'instance_disconnected',
    });
    const [payload, sig] = token.split('.');
    const forged = await createUnsubscribeToken(`${SECRET}-outro`, {
      userId: 'usr_2',
      kind: 'instance_disconnected',
    });
    const forgedPayload = forged.split('.')[0];
    await expect(verifyUnsubscribeToken(SECRET, `${forgedPayload}.${sig}`)).resolves.toBeNull();
    await expect(verifyUnsubscribeToken(SECRET, forged)).resolves.toBeNull();
    await expect(verifyUnsubscribeToken(SECRET, `${payload}`)).resolves.toBeNull();
    await expect(verifyUnsubscribeToken(SECRET, `${token}.x`)).resolves.toBeNull();
    await expect(verifyUnsubscribeToken(SECRET, 'a.b')).resolves.toBeNull();
  });

  it('segredo curto é recusado', async () => {
    await expect(
      createUnsubscribeToken('x'.repeat(UNSUBSCRIBE_SECRET_MIN_LENGTH - 1), {
        userId: 'u',
        kind: 'export_ready',
      }),
    ).rejects.toThrow(RangeError);
  });
});

describe('link mágico da F2-01', () => {
  it('createMagicLinkSender tem o formato do MagicLinkMailer da API', async () => {
    const { sender, mailer } = setup();
    const send = createMagicLinkSender(mailer);
    await send({ to: 'rafaela@example.com', url: 'https://api.example.com/auth/magic?token=abc' });
    const sent = sender.last('rafaela@example.com');
    expect(sent?.subject).toBe('Seu link para entrar no Zapet');
    expect(sent?.text).toContain('Entrar no Zapet: https://api.example.com/auth/magic?token=abc');
    expect(sent?.html).not.toContain('<img');
  });

  it('do ambiente: null sem chave ou remetente; com tudo, manda pelo MillionSend', async () => {
    const env = {
      MILLIONSEND_API_KEY: 'ms_test_fake',
      EMAIL_FROM: 'Zapet <avisos@example.com>',
      EMAIL_APP_URL: 'https://app.example.com',
    };
    expect(magicLinkSenderFromEnv({ ...env, MILLIONSEND_API_KEY: '' })).toBeNull();
    expect(magicLinkSenderFromEnv({ ...env, EMAIL_FROM: undefined })).toBeNull();
    expect(mailerFromEnv({ ...env, EMAIL_APP_URL: '' })).toBeNull();

    const bodies: unknown[] = [];
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ id: 'ms_1' }), { status: 200 });
    }) as typeof fetch;
    const send = magicLinkSenderFromEnv(env, { fetch: fakeFetch });
    await send?.({ to: 'rafaela@example.com', url: 'https://api.example.com/m?t=1' });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      from: 'Zapet <avisos@example.com>',
      to: 'rafaela@example.com',
      subject: 'Seu link para entrar no Zapet',
    });
  });
});
