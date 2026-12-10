import { describe, expect, it } from 'vitest';
import { checkEmailConfig } from './config.js';
import { FakeContactList, MillionSendContacts, millionSendContactsFromEnv } from './contacts.js';
import { FakeEmailSender } from './fake.js';
import { Mailer, renderWaitlistConfirmation } from './mailer.js';
import { EmailError } from './sender.js';

const KEY = 'ms_test_fake_key_0000';
const SEGMENT = '7b7c2a40-5f1e-4c1a-9d3e-2b8f6a1c0d11';
const CONTACT = '4ef9a417-02e9-4d39-ad75-9611e0fcc33c';

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return respond(call);
  }) as typeof fetch;
  return Object.assign(fn, { calls });
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

describe('MillionSendContacts', () => {
  it('upsert pelo lote: e-mail só no corpo, segmento junto, nunca reinscreve', async () => {
    const f = fakeFetch(() =>
      json(200, {
        data: [{ object: 'contact', index: 0, id: CONTACT, status: 'created' }],
        counts: { created: 1, updated: 0, skipped: 0, failed: 0 },
      }),
    );
    const contacts = new MillionSendContacts({ apiKey: KEY, fetch: f });
    const result = await contacts.addToSegment(' rafaela@example.com ', SEGMENT);
    expect(result).toEqual({ id: CONTACT, created: true });

    const call = f.calls[0] as Call;
    expect(call.url).toBe('https://api.millionsend.com/contacts/batch?on_conflict=upsert');
    expect(call.url).not.toContain('rafaela');
    expect(call.init.method).toBe('POST');
    const headers = call.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(call.init.body))).toEqual([
      { email: 'rafaela@example.com', segments: [{ id: SEGMENT }] },
    ]);
    // Nunca manda `unsubscribed`: quem saiu continua fora.
    expect(String(call.init.body)).not.toContain('unsubscribed');
  });

  it('contato que já existia: created false', async () => {
    const f = fakeFetch(() =>
      json(200, { data: [{ object: 'contact', index: 0, id: CONTACT, status: 'updated' }] }),
    );
    const contacts = new MillionSendContacts({ apiKey: KEY, fetch: f });
    expect(await contacts.addToSegment('rafaela@example.com', SEGMENT)).toEqual({
      id: CONTACT,
      created: false,
    });
  });

  it('link de preferências pelo id do contato', async () => {
    const f = fakeFetch(() =>
      json(200, { object: 'preferences_link', contact: CONTACT, url: 'https://ms.test/p/abc' }),
    );
    const contacts = new MillionSendContacts({ apiKey: KEY, fetch: f });
    expect(await contacts.preferencesLink(CONTACT)).toBe('https://ms.test/p/abc');
    expect(f.calls[0]?.url).toBe(
      `https://api.millionsend.com/contacts/${CONTACT}/preferences-link`,
    );
  });

  it('erros só com status e name, sem corpo (pode ter o e-mail)', async () => {
    const f = fakeFetch(() =>
      json(404, { statusCode: 404, name: 'not_found', message: 'segment rafaela@example.com' }),
    );
    const contacts = new MillionSendContacts({ apiKey: KEY, fetch: f });
    const error = await contacts.addToSegment('rafaela@example.com', SEGMENT).catch((e) => e);
    expect(error).toBeInstanceOf(EmailError);
    expect(error.kind).toBe('invalid');
    expect(error.message).toBe('MillionSend contatos: HTTP 404 not_found');
    expect(error.message).not.toContain('rafaela');
  });

  it('falha de rede vira unavailable sem a causa (que pode citar a URL)', async () => {
    const f = (async () => {
      throw new TypeError('fetch failed https://api.millionsend.com/contacts/x');
    }) as typeof fetch;
    const contacts = new MillionSendContacts({ apiKey: KEY, fetch: f });
    const error = await contacts.addToSegment('rafaela@example.com', SEGMENT).catch((e) => e);
    expect(error.kind).toBe('unavailable');
    expect(error.cause).toBeUndefined();
  });

  it('429 traz o Retry-After', async () => {
    const f = fakeFetch(() =>
      json(429, { statusCode: 429, name: 'rate_limit_exceeded' }, { 'retry-after': '7' }),
    );
    const contacts = new MillionSendContacts({ apiKey: KEY, fetch: f });
    const error = await contacts.addToSegment('rafaela@example.com', SEGMENT).catch((e) => e);
    expect(error.kind).toBe('rate_limited');
    expect(error.retryAfterSeconds).toBe(7);
  });

  it('recusa segmento que não é UUID sem chamar a rede', async () => {
    const f = fakeFetch(() => json(200, {}));
    const contacts = new MillionSendContacts({ apiKey: KEY, fetch: f });
    await expect(contacts.addToSegment('rafaela@example.com', 'lista')).rejects.toThrow(EmailError);
    expect(f.calls).toHaveLength(0);
  });

  it('do ambiente: sem chave, null', () => {
    expect(millionSendContactsFromEnv({})).toBeNull();
    expect(millionSendContactsFromEnv({ MILLIONSEND_API_KEY: KEY })).toBeInstanceOf(
      MillionSendContacts,
    );
  });
});

describe('FakeContactList', () => {
  it('guarda o contato, junta segmentos e programa falhas', async () => {
    const fake = new FakeContactList();
    const first = await fake.addToSegment('Rafaela@Example.com', SEGMENT);
    expect(first.created).toBe(true);
    const again = await fake.addToSegment('rafaela@example.com', SEGMENT);
    expect(again).toEqual({ id: first.id, created: false });
    expect(fake.find('rafaela@example.com')?.segments.has(SEGMENT)).toBe(true);
    fake.failNext(new EmailError('unavailable', 'fora do ar'));
    await expect(fake.addToSegment('x@example.com', SEGMENT)).rejects.toThrow('fora do ar');
  });
});

describe('confirmação da lista de espera (F1-04)', () => {
  const config = checkEmailConfig({
    from: 'Zapet <oi@example.com>',
    appUrl: 'https://app.example.com',
    mascotUrl: 'https://cdn.example.com/comemorando.png',
  });

  it('confirma, diz como a lista anda e como sair; sem bônus (D-98)', () => {
    const email = renderWaitlistConfirmation(
      {
        email: 'rafaela@example.com',
        siteUrl: 'https://example.com',
        leaveUrl: 'https://ms.test/p/abc',
      },
      config,
    );
    expect(email.subject).toBe('Você está na lista do Zapet');
    expect(email.text).toContain('rafaela@example.com');
    expect(email.text).toContain('por ordem de chegada');
    expect(email.text).toContain('Sair da lista (https://ms.test/p/abc)');
    expect(email.text).toContain('https://example.com');
    expect(email.html).toContain('alt="Mascote do Zapet comemorando"');
    expect(`${email.html}${email.text}`).not.toMatch(/b[ôo]nus|cupom|grátis|fundador/i);
  });

  it('sem o link de preferências, o rodapé diz para responder pedindo para sair', () => {
    const email = renderWaitlistConfirmation({ email: 'rafaela@example.com' }, config);
    expect(email.text).toContain('Para sair da lista, responda este e-mail');
    expect(email.html).not.toContain('Sair da lista</a>');
  });

  it('o Mailer manda com a chave de idempotência e a tag do tipo', async () => {
    const sender = new FakeEmailSender();
    const mailer = new Mailer({ sender, config });
    const options = { idempotencyKey: 'waitlist-confirmation-abc' };
    await mailer.sendWaitlistConfirmation(
      'rafaela@example.com',
      { email: 'rafaela@example.com' },
      options,
    );
    await mailer.sendWaitlistConfirmation(
      'rafaela@example.com',
      { email: 'rafaela@example.com' },
      options,
    );
    expect(sender.outbox).toHaveLength(1);
    expect(sender.outbox[0]?.tags).toEqual([{ name: 'kind', value: 'waitlist_confirmation' }]);
    expect(sender.outbox[0]?.idempotencyKey).toBe('waitlist-confirmation-abc');
  });
});
