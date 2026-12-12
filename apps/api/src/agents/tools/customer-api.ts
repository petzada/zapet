// Chamada ao sistema do cliente (`customer_api`, F8-05, D-135, D-138). O agente pede com uma
// frase (`query`); o servidor decide o resto:
//
// - URL conferida de novo antes de cada chamada (só `https` público, nada de rede interna; a
//   regra é a dos webhooks e pode ter endurecido depois de gravada).
// - `POST` com `{agent_id, chat_id, phone, query}`, token do cliente como `Bearer` (aberto da
//   cifra só aqui), timeout de 8 s e **sem seguir redirect** (`redirect: 'manual'`: 3xx é falha,
//   então um redirect para rede interna nunca é seguido).
// - Resposta: 2xx, JSON, até 32 KB e dentro do `response_schema` do cliente. Fora disso, o
//   modelo recebe só "o sistema não respondeu" (nunca o corpo).
//
// Log: só o código do resultado (`ok`, `timeout`, `redirect`...). Nem a pergunta, nem a resposta,
// nem o telefone, nem o token.
import { checkWebhookUrl } from '../../webhooks/url.js';
import { matchesSchema, type ResponseSchema } from './json-schema.js';

export const CUSTOMER_API_TIMEOUT_MS = 8_000;
export const CUSTOMER_API_MAX_RESPONSE_BYTES = 32 * 1024;
export const CUSTOMER_API_USER_AGENT = 'Zapet-Agent/1.0 (+https://docs.zapet.dev)';

export type CustomerApiOutcome =
  | 'ok'
  | 'blocked_url'
  | 'timeout'
  | 'network_error'
  | 'redirect'
  | 'http_error'
  | 'too_large'
  | 'invalid_json'
  | 'schema_mismatch';

export type CustomerApiResult =
  | { readonly outcome: 'ok'; readonly data: unknown }
  | { readonly outcome: Exclude<CustomerApiOutcome, 'ok'> };

export interface CustomerApiCall {
  readonly url: string;
  readonly token: string | null;
  readonly schema: ResponseSchema;
  readonly body: {
    readonly agent_id: string;
    readonly chat_id: string;
    readonly phone: string | null;
    readonly query: string;
  };
}

export async function callCustomerApi(
  fetcher: typeof fetch,
  call: CustomerApiCall,
): Promise<CustomerApiResult> {
  const checked = checkWebhookUrl(call.url);
  if (!checked.ok) return { outcome: 'blocked_url' };
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': CUSTOMER_API_USER_AGENT,
  };
  if (call.token) headers.Authorization = `Bearer ${call.token}`;
  let response: Response;
  try {
    response = await fetcher(checked.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(call.body),
      redirect: 'manual',
      signal: AbortSignal.timeout(CUSTOMER_API_TIMEOUT_MS),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    return {
      outcome: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network_error',
    };
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    return { outcome: 'redirect' };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { outcome: 'http_error' };
  }
  const text = await readCapped(response, CUSTOMER_API_MAX_RESPONSE_BYTES);
  if (text === null) return { outcome: 'too_large' };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { outcome: 'invalid_json' };
  }
  if (!matchesSchema(call.schema, data)) return { outcome: 'schema_mismatch' };
  return { outcome: 'ok', data };
}

/** Lê o corpo até `max` bytes; passou, cancela e devolve `null`. */
async function readCapped(response: Response, max: number): Promise<string | null> {
  const declared = Number(response.headers.get('Content-Length') ?? 'NaN');
  if (Number.isFinite(declared) && declared > max) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    let next: ReadableStreamReadResult<Uint8Array>;
    try {
      next = await reader.read();
    } catch {
      return null;
    }
    if (next.done) break;
    size += next.value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(next.value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}
