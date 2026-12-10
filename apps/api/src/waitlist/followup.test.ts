// "Pronto quando" da F1-04 do lado da API: enviar → 201 → contato no segmento da lista no
// MillionSend (fake) → confirmação gerada (fake do envio). Falha no MillionSend não derruba o
// cadastro e não vaza o e-mail; quem já estava na lista não recebe outra confirmação.
// App inteiro contra o Postgres local (PGlite), com o siteverify do Turnstile falso.
import {
  checkEmailConfig,
  EmailError,
  FakeContactList,
  FakeEmailSender,
  Mailer,
} from '@zapet/emails';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { fakeSiteverify } from '../auth/testing/siteverify.js';
import { TURNSTILE_TEST_SECRET_PASS, TURNSTILE_TEST_TOKEN } from '../auth/turnstile.js';
import type { Env } from '../env.js';
import type { LogEntry } from '../log.js';
import { confirmationKey, waitlistFollowUp } from './followup.js';
import { WAITLIST_CONSENT_VERSION } from './routes.js';

const BASE = 'http://localhost:8787';
const SITE = 'https://zapet.exemplo.test';
const SEGMENT = '7b7c2a40-5f1e-4c1a-9d3e-2b8f6a1c0d11';

const config = checkEmailConfig({
  from: 'Zapet <oi@zapet.exemplo.test>',
  appUrl: 'https://app.zapet.exemplo.test',
});

function form(email: string) {
  return {
    email,
    consent: true,
    consent_version: WAITLIST_CONSENT_VERSION,
    turnstile_token: TURNSTILE_TEST_TOKEN,
  };
}

/** `ExecutionContext` falso: guarda o que foi para o `waitUntil`. */
function fakeContext() {
  const pending: Promise<unknown>[] = [];
  return {
    pending,
    ctx: {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
      passThroughOnException: () => {},
      props: {},
    } as unknown as ExecutionContext,
    settle: () => Promise.all(pending),
  };
}

describe('lista de espera → MillionSend (F1-04)', () => {
  let local: LocalDatabase;
  let env: Env;
  let contacts: FakeContactList;
  let sender: FakeEmailSender;
  const reported: unknown[] = [];
  const logs: LogEntry[] = [];
  const siteverify = fakeSiteverify();

  const app = () =>
    createApp({
      reporter: { bindRequest: () => {}, capture: (error) => reported.push(error) },
      logger: (entry) => logs.push(entry),
      waitlist: {
        fetch: siteverify,
        millionSend: { contacts, mailer: new Mailer({ sender, config }) },
      },
    });

  async function post(email: string, target: Env = env) {
    const run = fakeContext();
    const response = await app().request(
      new Request(new URL('/v1/waitlist', BASE), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: SITE,
          'cf-connecting-ip': '203.0.113.9',
        },
        body: JSON.stringify(form(email)),
      }),
      undefined,
      target,
      run.ctx,
    );
    return { response, run };
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    env = {
      DATABASE_URL: local.url,
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
      SITE_ORIGINS: SITE,
      MILLIONSEND_WAITLIST_SEGMENT_ID: SEGMENT,
    };
  }, 60_000);

  afterAll(async () => {
    await local?.stop();
  });

  beforeEach(() => {
    contacts = new FakeContactList();
    sender = new FakeEmailSender();
    reported.length = 0;
    logs.length = 0;
  });

  it('entrou: responde 201 e, no waitUntil, contato no segmento e confirmação', async () => {
    const { response, run } = await post('Lead.Um@Exemplo.test');
    expect(response.status).toBe(201);
    // O pós-cadastro foi para o waitUntil (junto com o fechamento do banco): não atrasou a
    // resposta, e nada saiu antes dela.
    expect(run.pending).toHaveLength(2);
    await run.settle();

    const contact = contacts.find('lead.um@exemplo.test');
    expect(contact?.segments.has(SEGMENT)).toBe(true);

    expect(sender.outbox).toHaveLength(1);
    const mail = sender.outbox[0];
    expect(mail?.to).toBe('lead.um@exemplo.test');
    expect(mail?.from).toBe('Zapet <oi@zapet.exemplo.test>');
    expect(mail?.subject).toBe('Você está na lista do Zapet');
    expect(mail?.idempotencyKey).toBe(await confirmationKey('lead.um@exemplo.test'));
    expect(mail?.idempotencyKey).not.toContain('exemplo');
    expect(mail?.text).toContain(
      `Sair da lista (https://app.millionsend.test/preferences/${contact?.id})`,
    );
    expect(mail?.text).toContain(SITE);
    expect(`${mail?.html}${mail?.text}`).not.toMatch(/b[ôo]nus|cupom|grátis/i);
    expect(logs).toEqual([]);
    expect(reported).toEqual([]);
  });

  it('já estava na lista: 200 e nenhuma confirmação nova; o contato segue no segmento', async () => {
    await (await post('lead.dois@exemplo.test')).run.settle();
    expect(sender.outbox).toHaveLength(1);

    const { response, run } = await post('LEAD.DOIS@exemplo.test');
    expect(response.status).toBe(200);
    await run.settle();
    expect(sender.outbox).toHaveLength(1);
    expect(contacts.contacts.size).toBe(1);
    expect(contacts.find('lead.dois@exemplo.test')?.segments.has(SEGMENT)).toBe(true);
  });

  it('MillionSend fora do ar: o cadastro vale, e o log e o Sentry não têm o e-mail', async () => {
    contacts.failNext(
      new EmailError('unavailable', 'MillionSend contatos: HTTP 503', { status: 503 }),
    );
    sender.failNext(new EmailError('unavailable', 'MillionSend: HTTP 503', { status: 503 }));

    const { response, run } = await post('lead.tres@exemplo.test');
    expect(response.status).toBe(201);
    await run.settle();

    expect(sender.outbox).toHaveLength(0);
    expect(logs.map((entry) => entry.event)).toEqual([
      'waitlist_contact_failed',
      'waitlist_confirmation_failed',
    ]);
    expect(logs[0]).toMatchObject({
      level: 'warn',
      route: '/v1/waitlist',
      status: 503,
      error_name: 'EmailError:unavailable',
    });
    expect(reported).toHaveLength(2);
    const leaked = JSON.stringify(logs) + reported.map((e) => String(e)).join('|');
    expect(leaked).not.toContain('lead.tres');
    expect(leaked).not.toContain('exemplo.test');

    // Está no banco: repetir dá "já está na lista".
    const again = await post('lead.tres@exemplo.test');
    expect(again.response.status).toBe(200);
  });

  it('contato falhou mas o envio não: a confirmação sai, sem o link de sair', async () => {
    contacts.failNext(
      new EmailError('rate_limited', 'MillionSend contatos: HTTP 429', { status: 429 }),
    );
    const { run } = await post('lead.quatro@exemplo.test');
    await run.settle();
    expect(sender.outbox).toHaveLength(1);
    expect(sender.outbox[0]?.text).toContain('Para sair da lista, responda este e-mail');
    expect(logs.map((entry) => entry.event)).toEqual(['waitlist_contact_failed']);
  });

  it('sem MillionSend configurado: pula em silêncio, sem waitUntil nem log', async () => {
    const plain = createApp({
      reporter: { bindRequest: () => {}, capture: (error) => reported.push(error) },
      logger: (entry) => logs.push(entry),
      waitlist: { fetch: siteverify },
    });
    const run = fakeContext();
    const response = await plain.request(
      new Request(new URL('/v1/waitlist', BASE), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: SITE },
        body: JSON.stringify(form('lead.cinco@exemplo.test')),
      }),
      undefined,
      {
        DATABASE_URL: local.url,
        TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET_PASS,
        SITE_ORIGINS: SITE,
      },
      run.ctx,
    );
    expect(response.status).toBe(201);
    // Só o fechamento do banco foi para o waitUntil.
    expect(run.pending).toHaveLength(1);
    expect(logs).toEqual([]);
    expect(reported).toEqual([]);
  });
});

describe('waitlistFollowUp', () => {
  it('nunca rejeita, mesmo com tudo falhando', async () => {
    const failures: string[] = [];
    const broken = {
      addToSegment: async () => {
        throw new Error('x');
      },
      preferencesLink: async () => {
        throw new Error('y');
      },
    };
    await expect(
      waitlistFollowUp(
        {
          contacts: broken,
          segmentId: SEGMENT,
          mailer: new Mailer({
            sender: {
              send: async () => {
                throw new Error('z');
              },
            },
            config,
          }),
          onFailure: (step) => failures.push(step),
        },
        { email: 'a@exemplo.test', created: true },
      ),
    ).resolves.toBeUndefined();
    expect(failures).toEqual(['contact', 'confirmation']);
  });

  it('sem segmento: não chama os contatos', async () => {
    const contacts = new FakeContactList();
    await waitlistFollowUp(
      { contacts, segmentId: null, mailer: null, onFailure: () => {} },
      { email: 'a@exemplo.test', created: true },
    );
    expect(contacts.contacts.size).toBe(0);
  });
});
