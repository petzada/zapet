// Um prompt por ferramenta de IA (D-52), sempre em inglês, com a arquitetura certa para a stack:
// Lovable e Bolt → Supabase Edge Function + secret (D-93.1); v0 → rota de servidor do Next.js
// (ou Edge Function, se o projeto usa Supabase); Cursor, Claude Code e Windsurf → SDK + MCP +
// `llms-full.txt`. O id da instância vai em `ZAPET_INSTANCE_ID` (D-93.5) e a key nunca entra no
// prompt: a ferramenta pede para guardar como secret do servidor.
import {
  intro,
  SECRET_NAMES,
  type SecretName,
  sandboxTestBlock,
  secretsBlock,
  sendBlock,
  sendSnippet,
  untrustedBlock,
  webhookBlock,
} from './shared.js';
import { DEFAULT_DOMAIN, type PromptUrls, promptUrls } from './urls.js';

export const PROMPT_TOOLS = ['lovable', 'bolt', 'v0', 'cursor', 'claude_code', 'windsurf'] as const;
export type PromptTool = (typeof PROMPT_TOOLS)[number];

export const PROMPT_TOOL_LABELS: Readonly<Record<PromptTool, string>> = {
  lovable: 'Lovable',
  bolt: 'Bolt',
  v0: 'v0',
  cursor: 'Cursor',
  claude_code: 'Claude Code',
  windsurf: 'Windsurf',
};

/** Onde o código do Zapet roda em cada ferramenta. */
export type PromptArchitecture = 'supabase_edge_function' | 'nextjs_route_handler' | 'sdk_mcp';

export interface ToolPromptOptions {
  /** Id público da instância (`inst_...`), para dizer o valor de `ZAPET_INSTANCE_ID`. */
  instanceId?: string | undefined;
  /** Domínio do Zapet. Padrão: `zapet.dev`. */
  domain?: string | undefined;
}

export interface ToolPrompt {
  readonly tool: PromptTool;
  readonly label: string;
  readonly architecture: PromptArchitecture;
  /** Variáveis que a pessoa cria como secret do servidor. Os valores nunca vão no prompt. */
  readonly secrets: readonly SecretName[];
  /** O prompt, em inglês, pronto para colar na ferramenta. */
  readonly prompt: string;
}

const INSTANCE_ID_PATTERN = /^inst_[A-Za-z0-9]+$/;

const SUPABASE_WEBHOOK_URL = 'https://<project-ref>.supabase.co/functions/v1/zapet-webhook';

const SUPABASE_CONFIG = [
  '```toml',
  '# supabase/config.toml',
  '[functions.zapet-webhook]',
  'verify_jwt = false',
  '```',
].join('\n');

const SUPABASE_TABLES = [
  'Tables (RLS enabled on both; only the Edge Functions write, using the `SUPABASE_SERVICE_ROLE_KEY` that Supabase injects into Edge Functions):',
  '- `zapet_events`: `id text primary key`, `type text not null`, `received_at timestamptz not null default now()`. Used to deduplicate webhook events.',
  '- `whatsapp_messages`: `id text primary key` (the `msg_...` id), `chat_id text`, `phone text`, `contact_name text`, `direction text` (`in` or `out`), `body text`, `status text`, `created_at timestamptz`. Only the app admins can read it through an RLS policy (admin as defined in "What to build"); nobody can write from the browser.',
].join('\n');

const BUILD_LIST = [
  '## What to build',
  '1. A page for the app admins only: the list of received and sent WhatsApp messages (newest first) and a form with phone + text that sends a message through the server function.',
  '   Admin means a user marked as admin on the server (an admin role or an allowlist kept in the database), never just any logged-in user: if anyone can sign up, a plain login check would let strangers read customer messages and send WhatsApp messages from my number.',
  '2. The server code to send and to receive, as described below.',
  '3. On a failed send, show the `hint` from the API error to the user.',
].join('\n');

function supabaseArchitecture(urls: PromptUrls, platform: string): string {
  return [
    `## Architecture (${platform} + Supabase)`,
    'All Zapet calls run in Supabase Edge Functions (Deno). The React code never calls the Zapet API and never sees the key.',
    "- `zapet-send`: the app calls it with `supabase.functions.invoke('zapet-send', { body: { to, text, requestId } })`. Keep JWT verification ON for it (the default) and, inside the function, check that the caller is an admin before sending. `requestId` is a UUID created in the UI when the user clicks Send and reused if the same send is retried; use it as the `Idempotency-Key`. Store the sent message in `whatsapp_messages`.",
    '- `zapet-webhook`: the public endpoint Zapet calls. Turn JWT verification OFF only for this function:',
    SUPABASE_CONFIG,
    '  The `Zapet-Signature` check is what protects it, so it must run before anything else.',
    `  Its URL is \`${SUPABASE_WEBHOOK_URL}\`: that is the URL I paste in the Zapet dashboard (Webhooks). Do NOT use the ${platform} preview or published URL of the app: it serves the frontend and cannot receive webhooks. If the Zapet dashboard shows a \`401\` coming from Supabase, \`verify_jwt = false\` was not applied to \`zapet-webhook\`; redeploy it.`,
    SUPABASE_TABLES,
    '',
    'Sending from `zapet-send` (no SDK needed):',
    sendSnippet(urls, 'deno'),
  ].join('\n');
}

function lovable(urls: PromptUrls, instanceId: string | undefined): string {
  return [
    intro(urls),
    BUILD_LIST,
    secretsBlock(
      'Supabase Edge Function secrets (use Lovable\'s secure "Add secret" form, connected to Supabase)',
      instanceId,
    ),
    supabaseArchitecture(urls, 'Lovable'),
    sendBlock(),
    webhookBlock(),
    untrustedBlock(),
    sandboxTestBlock(),
  ].join('\n\n');
}

function bolt(urls: PromptUrls, instanceId: string | undefined): string {
  return [
    intro(urls),
    BUILD_LIST,
    secretsBlock(
      'Supabase Edge Function secrets (Supabase dashboard > Edge Functions > Secrets, or `supabase secrets set`). Do not put them in the project `.env`: this is a Vite app and every `VITE_` variable is shipped to the browser',
      instanceId,
    ),
    'Connect this project to Supabase (Bolt Supabase integration) before writing the server code.',
    supabaseArchitecture(urls, 'Bolt'),
    sendBlock(),
    webhookBlock(),
    untrustedBlock(),
    sandboxTestBlock(),
  ].join('\n\n');
}

function v0(urls: PromptUrls, instanceId: string | undefined): string {
  return [
    intro(urls),
    BUILD_LIST,
    secretsBlock(
      'server environment variables of the Vercel project (v0 project settings > Environment Variables), without the `NEXT_PUBLIC_` prefix',
      instanceId,
    ),
    [
      '## Architecture (Next.js App Router)',
      "- `lib/zapet.ts`: starts with `import 'server-only'` and holds the send function below. Only server code imports it.",
      '- `app/api/zapet/send/route.ts`: `POST` handler used by the form. Check first that the session user is an admin. The client sends `{ to, text, requestId }`, where `requestId` is a UUID created when the user clicks Send and reused on retry; use it as the `Idempotency-Key`.',
      '- `app/api/zapet/webhook/route.ts`: `POST` handler that Zapet calls at `https://<my-domain>/api/zapet/webhook`. Read the raw body with `await request.text()` before anything else, verify the signature, then parse.',
      '- Storage: use the database integration of this project (Supabase or Neon) for a `zapet_events` table (`id` primary key, for deduplication) and a `whatsapp_messages` table. If the project has no database yet, add one before building the webhook.',
      '- If this project already uses the Supabase integration, you may instead put the two handlers in Supabase Edge Functions `zapet-send` and `zapet-webhook`, with `verify_jwt = false` only for `zapet-webhook` in `supabase/config.toml` and the webhook URL `' +
        SUPABASE_WEBHOOK_URL +
        '`.',
      '',
      'Sending from `lib/zapet.ts` (no SDK needed):',
      sendSnippet(urls, 'node'),
    ].join('\n'),
    sendBlock(),
    webhookBlock(),
    untrustedBlock(),
    sandboxTestBlock(),
  ].join('\n\n');
}

/** Como ligar o MCP remoto em cada ferramenta de código. */
function mcpSetup(tool: 'cursor' | 'claude_code' | 'windsurf', urls: PromptUrls): string {
  switch (tool) {
    case 'cursor':
      return [
        'If it is not connected yet, add it to `.cursor/mcp.json` and authorize it in the browser when Cursor asks:',
        '```json',
        JSON.stringify({ mcpServers: { zapet: { url: urls.mcp } } }, null, 2),
        '```',
      ].join('\n');
    case 'claude_code':
      return [
        'If it is not connected yet, ask me to run this in my terminal and then `/mcp` to authorize it in the browser:',
        '```bash',
        `claude mcp add --transport http zapet ${urls.mcp}`,
        '```',
      ].join('\n');
    case 'windsurf':
      return [
        'If it is not connected yet, add it to `~/.codeium/windsurf/mcp_config.json` and authorize it in the browser when Windsurf asks:',
        '```json',
        JSON.stringify({ mcpServers: { zapet: { serverUrl: urls.mcp } } }, null, 2),
        '```',
      ].join('\n');
  }
}

function sdkSnippet(): string {
  return [
    '```ts',
    "import { Zapet, ZapetWebhookVerificationError } from 'zapet';",
    '',
    'const zapet = new Zapet(); // reads ZAPET_API_KEY and ZAPET_WEBHOOK_SECRET from the server environment',
    '',
    '// Send. The SDK sets an Idempotency-Key and retries 429/5xx with the same key.',
    '// Pass your own key when the same logical send can happen twice (double click, webhook redelivery).',
    'await zapet.messages.send(process.env.ZAPET_INSTANCE_ID!, { to, text }, { idempotencyKey });',
    '',
    '// Receive. verify() reads the raw body itself: do not call request.json() before it.',
    'try {',
    '  const event = await zapet.webhooks.verify(request);',
    '} catch (error) {',
    "  if (error instanceof ZapetWebhookVerificationError) return new Response('invalid signature', { status: 400 });",
    '  throw error;',
    '}',
    '```',
  ].join('\n');
}

function codeAgent(
  tool: 'cursor' | 'claude_code' | 'windsurf',
  urls: PromptUrls,
  instanceId: string | undefined,
): string {
  return [
    intro(urls),
    BUILD_LIST,
    [
      '## Tools for you',
      `1. The Zapet MCP server (remote, HTTP, OAuth in the browser, no API key in any config): \`${urls.mcp}\`.`,
      mcpSetup(tool, urls),
      '   Use it to inspect and configure: `get_context`, `list_instances`, `get_instance_status`, `set_webhook`, `send_test_webhook`, `list_webhook_deliveries` and `generate_integration_code`. Ask me before calling `send_message`: it sends a real message.',
      `2. The docs in plain text: ${urls.llmsFull}.`,
      '3. The official TypeScript SDK `zapet` (Node 20+, Deno, Bun, Edge and Supabase Edge Functions): `npm install zapet`, or `npm:zapet` in Deno. If the package cannot be installed, call the REST API with `fetch` exactly as described below.',
    ].join('\n'),
    secretsBlock(
      'server environment variables (`.env.local` or `.env` listed in `.gitignore` for development, and the hosting provider secrets in production)',
      instanceId,
    ),
    [
      '## Architecture',
      'Inspect the project first and follow its stack. Zapet calls live only in server code: an API route (for example `app/api/zapet/send/route.ts` and `app/api/zapet/webhook/route.ts` in Next.js, or Express routes) or, if the project uses Supabase, the Edge Functions `zapet-send` and `zapet-webhook` with `verify_jwt = false` only for `zapet-webhook` in `supabase/config.toml` and the webhook URL `' +
        SUPABASE_WEBHOOK_URL +
        '`.',
      'Persist a `zapet_events` table (event `id` as primary key, for deduplication) and the messages in the existing database.',
      '',
      sdkSnippet(),
      '',
      '## Local development',
      'Ask me to run `npx zapet login` and then `npx zapet listen --forward localhost:3000/api/zapet/webhook` (adjust the port and path). The CLI delivers signed events to the local server and prints the local `ZAPET_WEBHOOK_SECRET` to use while it runs.',
    ].join('\n'),
    sendBlock(),
    webhookBlock(),
    untrustedBlock(),
    sandboxTestBlock(),
  ].join('\n\n');
}

const ARCHITECTURES: Readonly<Record<PromptTool, PromptArchitecture>> = {
  lovable: 'supabase_edge_function',
  bolt: 'supabase_edge_function',
  v0: 'nextjs_route_handler',
  cursor: 'sdk_mcp',
  claude_code: 'sdk_mcp',
  windsurf: 'sdk_mcp',
};

/** Monta o prompt de uma ferramenta. */
export function buildToolPrompt(tool: PromptTool, options: ToolPromptOptions = {}): ToolPrompt {
  const { instanceId } = options;
  if (instanceId !== undefined && !INSTANCE_ID_PATTERN.test(instanceId)) {
    throw new Error('`instanceId` precisa ser o id de uma instância (`inst_...`).');
  }
  const urls = promptUrls(options.domain ?? DEFAULT_DOMAIN);
  const prompt =
    tool === 'lovable'
      ? lovable(urls, instanceId)
      : tool === 'bolt'
        ? bolt(urls, instanceId)
        : tool === 'v0'
          ? v0(urls, instanceId)
          : codeAgent(tool, urls, instanceId);
  return {
    tool,
    label: PROMPT_TOOL_LABELS[tool],
    architecture: ARCHITECTURES[tool],
    secrets: SECRET_NAMES,
    prompt: `${prompt}\n`,
  };
}

/** Todos os prompts, na ordem de `PROMPT_TOOLS`. */
export function buildToolPrompts(options: ToolPromptOptions = {}): ToolPrompt[] {
  return PROMPT_TOOLS.map((tool) => buildToolPrompt(tool, options));
}
