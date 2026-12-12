// "Pronto quando" da F3-07: testes de upload, de URL assinada expirada e de expurgo. App inteiro
// (Hono) contra o Postgres local (PGlite) na role da aplicação (RLS valendo), R2 em memória e o
// fornecedor falso no envio. Toda resposta é validada contra a OpenAPI.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IngressEvent, WebhookEvent } from '@zapet/contracts';
import { createDb, type Db } from '@zapet/db';
import type { OutgoingMessage, Provider, SendResult } from '@zapet/provider';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { INSTANCE_HEALTH_CRON, runScheduled } from '../cron/index.js';
import type { Env } from '../env.js';
import { processIngressEvent } from '../events/consumer.js';
import type { EventSink } from '../events/sink.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { createApiKey } from '../keys/store.js';
import { messagesRoutes } from '../messages/routes.js';
import { schema } from '../test/openapi.js';
import type { MediaBucket, MediaObject } from './config.js';
import { DAY_MS, MB } from './limits.js';
import { purgeExpiredMedia } from './purge.js';
import { signMediaToken, verifyMediaToken } from './signing.js';
import { registerReceivedMedia } from './store.js';

const BASE = 'http://localhost:8787';
const MEDIA_BASE = 'https://media.zapet.test';
const SECRET = 'segredo-de-teste-das-urls-de-midia-0123456789';
const LIVE = '/v1/_live/instances';
const HOUR = 60 * 60 * 1000;
const FIXTURES = fileURLToPath(
  new URL('../../../../packages/provider/src/testing/fixtures/whatsmiau/', import.meta.url).href,
);

interface MediaBody {
  id: string;
  type: string;
  source: 'upload' | 'received';
  instance_id?: string;
  mime_type: string | null;
  size_bytes: number | null;
  filename: string | null;
  url: string;
  url_expires_at: string;
  expires_at: string;
  created_at: string;
}

/** R2 em memória, com o pedaço da API que a mídia usa. */
class MemoryBucket implements MediaBucket {
  readonly objects = new Map<
    string,
    { bytes: Uint8Array; contentType?: string; custom?: Record<string, string> }
  >();

  async put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | Blob,
    options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> },
  ): Promise<void> {
    const bytes = new Uint8Array(await new Response(value as BodyInit).arrayBuffer());
    this.objects.set(key, {
      bytes,
      ...(options?.httpMetadata?.contentType && { contentType: options.httpMetadata.contentType }),
      ...(options?.customMetadata && { custom: options.customMetadata }),
    });
  }

  async get(key: string): Promise<MediaObject | null> {
    const object = this.objects.get(key);
    if (!object) return null;
    return {
      body: new Response(object.bytes).body as ReadableStream,
      size: object.bytes.byteLength,
      httpMetadata: object.contentType ? { contentType: object.contentType } : {},
      customMetadata: object.custom,
    };
  }

  async head(key: string): Promise<{ size: number } | null> {
    const object = this.objects.get(key);
    return object ? { size: object.bytes.byteLength } : null;
  }

  async delete(keys: string | string[]): Promise<void> {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
  }
}

interface Owner {
  tenantId: string;
  projectId: string;
}

interface Instance extends Owner {
  instanceId: string;
  publicId: string;
  ref: string;
}

/** `image` do `message.received` de uma entrega. */
function receivedImage(events: readonly WebhookEvent[]): Record<string, unknown> {
  const received = events.find((e) => e.type === 'message.received');
  const message = (received?.data.message ?? {}) as { image?: Record<string, unknown> };
  return message.image ?? {};
}

/** Mídia que o fornecedor receberia num envio. */
function mediaOf(message: OutgoingMessage | undefined): { url: string; mimeType?: string } {
  const content = (message?.content ?? {}) as { media?: { url: string; mimeType?: string } };
  return content.media ?? { url: '' };
}

function bytes(size: number, seed = 7): Uint8Array {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = (i * 31 + seed) % 256;
  return out;
}

function toBase64(data: Uint8Array): string {
  let binary = '';
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary);
}

describe('mídia: POST /v1/media, GET /v1/media/{id} e URL assinada (F3-07)', {
  timeout: 60_000,
}, () => {
  let local: LocalDatabase;
  let db: Db;
  let env: Env;
  const bucket = new MemoryBucket();
  /** Relógio da URL assinada (a validade do banco segue o `now()` dele). */
  let clock = Date.now();
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
    media: { now: () => clock },
  });
  // Envio de produção com o fornecedor falso: guarda o que ele receberia.
  const sentToProvider: OutgoingMessage[] = [];
  const provider = {
    name: 'fake',
    send: async (_ref: string, message: OutgoingMessage): Promise<SendResult> => {
      sentToProvider.push(message);
      return {
        providerMessageId: `P${sentToProvider.length}`,
        acceptedAt: new Date().toISOString(),
      };
    },
  } as unknown as Provider;
  app.route(LIVE, messagesRoutes({ live: { provider: () => provider } }));

  let ownerA: Owner;
  let ownerB: Owner;
  let liveKeyA: string;
  let testKeyA: string;
  let liveKeyB: string;
  let refCounter = 0;
  let ingressCounter = 0;

  const validateMedia = schema('Media');
  const validateProblem = schema('Problem');

  function request(key: string | null, path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (key) headers.set('Authorization', `Bearer ${key}`);
    return app.request(new Request(new URL(path, BASE), { ...init, headers }), undefined, env);
  }

  async function upload(
    key: string,
    file: Blob,
    filename: string,
    type?: string,
  ): Promise<Response> {
    const form = new FormData();
    form.set('file', file, filename);
    if (type !== undefined) form.set('type', type);
    return request(key, '/v1/media', { method: 'POST', body: form });
  }

  async function uploadOk(key: string, file: Blob, filename: string, type?: string) {
    const res = await upload(key, file, filename, type);
    const body = (await res.json()) as MediaBody;
    expect(res.status, JSON.stringify(body)).toBe(201);
    expect(validateMedia(body), JSON.stringify(validateMedia.errors)).toBe(true);
    return body;
  }

  async function getMedia(key: string, id: string): Promise<Response> {
    return request(key, `/v1/media/${id}`);
  }

  /** Baixa pela URL assinada (sem key), como o fornecedor ou o navegador. */
  async function download(url: string): Promise<Response> {
    expect(url.startsWith(`${MEDIA_BASE}/media/`)).toBe(true);
    const path = url.slice(MEDIA_BASE.length);
    return app.request(new Request(new URL(path, BASE)), undefined, env);
  }

  async function expectProblem(res: Response, status: number, code: string) {
    expect(res.status).toBe(status);
    expect(res.headers.get('Content-Type')).toContain('application/problem+json');
    const body = (await res.json()) as { code: string; detail: string };
    expect(validateProblem(body), JSON.stringify(validateProblem.errors)).toBe(true);
    expect(body.code).toBe(code);
    return body;
  }

  async function seedOwner(name: string): Promise<Owner> {
    const tenantId = crypto.randomUUID();
    return db.withTenant(tenantId, async (tx) => {
      await tx.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
      const [project] = await tx.query<{ id: string }>(
        'INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id',
        [tenantId, 'Projeto padrão'],
      );
      return { tenantId, projectId: String(project?.id) };
    });
  }

  async function newInstance(owner: Owner): Promise<Instance> {
    refCounter += 1;
    const ref = `zp_01JZMEDIA${String(refCounter).padStart(16, '0')}`;
    const instanceId = await db.withTenant(owner.tenantId, async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO instances (tenant_id, project_id, mode, name, provider_instance_name, status)
         VALUES ($1, $2, 'live', 'Loja', $3, 'connected') RETURNING id`,
        [owner.tenantId, owner.projectId, ref],
      );
      return String(row?.id);
    });
    return { ...owner, instanceId, publicId: toPublicId('inst', instanceId), ref };
  }

  /** Foto recebida pelo fornecedor, com a cópia no R2 anunciada pelo ingress. */
  async function receiveImage(instance: Instance, at: Date): Promise<WebhookEvent[]> {
    ingressCounter += 1;
    const id = `ing_MEDIA${String(ingressCounter).padStart(21, '0')}`;
    const text = readFileSync(join(FIXTURES, 'messages.upsert.image.json'), 'utf8');
    const payload = JSON.parse(text, (key, value) =>
      key === 'messageTimestamp' ? Math.floor(at.getTime() / 1000) : value,
    ) as Record<string, unknown>;
    const message: IngressEvent = {
      v: 1,
      id,
      received_at: at.toISOString(),
      source: 'whatsmiau',
      instance_ref: instance.ref,
      provider_event: 'messages.upsert',
      payload,
      media: [{ index: 0, key: `inbound-media/${instance.ref}/${id}/0`, mime_type: 'image/jpeg' }],
    };
    const events: WebhookEvent[] = [];
    const sink: EventSink = {
      deliver: async (_tx, _tenant, delivered) => {
        events.push(...delivered);
      },
    };
    const outcome = await processIngressEvent(
      { db, bucket: null, sink, logger: () => {} },
      message,
    );
    expect(outcome).toBe('processed');
    return events;
  }

  async function expireRow(owner: Owner, publicId: string): Promise<void> {
    await db.withTenant(owner.tenantId, (tx) =>
      tx.query(
        `UPDATE media SET created_at = now() - interval '2 days',
                          expires_at = now() - interval '1 minute'
          WHERE tenant_id = $1 AND id = $2`,
        [owner.tenantId, fromPublicId('med', publicId)],
      ),
    );
  }

  async function rowCount(owner: Owner, publicId: string): Promise<number> {
    const rows = await db.withTenant(owner.tenantId, (tx) =>
      tx.query('SELECT 1 FROM media WHERE tenant_id = $1 AND id = $2', [
        owner.tenantId,
        fromPublicId('med', publicId),
      ]),
    );
    return rows.length;
  }

  function keyOf(url: string): string {
    // O token não precisa do banco: a chave do R2 vem assinada dentro dele.
    const token = url.split('/media/')[1] ?? '';
    const payload = token.split('.')[0] ?? '';
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    return (JSON.parse(json) as { k: string }).k;
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 1 });
    env = {
      DATABASE_URL: local.url,
      MEDIA_BUCKET: bucket as unknown as R2Bucket,
      MEDIA_URL_SECRET: SECRET,
      MEDIA_BASE_URL: MEDIA_BASE,
    } as Env;
    ownerA = await seedOwner('Conta A');
    ownerB = await seedOwner('Conta B');
    liveKeyA = (await createApiKey(db, ownerA.tenantId, { mode: 'live' })).secret;
    testKeyA = (await createApiKey(db, ownerA.tenantId, { mode: 'test' })).secret;
    liveKeyB = (await createApiKey(db, ownerB.tenantId, { mode: 'live' })).secret;
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  describe('upload', () => {
    it('guarda o arquivo por 24 h e devolve o media_id com URL assinada que baixa o arquivo', async () => {
      clock = Date.now();
      const data = bytes(4096);
      const body = await uploadOk(
        liveKeyA,
        new Blob([data], { type: 'image/jpeg' }),
        'promo de dezembro.jpg',
      );
      expect(body).toMatchObject({
        type: 'image',
        source: 'upload',
        mime_type: 'image/jpeg',
        size_bytes: 4096,
        filename: 'promo de dezembro.jpg',
      });
      expect(body.id).toMatch(/^med_[A-Za-z0-9]{22}$/);
      expect(body.instance_id).toBeUndefined();
      const ttl = Date.parse(body.expires_at) - Date.parse(body.created_at);
      expect(Math.abs(ttl - 24 * HOUR)).toBeLessThan(5_000);
      expect(Date.parse(body.url_expires_at)).toBeLessThanOrEqual(Date.parse(body.expires_at));
      expect(bucket.objects.has(keyOf(body.url))).toBe(true);

      const file = await download(body.url);
      expect(file.status).toBe(200);
      expect(file.headers.get('Content-Type')).toBe('image/jpeg');
      expect(file.headers.get('Content-Length')).toBe('4096');
      expect(file.headers.get('Cache-Control')).toMatch(/^private, max-age=\d+$/);
      expect(file.headers.get('Content-Disposition')).toContain("filename*=UTF-8''promo%20de");
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(data);

      // A consulta devolve os mesmos dados e uma URL nova que também baixa.
      const res = await getMedia(liveKeyA, body.id);
      const again = (await res.json()) as MediaBody;
      expect(res.status).toBe(200);
      expect(validateMedia(again), JSON.stringify(validateMedia.errors)).toBe(true);
      expect(again).toMatchObject({ id: body.id, size_bytes: 4096, expires_at: body.expires_at });
      expect((await download(again.url)).status).toBe(200);
    });

    it('16 MB para foto, vídeo e áudio; 100 MB para documento (D-129)', async () => {
      const big = new Blob([bytes(16 * MB + 1)], { type: 'image/png' });
      const tooBig = await expectProblem(
        await upload(liveKeyA, big, 'grande.png'),
        422,
        'validation_failed',
      );
      expect(tooBig.detail).toContain('16 MB');
      await expectProblem(
        await upload(liveKeyA, new Blob([bytes(16 * MB + 1)], { type: 'audio/ogg' }), 'a.ogg'),
        422,
        'validation_failed',
      );
      // O mesmo tamanho como documento passa (teto de 100 MB).
      const doc = await uploadOk(liveKeyA, big, 'grande.png', 'document');
      expect(doc).toMatchObject({ type: 'document', size_bytes: 16 * MB + 1 });
      // Sem `type`, o tipo sai do Content-Type; o que não é imagem, vídeo ou áudio é documento.
      const pdf = await uploadOk(
        liveKeyA,
        new Blob([bytes(10)], { type: 'application/pdf' }),
        'boleto.pdf',
      );
      expect(pdf.type).toBe('document');
      // Corpo declarado acima de 100 MB é recusado antes de ler.
      await expectProblem(
        await request(liveKeyA, '/v1/media', {
          method: 'POST',
          headers: {
            'Content-Type': 'multipart/form-data; boundary=x',
            'Content-Length': String(101 * MB),
          },
          body: '--x--',
        }),
        422,
        'validation_failed',
      );
    });

    it('recusa corpo que não é multipart, arquivo ausente ou vazio e tipo desconhecido', async () => {
      await expectProblem(
        await request(liveKeyA, '/v1/media', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }),
        400,
        'invalid_request',
      );
      const form = new FormData();
      form.set('type', 'image');
      await expectProblem(
        await request(liveKeyA, '/v1/media', { method: 'POST', body: form }),
        422,
        'validation_failed',
      );
      await expectProblem(
        await upload(liveKeyA, new Blob([], { type: 'image/png' }), 'vazio.png'),
        422,
        'validation_failed',
      );
      await expectProblem(
        await upload(liveKeyA, new Blob([bytes(5)], { type: 'image/png' }), 'x.png', 'gif'),
        422,
        'validation_failed',
      );
    });

    it('sem key: 401; o tenant B, outro modo e id malformado não enxergam a mídia (404)', async () => {
      const mine = await uploadOk(liveKeyA, new Blob([bytes(8)], { type: 'image/png' }), 'a.png');
      await expectProblem(
        await upload('zp_live_invalida', new Blob([bytes(8)]), 'a.bin'),
        401,
        'invalid_api_key',
      );
      await expectProblem(await getMedia(liveKeyB, mine.id), 404, 'not_found');
      await expectProblem(await getMedia(testKeyA, mine.id), 404, 'not_found');
      await expectProblem(await getMedia(liveKeyA, 'med_naoexiste'), 404, 'not_found');
      await expectProblem(
        await getMedia(liveKeyA, toPublicId('inst', ownerA.projectId)),
        404,
        'not_found',
      );
    });

    it('sem o R2 ou o segredo configurados, /v1/media não existe (404)', async () => {
      const bare = { DATABASE_URL: local.url } as Env;
      const form = new FormData();
      form.set('file', new Blob([bytes(4)]), 'a.bin');
      const res = await app.request(
        new Request(new URL('/v1/media', BASE), {
          method: 'POST',
          body: form,
          headers: { Authorization: `Bearer ${liveKeyA}` },
        }),
        undefined,
        bare,
      );
      await expectProblem(res, 404, 'not_found');
    });
  });

  describe('URL assinada', () => {
    it('expirada não baixa; o GET /v1/media/{id} dá uma nova enquanto a mídia está no prazo', async () => {
      clock = Date.now();
      const body = await uploadOk(liveKeyA, new Blob([bytes(64)], { type: 'video/mp4' }), 'v.mp4');
      expect((await download(body.url)).status).toBe(200);

      // 1 s depois da validade da URL (24 h): 404, dizendo que expirou.
      clock = Date.parse(body.url_expires_at) + 1_000;
      const expired = await expectProblem(await download(body.url), 404, 'not_found');
      expect(expired.detail).toContain('expirou');

      // A validade nunca passa do prazo da mídia: a URL nova também para em `expires_at`.
      clock = Date.now() + 20 * HOUR;
      const fresh = (await (await getMedia(liveKeyA, body.id)).json()) as MediaBody;
      expect(Date.parse(fresh.url_expires_at)).toBeLessThanOrEqual(Date.parse(fresh.expires_at));
      expect(Date.parse(fresh.url_expires_at)).toBeLessThan(clock + 5 * HOUR);
      expect((await download(fresh.url)).status).toBe(200);
      clock = Date.now();
    });

    it('token adulterado ou assinado com outro segredo não baixa', async () => {
      const body = await uploadOk(liveKeyA, new Blob([bytes(16)], { type: 'image/png' }), 'p.png');
      const [payload, signature] = (body.url.split('/media/')[1] ?? '').split('.');
      // Troca a chave do R2 dentro do token mantendo a assinatura: recusado.
      const forged = btoa(
        JSON.stringify({ m: 'x', k: `uploads/${ownerB.tenantId}/x`, e: 9_999_999_999 }),
      ).replace(/=+$/, '');
      await expectProblem(
        await download(`${MEDIA_BASE}/media/${forged}.${signature}`),
        404,
        'not_found',
      );
      await expectProblem(await download(`${MEDIA_BASE}/media/${payload}.AAAA`), 404, 'not_found');
      const other = await signMediaToken('outro-segredo-qualquer-com-32-caracteres!', {
        mediaId: 'x',
        key: keyOf(body.url),
        expiresAt: Date.now() + HOUR,
      });
      await expectProblem(await download(`${MEDIA_BASE}/media/${other}`), 404, 'not_found');
    });

    it('verifyMediaToken: válido, expirado e malformado', async () => {
      const token = await signMediaToken(SECRET, { mediaId: 'm', key: 'k', expiresAt: 2_000_000 });
      expect(await verifyMediaToken(SECRET, token, 1_000_000)).toEqual({
        ok: true,
        token: { mediaId: 'm', key: 'k', expiresAt: 2_000_000 },
      });
      expect(await verifyMediaToken(SECRET, token, 2_000_000)).toEqual({
        ok: false,
        reason: 'expired',
      });
      expect(await verifyMediaToken(SECRET, 'sem-ponto', 0)).toEqual({
        ok: false,
        reason: 'invalid',
      });
    });
  });

  describe('mídia recebida (D-140)', () => {
    it('vira media_id no evento e na Inbox, retida 7 dias, com URL assinada pelo GET', async () => {
      const instance = await newInstance(ownerA);
      const at = new Date(Date.now() - 2 * HOUR);
      const events = await receiveImage(instance, at);
      const image = receivedImage(events);
      expect(image).toMatchObject({ mime_type: 'image/jpeg', caption: 'Foto do produto' });
      const mediaId = String(image.media_id);
      expect(mediaId).toMatch(/^med_/);

      // Reprocessar a mesma entrega (at-least-once) dá o mesmo id, sem linha nova.
      const res = await getMedia(liveKeyA, mediaId);
      const body = (await res.json()) as MediaBody;
      expect(res.status, JSON.stringify(body)).toBe(200);
      expect(validateMedia(body), JSON.stringify(validateMedia.errors)).toBe(true);
      expect(body).toMatchObject({
        id: mediaId,
        type: 'image',
        source: 'received',
        instance_id: instance.publicId,
        mime_type: 'image/jpeg',
        // A cópia do ingress ainda não chegou ao R2.
        size_bytes: null,
      });
      const createdAt = Math.floor(at.getTime() / 1000) * 1000;
      expect(Date.parse(body.expires_at)).toBe(createdAt + 7 * DAY_MS);
      expect((await download(body.url)).status).toBe(404);

      // Cópia pronta: tamanho e download.
      const data = bytes(2048, 3);
      await bucket.put(keyOf(body.url), data, { httpMetadata: { contentType: 'image/jpeg' } });
      const ready = (await (await getMedia(liveKeyA, mediaId)).json()) as MediaBody;
      expect(ready.size_bytes).toBe(2048);
      const file = await download(ready.url);
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(data);

      // Na Inbox, a mensagem guarda o `media_id` (a URL é pedida na hora pelo GET).
      const list = await request(liveKeyA, `/v1/instances/${instance.publicId}/messages`);
      const page = (await list.json()) as { data: { image?: { media_id?: string } }[] };
      expect(page.data[0]?.image?.media_id).toBe(mediaId);

      // Outra conta não alcança a mídia recebida.
      await expectProblem(await getMedia(liveKeyB, mediaId), 404, 'not_found');
    });

    it('o prazo é parâmetro da instância (30 e 90 dias) e mídia já fora dele não ganha id', async () => {
      const instance = await newInstance(ownerA);
      const scope = { ...instance, mode: 'live' as const };
      const at = new Date(Date.now() - 10 * DAY_MS);
      const register = (key: string, retentionDays?: number) =>
        db.withTenant(instance.tenantId, (tx) =>
          registerReceivedMedia(tx, scope, {
            key,
            kind: 'audio',
            mimeType: 'audio/ogg',
            filename: null,
            receivedAt: at.toISOString(),
            ...(retentionDays !== undefined && { retentionDays }),
          }),
        );
      // 10 dias atrás: fora dos 7 dias de base, dentro de 30 e de 90.
      expect(await register(`inbound-media/${instance.ref}/a/0`)).toBeNull();
      const id30 = await register(`inbound-media/${instance.ref}/b/0`, 30);
      const id90 = await register(`inbound-media/${instance.ref}/c/0`, 90);
      const m30 = (await (await getMedia(liveKeyA, String(id30))).json()) as MediaBody;
      const m90 = (await (await getMedia(liveKeyA, String(id90))).json()) as MediaBody;
      expect(Date.parse(m30.expires_at)).toBe(at.getTime() + 30 * DAY_MS);
      expect(Date.parse(m90.expires_at)).toBe(at.getTime() + 90 * DAY_MS);
      // Idempotente: a mesma chave dá o mesmo id.
      expect(await register(`inbound-media/${instance.ref}/b/0`, 30)).toBe(id30);

      // Mensagem velha recebida pelo fornecedor: sem `media_id` (já sairia no expurgo).
      const old = await newInstance(ownerA);
      const events = await receiveImage(old, new Date(Date.now() - 8 * DAY_MS));
      expect(receivedImage(events)).not.toHaveProperty('media_id');
    });
  });

  describe('envio por media_id e base64 (D-23)', () => {
    async function liveSend(key: string, instance: Instance, body: object): Promise<Response> {
      return request(key, `${LIVE}/${instance.publicId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    }

    it('media_id vira URL assinada que o fornecedor baixa', async () => {
      clock = Date.now();
      const instance = await newInstance(ownerA);
      const data = bytes(300, 11);
      const media = await uploadOk(liveKeyA, new Blob([data], { type: 'image/png' }), 'p.png');
      const res = await liveSend(liveKeyA, instance, {
        to: '11 95555-4444',
        image: { media_id: media.id, caption: 'Promoção' },
      });
      expect(res.status, await res.clone().text()).toBe(201);
      const sent = sentToProvider.at(-1);
      expect(sent?.content).toMatchObject({ type: 'image', caption: 'Promoção' });
      const source = mediaOf(sent);
      expect(source.mimeType).toBe('image/png');
      const file = await download(source.url);
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(data);
    });

    it('base64 (data URL ou com mime_type) vira upload de 24 h e URL assinada', async () => {
      const instance = await newInstance(ownerA);
      const data = bytes(1000, 5);
      const before = bucket.objects.size;
      const res = await liveSend(liveKeyA, instance, {
        to: '11 95555-4444',
        document: {
          base64: `data:application/pdf;base64,${toBase64(data)}`,
          filename: 'boleto.pdf',
        },
      });
      expect(res.status, await res.clone().text()).toBe(201);
      expect(bucket.objects.size).toBe(before + 1);
      const source = mediaOf(sentToProvider.at(-1));
      const file = await download(source.url);
      expect(file.headers.get('Content-Type')).toBe('application/pdf');
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(data);

      const res2 = await liveSend(liveKeyA, instance, {
        to: '11 95555-4444',
        audio: { base64: toBase64(bytes(10)), mime_type: 'audio/ogg', voice: true },
      });
      expect(res2.status, await res2.clone().text()).toBe(201);
      expect(sentToProvider.at(-1)?.content).toMatchObject({ type: 'audio', voice: true });
    });

    it('recusa origem dupla, base64 sem tipo ou inválido, grande demais e media_id alheio', async () => {
      const instance = await newInstance(ownerA);
      const before = sentToProvider.length;
      const media = await uploadOk(liveKeyA, new Blob([bytes(8)], { type: 'image/png' }), 'p.png');
      const cases: [object, number, string][] = [
        [
          { image: { url: 'https://exemplo.com/a.png', media_id: media.id } },
          422,
          'validation_failed',
        ],
        [{ image: { caption: 'sem origem' } }, 422, 'validation_failed'],
        [{ image: { base64: toBase64(bytes(8)) } }, 422, 'validation_failed'],
        [{ image: { base64: 'não é base64!', mime_type: 'image/png' } }, 422, 'validation_failed'],
        [{ image: { media_id: 'med_naoexiste' } }, 404, 'not_found'],
      ];
      for (const [body, status, code] of cases) {
        await expectProblem(
          await liveSend(liveKeyA, instance, { to: '11 95555-4444', ...body }),
          status,
          code,
        );
      }
      // Base64 acima de 16 MB numa imagem: recusado antes de decodificar.
      const huge = 'A'.repeat(Math.ceil((16 * MB + 3) / 3) * 4);
      await expectProblem(
        await liveSend(liveKeyA, instance, {
          to: '11 95555-4444',
          image: { base64: huge, mime_type: 'image/png' },
        }),
        422,
        'validation_failed',
      );
      // Documento de 17 MB guardado não vai como imagem (limite do tipo da mensagem).
      const doc = await uploadOk(
        liveKeyA,
        new Blob([bytes(17 * MB)], { type: 'image/png' }),
        'd.png',
        'document',
      );
      await expectProblem(
        await liveSend(liveKeyA, instance, { to: '11 95555-4444', image: { media_id: doc.id } }),
        422,
        'validation_failed',
      );
      // Mídia da conta A usada pela conta B: 404, como se não existisse.
      const instanceB = await newInstance(ownerB);
      await expectProblem(
        await liveSend(liveKeyB, instanceB, { to: '11 95555-4444', image: { media_id: media.id } }),
        404,
        'not_found',
      );
      expect(sentToProvider.length).toBe(before);
    });
  });

  describe('expurgo', () => {
    it('vencida sai do R2 e do banco; a que está no prazo fica; GET depois do prazo é 404', async () => {
      clock = Date.now();
      const old = await uploadOk(liveKeyA, new Blob([bytes(32)], { type: 'image/png' }), 'o.png');
      const keep = await uploadOk(liveKeyA, new Blob([bytes(32)], { type: 'image/png' }), 'k.png');
      const oldB = await uploadOk(liveKeyB, new Blob([bytes(32)], { type: 'image/png' }), 'b.png');
      const instance = await newInstance(ownerA);
      const events = await receiveImage(instance, new Date(Date.now() - HOUR));
      const inbound = String(receivedImage(events).media_id);
      const inboundUrl = ((await (await getMedia(liveKeyA, inbound)).json()) as MediaBody).url;
      await bucket.put(keyOf(inboundUrl), bytes(4), {});

      await expireRow(ownerA, old.id);
      await expireRow(ownerB, oldB.id);
      await expireRow(ownerA, inbound);

      // Vencida e ainda não expurgada: a API já responde 404.
      await expectProblem(await getMedia(liveKeyA, old.id), 404, 'not_found');

      // Pelo Cron de 5 em 5 minutos, como em produção (sem tenant interno: só o expurgo roda).
      await runScheduled(
        INSTANCE_HEALTH_CRON,
        { MEDIA_BUCKET: bucket as unknown as R2Bucket },
        { db, log: () => {} },
      );

      for (const url of [old.url, oldB.url, inboundUrl]) {
        expect(bucket.objects.has(keyOf(url))).toBe(false);
      }
      expect(await rowCount(ownerA, old.id)).toBe(0);
      expect(await rowCount(ownerB, oldB.id)).toBe(0);
      expect(await rowCount(ownerA, inbound)).toBe(0);
      expect(bucket.objects.has(keyOf(keep.url))).toBe(true);
      expect(await rowCount(ownerA, keep.id)).toBe(1);
      expect((await getMedia(liveKeyA, keep.id)).status).toBe(200);

      // Nada mais vencido: a próxima rodada não apaga nada.
      expect(await purgeExpiredMedia(db, bucket)).toEqual({ purged: 0, more: false });
    });

    it('apaga em lotes e diz quando sobrou para a próxima execução', async () => {
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const m = await uploadOk(liveKeyA, new Blob([bytes(4)], { type: 'image/png' }), 'l.png');
        await expireRow(ownerA, m.id);
        ids.push(m.id);
      }
      expect(await purgeExpiredMedia(db, bucket, { batchSize: 1, maxBatches: 2 })).toEqual({
        purged: 2,
        more: true,
      });
      expect(await purgeExpiredMedia(db, bucket, { batchSize: 1, maxBatches: 5 })).toEqual({
        purged: 1,
        more: false,
      });
      for (const id of ids) expect(await rowCount(ownerA, id)).toBe(0);
    });
  });
});
