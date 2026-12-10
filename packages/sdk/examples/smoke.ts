// Teste de fumaça do SDK publicado (dist/), igual em Node, Deno e Bun:
//   pnpm --filter zapet build
//   node examples/smoke.ts
//   bun examples/smoke.ts
//   deno run --allow-net --allow-env --config examples/deno.json examples/smoke.ts
// Sobe a API fake (fake-api.ts) num servidor HTTP nativo do runtime e chama pelo `fetch` real.
import { type WebhookEvent, Zapet, ZapetApiError, ZapetWebhookVerificationError } from 'zapet';
import {
  createFakeZapet,
  FAKE_API_KEY,
  FAKE_WEBHOOK_SECRET,
  messageReceivedEvent,
  serve,
  signLikeZapet,
} from './fake-api.ts';

function check(condition: unknown, label: string): void {
  if (!condition) throw new Error(`FALHOU: ${label}`);
  // biome-ignore lint/suspicious/noConsole: saída do teste de fumaça.
  console.log(`  ok  ${label}`);
}

function runtime(): string {
  const g = globalThis as {
    Deno?: { version: { deno: string } };
    Bun?: { version: string };
    process?: { version: string };
  };
  if (g.Deno) return `Deno ${g.Deno.version.deno}`;
  if (g.Bun) return `Bun ${g.Bun.version}`;
  return `Node ${g.process?.version}`;
}

/** Enum aberto (D-93.15): um `type` novo cai no `default` sem quebrar a compilação. */
function describe(event: WebhookEvent): string {
  switch (event.type) {
    case 'message.received':
      return 'mensagem recebida';
    case 'instance.disconnected':
      return 'instância desconectada';
    default:
      return `evento ${event.type}`;
  }
}

const fake = createFakeZapet();
const server = await serve(fake.handler);
// biome-ignore lint/suspicious/noConsole: saída do teste de fumaça.
console.log(`SDK zapet em ${runtime()} contra ${server.url}`);

try {
  const zapet = new Zapet({
    apiKey: FAKE_API_KEY,
    baseUrl: server.url,
    webhookSecret: FAKE_WEBHOOK_SECRET,
    retryDelayMs: 10,
  });

  const health = await zapet.health();
  check(health.status === 'ok', 'health() responde ok');

  const page = await zapet.instances.list({ limit: 2 });
  check(page.data.length === 2 && page.has_more, 'list({ limit: 2 }) traz 1 página com has_more');

  const all: string[] = [];
  for await (const inst of zapet.instances.list({ limit: 2 })) all.push(inst.id);
  check(
    all.join(',') === 'inst_5,inst_4,inst_3,inst_2,inst_1',
    `auto-paginação percorre as 3 páginas (${all.length} itens)`,
  );

  const a = await zapet.instances.create({ name: 'Loja' }, { idempotencyKey: 'smoke-create' });
  const b = await zapet.instances.create({ name: 'Loja' }, { idempotencyKey: 'smoke-create' });
  check(a.id === b.id, 'mesma Idempotency-Key devolve a mesma instância');

  const before = fake.calls.length;
  const msg = await zapet.messages.send('inst_5', { to: '11999999999', text: 'Oi!' });
  const attempts = fake.calls.slice(before);
  const keys = new Set(attempts.map((c) => c.idempotencyKey));
  check(msg.status === 'sent', 'messages.send() devolve a mensagem enviada');
  check(
    attempts.length === 2 && keys.size === 1 && [...keys][0]?.startsWith('sdk_'),
    'retry depois do 503 reusa a Idempotency-Key gerada pelo SDK',
  );

  await zapet.messages.send('inst_5', { to: '11999990000', text: 'de novo' }, { dedupe: false });
  check(fake.calls.at(-1)?.dedupe === 'off', 'dedupe: false manda Zapet-Dedupe: off');

  try {
    await zapet.messages.send('inst_5', { to: '11999990409', text: 'Oi!' });
    check(false, 'instância desconectada deveria lançar');
  } catch (error) {
    check(
      error instanceof ZapetApiError &&
        error.status === 409 &&
        error.code === 'instance_disconnected' &&
        error.hint !== null &&
        error.requestId?.startsWith('req_'),
      'erro problem+json vira ZapetApiError com code, hint e requestId',
    );
  }

  const body = JSON.stringify(messageReceivedEvent());
  const now = Math.floor(Date.now() / 1000);
  const signature = await signLikeZapet(FAKE_WEBHOOK_SECRET, body, now);
  const event = await zapet.webhooks.verify(
    new Request('https://exemplo.dev/webhook', {
      method: 'POST',
      headers: { 'Zapet-Signature': signature },
      body,
    }),
  );
  check(
    event.id === 'evt_2bN7xR' && describe(event) === 'mensagem recebida',
    'webhooks.verify(req) aceita assinatura válida',
  );

  const future = { ...messageReceivedEvent(), type: 'message.futuro' };
  const futureBody = JSON.stringify(future);
  const futureEvent = await zapet.webhooks.verify({
    payload: futureBody,
    signature: await signLikeZapet(FAKE_WEBHOOK_SECRET, futureBody, now),
  });
  check(
    describe(futureEvent) === 'evento message.futuro',
    'evento de tipo novo passa (enum aberto)',
  );

  const reasons: string[] = [];
  for (const [payload, sig] of [
    [`${body} `, signature],
    [body, await signLikeZapet(FAKE_WEBHOOK_SECRET, body, now - 301)],
    [body, null],
  ] as const) {
    try {
      await zapet.webhooks.verify({ payload, signature: sig });
    } catch (error) {
      if (error instanceof ZapetWebhookVerificationError) reasons.push(error.reason);
    }
  }
  check(
    reasons.join(',') === 'invalid_signature,timestamp_out_of_tolerance,missing_signature',
    'webhooks.verify recusa corpo alterado, replay e falta de assinatura',
  );

  // biome-ignore lint/suspicious/noConsole: saída do teste de fumaça.
  console.log(`PASSOU em ${runtime()}`);
} finally {
  await server.close();
}
