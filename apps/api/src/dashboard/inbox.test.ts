// Rotas `/dashboard/inbox` (F3-21): app inteiro (Hono + Better Auth de verdade) contra o Postgres
// local (PGlite, com RLS). Duas contas se cadastram por link mágico; a Inbox é semeada direto no
// banco. Confere que o painel usa as regras da Inbox pública (retenção, busca, LGPD), assina a
// mídia por pouco tempo, diz quem respondeu e que o tenant B não vê nada do tenant A.
import {
  DASHBOARD_MEDIA_URL_TTL_SECONDS,
  type DashboardInboxChatDetail,
  type DashboardInboxChatList,
  type DashboardInboxMessageList,
  PROBLEM_CONTENT_TYPE,
  type Problem,
} from '@zapet/contracts';
import { createDb, createSubscription, type Db } from '@zapet/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pauseAgentConversation, resumeAgentConversation } from '../agents/runtime/pause.js';
import { createApp } from '../app.js';
import { createMemoryMailer } from '../auth/mailer.js';
import { CURRENT_TERMS_VERSION } from '../auth/terms.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import { chatIdForPhone } from '../events/ids.js';
import { toPublicId } from '../ids.js';
import { OPEN_SIGNUP_FLAGS } from '../invites/testing.js';
import type { LogEntry } from '../log.js';
import type { MediaBucket, MediaObject } from '../media/config.js';
import { verifyMediaToken } from '../media/signing.js';
import { schema } from '../test/openapi.js';

const BASE = 'http://localhost:8787';
const PATH = '/dashboard/inbox/instances';
const DAY = 24 * 60 * 60 * 1000;
const SECRET = 'segredo-das-urls-da-midia-com-32-caracteres-ou-mais';
const PHONE_A = '+5511981234567';
const PHONE_B = '+5511970123344';
/** Conteúdo de terceiro que nunca pode aparecer em log. */
const SECRET_TEXT = 'Meu pedido #4821 ainda não chegou';

class MemoryBucket implements MediaBucket {
  readonly objects = new Set<string>();
  async put(key: string): Promise<void> {
    this.objects.add(key);
  }
  async get(): Promise<MediaObject | null> {
    return null;
  }
  async head(key: string): Promise<{ size: number } | null> {
    return this.objects.has(key) ? { size: 1 } : null;
  }
  async delete(keys: string | string[]): Promise<void> {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key);
  }
}

interface Session {
  cookie: string;
  tenantId: string;
  projectId: string;
}

interface Seeded {
  instanceId: string;
  publicId: string;
}

let counter = 0;
const nextId = (prefix: string) => {
  counter += 1;
  return `${prefix}${String(counter).padStart(22 - prefix.length + 4, '0')}`;
};
function msgId(): string {
  counter += 1;
  return `msg_Painel${String(counter).padStart(16, '0')}`;
}

describe('Inbox pelo painel (F3-21)', () => {
  let local: LocalDatabase;
  let env: Env;
  let db: Db;
  const mailer = createMemoryMailer();
  const bucket = new MemoryBucket();
  const logs: LogEntry[] = [];
  const clock = { now: Date.now() };
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: (entry) => logs.push(entry),
    auth: { mailer, fetch: fakeSiteverify(), signupFlags: OPEN_SIGNUP_FLAGS },
    inbox: {
      media: { bucket, secret: SECRET, baseUrl: 'https://api.exemplo.test' },
      now: () => clock.now,
    },
  });

  let ip = 0;
  const request = (path: string, init?: RequestInit) => {
    const req = new Request(new URL(path, BASE), init);
    ip += 1;
    req.headers.set('cf-connecting-ip', `10.9.${Math.floor(ip / 250)}.${(ip % 250) + 1}`);
    return app.request(req, undefined, env);
  };

  const call = (session: Session, method: string, path: string, body?: unknown) =>
    request(path, {
      method,
      headers: {
        Cookie: session.cookie,
        Origin: BASE,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });

  async function signIn(email: string): Promise<Session> {
    const sent = await request('/auth/signup/magic-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE },
      body: JSON.stringify({
        email,
        terms_accepted: true,
        terms_version: CURRENT_TERMS_VERSION,
        turnstile_token: TURNSTILE_TEST_TOKEN,
        callback_url: `${BASE}/painel`,
      }),
    });
    expect(sent.status).toBe(202);
    const message = mailer.outbox.findLast((m) => m.to === email);
    if (!message) throw new Error(`nenhum e-mail para ${email}`);
    const link = new URL(message.url);
    const verified = await request(`${link.pathname}${link.search}`, { redirect: 'manual' });
    const cookie = verified.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .find((c) => c?.includes('session_token'));
    if (!cookie) throw new Error('login sem cookie de sessão');
    const me = await request('/auth/me', { headers: { Cookie: cookie } });
    const body = (await me.json()) as {
      account: { tenant_id: string; default_project_id: string } | null;
    };
    if (!body.account) throw new Error('login sem conta');
    return {
      cookie,
      tenantId: body.account.tenant_id,
      projectId: body.account.default_project_id,
    };
  }

  async function expectProblem(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    expect(response.headers.get('Content-Type')).toBe(PROBLEM_CONTENT_TYPE);
    const body = (await response.json()) as Problem;
    const validate = schema('Problem');
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
    expect(body.code).toBe(code);
  }

  async function seedInstance(session: Session, retentionDays: 7 | 30 | 90): Promise<Seeded> {
    // O prazo é do plano (D-140) e a instância copia o dele (F8-02).
    await createSubscription(db, session.tenantId, { plan: 'api', quantity: 3, retentionDays });
    const instanceId = await db.withTenant(session.tenantId, async (tx) => {
      const [project] = await tx.query<{ id: string }>(
        'SELECT id FROM projects WHERE tenant_id = $1 ORDER BY created_at LIMIT 1',
        [session.tenantId],
      );
      const [row] = await tx.query<{ id: string }>(
        `INSERT INTO instances
           (tenant_id, project_id, mode, name, provider_instance_name, status, retention_days)
         VALUES ($1, $2, 'live', 'Loja Centro', $3, 'connected', $4) RETURNING id`,
        [session.tenantId, project?.id, nextId('zp_01JZPAINEL'), retentionDays],
      );
      return String(row?.id);
    });
    return { instanceId, publicId: toPublicId('inst', instanceId) };
  }

  async function seedChat(session: Session, inst: Seeded, phone: string, name: string | null) {
    const id = await chatIdForPhone(inst.instanceId, phone);
    await db.withTenant(session.tenantId, (tx) =>
      tx.query(
        `INSERT INTO chats (tenant_id, instance_id, id, type, phone, name, address)
         VALUES ($1, $2, $3, 'user', $4, $5, $6)`,
        [session.tenantId, inst.instanceId, id, phone, name, `${phone.slice(1)}@s.whatsapp.net`],
      ),
    );
    return id;
  }

  async function seedMessage(
    session: Session,
    inst: Seeded,
    chatId: string,
    at: Date,
    content: Record<string, unknown>,
    fromMe = false,
  ) {
    const id = msgId();
    await db.withTenant(session.tenantId, async (tx) => {
      await tx.query(
        `INSERT INTO inbox_messages
           (tenant_id, instance_id, id, chat_id, from_me, source, type, content, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text::jsonb, $9)`,
        [
          session.tenantId,
          inst.instanceId,
          id,
          chatId,
          fromMe,
          fromMe ? 'api' : 'phone',
          content.type,
          JSON.stringify(content),
          at.toISOString(),
        ],
      );
      await tx.query(
        `UPDATE chats SET last_message_at = GREATEST(COALESCE(last_message_at, $3), $3)
          WHERE tenant_id = $1 AND id = $2`,
        [session.tenantId, chatId, at.toISOString()],
      );
    });
    return id;
  }

  let ana: Session;
  let bia: Session;
  let loja: Seeded;
  let mariana: string;
  let fernanda: string;
  let photoId: string;
  let agentReplyId: string;

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      BETTER_AUTH_SECRET: `${crypto.randomUUID()}${crypto.randomUUID()}`,
      BETTER_AUTH_URL: BASE,
      AUTH_TRUSTED_ORIGINS: BASE,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
    };
    db = createDb({ connectionString: local.url, max: 1 });
    ana = await signIn('ana@exemplo.test');
    bia = await signIn('bia@exemplo.test');

    const now = clock.now;
    loja = await seedInstance(ana, 30);
    mariana = await seedChat(ana, loja, PHONE_A, 'Mariana Figueiredo');
    fernanda = await seedChat(ana, loja, PHONE_B, 'Fernanda Lima');
    // Fora do prazo de 30 dias: não aparece em lugar nenhum.
    await seedMessage(ana, loja, mariana, new Date(now - 31 * DAY), {
      type: 'text',
      text: 'boleto antigo demais',
    });
    await seedMessage(ana, loja, mariana, new Date(now - 2 * DAY), {
      type: 'text',
      text: 'Boa tarde! Comprei ontem um vestido',
    });
    // Foto recebida, com a cópia no R2 registrada na tabela de mídia.
    const mediaUuid = crypto.randomUUID();
    const key = `inbound-media/${ana.tenantId}/${mediaUuid}`;
    await bucket.put(key);
    await db.withTenant(ana.tenantId, async (tx) => {
      const [instance] = await tx.query<{ project_id: string }>(
        'SELECT project_id FROM instances WHERE id = $1',
        [loja.instanceId],
      );
      await tx.query(
        `INSERT INTO media (id, tenant_id, project_id, mode, instance_id, direction, kind, r2_key,
                            mime_type, created_at, expires_at, chat_id)
         VALUES ($1, $2, $3, 'live', $4, 'received', 'image', $5, 'image/jpeg', $6, $7, $8)`,
        [
          mediaUuid,
          ana.tenantId,
          instance?.project_id,
          loja.instanceId,
          key,
          new Date(now - DAY).toISOString(),
          new Date(now + 29 * DAY).toISOString(),
          mariana,
        ],
      );
    });
    photoId = await seedMessage(ana, loja, mariana, new Date(now - DAY), {
      type: 'image',
      image: { media_id: toPublicId('med', mediaUuid), caption: 'Esse aqui, tamanho M' },
    });
    await seedMessage(ana, loja, mariana, new Date(now - 60_000), {
      type: 'text',
      text: `${SECRET_TEXT}, consegue ver? <script>alert(1)</script>`,
    });
    await seedMessage(ana, loja, fernanda, new Date(now - 3 * DAY), {
      type: 'text',
      text: 'O boleto de dezembro venceu ontem',
    });
    agentReplyId = await seedMessage(
      ana,
      loja,
      fernanda,
      new Date(now - 3 * DAY + 60_000),
      { type: 'text', text: 'Dá sim! Gerei um novo boleto.' },
      true,
    );
    // Resposta do agente "Cobrança" e a conversa pausada porque o dono respondeu pelo celular.
    await db.withTenant(ana.tenantId, async (tx) => {
      const [instance] = await tx.query<{ project_id: string }>(
        'SELECT project_id FROM instances WHERE id = $1',
        [loja.instanceId],
      );
      const [agent] = await tx.query<{ id: string }>(
        `INSERT INTO agents (tenant_id, project_id, mode, instance_id, name, template)
         VALUES ($1, $2, 'live', $3, 'Cobrança', 'support') RETURNING id`,
        [ana.tenantId, instance?.project_id, loja.instanceId],
      );
      await tx.query(
        `INSERT INTO agent_runs (tenant_id, agent_id, instance_id, chat_id, kind, trigger_key,
                                 status, reply_message_id)
         VALUES ($1, $2, $3, $4, 'reply', 'gatilho-1', 'replied', $5)`,
        [ana.tenantId, agent?.id, loja.instanceId, fernanda, agentReplyId],
      );
      await tx.query(
        `INSERT INTO agent_conversations (tenant_id, instance_id, chat_id, agent_id, paused_until,
                                          paused_reason)
         VALUES ($1, $2, $3, $4, $5, 'phone')`,
        [ana.tenantId, loja.instanceId, fernanda, agent?.id, new Date(now + DAY).toISOString()],
      );
    });
  }, 90_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  it('sem sessão: 401', async () => {
    await expectProblem(await request(`${PATH}/${loja.publicId}/chats`), 401, 'invalid_api_key');
  });

  it('lista as conversas no prazo da instância, com a prévia da última mensagem', async () => {
    const response = await call(ana, 'GET', `${PATH}/${loja.publicId}/chats`);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = (await response.json()) as DashboardInboxChatList;
    expect(body).toMatchObject({ has_more: false, inbox_enabled: true, retention_days: 30 });
    expect(body.data.map((chat) => chat.id)).toEqual([mariana, fernanda]);
    const validate = schema('InboxChat');
    for (const { last_message: _preview, ...chat } of body.data) {
      expect(validate(chat), JSON.stringify(validate.errors)).toBe(true);
    }
    // O texto vem cru (o painel escapa ao mostrar): nada de HTML montado no servidor.
    expect(body.data[0]?.last_message).toEqual({
      type: 'text',
      text: `${SECRET_TEXT}, consegue ver? <script>alert(1)</script>`,
      from_me: false,
      deleted: false,
      seconds: null,
    });
    expect(body.data[1]?.last_message).toMatchObject({ from_me: true });
  });

  it('mensagens: o item é o da `/v1`, a mídia vem por URL assinada curta e a do agente tem nome', async () => {
    const response = await call(ana, 'GET', `${PATH}/${loja.publicId}/messages?chat_id=${mariana}`);
    const body = (await response.json()) as DashboardInboxMessageList;
    expect(body.data).toHaveLength(3);
    const validate = schema('InboxMessage');
    for (const item of body.data) {
      expect(validate(item.message), JSON.stringify(validate.errors)).toBe(true);
    }
    const photo = body.data.find((item) => item.message.id === photoId);
    expect(photo?.media?.url).toMatch(/^https:\/\/api\.exemplo\.test\/media\//);
    const token = photo?.media?.url.split('/media/')[1] ?? '';
    const verified = await verifyMediaToken(SECRET, token, clock.now);
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.token.expiresAt).toBeLessThanOrEqual(
        clock.now + DASHBOARD_MEDIA_URL_TTL_SECONDS * 1000,
      );
    }
    expect(body.chats.map((chat) => chat.id)).toEqual([mariana]);

    const agentPage = (await (
      await call(ana, 'GET', `${PATH}/${loja.publicId}/messages?chat_id=${fernanda}`)
    ).json()) as DashboardInboxMessageList;
    const reply = agentPage.data.find((item) => item.message.id === agentReplyId);
    expect(reply?.agent_name).toBe('Cobrança');
    expect(agentPage.data.find((item) => !item.message.from_me)?.agent_name).toBeNull();
  });

  it('busca por trecho no prazo da instância, com as conversas dos resultados', async () => {
    const response = await call(ana, 'GET', `${PATH}/${loja.publicId}/messages?q=BOLETO`);
    const body = (await response.json()) as DashboardInboxMessageList;
    // "boleto antigo demais" passou dos 30 dias: não volta na busca.
    expect(body.data.map((item) => item.message.chat_id)).toEqual([fernanda, fernanda]);
    expect(body.chats).toEqual([expect.objectContaining({ id: fernanda, name: 'Fernanda Lima' })]);
    expect(body.retention_days).toBe(30);
    await expectProblem(
      await call(ana, 'GET', `${PATH}/${loja.publicId}/messages?q=bo`),
      422,
      'validation_failed',
    );
  });

  it('contato: números no prazo, pausa do agente e devolver ao agente', async () => {
    const response = await call(ana, 'GET', `${PATH}/${loja.publicId}/chats/${fernanda}`);
    const detail = (await response.json()) as DashboardInboxChatDetail;
    expect(detail).toMatchObject({
      chat: { id: fernanda, phone: PHONE_B },
      messages: 2,
      received: 1,
      agent_pause_reason: 'phone',
      retention_days: 30,
    });
    expect(detail.agent_paused_until).not.toBeNull();

    const resumed = await call(
      ana,
      'POST',
      `${PATH}/${loja.publicId}/chats/${fernanda}/agent/resume`,
    );
    expect(((await resumed.json()) as DashboardInboxChatDetail).agent_paused_until).toBeNull();

    const counts = (await (
      await call(ana, 'GET', `${PATH}/${loja.publicId}/chats/${mariana}`)
    ).json()) as DashboardInboxChatDetail;
    // A mensagem de 31 dias não conta.
    expect(counts).toMatchObject({ messages: 3, received: 3, agent_paused_until: null });
  });

  it('o tenant B não vê, não busca, não exporta e não apaga a Inbox do tenant A', async () => {
    const paths = [
      `${PATH}/${loja.publicId}/chats`,
      `${PATH}/${loja.publicId}/messages?q=boleto`,
      `${PATH}/${loja.publicId}/chats/${mariana}`,
      `${PATH}/${loja.publicId}/chats/${mariana}/data`,
    ];
    for (const path of paths) await expectProblem(await call(bia, 'GET', path), 404, 'not_found');
    await expectProblem(
      await call(bia, 'DELETE', `${PATH}/${loja.publicId}/chats/${mariana}/data`),
      404,
      'not_found',
    );
    await expectProblem(
      await call(bia, 'PATCH', `${PATH}/${loja.publicId}/inbox`, { enabled: false }),
      404,
      'not_found',
    );
    // "Devolver ao agente" de outra conta: 404 e a pausa da conta A fica onde estava.
    await db.withTenant(ana.tenantId, (tx) =>
      pauseAgentConversation(
        tx,
        { tenantId: ana.tenantId, instanceId: loja.instanceId },
        fernanda,
        {
          reason: 'handoff',
        },
      ),
    );
    await expectProblem(
      await call(bia, 'POST', `${PATH}/${loja.publicId}/chats/${fernanda}/agent/resume`),
      404,
      'not_found',
    );
    // Mesmo pela função compartilhada, o tenant B não mexe na conversa do tenant A (RLS).
    const touched = await db.withTenant(bia.tenantId, (tx) =>
      resumeAgentConversation(tx, { tenantId: bia.tenantId, instanceId: loja.instanceId }, [
        fernanda,
      ]),
    );
    expect(touched).toBe(0);
    const still = (await (
      await call(ana, 'GET', `${PATH}/${loja.publicId}/chats/${fernanda}`)
    ).json()) as DashboardInboxChatDetail;
    expect(still).toMatchObject({ agent_pause_reason: 'handoff' });
    expect(still.agent_paused_until).not.toBeNull();
    // A conta B com uma instância própria só vê a dela (vazia).
    const own = await seedInstance(bia, 7);
    const body = (await (
      await call(bia, 'GET', `${PATH}/${own.publicId}/chats`)
    ).json()) as DashboardInboxChatList;
    expect(body).toMatchObject({ data: [], retention_days: 7 });
  });

  it('exporta em JSON e CSV e apaga os dados do contato (LGPD), mídia do R2 junto', async () => {
    const json = await call(ana, 'GET', `${PATH}/${loja.publicId}/chats/${mariana}/data`);
    const exported = await json.json();
    const validate = schema('InboxChatExport');
    expect(validate(exported), JSON.stringify(validate.errors)).toBe(true);

    const csv = await call(ana, 'GET', `${PATH}/${loja.publicId}/chats/${mariana}/data?format=csv`);
    expect(csv.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(csv.headers.get('Content-Disposition')).toContain(`${mariana}.csv`);

    // Mudar dado só vem da origem do painel.
    const foreign = await request(`${PATH}/${loja.publicId}/chats/${mariana}/data`, {
      method: 'DELETE',
      headers: { Cookie: ana.cookie, Origin: 'https://outro.exemplo.test' },
    });
    await expectProblem(foreign, 400, 'invalid_request');

    expect(bucket.objects.size).toBe(1);
    const removed = await call(ana, 'DELETE', `${PATH}/${loja.publicId}/chats/${mariana}/data`);
    const deletion = await removed.json();
    const validateDeletion = schema('InboxChatDeletion');
    expect(validateDeletion(deletion), JSON.stringify(validateDeletion.errors)).toBe(true);
    expect(deletion).toMatchObject({ deleted: true, deleted_messages: 4, deleted_media: 1 });
    expect(bucket.objects.size).toBe(0);
    await expectProblem(
      await call(ana, 'GET', `${PATH}/${loja.publicId}/chats/${mariana}`),
      404,
      'not_found',
    );
  });

  it('desliga e liga a Inbox da instância (só relay)', async () => {
    const off = await call(ana, 'PATCH', `${PATH}/${loja.publicId}/inbox`, {
      enabled: false,
      existing_data: 'expire',
    });
    expect(await off.json()).toEqual({ instance_id: loja.publicId, enabled: false });
    const list = (await (
      await call(ana, 'GET', `${PATH}/${loja.publicId}/chats`)
    ).json()) as DashboardInboxChatList;
    expect(list.inbox_enabled).toBe(false);
    const on = await call(ana, 'PATCH', `${PATH}/${loja.publicId}/inbox`, { enabled: true });
    expect(await on.json()).toEqual({ instance_id: loja.publicId, enabled: true });
  });

  it('nada de conteúdo, termo buscado ou telefone nos logs', () => {
    const text = JSON.stringify(logs);
    for (const secret of [SECRET_TEXT, 'boleto', 'BOLETO', PHONE_A, PHONE_B]) {
      expect(text).not.toContain(secret);
    }
  });
});
