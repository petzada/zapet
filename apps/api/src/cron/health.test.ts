// "Pronto quando" da F3-10: o Cron, com o `FakeProvider` derrubando instâncias, gera o e-mail
// agrupado (D-83). Banco local (PGlite) com as migrations do repositório, relógio simulado e o
// envio falso de `@zapet/emails` (regra 9: nada real no CI).
import { createDb, type Db } from '@zapet/db';
import { EmailError, FakeEmailSender, Mailer } from '@zapet/emails';
import { delegateOperations, FakeProvider, type Provider, ProviderError } from '@zapet/provider';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import { type CronLogEntry, runInstanceHealth } from './health.js';
import { type CronEnv, INSTANCE_HEALTH_CRON, runScheduled } from './index.js';

const MINUTE = 60_000;
const T0 = new Date('2026-12-10T17:30:00Z'); // 14h30 em São Paulo

interface Seeded {
  tenantId: string;
  /** Nome da instância → id e ref no fornecedor (`zp_<ref do fake>`). */
  instances: Map<string, { id: string; ref: string; phone: string }>;
}

describe('health check das instâncias por Cron (F3-10)', () => {
  let local: LocalDatabase;
  let db: Db;
  let fake: FakeProvider;
  let sender: FakeEmailSender;
  let mailer: Mailer;
  let statusCalls: string[];
  let logs: CronLogEntry[];
  let clock: Date;
  let a: Seeded;
  let b: Seeded;
  let outside: Seeded;

  /** O fake com refs no formato do fornecedor real (`CHECK` de `provider_instance_name`). */
  const provider = (): Provider => ({
    name: 'fake',
    create: () => fake.create(),
    connect: (ref, options) => fake.connect(raw(ref), options),
    qr: (ref) => fake.qr(raw(ref)),
    status: (ref) => {
      statusCalls.push(ref);
      return fake.status(raw(ref));
    },
    send: (ref, message) => fake.send(raw(ref), message),
    disconnect: (ref) => fake.disconnect(raw(ref)),
    delete: (ref) => fake.delete(raw(ref)),
    ...delegateOperations(fake, raw),
  });
  const raw = (ref: string) => ref.replace(/^zp_/, '');

  // A Pet Feliz é conta interna e a Clínica é do piloto: o Cron precisa olhar as duas.
  const env = (): CronEnv => ({
    INTERNAL_TENANT_IDS: a.tenantId,
    PILOT_TENANT_IDS: b.tenantId,
  });

  async function run(at: Date, overrides: { mailer?: Mailer | null; provider?: Provider } = {}) {
    clock = at;
    await runScheduled(INSTANCE_HEALTH_CRON, env(), {
      db,
      provider: overrides.provider ?? provider(),
      mailer: overrides.mailer === undefined ? mailer : overrides.mailer,
      now: () => clock,
      log: (entry) => logs.push(entry),
    });
  }

  const at = (minutes: number) => new Date(T0.getTime() + minutes * MINUTE);

  async function asOwner<T>(fn: () => Promise<T>): Promise<T> {
    await local.pg.exec('RESET ROLE');
    try {
      return await fn();
    } finally {
      await local.pg.exec('SET ROLE zapet_app');
    }
  }

  /** Conta com membros e instâncias de produção conectadas (como a F3-04 deixa no banco). */
  async function seed(
    org: string,
    users: [string, 'owner' | 'admin' | 'member'][],
    numbers: [string, string][],
  ): Promise<Seeded> {
    return asOwner(async () => {
      const tenant = await local.pg.query<{ id: string }>(
        'INSERT INTO tenants (name) VALUES ($1) RETURNING id',
        [org],
      );
      const tenantId = tenant.rows[0]?.id ?? '';
      for (const [email, role] of users) {
        await local.pg.query('INSERT INTO users (tenant_id, email, role) VALUES ($1, $2, $3)', [
          tenantId,
          email,
          role,
        ]);
      }
      const project = await local.pg.query<{ id: string }>(
        'INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, $2, true) RETURNING id',
        [tenantId, 'Padrão'],
      );
      const projectId = project.rows[0]?.id ?? '';
      const instances = new Map<string, { id: string; ref: string; phone: string }>();
      for (const [name, phone] of numbers) {
        const { ref: fakeRef } = await fake.create();
        await fake.connect(fakeRef);
        fake.simulateScan(fakeRef, phone);
        const ref = `zp_${fakeRef}`;
        const row = await local.pg.query<{ id: string }>(
          `INSERT INTO instances
             (tenant_id, project_id, mode, name, provider_instance_name, status, connected_phone)
           VALUES ($1, $2, 'live', $3, $4, 'connected', $5) RETURNING id`,
          [tenantId, projectId, name, ref, phone],
        );
        instances.set(name, { id: row.rows[0]?.id ?? '', ref, phone });
      }
      return { tenantId, instances };
    });
  }

  function inst(s: Seeded, name: string) {
    const found = s.instances.get(name);
    if (!found) throw new Error(`instância ${name} não semeada`);
    return found;
  }

  async function row(s: Seeded, name: string) {
    const { id } = inst(s, name);
    const [found] = await db.withTenant(s.tenantId, (tx) =>
      tx.query<{
        status: string;
        connected_phone: string | null;
        down_since: Date | null;
        down_phone: string | null;
        down_notified_at: Date | null;
      }>(
        `SELECT status, connected_phone, down_since, down_phone, down_notified_at
           FROM instances WHERE tenant_id = $1 AND id = $2`,
        [s.tenantId, id],
      ),
    );
    if (!found) throw new Error('linha sumiu');
    return found;
  }

  function drop(s: Seeded, name: string) {
    fake.simulateDisconnect(raw(inst(s, name).ref));
  }

  async function reconnect(s: Seeded, name: string) {
    const { ref, phone } = inst(s, name);
    await fake.connect(raw(ref));
    fake.simulateScan(raw(ref), phone);
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    db = createDb({ connectionString: local.url, max: 4 });
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  beforeEach(async () => {
    fake = new FakeProvider();
    sender = new FakeEmailSender();
    mailer = new Mailer({
      sender,
      config: { from: 'Zapet <avisos@zapet.test>', appUrl: 'https://app.zapet.test' },
      unsubscribeSecret: 'x'.repeat(40),
    });
    statusCalls = [];
    logs = [];
    await asOwner(() => local.pg.exec('TRUNCATE tenants CASCADE'));
    a = await seed(
      'Pet Feliz',
      [
        ['dona@petfeliz.test', 'owner'],
        ['admin@petfeliz.test', 'admin'],
        ['membro@petfeliz.test', 'member'],
      ],
      [
        ['Recepção', '+5511988887777'],
        ['Banho e tosa', '+5511977776666'],
        ['Delivery', '+5511966665555'],
      ],
    );
    b = await seed('Clínica Vet', [['dono@vet.test', 'owner']], [['Agenda', '+5521955554444']]);
    // Conta fora da flag `instances.live`: o Cron não pode nem consultar o fornecedor por ela.
    outside = await seed(
      'Fora da flag',
      [['dono@fora.test', 'owner']],
      [['Loja', '+5531944443333']],
    );
  });

  it('quedas em cascata geram um e-mail agrupado por organização, depois de 10 minutos', async () => {
    await run(at(0));
    expect(sender.outbox).toEqual([]);
    expect(statusCalls).not.toContain(inst(outside, 'Loja').ref);
    expect(statusCalls).toHaveLength(4);

    // 14h31: duas instâncias da Pet Feliz e a da Clínica caem.
    drop(a, 'Recepção');
    drop(a, 'Banho e tosa');
    drop(b, 'Agenda');
    drop(outside, 'Loja');
    await run(at(1));
    const recepcao = await row(a, 'Recepção');
    expect(recepcao.status).toBe('disconnected');
    expect(recepcao.connected_phone).toBeNull();
    expect(recepcao.down_phone).toBe('+5511988887777');
    expect(recepcao.down_since?.toISOString()).toBe(at(1).toISOString());
    expect((await row(a, 'Delivery')).down_since).toBeNull();
    expect((await row(outside, 'Loja')).status).toBe('connected');

    // Antes dos 10 minutos: nada sai.
    await run(at(6));
    expect(sender.outbox).toEqual([]);

    // 14h41: um e-mail por pessoa (dona e admin), com os dois números juntos.
    await run(at(11));
    const toA = sender.outbox.filter((m) => m.to.endsWith('@petfeliz.test'));
    expect(toA.map((m) => m.to).sort()).toEqual(['admin@petfeliz.test', 'dona@petfeliz.test']);
    for (const mail of toA) {
      expect(mail.subject).toBe('2 números caíram');
      expect(mail.text).toContain('Recepção');
      expect(mail.text).toContain('Banho e tosa');
      expect(mail.text).toContain('+55 11 98888-7777');
      expect(mail.text).toContain('Pet Feliz');
      // Tenant B não aparece no e-mail do tenant A.
      expect(mail.text).not.toContain('Agenda');
      expect(mail.text).not.toContain('Delivery');
    }
    const toB = sender.outbox.filter((m) => m.to === 'dono@vet.test');
    expect(toB).toHaveLength(1);
    expect(toB[0]?.subject).toBe('Agenda caiu');
    expect(toB[0]?.text).not.toContain('Recepção');
    expect(sender.outbox.some((m) => m.to.includes('membro@') || m.to.includes('fora.test'))).toBe(
      false,
    );
    expect(sender.outbox).toHaveLength(3);
    expect((await row(a, 'Recepção')).down_notified_at?.toISOString()).toBe(at(11).toISOString());

    // Execuções seguintes não repetem o aviso do mesmo episódio.
    await run(at(16));
    await run(at(40));
    expect(sender.outbox).toHaveLength(3);
  });

  it('o número que volta fecha o episódio; cair de novo gera um aviso novo', async () => {
    drop(a, 'Recepção');
    await run(at(0));
    await run(at(11));
    expect(sender.outbox).toHaveLength(2);
    expect(sender.outbox[0]?.subject).toBe('Recepção caiu');

    await reconnect(a, 'Recepção');
    await run(at(12));
    const back = await row(a, 'Recepção');
    expect(back.status).toBe('connected');
    expect(back.connected_phone).toBe('+5511988887777');
    expect(back.down_since).toBeNull();
    expect(back.down_notified_at).toBeNull();

    drop(a, 'Recepção');
    await run(at(20));
    await run(at(25));
    expect(sender.outbox).toHaveLength(2);
    await run(at(31));
    expect(sender.outbox).toHaveLength(4);
  });

  it('queda que volta antes de 10 minutos não gera e-mail', async () => {
    drop(a, 'Recepção');
    await run(at(0));
    await reconnect(a, 'Recepção');
    await run(at(5));
    await run(at(15));
    expect(sender.outbox).toEqual([]);
    expect((await row(a, 'Recepção')).down_since).toBeNull();
  });

  it('desconectar pela API (status já `disconnected`) não abre episódio nem avisa', async () => {
    const { id, ref } = inst(a, 'Delivery');
    await fake.disconnect(raw(ref));
    await db.withTenant(a.tenantId, (tx) =>
      tx.query(
        `UPDATE instances SET status = 'disconnected', connected_phone = NULL
          WHERE tenant_id = $1 AND id = $2`,
        [a.tenantId, id],
      ),
    );
    await run(at(0));
    await run(at(30));
    expect((await row(a, 'Delivery')).down_since).toBeNull();
    expect(statusCalls).not.toContain(ref);
    expect(sender.outbox).toEqual([]);
  });

  it('queda aberta pela API (status lido antes do Cron) também avisa; sem número, o e-mail o omite', async () => {
    const { id, ref } = inst(b, 'Agenda');
    drop(b, 'Agenda');
    // Como o `saveStatus` da API grava a queda: episódio aberto, aqui sem o número.
    await db.withTenant(b.tenantId, (tx) =>
      tx.query(
        `UPDATE instances SET status = 'disconnected', connected_phone = NULL,
                down_since = $3, down_phone = NULL
          WHERE tenant_id = $1 AND id = $2`,
        [b.tenantId, id, at(0)],
      ),
    );
    await run(at(5));
    expect(statusCalls).toContain(ref);
    expect(sender.outbox).toEqual([]);
    await run(at(11));
    expect(sender.outbox).toHaveLength(1);
    expect(sender.outbox[0]?.subject).toBe('Agenda caiu');
    expect(sender.outbox[0]?.text).toContain('encerrou a sessão deste número às 14h30');
    expect(sender.outbox[0]?.text).not.toMatch(/\+(\s|$)/);
  });

  it('sem e-mail configurado as quedas esperam; com ele, o aviso sai uma vez', async () => {
    drop(b, 'Agenda');
    await run(at(0), { mailer: null });
    await run(at(11), { mailer: null });
    expect((await row(b, 'Agenda')).down_notified_at).toBeNull();
    expect(logs.some((l) => l.event === 'cron.health.mailer_unconfigured')).toBe(true);
    await run(at(12));
    await run(at(13));
    expect(sender.outbox.map((m) => m.to)).toEqual(['dono@vet.test']);
  });

  it('falha no envio devolve o episódio e a próxima execução avisa sem duplicar', async () => {
    drop(b, 'Agenda');
    await run(at(0));
    sender.failNext(new EmailError('unavailable', 'fake', { status: 503 }));
    await run(at(11));
    expect(sender.outbox).toEqual([]);
    expect((await row(b, 'Agenda')).down_notified_at).toBeNull();
    await run(at(12));
    expect(sender.outbox).toHaveLength(1);
  });

  it('endereço suprimido não trava o aviso das outras pessoas nem repete', async () => {
    sender.suppressed.add('admin@petfeliz.test');
    drop(a, 'Recepção');
    await run(at(0));
    await run(at(11));
    await run(at(16));
    expect(sender.outbox.map((m) => m.to)).toEqual(['dona@petfeliz.test']);
    expect((await row(a, 'Recepção')).down_notified_at).not.toBeNull();
  });

  it('fornecedor devagar ou fora para as consultas da execução (não insiste)', async () => {
    fake.failNext('status', new ProviderError('rate_limited', 'fake: devagar', { retryAfter: 30 }));
    await run(at(0));
    expect(statusCalls.length).toBeLessThan(4);
    expect(logs.find((l) => l.event === 'cron.health.done')?.aborted).toBe(true);
  });

  it('respeita o limite de consultas por execução e gira a fila', async () => {
    const limited = (): Promise<void> =>
      runScheduled(INSTANCE_HEALTH_CRON, env(), {
        db,
        provider: provider(),
        mailer,
        now: () => clock,
        log: (entry) => logs.push(entry),
      });
    // Limite padrão (100) cobre as 4; aqui, a rotação: a menos recente vai primeiro.
    clock = at(0);
    await limited();
    const first = [...statusCalls];
    statusCalls = [];
    clock = at(5);
    await limited();
    expect(statusCalls.sort()).toEqual(first.sort());
    statusCalls = [];
    const report = await runInstanceHealth({
      db,
      provider: provider(),
      mailer,
      tenantIds: [a.tenantId, b.tenantId],
      now: () => at(10),
      log: () => undefined,
      limits: { maxChecks: 2, concurrency: 1 },
    });
    expect(statusCalls).toHaveLength(2);
    expect(report.aborted).toBe(true);
    // As três da Pet Feliz empatam em `health_checked_at` (todas conferidas em at(5)); o
    // desempate é pelo `id`, um UUID aleatório. Qual delas fica de fora muda a cada execução.
    const petFeliz = [...a.instances.values()].map((i) => i.ref);
    const leftOut = petFeliz.filter((ref) => !statusCalls.includes(ref));
    expect(leftOut).toHaveLength(1);
    statusCalls = [];
    await runInstanceHealth({
      db,
      provider: provider(),
      mailer,
      tenantIds: [a.tenantId, b.tenantId],
      now: () => at(11),
      log: () => undefined,
      limits: { maxChecks: 2, concurrency: 1 },
    });
    // A segunda execução começa pelas que ficaram de fora da primeira.
    expect(statusCalls[0]).toBe(leftOut[0]);
  });

  it('log sem telefone nem e-mail', async () => {
    drop(a, 'Recepção');
    await run(at(0));
    await run(at(11));
    const text = JSON.stringify(logs);
    expect(text).not.toMatch(/\+55|@petfeliz|@vet/);
    expect(logs.findLast((l) => l.event === 'cron.health.done')).toMatchObject({
      notices: 1,
      emails: 2,
    });
  });

  it('outra expressão de Cron não roda o health check', async () => {
    clock = at(0);
    await runScheduled('0 3 * * *', env(), {
      db,
      provider: provider(),
      mailer,
      log: (e) => logs.push(e),
    });
    expect(statusCalls).toEqual([]);
    expect(logs.map((l) => l.event)).toEqual(['cron.unknown_trigger']);
  });
});
