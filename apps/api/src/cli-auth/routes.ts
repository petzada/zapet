// Login do CLI (F5-02, D-94), em `/cli`: `npx zapet login` por código de confirmação, como o
// `stripe login` (device flow do OAuth, RFC 8628). Contrato em `@zapet/contracts` (`cli.ts`).
//
// - `POST /cli/login`        sem key: abre um pedido (DO `CliLogin` do código) e devolve o código
//                            para a pessoa conferir no painel e o segredo do CLI.
// - `POST /cli/login/token`  sem key: o CLI pergunta pelo resultado com o segredo. Aprovado, a key
//                            nasce aqui (origem `cli`, no projeto e modo escolhidos no painel) e
//                            sai uma vez só; o pedido deixa de existir (uso único).
// - `POST /cli/logout`       com a key do CLI: revoga a própria key (só as de origem `cli`).
// - `GET  /cli/whoami`       com a key do CLI: projeto e modo, conferidos antes do túnel.
//
// Barreiras: só fora do navegador (o CLI não manda `Origin`); rate limit por IP antes de tocar no
// DO; o DO impõe o intervalo entre perguntas e invalida o pedido depois de 5 segredos errados.
// O pedido vence em 10 min. Nada aqui escreve log: nem código, nem segredo, nem key.
import {
  CLI_LOGIN_POLL_INTERVAL_SECONDS,
  CLI_LOGIN_TTL_SECONDS,
  type CliLoginStartBody,
  type CliLoginTokenBody,
  type CliWhoamiBody,
} from '@zapet/contracts';
import { connectionStringFromEnv, createDb, openSql } from '@zapet/db';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { authConfigFromEnv } from '../auth/config.js';
import { executionContext } from '../dashboard/session.js';
import type { Env } from '../env.js';
import { ApiError } from '../errors.js';
import { toPublicId } from '../ids.js';
import { type ApiKeyEnv, apiKeyAuth } from '../keys/middleware.js';
import { createApiKey, MAX_KEY_NAME_LENGTH } from '../keys/store.js';
import { getProject } from '../projects/store.js';
import type { RateLimitPolicy } from '../ratelimit/bucket.js';
import { type RateLimitClient, rateLimitFromEnv } from '../ratelimit/client.js';
import { isActiveMember } from '../team/store.js';
import {
  CLI_LOGIN_ORIGIN,
  type CliLoginNamespace,
  type CliLoginOrigin,
  type CliPollResult,
  cleanDeviceName,
  cleanShortText,
  cliLoginStub,
  displayUserCode,
  generateDeviceCode,
  generateUserCode,
  sha256Hex,
  userCodeOfDeviceCode,
} from './protocol.js';

/** Abrir pedido: rajada de 10 por IP, depois 1 a cada 30 s (constante no código, D-110). */
export const CLI_START_IP_POLICY: RateLimitPolicy = { rate: 1 / 30, burst: 10 };
/** Perguntar pelo resultado: 30 por IP, depois 2 por segundo (vários terminais no mesmo NAT). */
export const CLI_TOKEN_IP_POLICY: RateLimitPolicy = { rate: 2, burst: 30 };
/** Sorteios de código antes de desistir (colisão é quase impossível: 20^8 códigos). */
const MAX_CODE_ATTEMPTS = 3;
/** Conexões por requisição: o pool de verdade é o Hyperdrive. */
const MAX_CONNECTIONS = 2;
/** Página do painel quando nada está configurado. */
const DEFAULT_VERIFY_URL = 'https://app.zapet.dev/cli';

export type RateLimiter = Pick<RateLimitClient, 'consume'>;

export interface CliAuthRoutesOptions {
  /** Rate limit. Padrão: o binding `RATE_LIMIT`; sem ele, não limita. */
  readonly rateLimit?: RateLimiter | null;
  /** Erro ao gravar `last_used_at` da key (só metadados). */
  readonly onTouchError?: (error: unknown) => void;
}

type CliEnv = { Bindings: Env };

export function cliAuthRoutes(options: CliAuthRoutesOptions = {}): Hono<CliEnv> {
  const app = new Hono<CliEnv>();
  const limiter = (env: Env | undefined): RateLimiter | null =>
    options.rateLimit !== undefined ? options.rateLimit : rateLimitFromEnv(env);

  app.use(cliOnly());

  app.post('/login', async (c) => {
    const namespace = loginNamespace(c.env, c.req.method, c.req.path);
    await limitByIp(c, limiter(c.env), 'start', CLI_START_IP_POLICY);
    const body = await readJsonObject(c.req.raw, true);
    const deviceName = cleanDeviceName(body.device_name);

    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
      const userCode = generateUserCode();
      const deviceCode = generateDeviceCode(userCode);
      const response = await cliLoginStub(namespace, userCode).fetch(
        internal('/start', {
          device_hash: await sha256Hex(deviceCode),
          device_name: deviceName,
          origin: requestOrigin(c.req.raw),
          ttl_ms: CLI_LOGIN_TTL_SECONDS * 1_000,
          interval_ms: CLI_LOGIN_POLL_INTERVAL_SECONDS * 1_000,
        }),
      );
      await response.body?.cancel();
      if (response.status === 409) continue;
      if (response.status !== 201)
        throw new Error(`CliLogin recusou o pedido (${response.status})`);

      const display = displayUserCode(userCode);
      const verify = verifyUrl(c.env, c.req.url);
      const started: CliLoginStartBody = {
        device_code: deviceCode,
        user_code: display,
        verification_uri: verify,
        verification_uri_complete: `${verify}?code=${encodeURIComponent(display)}`,
        expires_in: CLI_LOGIN_TTL_SECONDS,
        interval: CLI_LOGIN_POLL_INTERVAL_SECONDS,
      };
      return send(c, started, 201);
    }
    throw new Error('CliLogin: nenhum código livre depois de 3 sorteios');
  });

  app.post('/login/token', async (c) => {
    const namespace = loginNamespace(c.env, c.req.method, c.req.path);
    await limitByIp(c, limiter(c.env), 'token', CLI_TOKEN_IP_POLICY);
    const body = await readJsonObject(c.req.raw, false);
    const userCode = userCodeOfDeviceCode(body.device_code);
    if (!userCode) throw loginNotFound();
    const deviceHash = await sha256Hex(body.device_code as string);
    const stub = cliLoginStub(namespace, userCode);

    const response = await stub.fetch(internal('/poll', { device_hash: deviceHash }));
    if (!response.ok) throw new Error(`CliLogin respondeu ${response.status} no /poll`);
    const result = (await response.json()) as CliPollResult;

    switch (result.status) {
      case 'not_found':
        throw loginNotFound();
      case 'slow_down':
        throw new ApiError('rate_limited', {
          detail: `Pergunte pelo resultado no máximo a cada ${CLI_LOGIN_POLL_INTERVAL_SECONDS} segundos.`,
          hint: 'Espere o tempo do header Retry-After e pergunte de novo.',
          retryAfter: result.retryAfter,
        });
      case 'pending':
        return send(c, {
          status: 'pending',
          interval: CLI_LOGIN_POLL_INTERVAL_SECONDS,
        } satisfies CliLoginTokenBody);
      case 'denied':
      case 'expired':
        return send(c, { status: result.status } satisfies CliLoginTokenBody);
      case 'approved':
        break;
    }

    // Aprovado e já marcado como entregue no DO: a key nasce agora, uma vez só. Se a criação
    // falhar, o pedido volta para aprovado e o CLI tenta de novo na próxima pergunta.
    const { grant, deviceName } = result;
    const db = createDb({ sql: openSql(connectionStringFromEnv(c.env ?? {}), MAX_CONNECTIONS) });
    try {
      const project = await getProject(db, grant.tenantId, grant.projectId);
      // Quem aprovou saiu do time entre a aprovação e a busca (F7-02): a key não nasce.
      if (grant.userId && !(await isActiveMember(db, grant.tenantId, grant.userId))) {
        c.header('Cache-Control', 'no-store');
        return c.json({ status: 'denied' } satisfies CliLoginTokenBody);
      }
      const created = await createApiKey(db, grant.tenantId, {
        projectId: toPublicId('proj', grant.projectId),
        mode: grant.mode,
        name: keyName(deviceName),
        source: 'cli',
        ...(grant.userId ? { createdBy: grant.userId } : {}),
      });
      c.header('Cache-Control', 'no-store');
      return c.json({
        status: 'approved',
        api_key: created.secret,
        key_id: toPublicId('key', created.apiKey.id),
        project_id: toPublicId('proj', project.id),
        project_name: project.name,
        mode: created.apiKey.mode,
        email: grant.email,
      } satisfies CliLoginTokenBody);
    } catch (error) {
      await stub
        .fetch(internal('/release', { device_hash: deviceHash }))
        .then((r) => r.body?.cancel())
        .catch(() => {});
      throw error;
    } finally {
      const closing = db.end();
      const ctx = executionContext(c);
      if (ctx) ctx.waitUntil(closing);
      else await closing;
    }
  });

  // Com a key do CLI: o middleware Bearer da API pública, só nestas duas rotas.
  const keyed = new Hono<ApiKeyEnv>();
  const bearer = apiKeyAuth(options.onTouchError ? { onTouchError: options.onTouchError } : {});
  keyed.use('/logout', bearer);
  keyed.use('/whoami', bearer);

  keyed.post('/logout', async (c) => {
    const auth = c.get('apiKey');
    // Só a própria key e só se ela nasceu de um login do CLI: idempotente, sempre `204`.
    await c.get('db').withTenant(auth.tenantId, (tx) =>
      tx.query(
        `UPDATE api_keys SET revoked_at = coalesce(revoked_at, now())
            WHERE tenant_id = $1 AND id = $2 AND source = 'cli'`,
        [auth.tenantId, auth.keyId],
      ),
    );
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });

  keyed.get('/whoami', async (c) => {
    const auth = c.get('apiKey');
    const project = await getProject(c.get('db'), auth.tenantId, auth.projectId);
    return send(c as unknown as Context<CliEnv>, {
      key_id: toPublicId('key', auth.keyId),
      project_id: toPublicId('proj', project.id),
      project_name: project.name,
      mode: auth.mode,
    } satisfies CliWhoamiBody);
  });

  app.route('/', keyed as unknown as Hono<CliEnv>);
  return app;
}

/**
 * O CLI nunca roda no navegador: chamada com `Origin` é recusada antes de qualquer coisa (um site
 * não abre pedido de login nem usa o túnel em nome de alguém). Todo `fetch` e todo WebSocket de
 * página manda `Origin`. Aqui não vale o `Sec-Fetch-Mode` do `blockBrowserRequests`: o `fetch` do
 * Node (undici) manda `Sec-Fetch-Mode: cors` sozinho, e o CLI seria recusado.
 */
export function cliOnly(): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.raw.headers.has('Origin')) {
      throw new ApiError('browser_requests_blocked', {
        detail: 'As rotas do CLI do Zapet não aceitam chamadas do navegador.',
        hint: 'Rode o comando no terminal: npx zapet login',
      });
    }
    await next();
  };
}

/**
 * De onde veio a requisição, como a Cloudflare vê: `CF-Connecting-IP`, `CF-IPCountry` e a cidade
 * de `request.cf` (ausente fora da Cloudflare). Só para o painel mostrar no "Autorizar o terminal".
 */
export function requestOrigin(request: Request): CliLoginOrigin {
  const cf = (request as Request & { cf?: { city?: unknown } }).cf;
  const country = cleanShortText(request.headers.get('cf-ipcountry'), 2);
  return {
    ip: cleanShortText(request.headers.get('cf-connecting-ip'), 45),
    // `XX` (desconhecido) e `T1` (Tor) da Cloudflare não são país: viram `null`.
    country: country && /^[A-Z]{2}$/.test(country) && country !== 'XX' ? country : null,
    city: cleanShortText(cf?.city, 80),
  };
}

/** Gasta uma ficha do balde do IP; recusada, `429` com `Retry-After`. DO fora do ar: passa. */
export async function limitByIp(
  c: Context,
  client: RateLimiter | null,
  bucket: string,
  policy: RateLimitPolicy,
): Promise<void> {
  const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
  await limitBucket(client, `ratelimit:cli:${bucket}:${await sha256Hex(ip)}`, policy);
}

export async function limitBucket(
  client: RateLimiter | null,
  name: string,
  policy: RateLimitPolicy,
): Promise<void> {
  if (!client) return;
  let decision: Awaited<ReturnType<RateLimiter['consume']>>;
  try {
    decision = await client.consume(name, policy);
  } catch {
    return;
  }
  if (decision.allowed) return;
  throw new ApiError('rate_limited', {
    detail: 'Muitas tentativas em pouco tempo.',
    hint: 'Espere o tempo do header Retry-After e tente de novo.',
    retryAfter: decision.retryAfter ?? 1,
  });
}

/** Binding do DO, ou `404` (a rota não existe sem ele). */
export function loginNamespace(
  env: Env | undefined,
  method: string,
  path: string,
): CliLoginNamespace {
  const namespace = env?.CLI_LOGIN as CliLoginNamespace | undefined;
  if (!namespace) {
    throw new ApiError('not_found', {
      detail: `A rota ${method} ${path} não existe.`,
      hint: 'Confira o método e o caminho na referência da API: https://docs.zapet.dev',
    });
  }
  return namespace;
}

/**
 * Página do painel que confere o código: `CLI_VERIFY_URL`, senão `/cli` na primeira origem do
 * painel em `AUTH_TRUSTED_ORIGINS` (a primeira da lista do login é a da própria API).
 */
export function verifyUrl(env: Env | undefined, requestUrl: string): string {
  const configured = env?.CLI_VERIFY_URL?.trim();
  if (configured) return configured;
  const config = authConfigFromEnv(env, requestUrl);
  const panel = config?.trustedOrigins.find((origin) => origin !== config.baseURL);
  return panel ? `${panel}/cli` : DEFAULT_VERIFY_URL;
}

export function internal(path: string, body: unknown): Request {
  return new Request(`${CLI_LOGIN_ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Nome da key no painel: `CLI · <aparelho>`. */
function keyName(deviceName: string | null): string {
  return [...`CLI · ${deviceName ?? 'terminal'}`].slice(0, MAX_KEY_NAME_LENGTH).join('');
}

function loginNotFound(): ApiError {
  return new ApiError('not_found', {
    detail: 'Este pedido de login não existe ou já foi usado.',
    hint: 'Rode npx zapet login de novo para gerar outro código.',
  });
}

async function readJsonObject(
  request: Request,
  allowEmpty: boolean,
): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (allowEmpty && text.trim() === '') return {};
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json`.',
    });
  }
  return body as Record<string, unknown>;
}

function send(c: Context<CliEnv>, body: unknown, status: 200 | 201 = 200): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}
