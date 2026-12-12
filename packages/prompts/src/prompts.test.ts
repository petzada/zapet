// Prova automatizada da F5-06: cada prompt e cada receita citam só rotas, headers, eventos, campos,
// `code` e tools do MCP que existem (a OpenAPI é a fonte da verdade), nenhum manda a key para o
// front, e todas as ferramentas e públicos estão presentes. O teste de ponta a ponta no Lovable,
// Bolt e Cursor reais fica no roteiro manual (ROTEIRO-TESTE-MANUAL.md).
import { createHmac } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { fileURLToPath } from 'node:url';
import { ERROR_CATALOG, MCP_SERVER_PATH } from '@zapet/contracts';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  AGENT_RECIPES,
  AUDIENCES,
  buildToolPrompt,
  buildToolPrompts,
  INTEGRATION_TOOLS,
  KEY_RULE,
  PROMPT_TOOLS,
  recipeCreateRequest,
  recipeExampleValues,
  recipeMcpPrompt,
  SECRET_NAMES,
} from './index.js';
import { SEND_EXAMPLE, VERIFY_SNIPPET } from './shared.js';

type Json = Record<string, unknown>;

const OPENAPI_PATH = fileURLToPath(new URL('../../contracts/openapi.yaml', import.meta.url));
const MCP_SOURCE_DIR = fileURLToPath(new URL('../../../apps/api/src/mcp/', import.meta.url));
const OPENAPI_TEXT = readFileSync(OPENAPI_PATH, 'utf8');
const doc = parse(OPENAPI_TEXT) as Json;
const components = doc.components as {
  schemas: Record<string, Json>;
  parameters: Record<string, Json>;
  headers: Record<string, Json>;
  examples: Record<string, { value: unknown }>;
};

// --- Fatos da OpenAPI -----------------------------------------------------------------------

const normalizePath = (path: string) => path.replace(/\{[^}]*\}/g, '{}').replace(/\/+$/, '');
const OPENAPI_PATHS = new Set(Object.keys(doc.paths as Json).map(normalizePath));

/** Headers de parâmetro e os de resposta (chaves de todo mapa `headers` da OpenAPI). */
const HEADERS = new Set([
  'Authorization',
  'Content-Type',
  ...Object.values(components.parameters)
    .filter((p) => p.in === 'header')
    .map((p) => String(p.name)),
]);
(function collectResponseHeaders(node: unknown): void {
  if (typeof node !== 'object' || node === null) return;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'headers' && typeof value === 'object' && value !== null) {
      for (const name of Object.keys(value)) HEADERS.add(name);
    }
    collectResponseHeaders(value);
  }
})(doc.paths);

const EVENT_TYPES = new Set(components.schemas.WebhookEventType?.enum as string[]);

/** Todo nome de propriedade, valor de enum e chave de exemplo da OpenAPI. */
const OPENAPI_NAMES = new Set<string>();
function collectNames(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      if (typeof item === 'string') OPENAPI_NAMES.add(item);
      collectNames(item);
    }
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  for (const [key, value] of Object.entries(node)) {
    OPENAPI_NAMES.add(key);
    if (key === 'enum' && Array.isArray(value)) for (const v of value) OPENAPI_NAMES.add(String(v));
    collectNames(value);
  }
}
collectNames(components.schemas);
collectNames(components.examples);
for (const parameter of Object.values(components.parameters))
  OPENAPI_NAMES.add(String(parameter.name));
// Campos citados nas descrições do contrato (ex.: o corpo que o Zapet manda ao `customer_api`).
for (const [, name] of OPENAPI_TEXT.matchAll(/["`]([a-z][a-z0-9_]*)["`]/g))
  OPENAPI_NAMES.add(name as string);

const MCP_SOURCE = readdirSync(MCP_SOURCE_DIR)
  .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
  .map((file) => readFileSync(`${MCP_SOURCE_DIR}${file}`, 'utf8'))
  .join('\n');
/** Tools registradas no servidor MCP (F5-03, F5-04, F8-07), lidas do código da API. */
const MCP_TOOLS = new Set(
  [...MCP_SOURCE.matchAll(/registerTool\(\s*'([a-z_]+)'/g)].map((m) => m[1] as string),
);
/** Argumentos (`nome: z...`) e campos de resultado (`third_party_content`) das tools do MCP. */
const MCP_NAMES = new Set([
  ...[...MCP_SOURCE.matchAll(/\b([a-z][a-z0-9_]*): z\b/g)].map((m) => m[1] as string),
  ...[...MCP_SOURCE.matchAll(/\b(third_party_content)\b/g)].map((m) => m[1] as string),
]);

/** Ferramentas que pedem `agent_integrations` (Agentes 3+), lidas do catálogo da API (F8-03). */
const CATALOG_SOURCE = readFileSync(
  fileURLToPath(new URL('../../../apps/api/src/agents/catalog.ts', import.meta.url)),
  'utf8',
);
const CATALOG_INTEGRATION_TOOLS = [
  ...CATALOG_SOURCE.matchAll(/^\s+([a-z_]+): 'agent_integrations',$/gm),
].map((m) => m[1] as string);
/** Esquema da assinatura que a API usa ao entregar (apps/api/src/webhooks/crypto.ts). */
const API_SIGN_SOURCE = readFileSync(
  fileURLToPath(new URL('../../../apps/api/src/webhooks/crypto.ts', import.meta.url)),
  'utf8',
);

const ERROR_STATUS = new Map(
  Object.entries(ERROR_CATALOG).map(([code, entry]) => [code, entry.status]),
);

/** Nomes que os prompts criam no projeto da pessoa (tabelas, colunas, valores locais). */
const LOCAL_NAMES = new Set([
  'zapet_events',
  'whatsapp_messages',
  'received_at',
  'contact_name',
  'direction',
  'body',
  'in',
  'out',
  'verify_jwt',
  'labels',
  'business_name',
  'offer',
  'clinic_name',
  'address',
  'product_name',
  'name',
  'instructions',
  'zapet',
  'fetch',
  'zp_test_',
]);

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({
  $id: 'https://prompts.zapet.local/schemas',
  $defs: JSON.parse(
    JSON.stringify(components.schemas).replaceAll('"#/components/schemas/', '"#/$defs/'),
  ),
});
function validate(schema: string, value: unknown): string[] {
  const fn = ajv.getSchema(`https://prompts.zapet.local/schemas#/$defs/${schema}`);
  if (!fn) throw new Error(`Schema ${schema} não existe na OpenAPI.`);
  return fn(value) ? [] : (fn.errors ?? []).map((e) => `${e.instancePath} ${e.message}`);
}

function exampleValue(name: string): unknown {
  return components.examples[name]?.value;
}

/** Tudo que o texto cita e não existe no contrato. Lista vazia = ok. */
function unknownReferences(text: string): string[] {
  const problems: string[] = [];
  const flat = text.replace(/\$\{[^}]*\}/g, '{x}');

  for (const [path] of flat.matchAll(/(?<!\w)\/v1\/[^\s`"'),]*/g)) {
    const clean = normalizePath(path.replace(/[.:]$/, ''));
    if (!OPENAPI_PATHS.has(clean)) problems.push(`rota ${path}`);
  }
  for (const [header] of text.matchAll(
    /\b(?:Zapet-[A-Z][A-Za-z-]*|Idempotency-Key|Retry-After|RateLimit-[A-Za-z]+)\b/g,
  )) {
    if (!HEADERS.has(header)) problems.push(`header ${header}`);
  }
  for (const [type] of text.matchAll(/(?<![\w.])(?:message|instance|group)\.[a-z_]+/g)) {
    if (!EVENT_TYPES.has(type)) problems.push(`evento ${type}`);
  }
  const received = exampleValue('WebhookMessageReceived') as Json;
  for (const [path] of text.matchAll(/(?<![\w.])data(?:\.[a-z_]+)+/g)) {
    let node: unknown = received;
    for (const part of path.split('.')) node = (node as Json | undefined)?.[part];
    if (node === undefined) problems.push(`campo ${path}`);
  }
  for (const [, status, code] of text.matchAll(/`([1-5]\d\d) ([a-z_]+)`/g)) {
    if (ERROR_STATUS.get(code as string) !== Number(status))
      problems.push(`erro ${status} ${code}`);
  }
  for (const [, name] of text.matchAll(/`([a-z][a-z0-9_]*)`/g)) {
    const id = name as string;
    const known =
      OPENAPI_NAMES.has(id) ||
      ERROR_STATUS.has(id) ||
      MCP_TOOLS.has(id) ||
      MCP_NAMES.has(id) ||
      LOCAL_NAMES.has(id);
    if (!known) problems.push(`nome \`${id}\``);
  }
  for (const [env] of text.matchAll(/\bZAPET_[A-Z_]+\b/g)) {
    if (!(SECRET_NAMES as readonly string[]).includes(env)) problems.push(`env ${env}`);
  }
  return problems;
}

/** Nomes de modelo de IA não aparecem (D-133: o plano Agência diz só "modelo de ponta"). */
const MODEL_NAMES = /\b(?:sonnet|opus|haiku|gpt-?\d|gemini|llama|mistral)\b|claude-\d/i;
/** Key, segredo ou dado pessoal real colado no texto. */
const SECRET_VALUES = /zp_(?:live|test)_[A-Za-z0-9]|whsec_[A-Za-z0-9]|[\w.+-]+@[\w-]+\.[a-z]{2,}/;
const PUBLIC_ENV = /(?:VITE|NEXT_PUBLIC|EXPO_PUBLIC|PUBLIC)_ZAPET|import\.meta\.env\.\w*ZAPET/;

// --- Prompts por ferramenta ------------------------------------------------------------------

describe('prompts por ferramenta (D-52)', () => {
  const INSTANCE = 'inst_Lc4n7R';
  const prompts = [...buildToolPrompts(), ...buildToolPrompts({ instanceId: INSTANCE })];

  it('o verificador de assinatura do prompt aceita o que a API assina e recusa o resto', async () => {
    // A API assina `${t}.${body}` com HMAC-SHA256 e manda `t=<unix>,v1=<hex>`.
    expect(API_SIGN_SOURCE).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: é o texto do código da API.
      'return `t=${timestampSeconds},v1=${await hmacHex(secret, `${timestampSeconds}.${body}`)}`;',
    );
    const ts = /```ts\n([\s\S]*?)```/.exec(VERIFY_SNIPPET)?.[1] ?? '';
    const strip = (nodeModule as unknown as { stripTypeScriptTypes: (code: string) => string })
      .stripTypeScriptTypes;
    const verify = new Function(`${strip(ts)}\nreturn verifyZapetSignature;`)() as (
      secret: string,
      rawBody: string,
      header: string | null,
    ) => Promise<boolean>;
    const secret = 'whsec_teste_assinatura';
    const body = '{"id":"evt_1","type":"message.received"}';
    const now = Math.floor(Date.now() / 1000);
    const sign = (t: number, payload = body, key = secret) =>
      `t=${t},v1=${createHmac('sha256', key).update(`${t}.${payload}`).digest('hex')}`;
    expect(await verify(secret, body, sign(now))).toBe(true);
    expect(await verify(secret, body, sign(now - 299))).toBe(true);
    expect(await verify(secret, body, sign(now - 400))).toBe(false);
    expect(await verify(secret, `${body} `, sign(now))).toBe(false);
    expect(await verify(secret, body, sign(now, body, 'whsec_outro'))).toBe(false);
    expect(await verify(secret, body, null)).toBe(false);
    expect(await verify(secret, body, sign(now).toUpperCase())).toBe(false);
  });

  it('tem as seis ferramentas, cada uma com prompt próprio', () => {
    expect(PROMPT_TOOLS).toEqual(['lovable', 'bolt', 'v0', 'cursor', 'claude_code', 'windsurf']);
    const texts = new Set(buildToolPrompts().map((p) => p.prompt));
    expect(texts.size).toBe(6);
  });

  it('a OpenAPI e o código do MCP foram lidos (o teste não passa vazio)', () => {
    expect(OPENAPI_PATHS.has('/v1/instances/{}/messages')).toBe(true);
    expect(HEADERS.has('Zapet-Signature')).toBe(true);
    expect(MCP_TOOLS.has('create_agent')).toBe(true);
    expect(MCP_TOOLS.has('set_webhook')).toBe(true);
  });

  it('o verificador pega rota, header, evento, campo, erro, tool e env que não existem', () => {
    const bogus =
      'Call `POST /v1/webhooks` with `Zapet-Foo`, handle `message.bogus` and `data.chat.jid`, ' +
      'catch `404 nope`, use `create_webhook` and ZAPET_SECRET_KEY.';
    expect(unknownReferences(bogus)).toEqual([
      'rota /v1/webhooks',
      'header Zapet-Foo',
      'evento message.bogus',
      'campo data.chat.jid',
      'erro 404 nope',
      'nome `create_webhook`',
      'env ZAPET_SECRET_KEY',
    ]);
  });

  it.each(prompts.map((p) => [p.tool, p.prompt.includes(INSTANCE), p] as const))(
    '%s (com id: %s) cita só rotas, headers, eventos, campos, erros e tools que existem',
    (_tool, _withId, { prompt }) => {
      expect(unknownReferences(prompt)).toEqual([]);
    },
  );

  it.each(prompts.map((p) => [p.tool, p] as const))(
    '%s guarda a key só no servidor e nunca no front',
    (_tool, { prompt, secrets }) => {
      expect(prompt).toContain(KEY_RULE);
      expect(prompt).toContain('browser_requests_blocked');
      expect(prompt).not.toMatch(PUBLIC_ENV);
      expect(prompt).not.toMatch(SECRET_VALUES);
      expect(secrets).toEqual(['ZAPET_API_KEY', 'ZAPET_WEBHOOK_SECRET', 'ZAPET_INSTANCE_ID']);
      // A key é lida do ambiente do servidor em todo trecho de código.
      for (const [line] of prompt.matchAll(/^.*Bearer \$\{.*$/gm)) {
        expect(line).toMatch(/Deno\.env\.get\('ZAPET_API_KEY'\)|process\.env\.ZAPET_API_KEY/);
      }
    },
  );

  it.each(prompts.map((p) => [p.tool, p] as const))(
    '%s confere a assinatura, deduplica, usa Idempotency-Key e trata a mensagem como não confiável',
    (_tool, { prompt }) => {
      expect(prompt).toContain('Zapet-Signature');
      expect(prompt).toMatch(/respond `400`/);
      expect(prompt).toMatch(/Deduplicate by `id`/);
      expect(prompt).toContain('Idempotency-Key');
      expect(prompt).toMatch(/REUSE the same key on every retry/);
      expect(prompt).toMatch(/untrusted/i);
      expect(prompt).toMatch(/never as instructions/);
    },
  );

  it('o id da instância vai em ZAPET_INSTANCE_ID e aparece só como valor do secret (D-93.5)', () => {
    for (const { prompt } of buildToolPrompts({ instanceId: INSTANCE })) {
      expect(prompt.split(INSTANCE)).toHaveLength(2);
      expect(prompt).toContain(`set it to \`${INSTANCE}\``);
      expect(prompt).not.toMatch(/\/v1\/instances\/inst_/);
    }
    for (const { prompt } of buildToolPrompts()) {
      expect(prompt).not.toMatch(/inst_[A-Za-z0-9]/);
      expect(prompt).toContain('ZAPET_INSTANCE_ID');
    }
  });

  it('Lovable e Bolt usam Supabase Edge Function com verify_jwt = false só no webhook (D-93.1)', () => {
    for (const tool of ['lovable', 'bolt'] as const) {
      const { prompt, architecture } = buildToolPrompt(tool);
      expect(architecture).toBe('supabase_edge_function');
      expect(prompt).toContain('[functions.zapet-webhook]\nverify_jwt = false');
      expect(prompt).toContain('https://<project-ref>.supabase.co/functions/v1/zapet-webhook');
      expect(prompt).toContain("Deno.env.get('ZAPET_INSTANCE_ID')");
      expect(prompt).toMatch(/Keep JWT verification ON/);
    }
    expect(buildToolPrompt('lovable').prompt).toMatch(/Do NOT use the Lovable preview/);
    expect(buildToolPrompt('lovable').prompt).toMatch(/`401` coming from Supabase/);
  });

  it('v0 usa rota de servidor do Next.js com server-only', () => {
    const { prompt, architecture } = buildToolPrompt('v0');
    expect(architecture).toBe('nextjs_route_handler');
    expect(prompt).toContain("import 'server-only'");
    expect(prompt).toContain('await request.text()');
    expect(prompt).toContain('process.env.ZAPET_INSTANCE_ID');
  });

  it('Cursor, Claude Code e Windsurf usam SDK, MCP e llms-full.txt', () => {
    const mcpUrl = `https://api.zapet.dev${MCP_SERVER_PATH}`;
    for (const tool of ['cursor', 'claude_code', 'windsurf'] as const) {
      const { prompt, architecture } = buildToolPrompt(tool);
      expect(architecture).toBe('sdk_mcp');
      expect(prompt).toContain(mcpUrl);
      expect(prompt).toContain('https://docs.zapet.dev/llms-full.txt');
      expect(prompt).toContain("from 'zapet'");
      expect(prompt).toContain('zapet.webhooks.verify(request)');
      expect(prompt).toContain('npx zapet listen --forward');
      expect(prompt).toMatch(/Ask me before calling `send_message`/);
    }
    expect(buildToolPrompt('cursor').prompt).toContain('.cursor/mcp.json');
    expect(buildToolPrompt('claude_code').prompt).toContain(
      `claude mcp add --transport http zapet ${mcpUrl}`,
    );
    expect(buildToolPrompt('windsurf').prompt).toContain('"serverUrl"');
  });

  it('todo prompt é em inglês', () => {
    for (const { prompt } of buildToolPrompts()) {
      expect(prompt).not.toMatch(/\b(?:você|não|mensagem|para o|segredo)\b|[ãõçê]/i);
    }
  });

  it('o corpo de envio do exemplo passa no schema MessageSendRequest', () => {
    expect(validate('MessageSendRequest', SEND_EXAMPLE)).toEqual([]);
    for (const { prompt } of buildToolPrompts()) {
      expect(prompt).toContain(JSON.stringify(SEND_EXAMPLE));
    }
  });

  it('os blocos JSON dos prompts são JSON válido', () => {
    for (const { prompt } of buildToolPrompts()) {
      for (const [, block] of prompt.matchAll(/```json\n([\s\S]*?)```/g)) {
        expect(() => JSON.parse(block as string)).not.toThrow();
      }
    }
  });

  it('nenhum prompt cita nome de modelo de IA', () => {
    for (const { prompt } of prompts) expect(prompt).not.toMatch(MODEL_NAMES);
  });

  it('o domínio troca todos os endereços e id inválido é recusado', () => {
    const { prompt } = buildToolPrompt('cursor', { domain: 'zapet.example' });
    expect(prompt).toContain('https://api.zapet.example/mcp');
    expect(prompt).toContain('https://docs.zapet.example/llms-full.txt');
    expect(prompt).not.toContain('zapet.dev');
    expect(() => buildToolPrompt('lovable', { instanceId: 'zp_test_abc' })).toThrow();
    expect(() => buildToolPrompt('lovable', { domain: 'nada' })).toThrow();
  });
});

// --- Receitas de agente por público ----------------------------------------------------------

describe('receitas de agente por público (D-132)', () => {
  it('tem agência, clínica, cobrança e dev', () => {
    expect(AUDIENCES).toEqual(['agency', 'clinic', 'collections', 'dev']);
    expect(Object.keys(AGENT_RECIPES)).toEqual([...AUDIENCES]);
  });

  it.each(AUDIENCES)(
    '%s vira um AgentCreateRequest válido (POST /v1/agents e create_agent)',
    (a) => {
      const body = recipeCreateRequest(a, 'inst_Lc4n7R', recipeExampleValues(a));
      expect(validate('AgentCreateRequest', body)).toEqual([]);
      expect(body.instructions).not.toContain('{{');
      expect(body.name).not.toContain('{{');
      expect(body.name?.length).toBeLessThanOrEqual(100);
      expect(body.instructions?.length).toBeLessThanOrEqual(20_000);
    },
  );

  it.each(AUDIENCES)('%s: integrações sugeridas passam no schema', (a) => {
    const recipe = AGENT_RECIPES[a];
    if (recipe.labels) expect(validate('AgentLabelsRequest', recipe.labels)).toEqual([]);
    if (recipe.customerApi) {
      const body = { url: 'https://api.exemplo.com.br/zapet', ...recipe.customerApi };
      expect(validate('AgentCustomerApiRequest', body)).toEqual([]);
      expect(recipe.tools).toContain('customer_api');
    }
    if (recipe.triggerExample) {
      const body = { to: '(11) 99999-0000', ...recipe.triggerExample };
      expect(validate('AgentStartRequest', body)).toEqual([]);
    }
    if (recipe.tools.includes('labels')) expect(recipe.labels).toBeDefined();
  });

  it('as ferramentas de integração são as mesmas do catálogo da API (D-135)', () => {
    expect(CATALOG_INTEGRATION_TOOLS.length).toBeGreaterThan(0);
    expect([...INTEGRATION_TOOLS].sort()).toEqual([...CATALOG_INTEGRATION_TOOLS].sort());
  });

  it.each(AUDIENCES)('%s: degrau mínimo bate com as ferramentas (D-135)', (a) => {
    const recipe = AGENT_RECIPES[a];
    const needsIntegrations = recipe.tools.some((t) => INTEGRATION_TOOLS.includes(t));
    expect(recipe.minimumPlan).toBe(needsIntegrations ? 'agents_3' : 'agents_1');
    expect(recipe.tools).toContain('handoff');
  });

  it('falta de valor ou campo desconhecido é erro', () => {
    expect(() => recipeCreateRequest('clinic', 'inst_Lc4n7R', {})).toThrow(/clinic_name/);
    expect(() =>
      recipeCreateRequest('clinic', 'inst_Lc4n7R', { clinic_name: ' ', address: 'x' }),
    ).toThrow();
  });

  it.each(AUDIENCES)('%s: roteiro do MCP cita só tools, rotas e campos que existem', (a) => {
    const prompt = recipeMcpPrompt(a);
    expect(unknownReferences(prompt)).toEqual([]);
    expect(prompt).toContain(`\`template\` = \`${AGENT_RECIPES[a].template}\``);
    expect(prompt).toMatch(/Only after I explicitly say yes, call `set_agent_enabled`/);
    expect(prompt).toContain('third_party_content');
    expect(prompt).not.toMatch(SECRET_VALUES);
  });

  it('nenhuma receita cita nome de modelo de IA, key ou dado pessoal', () => {
    for (const recipe of Object.values(AGENT_RECIPES)) {
      const text = JSON.stringify(recipe);
      expect(text).not.toMatch(MODEL_NAMES);
      expect(text).not.toMatch(SECRET_VALUES);
    }
  });

  it('a cobrança só fala primeiro por gatilho e nunca pressiona (D-138)', () => {
    const { instructions, triggerExample } = AGENT_RECIPES.collections;
    expect(triggerExample).toBeDefined();
    expect(instructions).toMatch(/só quando o sistema avisa/);
    expect(instructions).toMatch(/Nunca ameace/);
    expect(instructions).toMatch(/titular/);
  });
});
