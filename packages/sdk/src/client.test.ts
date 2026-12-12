import { afterEach, describe, expect, it, vi } from 'vitest';
import { ZapetApiError, ZapetConnectionError, ZapetError } from './errors.js';
import type { Instance, WebhookEventType } from './generated/openapi.js';
import { Zapet } from './index.js';

interface Sent {
  url: URL;
  method: string;
  headers: Headers;
  body: string | undefined;
}

function problem(status: number, code: string, extra: Record<string, unknown> = {}) {
  return {
    type: `https://docs.zapet.dev/errors/${code}`,
    title: 'Título',
    status,
    detail: 'Detalhe.',
    instance: '/v1/x',
    code,
    request_id: 'req_123',
    ...extra,
  };
}

/** `fetch` injetado: responde em sequência e guarda o que o SDK mandou. */
function fakeFetch(...responses: Array<Response | Error | (() => Response | Promise<Response>)>) {
  const sent: Sent[] = [];
  const fn = vi.fn(async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
    sent.push({
      url: new URL(String(input)),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: init?.body as string | undefined,
    });
    const next = responses.shift();
    if (!next) throw new Error('fakeFetch sem resposta');
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next();
    return next;
  });
  return { fetch: fn as unknown as typeof fetch, sent };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
const problemResponse = (
  status: number,
  code: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(problem(status, code, extra)), {
    status,
    headers: { 'Content-Type': 'application/problem+json', ...headers },
  });

const instance = (id: string): Instance => ({
  id,
  project_id: 'proj_1',
  name: id,
  mode: 'test',
  status: 'connected',
  connected_phone: null,
  created_at: '2026-12-10T00:00:00Z',
  updated_at: '2026-12-10T00:00:00Z',
});

const message = {
  id: 'msg_1',
  instance_id: 'inst_1',
  status: 'sent',
  type: 'text',
  chat: { chat_id: 'chat_1', type: 'user', phone: '+5511999999999', name: null },
  created_at: '2026-12-10T00:00:00Z',
};

function client(f: typeof fetch, extra: ConstructorParameters<typeof Zapet>[0] = {}) {
  return new Zapet({
    apiKey: 'zp_test_abc',
    baseUrl: 'http://api.test/',
    fetch: f,
    retryDelayMs: 1,
    ...extra,
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('requisições', () => {
  it('POST manda Bearer, JSON e Idempotency-Key gerada; GET não manda key', async () => {
    const { fetch, sent } = fakeFetch(json(201, message), json(200, instance('inst_1')));
    const zapet = client(fetch);
    await zapet.messages.send('inst_1', { to: '11999999999', text: 'Oi' });
    await zapet.instances.get('inst_1');

    const [post, get] = sent;
    expect(post?.method).toBe('POST');
    expect(post?.url.href).toBe('http://api.test/v1/instances/inst_1/messages');
    expect(post?.headers.get('Authorization')).toBe('Bearer zp_test_abc');
    expect(post?.headers.get('Content-Type')).toBe('application/json');
    expect(post?.headers.get('Idempotency-Key')).toMatch(/^sdk_[0-9a-f-]{32,36}$/);
    expect(post?.headers.get('User-Agent')).toMatch(/^zapet-js\//);
    expect(JSON.parse(post?.body ?? '')).toEqual({ to: '11999999999', text: 'Oi' });
    expect(get?.method).toBe('GET');
    expect(get?.headers.get('Idempotency-Key')).toBeNull();
    expect(get?.body).toBeUndefined();
  });

  it('usa a Idempotency-Key passada e manda Zapet-Dedupe: off com dedupe: false', async () => {
    const { fetch, sent } = fakeFetch(json(201, message));
    await client(fetch).messages.send(
      'inst_1',
      { to: '1', text: 'x' },
      { idempotencyKey: 'pedido-42', dedupe: false },
    );
    expect(sent[0]?.headers.get('Idempotency-Key')).toBe('pedido-42');
    expect(sent[0]?.headers.get('Zapet-Dedupe')).toBe('off');
  });

  it('codifica o id no path e ignora query undefined', async () => {
    const { fetch, sent } = fakeFetch(json(200, { data: [], has_more: false }), json(200, {}));
    const zapet = client(fetch);
    await zapet.instances.list({ limit: 10, since: undefined as unknown as string });
    await zapet.instances.status('inst/../x');
    expect(sent[0]?.url.search).toBe('?limit=10');
    expect(sent[1]?.url.pathname).toBe('/v1/instances/inst%2F..%2Fx/status');
  });

  it('DELETE com 204 resolve sem corpo', async () => {
    const { fetch } = fakeFetch(new Response(null, { status: 204 }));
    await expect(client(fetch).instances.delete('inst_1')).resolves.toBeUndefined();
  });

  it('lê ZAPET_API_KEY e ZAPET_BASE_URL do ambiente', async () => {
    vi.stubEnv('ZAPET_API_KEY', 'zp_test_env');
    vi.stubEnv('ZAPET_BASE_URL', 'http://env.test');
    const { fetch, sent } = fakeFetch(json(200, { status: 'ok' }));
    const zapet = new Zapet({ fetch });
    await zapet.health();
    expect(zapet.baseUrl).toBe('http://env.test');
    expect(sent[0]?.headers.get('Authorization')).toBe('Bearer zp_test_env');
  });

  it('sem key, lança ZapetError explicando onde pôr', async () => {
    vi.stubEnv('ZAPET_API_KEY', '');
    const { fetch } = fakeFetch();
    await expect(new Zapet({ fetch }).instances.get('inst_1')).rejects.toThrow(/ZAPET_API_KEY/);
  });

  it('recusa rodar numa página do navegador (D-79)', () => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {});
    expect(() => new Zapet({ apiKey: 'zp_test_abc' })).toThrow(ZapetError);
    expect(() => new Zapet({ apiKey: 'zp_test_abc', dangerouslyAllowBrowser: true })).not.toThrow();
  });
});

describe('erros e retry', () => {
  it('problem+json vira ZapetApiError com os campos do contrato', async () => {
    const { fetch } = fakeFetch(
      problemResponse(409, 'instance_disconnected', { hint: 'Reconecte.' }),
    );
    const error = await client(fetch)
      .messages.send('inst_1', { to: '1', text: 'x' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ZapetApiError);
    const api = error as ZapetApiError;
    expect(api.status).toBe(409);
    expect(api.code).toBe('instance_disconnected');
    expect(api.hint).toBe('Reconecte.');
    expect(api.requestId).toBe('req_123');
    expect(api.idempotencyKey).toMatch(/^sdk_/);
    expect(api.message).toContain('Detalhe.');
  });

  it('repete 429 e 503 com a mesma Idempotency-Key, respeitando Retry-After', async () => {
    const { fetch, sent } = fakeFetch(
      problemResponse(429, 'rate_limited', { retry_after: 0 }, { 'Retry-After': '0' }),
      problemResponse(503, 'provider_unavailable', { retry_after: 0 }),
      json(201, message),
    );
    const msg = await client(fetch).messages.send('inst_1', { to: '1', text: 'x' });
    expect(msg.id).toBe('msg_1');
    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((s) => s.headers.get('Idempotency-Key'))).size).toBe(1);
  });

  it('desiste depois de maxRetries e devolve o último erro', async () => {
    const { fetch, sent } = fakeFetch(
      problemResponse(500, 'internal_error'),
      problemResponse(500, 'internal_error'),
    );
    const error = await client(fetch, { maxRetries: 1 })
      .instances.get('inst_1')
      .catch((e: unknown) => e);
    expect(sent).toHaveLength(2);
    expect((error as ZapetApiError).code).toBe('internal_error');
  });

  it('não repete erro do cliente (422) nem Retry-After acima de 60 s', async () => {
    const { fetch, sent } = fakeFetch(
      problemResponse(422, 'validation_failed'),
      problemResponse(429, 'rate_limited', {}, { 'Retry-After': '120' }),
    );
    const zapet = client(fetch);
    await expect(zapet.messages.send('inst_1', { to: '1', text: 'x' })).rejects.toMatchObject({
      code: 'validation_failed',
    });
    await expect(zapet.messages.send('inst_1', { to: '1', text: 'x' })).rejects.toMatchObject({
      code: 'rate_limited',
      retryAfter: 120,
    });
    expect(sent).toHaveLength(2);
  });

  it('resposta sem problem+json vira ZapetApiError com code null', async () => {
    const { fetch } = fakeFetch(new Response('<html>Bad gateway</html>', { status: 400 }));
    await expect(client(fetch).instances.get('inst_1')).rejects.toMatchObject({
      status: 400,
      code: null,
    });
  });

  it('falha de rede repete e, no fim, lança ZapetConnectionError com a key', async () => {
    const { fetch, sent } = fakeFetch(new TypeError('fetch failed'), new TypeError('fetch failed'));
    const error = await client(fetch, { maxRetries: 1 })
      .messages.send('inst_1', { to: '1', text: 'x' })
      .catch((e: unknown) => e);
    expect(sent).toHaveLength(2);
    expect(error).toBeInstanceOf(ZapetConnectionError);
    expect((error as ZapetConnectionError).timedOut).toBe(false);
    expect((error as ZapetConnectionError).idempotencyKey).toBe(
      sent[0]?.headers.get('Idempotency-Key'),
    );
    expect((error as Error).message).toMatch(/mesma Idempotency-Key/);
  });

  it('timeout aborta a tentativa e marca timedOut', async () => {
    const hang = vi.fn(
      (_input: URL | RequestInfo, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const zapet = client(hang as unknown as typeof fetch, { timeoutMs: 5, maxRetries: 0 });
    const error = await zapet.instances.get('inst_1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ZapetConnectionError);
    expect((error as ZapetConnectionError).timedOut).toBe(true);
  });

  it('signal do usuário cancela sem retry', async () => {
    const controller = new AbortController();
    const hang = vi.fn(
      (_input: URL | RequestInfo, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const zapet = client(hang as unknown as typeof fetch);
    const pending = zapet.instances.get('inst_1', { signal: controller.signal });
    controller.abort(new Error('cancelado'));
    await expect(pending).rejects.toThrow('cancelado');
    expect(hang).toHaveBeenCalledTimes(1);
  });
});

describe('auto-paginação (D-50)', () => {
  it('await traz a 1ª página; for await percorre todas com starting_after', async () => {
    const { fetch, sent } = fakeFetch(
      json(200, { data: [instance('inst_3'), instance('inst_2')], has_more: true }),
      json(200, { data: [instance('inst_3'), instance('inst_2')], has_more: true }),
      json(200, { data: [instance('inst_1')], has_more: false }),
    );
    const zapet = client(fetch);
    const page = await zapet.instances.list({ limit: 2 });
    expect(page.data.map((i) => i.id)).toEqual(['inst_3', 'inst_2']);

    const ids: string[] = [];
    for await (const inst of zapet.instances.list({ limit: 2 })) ids.push(inst.id);
    expect(ids).toEqual(['inst_3', 'inst_2', 'inst_1']);
    expect(sent[2]?.url.searchParams.get('starting_after')).toBe('inst_2');
    expect(sent[2]?.url.searchParams.get('limit')).toBe('2');
  });

  it('com ending_before anda para os mais novos', async () => {
    const { fetch, sent } = fakeFetch(
      json(200, { data: [instance('inst_8'), instance('inst_7')], has_more: true }),
      json(200, { data: [instance('inst_9')], has_more: false }),
    );
    const all = await client(fetch).instances.list({ ending_before: 'inst_6' }).toArray();
    expect(all.map((i) => i.id)).toEqual(['inst_8', 'inst_7', 'inst_9']);
    expect(sent[1]?.url.searchParams.get('ending_before')).toBe('inst_8');
    expect(sent[1]?.url.searchParams.has('starting_after')).toBe(false);
  });

  it('toArray para no max sem buscar mais páginas', async () => {
    const { fetch, sent } = fakeFetch(
      json(200, { data: [instance('inst_3'), instance('inst_2')], has_more: true }),
    );
    const some = await client(fetch).instances.list().toArray({ max: 1 });
    expect(some).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });
});

describe('enums abertos (D-93.15)', () => {
  it('aceita valor novo sem quebrar o tipo', () => {
    const futuro: WebhookEventType = 'message.futuro';
    const conhecido: WebhookEventType = 'message.received';
    expect([futuro, conhecido]).toHaveLength(2);
  });
});

describe('mídia (F3-07)', () => {
  const media = {
    id: 'med_1',
    type: 'image',
    source: 'upload',
    mime_type: 'image/png',
    size_bytes: 3,
    filename: 'a.png',
    url: 'https://api.zapet.dev/media/t.s',
    url_expires_at: '2026-12-11T00:00:00Z',
    expires_at: '2026-12-11T00:00:00Z',
    created_at: '2026-12-10T00:00:00Z',
  };

  it('upload manda multipart (sem Content-Type JSON) com file e type', async () => {
    const { fetch, sent } = fakeFetch(json(201, media));
    const zapet = new Zapet({ apiKey: 'zp_test_x', fetch });
    const file = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    await expect(zapet.media.upload(file, { filename: 'a.png', type: 'image' })).resolves.toEqual(
      media,
    );
    const [req] = sent;
    expect(req?.method).toBe('POST');
    expect(req?.url.pathname).toBe('/v1/media');
    expect(req?.headers.get('Content-Type')).toBeNull();
    expect(req?.headers.get('Idempotency-Key')).toMatch(/^sdk_/);
    const form = req?.body as unknown as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('type')).toBe('image');
    expect((form.get('file') as File).name).toBe('a.png');
  });

  it('get consulta pelo id', async () => {
    const { fetch, sent } = fakeFetch(json(200, media));
    const zapet = new Zapet({ apiKey: 'zp_test_x', fetch });
    await zapet.media.get('med_1');
    expect(sent[0]?.url.pathname).toBe('/v1/media/med_1');
  });
});
