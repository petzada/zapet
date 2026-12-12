// Conteúdo do checklist por ferramenta (D-32): o prompt pronto, os trechos de código e os
// textos que mudam conforme a resposta do 1º acesso. Os prompts são em inglês, como no quadro
// (DESIGN.md: "prompt pronto para Lovable, em inglês"); a interface em volta é pt-BR.
// Quando o `@zapet/prompts` (F5) existir, os prompts passam a vir de lá.
import type { ToolId } from '../auth';
import { externalLinks } from '../shell';

/** Aparece no lugar do id enquanto a instância de teste não existe. */
export const INSTANCE_PLACEHOLDER = 'inst_...';

type Stack = 'supabase' | 'server' | 'n8n' | 'code';

interface ToolProfile {
  readonly name: string;
  readonly stack: Stack;
}

const TOOLS: Record<ToolId, ToolProfile> = {
  lovable: { name: 'Lovable', stack: 'supabase' },
  bolt: { name: 'Bolt', stack: 'supabase' },
  cursor: { name: 'Cursor', stack: 'server' },
  claude_code: { name: 'Claude Code', stack: 'server' },
  n8n: { name: 'n8n', stack: 'n8n' },
  own_code: { name: 'Código próprio', stack: 'code' },
};

/** Quem não respondeu as perguntas neste navegador vê o caminho do ICP (D-01). */
export const DEFAULT_TOOL: ToolId = 'lovable';

export interface Snippet {
  readonly id: string;
  /** Rótulo da aba. */
  readonly label: string;
  /** Texto do botão de copiar. */
  readonly copyLabel: string;
  readonly text: string;
  /** Prompt e passo a passo quebram linha; código rola de lado. */
  readonly wrap: boolean;
}

export interface ToolContent {
  readonly toolName: string;
  /** Linha sob "Enviar a 1ª mensagem" enquanto o passo espera a vez. */
  readonly sendHint: string;
  readonly sendIntro: string;
  readonly webhookIntro: string;
  readonly webhookPlaceholder: string;
  readonly guideTitle: string;
  readonly guideHint: string;
  sendSnippets(instanceId: string): readonly Snippet[];
  webhookSnippets(): readonly Snippet[];
  /**
   * Passo 5 (D-81): o prompt (ou o passo a passo) para trocar a key e o id de teste pelos de
   * produção. Nunca leva a key: ela vai direto para os segredos do app.
   */
  productionSnippets(change: ProductionChange): readonly Snippet[];
}

/** O que o passo 5 manda trocar no app. */
export interface ProductionChange {
  /** Id da instância de produção (`inst_...`), ou `INSTANCE_PLACEHOLDER` sem ela. */
  readonly instanceId: string;
  /** Se o webhook de produção já existe: aí o segredo dele também entra na troca. */
  readonly webhook: boolean;
}

const docsLine = (): string[] =>
  externalLinks.docs ? [`Docs: ${externalLinks.docs.replace(/\/+$/, '')}/llms.txt`] : [];

const lines = (...parts: (string | readonly string[])[]): string => parts.flat().join('\n');

function sendPrompt(stack: Stack, api: string, instanceId: string): string {
  const where =
    stack === 'supabase'
      ? '- Supabase Edge Function "zapet-send", called from the app'
      : '- A server-side route or action "zapet-send" (never client code)';
  const secrets = stack === 'supabase' ? 'Supabase secrets' : 'environment variables';
  return lines(
    'Add WhatsApp sending to this app with Zapet (WhatsApp API):',
    where,
    `- POST ${api}/v1/instances/${instanceId}/messages with JSON { "to": "<phone>", "text": "<message>" }`,
    `- Header "Authorization: Bearer <ZAPET_API_KEY>", key read from ${secrets}`,
    `- Keep the instance id in ZAPET_INSTANCE_ID (${instanceId}); never hardcode the key`,
    '- Never call Zapet from the browser: it answers 403 browser_requests_blocked',
    '- Add a simple form to send a test message to my own number',
    '- All UI text in Brazilian Portuguese (pt-BR).',
    docsLine(),
  );
}

function webhookPrompt(stack: Stack): string {
  const where =
    stack === 'supabase'
      ? '- Supabase Edge Function "zapet-webhook", verify_jwt = false'
      : '- A public server-side POST route "/api/zapet-webhook"';
  return lines(
    'Add a Zapet (WhatsApp API) webhook to this app:',
    where,
    '- Check it with zapet.webhooks.verify(req), secret in env',
    '- On message.received, save chat_id, name and text',
    '- All UI text in Brazilian Portuguese (pt-BR).',
    docsLine(),
  );
}

function productionPrompt(stack: Stack, change: ProductionChange): string {
  const where = stack === 'supabase' ? 'the Supabase secret' : 'the server environment variable';
  return lines(
    "Switch this app's Zapet integration to production:",
    `- Update ${where} ZAPET_API_KEY to the new zp_live_ key`,
    `- Update ZAPET_INSTANCE_ID to ${change.instanceId}`,
    change.webhook
      ? [
          `- Update ${where} ZAPET_WEBHOOK_SECRET to the new production webhook secret (whsec_...)`,
          `- Keep the old test webhook secret in ${where} ZAPET_WEBHOOK_SECRET_TEST: the same webhook URL now gets test events (signed with the test secret) and production events (signed with the production secret)`,
          '- In the webhook, read the raw body and accept the event if the Zapet-Signature verifies with either secret (zapet.webhooks.verify with { secret }); then use event.livemode (true = production, false = test) to tell them apart',
        ]
      : [],
    `- Do not hardcode ${change.webhook ? 'any of these values' : 'either value'} in the code`,
  );
}

const productionN8n = (change: ProductionChange): string =>
  lines(
    'Credencial Header Auth do Zapet',
    'Troque o valor por "Bearer " + a key zp_live_ nova',
    '',
    'Nó HTTP Request',
    `Troque o id da instância na URL por ${change.instanceId}`,
    change.webhook
      ? [
          '',
          'Nó Webhook',
          'Nada muda: o Zapet entrega os eventos de produção na mesma URL',
          'Os eventos de teste continuam chegando ali, assinados com o segredo de teste',
          'Se o fluxo confere a assinatura, aceite os dois segredos e separe pelo campo livemode',
          '(true = produção, false = teste)',
        ]
      : [],
  );

const productionEnv = (change: ProductionChange): string =>
  lines(
    '# Variáveis do servidor (nunca no navegador)',
    'ZAPET_API_KEY=zp_live_...        # a key de produção que você criou',
    `ZAPET_INSTANCE_ID=${change.instanceId}`,
    change.webhook
      ? [
          'ZAPET_WEBHOOK_SECRET=whsec_...       # o segredo do webhook de produção',
          'ZAPET_WEBHOOK_SECRET_TEST=whsec_...  # o de teste: a mesma URL recebe os dois modos',
          '# Confira a assinatura com um ou outro; event.livemode diz se é produção',
        ]
      : [],
  );

const sendJs = (instanceId: string): string =>
  lines(
    `await zapet.messages.send("${instanceId}", {`,
    '  to: "+55 11 99999-0000",',
    '  text: "Oi! Primeira mensagem pelo Zapet.",',
    '});',
  );

const sendCurl = (api: string, instanceId: string): string =>
  lines(
    `curl ${api}/v1/instances/${instanceId}/messages \\`,
    '  -H "Authorization: Bearer $ZAPET_API_KEY" \\',
    '  -H "Content-Type: application/json" \\',
    `  -d '{"to":"+5511999990000","text":"Oi! Primeira mensagem pelo Zapet."}'`,
  );

const webhookJs = (): string =>
  lines(
    'export async function POST(req) {',
    '  const event = await zapet.webhooks.verify(req);',
    '  if (event.type === "message.received") {',
    '    // guarde event.data.chat_id, o nome e o texto',
    '  }',
    '  return new Response(null, { status: 200 });',
    '}',
  );

const sendN8n = (api: string, instanceId: string): string =>
  lines(
    'Nó HTTP Request',
    'Method: POST',
    `URL: ${api}/v1/instances/${instanceId}/messages`,
    'Authentication: Header Auth, com "Authorization" = "Bearer " + sua key de teste',
    'Body (JSON): { "to": "+5511999990000", "text": "Oi! Primeira mensagem pelo Zapet." }',
  );

const webhookN8n = (): string =>
  lines(
    'Nó Webhook',
    'HTTP Method: POST',
    'Path: zapet',
    'Respond: Immediately (200)',
    'Depois ative o fluxo e copie a Production URL para o campo abaixo.',
  );

const code = (id: string, label: string, text: string): Snippet => ({
  id,
  label,
  copyLabel: 'Copiar código',
  text,
  wrap: false,
});

const walkthrough = (text: string): Snippet => ({
  id: 'n8n',
  label: 'Passo a passo p/ n8n',
  copyLabel: 'Copiar passos',
  text,
  wrap: true,
});

/**
 * `apiOrigin` é a origem pública da API que aparece nos trechos (a mesma `VITE_API_URL` que o
 * painel usa), para o domínio não ficar fixo no código.
 */
export function toolContent(tool: ToolId, apiOrigin: string): ToolContent {
  const { name, stack } = TOOLS[tool];
  const api = apiOrigin.replace(/\/+$/, '');

  if (stack === 'n8n') {
    return {
      toolName: name,
      sendHint: 'Com o passo a passo para n8n',
      sendIntro:
        'Crie um nó HTTP Request no n8n com os dados abaixo. A key de teste fica numa credencial, não no fluxo.',
      webhookIntro:
        'É o endereço que recebe as mensagens. Crie um nó Webhook no n8n e cole aqui a URL de produção dele.',
      webhookPlaceholder: 'https://<seu-n8n>/webhook/zapet',
      guideTitle: 'Guia para n8n',
      guideHint: 'Passo a passo com prints',
      sendSnippets: (instanceId) => [
        walkthrough(sendN8n(api, instanceId)),
        code('curl', 'curl', sendCurl(api, instanceId)),
      ],
      webhookSnippets: () => [walkthrough(webhookN8n())],
      productionSnippets: (change) => [walkthrough(productionN8n(change))],
    };
  }

  if (stack === 'code') {
    return {
      toolName: name,
      sendHint: 'Com o código pronto para copiar',
      sendIntro:
        'Chame a API do seu servidor. A key de teste fica em variável de ambiente, nunca no navegador.',
      webhookIntro:
        'É o endereço do seu app que recebe as mensagens. Crie a rota no seu servidor e cole a URL aqui.',
      webhookPlaceholder: 'https://seu-app.com.br/api/zapet-webhook',
      guideTitle: 'Guia de início rápido',
      guideHint: 'Do zero à 1ª mensagem',
      sendSnippets: (instanceId) => [
        code('js', 'JavaScript', sendJs(instanceId)),
        code('curl', 'curl', sendCurl(api, instanceId)),
      ],
      webhookSnippets: () => [code('js', 'JavaScript', webhookJs())],
      productionSnippets: (change) => [
        { ...code('env', 'Variáveis de ambiente', productionEnv(change)), copyLabel: 'Copiar' },
      ],
    };
  }

  const prompt = (text: string): Snippet => ({
    id: 'prompt',
    label: `Prompt p/ ${name}`,
    copyLabel: 'Copiar prompt',
    text,
    wrap: true,
  });
  return {
    toolName: name,
    sendHint: `Com o prompt pronto para ${name}`,
    sendIntro: `Cole o prompt no ${name} e ele escreve o envio. A key de teste fica nos segredos do app, nunca no navegador.`,
    webhookIntro: `É o endereço do seu app que recebe as mensagens. Cole o prompt no ${name} e ele cria.`,
    webhookPlaceholder:
      stack === 'supabase'
        ? 'https://<seu-projeto>.supabase.co/functions/v1/zapet-webhook'
        : 'https://seu-app.com.br/api/zapet-webhook',
    guideTitle: `Guia para ${name}`,
    guideHint: 'Passo a passo com prints',
    sendSnippets: (instanceId) => [
      prompt(sendPrompt(stack, api, instanceId)),
      code('js', 'JavaScript', sendJs(instanceId)),
      code('curl', 'curl', sendCurl(api, instanceId)),
    ],
    webhookSnippets: () => [prompt(webhookPrompt(stack)), code('js', 'JavaScript', webhookJs())],
    productionSnippets: (change) => [prompt(productionPrompt(stack, change))],
  };
}

/** Mesmo teto do servidor (`MAX_INSTANCE_NAME_LENGTH` em apps/api/src/instances/store.ts). */
export const MAX_INSTANCE_NAME_LENGTH = 100;

export function instanceNameProblem(value: string): string | null {
  const name = value.trim().replace(/\s+/g, ' ');
  if (!name) return 'Dê um nome para a instância, por exemplo "Atendimento da loja".';
  if ([...name].length > MAX_INSTANCE_NAME_LENGTH) {
    return `O nome pode ter até ${MAX_INSTANCE_NAME_LENGTH} caracteres.`;
  }
  return null;
}

export function webhookUrlProblem(value: string): string | null {
  const text = value.trim();
  if (!text) return 'Cole a URL do webhook que seu app criou.';
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return 'Essa URL não parece completa. Ela começa com https://.';
  }
  if (url.protocol !== 'https:') return 'A URL precisa começar com https://.';
  if (!url.hostname.includes('.')) {
    return 'Esse endereço só existe no seu computador. Use a URL pública do seu app.';
  }
  return null;
}
