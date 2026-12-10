// Roda a Edge Function de exemplo localmente, em Deno, contra a API fake:
//   deno run --allow-net --allow-env --config examples/deno.json examples/supabase/run-local.ts
// Sobe a função com Deno.serve (como o runtime do Supabase), manda um webhook assinado e
// confere que ela respondeu 200 e enviou a resposta pela API; depois manda um com assinatura
// errada e confere o 400.
import {
  createFakeZapet,
  FAKE_API_KEY,
  FAKE_WEBHOOK_SECRET,
  messageReceivedEvent,
  serve,
  signLikeZapet,
} from '../fake-api.ts';

function check(condition: unknown, label: string): void {
  if (!condition) throw new Error(`FALHOU: ${label}`);
  // biome-ignore lint/suspicious/noConsole: saída do teste local.
  console.log(`  ok  ${label}`);
}

const fake = createFakeZapet();
const api = await serve(fake.handler);
Deno.env.set('ZAPET_API_KEY', FAKE_API_KEY);
Deno.env.set('ZAPET_BASE_URL', api.url);
Deno.env.set('ZAPET_WEBHOOK_SECRET', FAKE_WEBHOOK_SECRET);
// Importa depois das env vars: a função lê os "secrets" ao carregar, como no Supabase.
const { handler } = await import('./functions/zapet-webhook/handler.ts');
const fn = Deno.serve({ port: 0, hostname: '127.0.0.1', onListen() {} }, handler);
const fnUrl = `http://127.0.0.1:${fn.addr.port}/functions/v1/zapet-webhook`;
// biome-ignore lint/suspicious/noConsole: saída do teste local.
console.log(`Edge Function zapet-webhook em Deno ${Deno.version.deno} (${fnUrl})`);

try {
  const body = JSON.stringify(messageReceivedEvent());
  const signature = await signLikeZapet(FAKE_WEBHOOK_SECRET, body, Math.floor(Date.now() / 1000));
  const ok = await fetch(fnUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Zapet-Signature': signature },
    body,
  });
  check(ok.status === 200 && (await ok.text()) === 'ok', 'webhook assinado responde 200');

  const sends = fake.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/messages'));
  const last = sends.at(-1);
  check(
    sends.length === 2 &&
      sends.every((c) => c.idempotencyKey === 'reply_evt_2bN7xR') &&
      (last?.body as { to?: string } | undefined)?.to === 'chat_8Tq1',
    'a função respondeu pelo SDK (retry após 503 com a mesma Idempotency-Key)',
  );

  const tampered = signature.replace(/.$/, (c) => (c === '0' ? '1' : '0'));
  const bad = await fetch(fnUrl, {
    method: 'POST',
    headers: { 'Zapet-Signature': tampered },
    body,
  });
  check(bad.status === 400, `assinatura errada responde 400 (${await bad.text()})`);

  // biome-ignore lint/suspicious/noConsole: saída do teste local.
  console.log('PASSOU: Supabase Edge Function de exemplo');
} finally {
  await fn.shutdown();
  await api.close();
}
