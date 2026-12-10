// Ids públicos derivados (D-18, D-93.2): `chat_`, `msg_` e `evt_` + 22 caracteres base62 do
// SHA-256 de uma semente. Mesma fórmula do sandbox (`sandbox/engine.ts`) e do envio
// (`messages/chat.ts`): o `chat_id` de um telefone é o SHA-256 de `<instância>:phone:<E.164>`,
// igual nos três lugares, então o contato tem o mesmo `chat_id` no envio e no recebimento.
//
// Derivar em vez de sortear deixa o consumidor da fila idempotente: reprocessar a mesma entrega
// (at-least-once) gera os mesmos ids, e o cliente deduplica pelo `id` do evento (D-93.6).

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

async function derive(prefix: 'chat' | 'msg' | 'evt', seed: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seed));
  let out = '';
  for (const byte of new Uint8Array(digest).slice(0, 22)) out += ALPHABET[byte % 62];
  return `${prefix}_${out}`;
}

/** `chat_id` de um contato por telefone (E.164), o mesmo do sandbox e do envio. */
export function chatIdForPhone(instanceId: string, phone: string): Promise<string> {
  return derive('chat', `${instanceId}:phone:${phone}`);
}

/** `chat_id` de um grupo ou de um contato que só tem LID (endereço opaco do fornecedor). */
export function chatIdForAddress(instanceId: string, address: string): Promise<string> {
  return derive('chat', `${instanceId}:address:${address}`);
}

/** `msg_...` de uma mensagem que não nasceu na API (recebida, ou enviada pelo celular). */
export function messageIdFor(instanceId: string, providerMessageId: string): Promise<string> {
  return derive('msg', `${instanceId}:provider:${providerMessageId}`);
}

/**
 * `evt_...` de um evento gerado por um fato único (ex.: `<ing_...>:<n>`, o n-ésimo evento de
 * uma entrega do ingress). A mesma semente sempre dá o mesmo id.
 */
export function eventIdFor(seed: string): Promise<string> {
  return derive('evt', seed);
}
