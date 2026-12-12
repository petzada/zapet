// Código de integração contextualizado para a stack (D-28): enviar mensagem e receber o webhook,
// com o id da instância já preenchido. A key nunca entra no código (D-52, D-94): sempre de uma
// variável de ambiente ou secret (`ZAPET_API_KEY`), e o segredo do webhook de outra
// (`ZAPET_WEBHOOK_SECRET`). Não chama o banco nem o fornecedor: é texto.

export const CODE_STACKS = ['nextjs', 'supabase', 'express', 'node'] as const;
export type CodeStack = (typeof CODE_STACKS)[number];
export const CODE_TASKS = ['send_message', 'receive_webhook'] as const;
export type CodeTask = (typeof CODE_TASKS)[number];

export interface GeneratedCode {
  readonly stack: CodeStack;
  readonly task: CodeTask;
  readonly filename: string;
  readonly language: 'typescript';
  readonly code: string;
  /** Variáveis de ambiente que o código lê. Valores nunca vão no código. */
  readonly env: readonly string[];
  /** Passos em pt-BR para quem cola o código. */
  readonly notes: readonly string[];
}

const API_BASE = 'https://api.zapet.dev';
const PLACEHOLDER_INSTANCE = 'inst_SUBSTITUA_PELO_ID';

/** Confere a assinatura `Zapet-Signature: t=<unix>,v1=<hex>` (HMAC-SHA256 de `t.corpo`). */
const VERIFY_FN = `async function verifyZapetSignature(secret: string, body: string, header: string | null): Promise<boolean> {
  const parts = Object.fromEntries((header ?? '').split(',').map((p) => p.split('=') as [string, string]));
  const t = Number(parts.t);
  if (!parts.v1 || !Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(\`\${t}.\${body}\`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hex.length !== parts.v1.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ parts.v1.charCodeAt(i);
  return diff === 0;
}`;

function sendFunction(instanceId: string, envRead: string): string {
  return `const ZAPET_INSTANCE_ID = '${instanceId}';

export async function sendWhatsApp(to: string, text: string) {
  const response = await fetch(\`${API_BASE}/v1/instances/\${ZAPET_INSTANCE_ID}/messages\`, {
    method: 'POST',
    headers: {
      Authorization: \`Bearer \${${envRead}}\`,
      'Content-Type': 'application/json',
      // Repetir com a mesma key não envia de novo (timeout, 503 ou 429).
      'Idempotency-Key': crypto.randomUUID(),
    },
    body: JSON.stringify({ to, text }),
  });
  if (!response.ok) {
    // Erros em problem+json: \`code\`, \`detail\` e \`hint\` dizem o que fazer.
    const problem = await response.json();
    throw new Error(\`Zapet: \${problem.code}: \${problem.detail}\`);
  }
  return response.json(); // 201 enviada ou 202 na fila (o resultado chega pelo webhook)
}`;
}

function receiveHandler(secretRead: string): string {
  return `  const body = await request.text(); // o corpo cru, antes de qualquer parse
  if (!(await verifyZapetSignature(${secretRead}, body, request.headers.get('Zapet-Signature')))) {
    return new Response('assinatura inválida', { status: 401 });
  }
  const event = JSON.parse(body);
  // Responda 2xx rápido; o Zapet tenta de novo em caso de erro (mesmo \`event.id\`: deduplique).
  switch (event.type) {
    case 'message.received':
      // event.data traz a mensagem recebida
      break;
    case 'instance.disconnected':
      break;
  }
  return new Response(null, { status: 204 });`;
}

export function generateCode(stack: CodeStack, task: CodeTask, instanceId?: string): GeneratedCode {
  const instance = instanceId ?? PLACEHOLDER_INSTANCE;
  const notes: string[] = [];
  if (!instanceId) {
    notes.push('Troque inst_SUBSTITUA_PELO_ID pelo id de uma instância (use list_instances).');
  }

  if (task === 'send_message') {
    const deno = stack === 'supabase';
    const envRead = deno ? "Deno.env.get('ZAPET_API_KEY')" : 'process.env.ZAPET_API_KEY';
    const fn = sendFunction(instance, envRead);
    const files: Record<CodeStack, { filename: string; code: string }> = {
      nextjs: {
        filename: 'app/api/whatsapp/send/route.ts',
        code: `${fn}

// Rota do servidor: a key nunca vai para o navegador.
export async function POST(request: Request) {
  const { to, text } = await request.json();
  return Response.json(await sendWhatsApp(to, text));
}`,
      },
      supabase: {
        filename: 'supabase/functions/zapet-send/index.ts',
        code: `${fn}

Deno.serve(async (request) => {
  const { to, text } = await request.json();
  return Response.json(await sendWhatsApp(to, text));
});`,
      },
      express: {
        filename: 'src/zapet.ts',
        code: `import express from 'express';

${fn}

const app = express();
app.post('/whatsapp/send', express.json(), async (req, res) => {
  res.json(await sendWhatsApp(req.body.to, req.body.text));
});
app.listen(3000);`,
      },
      node: { filename: 'zapet.ts', code: fn },
    };
    notes.push(
      deno
        ? 'Guarde a key como secret: supabase secrets set ZAPET_API_KEY=zp_test_...'
        : 'Guarde a key em ZAPET_API_KEY (.env, nunca no código nem no repositório).',
      'Use a key zp_test_ com instância de teste e zp_live_ com instância de produção.',
    );
    return { stack, task, language: 'typescript', env: ['ZAPET_API_KEY'], notes, ...files[stack] };
  }

  const deno = stack === 'supabase';
  const secretRead = deno
    ? "Deno.env.get('ZAPET_WEBHOOK_SECRET')!"
    : 'process.env.ZAPET_WEBHOOK_SECRET!';
  const handler = receiveHandler(secretRead);
  const files: Record<CodeStack, { filename: string; code: string }> = {
    nextjs: {
      filename: 'app/api/zapet/webhook/route.ts',
      code: `${VERIFY_FN}

export async function POST(request: Request) {
${handler}
}`,
    },
    supabase: {
      filename: 'supabase/functions/zapet-webhook/index.ts',
      code: `${VERIFY_FN}

Deno.serve(async (request) => {
${handler}
});`,
    },
    express: {
      filename: 'src/zapet-webhook.ts',
      code: `import express from 'express';

${VERIFY_FN}

const app = express();
// Corpo cru: a assinatura é do texto exato que chegou.
app.post('/zapet/webhook', express.text({ type: '*/*' }), async (req, res) => {
  const request = new Request('http://local', {
    method: 'POST',
    headers: req.headers as Record<string, string>,
    body: req.body,
  });
  const response = await (async () => {
${handler
  .split('\n')
  .map((line) => `  ${line}`)
  .join('\n')}
  })();
  res.status(response.status).end();
});
app.listen(3000);`,
    },
    node: {
      filename: 'zapet-webhook.ts',
      code: `${VERIFY_FN}

export async function handleZapetWebhook(request: Request): Promise<Response> {
${handler}
}`,
    },
  };
  notes.push(
    'Cadastre a URL pública desta rota com set_webhook e guarde o segredo devolvido em ZAPET_WEBHOOK_SECRET.',
    'Em desenvolvimento, npx zapet listen --forward localhost:3000/<rota> leva os eventos até a sua máquina.',
  );
  return {
    stack,
    task,
    language: 'typescript',
    env: ['ZAPET_WEBHOOK_SECRET'],
    notes,
    ...files[stack],
  };
}
