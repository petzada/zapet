// API do Zapet de mentira, só com Web APIs (Request/Response/crypto), para provar o SDK em
// Node, Deno, Bun e na Supabase Edge Function sem rede externa e sem segredo.
//
// Segue o contrato (packages/contracts/openapi.yaml): problem+json nos erros, paginação por
// cursor, `Idempotency-Key` e `Retry-After`. Para provar o retry, o 1º POST de mensagem de
// cada `Idempotency-Key` responde `503 provider_unavailable` com `Retry-After: 0`.

export const FAKE_API_KEY = 'zp_test_fake_smoke';
/** Segredo de webhook de exemplo (não é de ninguém). */
export const FAKE_WEBHOOK_SECRET = 'whsec_exemplo_local_nao_e_segredo_de_ninguem_000';

export interface RecordedCall {
  method: string;
  path: string;
  idempotencyKey: string | null;
  dedupe: string | null;
  body: unknown;
}

interface StoredResponse {
  status: number;
  body: unknown;
}

const encoder = new TextEncoder();

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function problem(
  status: number,
  code: string,
  title: string,
  detail: string,
  instance: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Response {
  return new Response(
    JSON.stringify({
      type: `https://docs.zapet.dev/errors/${code}`,
      title,
      status,
      detail,
      instance,
      code,
      request_id: `req_fake${Math.random().toString(36).slice(2, 8)}`,
      ...extra,
    }),
    { status, headers: { 'Content-Type': 'application/problem+json', ...headers } },
  );
}

function instance(n: number) {
  return {
    id: `inst_${n}`,
    project_id: 'proj_fake',
    name: `Instância ${n}`,
    mode: 'test',
    status: 'connected',
    connected_phone: '+5511900000000',
    created_at: new Date(Date.UTC(2026, 11, n)).toISOString(),
    updated_at: new Date(Date.UTC(2026, 11, n)).toISOString(),
  };
}

export function createFakeZapet() {
  const calls: RecordedCall[] = [];
  // Mais nova primeiro (D-93.14).
  const instances = [5, 4, 3, 2, 1].map(instance);
  const idempotent = new Map<string, StoredResponse>();
  const failedOnce = new Set<string>();
  let created = 0;

  async function handler(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const text = req.method === 'GET' || req.method === 'DELETE' ? '' : await req.text();
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
    const idempotencyKey = req.headers.get('Idempotency-Key');
    calls.push({
      method: req.method,
      path: `${path}${url.search}`,
      idempotencyKey,
      dedupe: req.headers.get('Zapet-Dedupe'),
      body,
    });

    if (path === '/v1/health') return json(200, { status: 'ok' });

    if (req.headers.get('Authorization') !== `Bearer ${FAKE_API_KEY}`) {
      return problem(401, 'invalid_api_key', 'Key inválida', 'Key não reconhecida.', path);
    }

    if (idempotencyKey && idempotent.has(idempotencyKey)) {
      const stored = idempotent.get(idempotencyKey) as StoredResponse;
      return json(stored.status, stored.body);
    }
    const remember = (status: number, payload: unknown): Response => {
      if (idempotencyKey) idempotent.set(idempotencyKey, { status, body: payload });
      return json(status, payload);
    };

    if (path === '/v1/instances' && req.method === 'GET') {
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const after = url.searchParams.get('starting_after');
      const start = after ? instances.findIndex((i) => i.id === after) + 1 : 0;
      const data = instances.slice(start, start + limit);
      return json(200, { data, has_more: start + limit < instances.length });
    }

    if (path === '/v1/instances' && req.method === 'POST') {
      created++;
      const name = (body?.name as string | undefined) ?? 'Instância de teste';
      return remember(201, { ...instance(100 + created), name });
    }

    const messages = /^\/v1\/instances\/(inst_[A-Za-z0-9]+)\/messages$/.exec(path);
    if (messages && req.method === 'POST') {
      const to = String(body?.to ?? '');
      if (to.endsWith('0409')) {
        return problem(
          409,
          'instance_disconnected',
          'Instância desconectada',
          `O WhatsApp da instância ${messages[1]} foi desconectado do celular.`,
          path,
          { hint: `Reconecte com POST /v1/instances/${messages[1]}/connect` },
        );
      }
      if (idempotencyKey && !failedOnce.has(idempotencyKey)) {
        failedOnce.add(idempotencyKey);
        return problem(
          503,
          'provider_unavailable',
          'Instabilidade no fornecedor do WhatsApp',
          'Instabilidade no fornecedor do WhatsApp, não é o seu código.',
          path,
          { retry_after: 0 },
          { 'Retry-After': '0' },
        );
      }
      return remember(201, {
        id: `msg_fake${calls.length}`,
        instance_id: messages[1],
        status: 'sent',
        type: 'text',
        chat: { chat_id: 'chat_fake', type: 'user', phone: '+5511988887777', name: null },
        created_at: new Date().toISOString(),
      });
    }

    return problem(404, 'not_found', 'Não encontrado', `Nada em ${path}.`, path);
  }

  return { handler, calls };
}

/**
 * Assina um corpo como o Zapet assina as entregas (apps/api/src/webhooks/crypto.ts):
 * `t=<unix>,v1=<hex HMAC-SHA256 de "<t>.<corpo>" com o segredo inteiro>`. Escrito aqui
 * à parte, sem usar o SDK, para a verificação do SDK ser provada contra outra implementação.
 */
export async function signLikeZapet(secret: string, body: string, t: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`${t}.${body}`)));
  return `t=${t},v1=${Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Evento `message.received` igual ao exemplo da OpenAPI (D-93.6). */
export function messageReceivedEvent(): Record<string, unknown> {
  return {
    id: 'evt_2bN7xR',
    type: 'message.received',
    created_at: '2026-12-10T14:32:08Z',
    livemode: false,
    project_id: 'proj_fake',
    instance_id: 'inst_5',
    connected_phone: '+5511900000000',
    api_version: 'v1',
    from_me: false,
    source: 'phone',
    redelivered: false,
    data: {
      chat: { chat_id: 'chat_8Tq1', type: 'user', phone: '+5511988887777', name: 'Contato' },
      message: { id: 'msg_Zr5y', text: 'Pode ser às 15h?' },
    },
  };
}

function concat(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

type Handler = (req: Request) => Response | Promise<Response>;

export interface RunningServer {
  url: string;
  close(): Promise<void>;
}

/** Sobe `handler` num servidor HTTP de verdade, com a API nativa de cada runtime. */
export async function serve(handler: Handler): Promise<RunningServer> {
  const g = globalThis as {
    Deno?: {
      serve(
        options: { port: number; hostname: string; onListen?: () => void },
        handler: Handler,
      ): { addr: { port: number }; shutdown(): Promise<void> };
    };
    Bun?: {
      serve(options: { port: number; hostname: string; fetch: Handler }): {
        port: number;
        stop(force?: boolean): void;
      };
    };
  };
  if (g.Deno) {
    const server = g.Deno.serve({ port: 0, hostname: '127.0.0.1', onListen() {} }, handler);
    return { url: `http://127.0.0.1:${server.addr.port}`, close: () => server.shutdown() };
  }
  if (g.Bun) {
    const server = g.Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: handler });
    return {
      url: `http://127.0.0.1:${server.port}`,
      close: async () => server.stop(true),
    };
  }
  const { createServer } = await import('node:http');
  const server = createServer(async (req, res) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of req) chunks.push(chunk as Uint8Array);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers.set(k, v);
    }
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const request = new Request(`http://127.0.0.1${req.url}`, {
      method: req.method ?? 'GET',
      headers,
      ...(hasBody ? { body: concat(chunks) } : {}),
    });
    const response = await handler(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(await response.text());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
