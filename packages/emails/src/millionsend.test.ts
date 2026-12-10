import { describe, expect, it } from 'vitest';
import { MILLIONSEND_BASE_URL, MillionSendSender, millionSendFromEnv } from './millionsend.js';
import { EmailError, isRetryable, type OutgoingEmail } from './sender.js';

const KEY = 'ms_test_fake_key_0000';
const email: OutgoingEmail = {
  from: 'Zapet <avisos@example.com>',
  to: 'rafaela@example.com',
  subject: 'Seu link para entrar no Zapet',
  html: '<p>https://app.example.com/entrar?t=SEGREDO</p>',
  text: 'https://app.example.com/entrar?t=SEGREDO',
  replyTo: 'suporte@example.com',
  idempotencyKey: 'zapet-teste-1',
  tags: [{ name: 'kind', value: 'magic_link' }],
};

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

async function failure(sender: MillionSendSender): Promise<EmailError> {
  try {
    await sender.send(email);
  } catch (error) {
    expect(error).toBeInstanceOf(EmailError);
    return error as EmailError;
  }
  throw new Error('deveria ter falhado');
}

describe('MillionSendSender', () => {
  it('manda POST /emails com Bearer, JSON e Idempotency-Key', async () => {
    const f = fakeFetch(() => json(200, { id: '4ef9a417-02e9-4d39-ad75-9611e0fcc33c' }));
    const sender = new MillionSendSender({ apiKey: KEY, fetch: f });
    await expect(sender.send(email)).resolves.toEqual({
      id: '4ef9a417-02e9-4d39-ad75-9611e0fcc33c',
    });
    expect(f.calls).toHaveLength(1);
    const [call] = f.calls;
    expect(call?.url).toBe(`${MILLIONSEND_BASE_URL}/emails`);
    expect(call?.init.method).toBe('POST');
    const headers = call?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['Idempotency-Key']).toBe('zapet-teste-1');
    expect(JSON.parse(String(call?.init.body))).toEqual({
      from: 'Zapet <avisos@example.com>',
      to: 'rafaela@example.com',
      subject: 'Seu link para entrar no Zapet',
      html: email.html,
      text: email.text,
      reply_to: 'suporte@example.com',
      tags: [{ name: 'kind', value: 'magic_link' }],
    });
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('aceita a resposta com aviso de domínio novo (o e-mail sai depois)', async () => {
    const f = fakeFetch(() =>
      json(200, { id: 'abc', warning: { code: 'new_domain_limit', sends_after: 'x' } }),
    );
    await expect(new MillionSendSender({ apiKey: KEY, fetch: f }).send(email)).resolves.toEqual({
      id: 'abc',
    });
  });

  it('usa a base configurada, sem barra no fim (plano B: Resend)', async () => {
    const f = fakeFetch(() => json(200, { id: 'x' }));
    await new MillionSendSender({ apiKey: KEY, baseUrl: 'https://api.resend.com/', fetch: f }).send(
      email,
    );
    expect(f.calls[0]?.url).toBe('https://api.resend.com/emails');
  });

  it.each([
    [422, { statusCode: 422, name: 'all_recipients_suppressed', message: 'x' }, 'suppressed'],
    [422, { statusCode: 422, name: 'validation_error', message: 'x' }, 'invalid'],
    [400, { statusCode: 400, name: 'bad_request', message: 'x' }, 'invalid'],
    [401, { statusCode: 401, name: 'missing_api_key', message: 'x' }, 'unauthorized'],
    [403, { statusCode: 403, name: 'restricted_api_key', message: 'x' }, 'unauthorized'],
    [409, { statusCode: 409, name: 'idempotency_conflict', message: 'x' }, 'conflict'],
    [500, { statusCode: 500, name: 'internal_server_error', message: 'x' }, 'unavailable'],
    [503, 'Service Unavailable', 'unavailable'],
  ] as const)('HTTP %i vira %s', async (status, body, kind) => {
    const f = fakeFetch(() =>
      typeof body === 'string' ? new Response(body, { status }) : json(status, body),
    );
    const error = await failure(new MillionSendSender({ apiKey: KEY, fetch: f }));
    expect(error.kind).toBe(kind);
    expect(error.status).toBe(status);
  });

  it('429 traz Retry-After e pode repetir', async () => {
    const f = fakeFetch(() =>
      json(429, { statusCode: 429, name: 'rate_limit_exceeded' }, { 'retry-after': '30' }),
    );
    const error = await failure(new MillionSendSender({ apiKey: KEY, fetch: f }));
    expect(error.kind).toBe('rate_limited');
    expect(error.retryAfterSeconds).toBe(30);
    expect(isRetryable(error)).toBe(true);
  });

  it('rede e tempo esgotado viram unavailable', async () => {
    const offline = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });
    expect((await failure(new MillionSendSender({ apiKey: KEY, fetch: offline }))).kind).toBe(
      'unavailable',
    );
    const slow = fakeFetch(
      (call) =>
        new Promise((_resolve, reject) => {
          call.init.signal?.addEventListener('abort', () =>
            reject(call.init.signal?.reason as Error),
          );
        }),
    );
    const error = await failure(new MillionSendSender({ apiKey: KEY, fetch: slow, timeoutMs: 5 }));
    expect(error.kind).toBe('unavailable');
    expect(error.message).toContain('tempo esgotado');
  });

  it('2xx sem id é resultado desconhecido', async () => {
    const f = fakeFetch(() => json(200, {}));
    expect((await failure(new MillionSendSender({ apiKey: KEY, fetch: f }))).kind).toBe(
      'unavailable',
    );
  });

  it('o erro nunca leva chave, link, destinatário nem corpo da resposta', async () => {
    const f = fakeFetch(() =>
      json(422, { name: 'validation_error', message: 'rafaela@example.com SEGREDO' }),
    );
    const error = await failure(new MillionSendSender({ apiKey: KEY, fetch: f }));
    const dump = `${error.message} ${String(error.stack)}`;
    for (const secret of [KEY, 'SEGREDO', 'rafaela@example.com']) {
      expect(dump).not.toContain(secret);
    }
  });

  it('barra antes de sair o que a API recusaria', async () => {
    const f = fakeFetch(() => json(200, { id: 'x' }));
    const sender = new MillionSendSender({ apiKey: KEY, fetch: f });
    await expect(sender.send({ ...email, to: 'a@b.co, c@d.co' })).rejects.toMatchObject({
      kind: 'invalid',
    });
    await expect(sender.send({ ...email, subject: 'a\r\nBcc: x@y.z' })).rejects.toMatchObject({
      kind: 'invalid',
    });
    await expect(
      sender.send({ ...email, tags: [{ name: 'millionsend_x', value: 'y' }] }),
    ).rejects.toMatchObject({ kind: 'invalid' });
    expect(f.calls).toHaveLength(0);
  });

  it('sem chave: not_configured no construtor e null no fromEnv', () => {
    expect(() => new MillionSendSender({ apiKey: ' ' })).toThrow(EmailError);
    expect(millionSendFromEnv({})).toBeNull();
    expect(millionSendFromEnv({ MILLIONSEND_API_KEY: KEY })).toBeInstanceOf(MillionSendSender);
  });
});
