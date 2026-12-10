import { describe, expect, it } from 'vitest';
import type { MediaJob } from './ingress-event.js';
import {
  copyMedia,
  handleMediaBatch,
  MAX_MEDIA_BYTES,
  type MediaDeps,
  RETRY_MAX_SECONDS,
  retryDelaySeconds,
} from './media.js';
import { FakeBucket, fakeLogger, fakeReporter } from './test/fakes.js';

const job: MediaJob = {
  v: 1,
  event_id: 'ing_TESTE000000000000000000001',
  instance_ref: 'zp_01JFAKEFAKEFAKEFAKEFAKEFAK',
  index: 0,
  key: 'inbound-media/zp_01JFAKEFAKEFAKEFAKEFAKEFAK/ing_TESTE000000000000000000001/0',
  url: 'https://storage.fornecedor.example/media/3EB04B3C2E86.jpg',
  mime_type: 'image/jpeg',
};

function deps(responder: () => Response | Promise<Response>) {
  const { logger, logs } = fakeLogger();
  const { reporter, captured } = fakeReporter();
  let calls = 0;
  const d: MediaDeps = {
    fetch: (async () => {
      calls++;
      return responder();
    }) as typeof fetch,
    logger,
    reporter,
  };
  return { d, logs, captured, calls: () => calls };
}

function fakeMessage(body: MediaJob, attempts = 1) {
  const state = { acked: false, retried: null as null | { delaySeconds?: number } };
  const message = {
    id: 'm1',
    timestamp: new Date(),
    body,
    attempts,
    ack: () => {
      state.acked = true;
    },
    retry: (options?: { delaySeconds?: number }) => {
      state.retried = options ?? {};
    },
  };
  const batch = {
    queue: 'zapet-ingress-media',
    messages: [message],
    ackAll: () => {},
    retryAll: () => {},
  } as unknown as MessageBatch<MediaJob>;
  return { batch, state };
}

describe('copyMedia', () => {
  it('copia para a chave anunciada no evento, com o tipo da resposta', async () => {
    const bucket = new FakeBucket();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const { d } = deps(
      () =>
        new Response(bytes, {
          headers: { 'content-type': 'image/jpeg', 'content-length': '4' },
        }),
    );
    expect(await copyMedia(job, bucket, d)).toBe('copied');
    const stored = bucket.objects.get(job.key);
    expect(stored?.bytes).toEqual(bytes);
    expect(stored?.contentType).toBe('image/jpeg');
    expect(stored?.customMetadata).toEqual({
      ingress_id: job.event_id,
      instance_ref: job.instance_ref,
    });
  });

  it('é idempotente: se a cópia já existe, não baixa de novo', async () => {
    const bucket = new FakeBucket();
    await bucket.put(job.key, new ArrayBuffer(1));
    const { d, calls } = deps(() => new Response('x'));
    expect(await copyMedia(job, bucket, d)).toBe('exists');
    expect(calls()).toBe(0);
  });

  it('sem Content-Length, lê em memória até o teto', async () => {
    const bucket = new FakeBucket();
    const { d } = deps(() => new Response(new Blob([new Uint8Array(10)]).stream()));
    expect(await copyMedia(job, bucket, d)).toBe('copied');
    expect(bucket.objects.get(job.key)?.contentType).toBe('image/jpeg');
  });

  it('mídia acima de 100 MB não é copiada', async () => {
    const bucket = new FakeBucket();
    const { d } = deps(
      () => new Response('x', { headers: { 'content-length': String(MAX_MEDIA_BYTES + 1) } }),
    );
    expect(await copyMedia(job, bucket, d)).toBe('too_large');
    expect(bucket.objects.size).toBe(0);
  });

  it('404 do storage do fornecedor: não adianta tentar de novo', async () => {
    const { d } = deps(() => new Response(null, { status: 404 }));
    expect(await copyMedia(job, new FakeBucket(), d)).toBe('gone');
  });

  it('URL que não é https é recusada sem baixar', async () => {
    const { d, calls } = deps(() => new Response('x'));
    expect(await copyMedia({ ...job, url: 'http://10.0.0.1/x' }, new FakeBucket(), d)).toBe(
      'invalid',
    );
    expect(calls()).toBe(0);
  });
});

describe('handleMediaBatch', () => {
  it('ack depois de copiar', async () => {
    const { d } = deps(() => new Response('x', { headers: { 'content-length': '1' } }));
    const { batch, state } = fakeMessage(job);
    await handleMediaBatch(batch, new FakeBucket(), d);
    expect(state).toEqual({ acked: true, retried: null });
  });

  it('5xx do fornecedor volta para a fila com espera crescente, sem a URL no log', async () => {
    const { d, logs, captured } = deps(() => new Response(null, { status: 503 }));
    const { batch, state } = fakeMessage(job, 3);
    await handleMediaBatch(batch, new FakeBucket(), d);
    expect(state.acked).toBe(false);
    expect(state.retried).toEqual({ delaySeconds: 120 });
    expect(logs).toEqual([
      expect.objectContaining({ event: 'ingress_media_retry', status: 503, count: 3 }),
    ]);
    expect(JSON.stringify(logs)).not.toContain('storage.fornecedor');
    expect(captured).toEqual([]);
  });

  it('falha do R2 também volta para a fila', async () => {
    const bucket = new FakeBucket();
    bucket.failWith = new Error('R2 fora');
    const { d } = deps(() => new Response('x', { headers: { 'content-length': '1' } }));
    const { batch, state } = fakeMessage(job);
    await handleMediaBatch(batch, bucket, d);
    expect(state.retried).toEqual({ delaySeconds: 30 });
  });

  it('mídia que sumiu: ack com aviso no log', async () => {
    const { d, logs } = deps(() => new Response(null, { status: 410 }));
    const { batch, state } = fakeMessage(job);
    await handleMediaBatch(batch, new FakeBucket(), d);
    expect(state.acked).toBe(true);
    expect(logs.map((l) => l.event)).toEqual(['ingress_media_gone']);
  });
});

describe('retryDelaySeconds', () => {
  it('dobra a cada tentativa até o teto', () => {
    expect([1, 2, 3, 4].map(retryDelaySeconds)).toEqual([30, 60, 120, 240]);
    expect(retryDelaySeconds(50)).toBe(RETRY_MAX_SECONDS);
  });
});
