import { INGRESS_SECRET_HEADER } from '@zapet/provider';
import { describe, expect, it } from 'vitest';
import { createApp, INLINE_PAYLOAD_MAX_BYTES, WEBHOOK_PATH } from './app.js';
import { fakeCtx, harness, imageMessage, TEST_SECRET, textMessage } from './test/fakes.js';

type Harness = ReturnType<typeof harness>;

async function post(
  h: Harness,
  body: unknown,
  headers: Record<string, string> = { [INGRESS_SECRET_HEADER]: TEST_SECRET },
) {
  const app = createApp(h.deps);
  const { ctx, settle } = fakeCtx();
  const response = await app.fetch(
    new Request(`https://ingress.test${WEBHOOK_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    h.env,
    ctx,
  );
  await settle();
  return response;
}

/** Nenhuma linha de log pode carregar conteúdo, telefone, URL de mídia ou o segredo. */
function expectCleanLogs(h: Harness) {
  const text = JSON.stringify(h.logs);
  for (const forbidden of [TEST_SECRET, '5511999999999', 'Olá', 'storage.fornecedor', 'Maria']) {
    expect(text).not.toContain(forbidden);
  }
}

describe('POST /webhooks/whatsmiau', () => {
  it('evento do fornecedor vira evento Zapet na fila antes do 2xx', async () => {
    const h = harness();
    const response = await post(h, textMessage());

    expect(response.status).toBe(200);
    const { id } = (await response.json()) as { id: string };
    expect(h.events.sent).toEqual([
      {
        v: 1,
        id,
        received_at: '2026-12-10T12:00:00.000Z',
        source: 'whatsmiau',
        instance_ref: 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK',
        provider_event: 'messages.upsert',
        payload: textMessage(),
        media: [],
      },
    ]);
    expect(h.media.sent).toEqual([]);
    expect(h.activity).toEqual([
      { instanceRef: 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK', at: Date.UTC(2026, 11, 10, 12) },
    ]);
    expectCleanLogs(h);
  });

  it('API fora não perde evento: o ingress não depende dela e o evento fica na fila', async () => {
    // O ambiente do ingress não tem binding nem URL da API: nada para ela estar fora. O evento
    // é gravado na fila, que o segura (retenção) até o consumidor da API voltar.
    const h = harness();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new Error('API fora do ar'))) as typeof fetch;
    try {
      const responses = await Promise.all([
        post(h, textMessage()),
        post(h, textMessage({ event: 'messages.update' })),
        post(h, imageMessage()),
      ]);
      expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(h.events.sent.map((e) => e.provider_event).sort()).toEqual([
      'messages.update',
      'messages.upsert',
      'messages.upsert',
    ]);
    expect(Object.keys(h.env)).not.toContain('API');
  });

  it('fila fora do ar: nunca responde 2xx sem o evento gravado', async () => {
    const h = harness();
    h.events.failWith = new Error('Queue indisponível');
    const response = await post(h, textMessage());

    expect(response.status).toBe(500);
    expect(response.headers.get('Content-Type')).toBe('application/problem+json');
    const problem = (await response.json()) as Record<string, unknown>;
    expect(problem).toMatchObject({ code: 'internal_error', status: 500 });
    expect(problem.request_id).toMatch(/^req_[A-Za-z0-9]+$/);
    expect(h.captured).toHaveLength(1);
    expect(h.logs.some((l) => l.event === 'ingress_enqueue_failed')).toBe(true);
    expect(h.activity).toEqual([]);
    expectCleanLogs(h);
  });

  it('recusa sem o segredo ou com segredo errado, sem gravar nada', async () => {
    const h = harness();
    const missing = await post(h, textMessage(), {});
    const wrong = await post(h, textMessage(), { [INGRESS_SECRET_HEADER]: `${TEST_SECRET}x` });
    const prefix = await post(h, textMessage(), {
      [INGRESS_SECRET_HEADER]: TEST_SECRET.slice(0, 10),
    });

    for (const response of [missing, wrong, prefix]) {
      expect(response.status).toBe(401);
      expect(response.headers.get('Content-Type')).toBe('application/problem+json');
      const problem = (await response.json()) as Record<string, unknown>;
      expect(problem.code).toBe('invalid_api_key');
      expect(JSON.stringify(problem)).not.toContain(TEST_SECRET);
    }
    expect(h.events.sent).toEqual([]);
    expectCleanLogs(h);
  });

  it('sem segredo configurado, recusa tudo', async () => {
    const h = harness({ secret: undefined });
    const response = await post(h, textMessage(), { [INGRESS_SECRET_HEADER]: '' });
    expect(response.status).toBe(500);
    expect(h.events.sent).toEqual([]);
    expect(h.logs.map((l) => l.event)).toContain('ingress_not_configured');
  });

  it('JSON inválido e envelope sem instância viram problem+json', async () => {
    const h = harness();
    const bad = await post(h, '{"event": "messages.upsert", "data": "Olá');
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { code: string }).code).toBe('invalid_request');

    const noInstance = await post(h, { event: 'messages.upsert', data: {} });
    expect(noInstance.status).toBe(422);
    expect(((await noInstance.json()) as { code: string }).code).toBe('validation_failed');

    expect(h.events.sent).toEqual([]);
    expectCleanLogs(h);
  });

  it('mídia recebida: o evento anuncia a chave no R2 e a cópia vai para a fila de mídia', async () => {
    const h = harness();
    const response = await post(h, imageMessage());
    expect(response.status).toBe(200);

    const [event] = h.events.sent;
    const key = `inbound-media/zp_01JFAKEFAKEFAKEFAKEFAKEFAK/${event?.id}/0`;
    expect(event?.media).toEqual([{ index: 0, key, mime_type: 'image/jpeg' }]);
    expect(h.media.sent).toEqual([
      {
        v: 1,
        event_id: event?.id,
        instance_ref: 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK',
        index: 0,
        key,
        url: 'https://storage.fornecedor.example/media/3EB04B3C2E86.jpg',
        mime_type: 'image/jpeg',
      },
    ]);
    expectCleanLogs(h);
  });

  it('fila de mídia fora: o evento já salvo segue aceito', async () => {
    const h = harness();
    h.media.failWith = new Error('Queue indisponível');
    const response = await post(h, imageMessage());
    expect(response.status).toBe(200);
    expect(h.events.sent).toHaveLength(1);
    expect(h.logs.map((l) => l.event)).toContain('ingress_media_enqueue_failed');
    expect(h.captured).toHaveLength(1);
    expectCleanLogs(h);
  });

  it('corpo grande demais para a fila vai para o R2 e a mensagem leva só a chave', async () => {
    const h = harness();
    const contacts = Array.from({ length: 1500 }, (_, i) => ({
      remoteJid: `5511999${String(i).padStart(6, '0')}@s.whatsapp.net`,
      remoteLid: '',
      pushName: `Contato ${i} com um nome bem comprido para encher o corpo`,
      profilePicUrl: 'https://pps.whatsapp.net/v/t61/foto.jpg',
      instanceId: 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK',
    }));
    const body = {
      event: 'contacts.upsert',
      instance: 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK',
      data: contacts,
    };
    expect(JSON.stringify(body).length).toBeGreaterThan(INLINE_PAYLOAD_MAX_BYTES);

    const response = await post(h, body);
    expect(response.status).toBe(200);
    const [event] = h.events.sent;
    expect(event?.payload).toBeUndefined();
    const key = `ingress-payloads/zp_01JFAKEFAKEFAKEFAKEFAKEFAK/${event?.id}.json`;
    expect(event?.payload_key).toBe(key);
    const stored = h.bucket.objects.get(key);
    expect(JSON.parse(new TextDecoder().decode(stored?.bytes))).toEqual(body);
    expect(JSON.stringify(event).length).toBeLessThan(2048);
  });

  it('connection.update avisa o vigia de silêncio com o estado da conexão', async () => {
    const h = harness();
    await post(h, {
      event: 'connection.update',
      instance: 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK',
      data: { instance: 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK', state: 'close', statusReason: 408 },
    });
    expect(h.activity).toEqual([
      {
        instanceRef: 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK',
        at: Date.UTC(2026, 11, 10, 12),
        connection: 'close',
      },
    ]);
  });

  it('falha do vigia de silêncio não derruba a entrega', async () => {
    const h = harness();
    const deps = {
      ...h.deps,
      recordActivity: () => Promise.reject(new Error('DO fora')),
    };
    const response = await post({ ...h, deps }, textMessage());
    expect(response.status).toBe(200);
    expect(h.events.sent).toHaveLength(1);
    expect(h.logs.map((l) => l.event)).toContain('ingress_activity_failed');
  });
});

describe('outras rotas', () => {
  it('GET /health responde sem secret', async () => {
    const h = harness({ secret: undefined });
    const response = await createApp(h.deps).fetch(
      new Request('https://ingress.test/health'),
      h.env,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('rota desconhecida é 404 em problem+json', async () => {
    const h = harness();
    const response = await createApp(h.deps).fetch(new Request('https://ingress.test/x'), h.env);
    expect(response.status).toBe(404);
    expect(((await response.json()) as { code: string }).code).toBe('not_found');
  });
});
