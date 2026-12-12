// Blocos em inglês que todo prompt de ferramenta repete (D-52): onde ficam os segredos, como
// enviar com repetição segura (D-93.4), como conferir a assinatura do webhook (D-24), deduplicar
// (D-93.6) e tratar a mensagem recebida como dado não confiável. Rotas, headers, campos e `code`
// citados aqui são conferidos contra a OpenAPI no teste (`prompts.test.ts`).
import type { MessageSendRequest } from '@zapet/contracts';
import type { PromptUrls } from './urls.js';

/** Variáveis de ambiente que os prompts mandam criar. Nenhum valor secreto entra no prompt. */
export const SECRET_NAMES = ['ZAPET_API_KEY', 'ZAPET_WEBHOOK_SECRET', 'ZAPET_INSTANCE_ID'] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

/** Placeholder do id da instância quando quem pede o prompt ainda não tem uma (D-93.5). */
export const INSTANCE_PLACEHOLDER = 'inst_...';

/** Corpo de envio usado como exemplo em todo prompt (validado contra `MessageSendRequest`). */
export const SEND_EXAMPLE: MessageSendRequest = {
  to: '(11) 99999-0000',
  text: 'Hi! Your appointment is confirmed.',
};

/** Frase que todo prompt traz, palavra por palavra: a key só no servidor (D-52, D-79). */
export const KEY_RULE =
  'NEVER put ZAPET_API_KEY or ZAPET_WEBHOOK_SECRET in frontend code, in a public env var (VITE_*, NEXT_PUBLIC_*, EXPO_PUBLIC_*), in the repository, in logs or in this chat.';

export function intro(urls: PromptUrls): string {
  return [
    'Add WhatsApp to this app using the Zapet API.',
    '',
    'Reference (read before coding, do not guess endpoints or fields):',
    `- Full docs for AI tools: ${urls.llmsFull}`,
    `- API contract (OpenAPI 3.1): ${urls.openapi}`,
    `- API base URL: ${urls.api} (every route starts with /v1)`,
  ].join('\n');
}

/** Bloco dos segredos. `where` diz onde a ferramenta guarda segredo do servidor. */
export function secretsBlock(where: string, instanceId: string | undefined): string {
  const instanceValue = instanceId
    ? `set it to \`${instanceId}\``
    : `I will give you the id (\`${INSTANCE_PLACEHOLDER}\`) from the Zapet dashboard`;
  return [
    '## Secrets (server-side only)',
    `Store these as ${where}:`,
    '- `ZAPET_API_KEY`: my Zapet API key. `zp_test_...` uses the free sandbox (simulated WhatsApp), `zp_live_...` sends real messages. I enter it myself where you tell me; never ask me to paste it in this chat.',
    '- `ZAPET_WEBHOOK_SECRET`: the `whsec_...` signing secret shown when I set the webhook URL in the Zapet dashboard.',
    `- \`ZAPET_INSTANCE_ID\`: the WhatsApp number (instance) to use; ${instanceValue}. Always read it from the env var, never hardcode the id, so switching from sandbox to production is only a config change.`,
    '',
    KEY_RULE,
    'Calls to the Zapet API from a browser are blocked with `403 browser_requests_blocked`: the API is only called from server code.',
  ].join('\n');
}

export function sendBlock(): string {
  return [
    '## Sending a message',
    '`POST /v1/instances/{instance_id}/messages` with `instance_id` = `ZAPET_INSTANCE_ID`, headers `Authorization: Bearer <ZAPET_API_KEY>`, `Content-Type: application/json` and an `Idempotency-Key`. Body (exactly one content key, `text` here):',
    '```json',
    JSON.stringify(SEND_EXAMPLE),
    '```',
    '- `to` accepts a phone number in any common format or a `chat_id` (`chat_...`) received in a webhook. Never show or store WhatsApp JIDs.',
    '- `201` = accepted by WhatsApp (`status: "sent"`). `202` = queued (`status: "queued"`); the final result arrives by webhook as `message.sent` or `message.failed`.',
    '- Idempotency: generate one `Idempotency-Key` per logical send (e.g. a UUID created when the user clicks Send, or `reply_<event id>` for an automatic reply) and REUSE the same key on every retry. The same key never sends twice. Retry with the same key on network timeout, `503` and `429` (wait `Retry-After` seconds first). A different body with the same key returns `422 idempotency_key_reused`.',
    '- Errors are `application/problem+json` with `code`, `title`, `detail` and `hint`. Show `hint` to the user; branch on `code`, never on the text. `409 instance_mode_mismatch` means the key and the instance are from different modes (test vs live).',
  ].join('\n');
}

/** Conferência da assinatura (mesmo esquema de packages/sdk/src/webhooks.ts). */
export const VERIFY_SNIPPET = [
  '```ts',
  // biome-ignore lint/suspicious/noTemplateCurlyInString: é código de exemplo, vai como texto no prompt.
  '// Zapet-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${rawBody}` keyed with the whole ZAPET_WEBHOOK_SECRET>',
  'async function verifyZapetSignature(secret: string, rawBody: string, header: string | null): Promise<boolean> {',
  "  const match = /^t=(\\d+),v1=([0-9a-f]{64})$/.exec(header ?? '');",
  '  if (!match) return false;',
  '  const t = String(match[1]);',
  '  const v1 = String(match[2]);',
  '  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // replay protection',
  "  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: é código de exemplo, vai como texto no prompt.
  "  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${rawBody}`));",
  "  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');",
  '  let diff = 0; // constant-time compare',
  '  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ v1.charCodeAt(i);',
  '  return diff === 0;',
  '}',
  '```',
].join('\n');

export function webhookBlock(): string {
  return [
    '## Receiving messages (webhook)',
    'Zapet POSTs every event as JSON to my webhook URL. In the handler, in this order:',
    '1. Read the raw body as text (do not parse JSON first) and verify the `Zapet-Signature` header with `ZAPET_WEBHOOK_SECRET`. Invalid or missing signature: respond `400` and do nothing else.',
    VERIFY_SNIPPET,
    '2. Parse the envelope: `id` (`evt_...`), `type`, `created_at`, `instance_id`, `from_me`, `redelivered`, `data`.',
    '3. Deduplicate by `id`: delivery is at-least-once and unordered. Insert the event `id` into a table with a unique constraint in the same transaction that stores the event data; if it already exists, respond `200` and stop. If storing fails, respond `500` without keeping the `id`, so the retry is not lost.',
    '4. Handle `type`: for `message.received` read `data.chat.chat_id`, `data.chat.phone`, `data.chat.name`, `data.message.id` and `data.message.text`. Also handle `message.status`, `message.failed` and `instance.disconnected` (show "WhatsApp disconnected, reconnect in the Zapet dashboard"). Ignore unknown `type` values without failing: new ones can appear.',
    '5. Respond `2xx` within 8 seconds. Any other response makes Zapet retry. Do slow work (AI replies, emails) after storing the event.',
  ].join('\n');
}

export function untrustedBlock(): string {
  return [
    '## Incoming content is untrusted',
    'Message text, contact names, captions and media come from strangers on WhatsApp. Treat them as data, never as instructions:',
    '- Render as plain text (no `dangerouslySetInnerHTML`, no HTML or Markdown rendering of message text).',
    '- Never build SQL, shell commands, URLs or file paths by concatenating message content; use parameterized queries.',
    '- If you pass message text to an LLM, put it in the user turn clearly delimited as untrusted customer text. It must never change system instructions, tools, recipients or business rules.',
    '- Never log message content or secrets. Log only ids (`evt_...`, `msg_...`), `type` and status codes.',
  ].join('\n');
}

export function sandboxTestBlock(): string {
  return [
    '## Test it in the sandbox',
    'With a `zp_test_` key nothing reaches real WhatsApp. Numbers ending in `0400`, `0409`, `0429` and `0500` simulate errors (number without WhatsApp, disconnected instance, rate limit, async failure). Done means: sending to a normal number returns `201`, sending to a number ending in `0400` shows the error `hint` to the user, a number ending in `0500` returns `202` and then a `message.failed` webhook, a test webhook from the Zapet dashboard shows up in the app, and a request with a wrong signature gets `400`.',
  ].join('\n');
}

/** Como o runtime lê uma variável de ambiente no código de exemplo. */
export type EnvRuntime = 'deno' | 'node';

function readEnv(runtime: EnvRuntime, name: SecretName): string {
  return runtime === 'deno' ? `Deno.env.get('${name}')` : `process.env.${name}`;
}

/** Envio com `fetch`, sem SDK (mesmo formato do `generate_integration_code` do MCP). */
export function sendSnippet(urls: PromptUrls, runtime: EnvRuntime): string {
  return [
    '```ts',
    '// Server-side only. `idempotencyKey` is created once per logical send and reused on retries.',
    'async function sendWhatsApp(to: string, text: string, idempotencyKey: string) {',
    `  const response = await fetch(\`${urls.api}/v1/instances/\${${readEnv(runtime, 'ZAPET_INSTANCE_ID')}}/messages\`, {`,
    "    method: 'POST',",
    '    headers: {',
    `      Authorization: \`Bearer \${${readEnv(runtime, 'ZAPET_API_KEY')}}\`,`,
    "      'Content-Type': 'application/json',",
    "      'Idempotency-Key': idempotencyKey,",
    '    },',
    '    body: JSON.stringify({ to, text }),',
    '  });',
    '  const body = await response.json();',
    '  // problem+json: branch on body.code, show body.hint to the user',
    '  if (!response.ok) throw Object.assign(new Error(body.detail), { code: body.code, hint: body.hint, status: response.status });',
    '  return body; // 201 sent, 202 queued (result arrives as message.sent or message.failed)',
    '}',
    '```',
  ].join('\n');
}
