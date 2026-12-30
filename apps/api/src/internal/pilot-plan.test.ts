// Plano do piloto no Postgres local (PGlite), na role da aplicação (RLS valendo).
import { checkNewInstance, createDb, type Db, loadPlan } from '@zapet/db';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentCalendarEnabled, agentRuntimeEnabled } from '../agents/runtime/consumer.js';
import { createApp } from '../app.js';
import { type LocalDatabase, startLocalDatabase } from '../auth/testing/harness.js';
import type { Env } from '../env.js';
import { groupsEnabled } from '../groups/flag.js';
import { liveInstancesEnabled, liveOperationsEnabled } from '../instances/live.js';

const TOKEN = 'token-do-piloto-de-teste';

describe('POST /_internal/pilot-plan', () => {
  let local: LocalDatabase;
  let db: Db;
  let pilot: string;
  let other: string;
  let env: Env;
  const app = createApp({
    reporter: { bindRequest: () => {}, capture: () => {} },
    logger: () => {},
  });

  const save = (body: unknown, token: string | null = TOKEN, bindings: Env = env) =>
    app.request(
      '/_internal/pilot-plan',
      {
        method: 'POST',
        headers: token === null ? {} : { Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      },
      bindings,
    );

  async function seed(name: string): Promise<string> {
    const { rows } = await local.pg.query<{ id: string }>(
      'INSERT INTO tenants (name) VALUES ($1) RETURNING id',
      [name],
    );
    return rows[0]?.id ?? '';
  }

  beforeAll(async () => {
    local = await startLocalDatabase();
    await local.pg.exec('RESET ROLE');
    pilot = await seed('Agência');
    other = await seed('Outra');
    await local.pg.exec('SET ROLE zapet_app');
    db = createDb({ connectionString: local.url, max: 1 });
    env = { DATABASE_URL: local.url, PILOT_TENANT_IDS: pilot, PILOT_ADMIN_TOKEN: TOKEN };
  }, 60_000);

  afterAll(async () => {
    await db?.end();
    await local?.stop();
  });

  it('a conta do piloto abre conexão, operações e grupos, e não o agente', () => {
    expect(liveInstancesEnabled(env, pilot)).toBe(true);
    expect(liveOperationsEnabled(env, pilot)).toBe(true);
    expect(groupsEnabled(env, pilot)).toBe(true);
    expect(agentRuntimeEnabled(env, pilot)).toBe(false);
    expect(agentCalendarEnabled(env, pilot)).toBe(false);
    expect(liveInstancesEnabled(env, other)).toBe(false);
  });

  it('sem token, com token errado ou sem o secret: 404 e nada gravado', async () => {
    const body = { tenant_id: pilot, numbers: 5, monthly_cents: 100 };
    const { PILOT_ADMIN_TOKEN: _off, ...withoutSecret } = env;
    expect((await save(body, null)).status).toBe(404);
    expect((await save(body, 'outro')).status).toBe(404);
    expect((await save(body, TOKEN, withoutSecret)).status).toBe(404);
    expect(await loadPlan(db, pilot)).toBeNull();
  });

  it('conta fora do piloto ou entrada inválida: 400 e nada gravado', async () => {
    const valid = { tenant_id: pilot, numbers: 5, monthly_cents: 100 };
    for (const body of [
      { ...valid, tenant_id: other },
      { ...valid, tenant_id: 'x' },
      { ...valid, numbers: 0 },
      { ...valid, numbers: 21 },
      { ...valid, numbers: 1.5 },
      { ...valid, monthly_cents: 0 },
      [],
      null,
    ]) {
      expect((await save(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await loadPlan(db, pilot)).toBeNull();
    expect(await loadPlan(db, other)).toBeNull();
  });

  it('grava o limite, atualiza ao repetir e recusa acima dele', async () => {
    const first = await save({ tenant_id: pilot, numbers: 5, monthly_cents: 100 });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      tenant_id: pilot,
      plan: 'agency',
      numbers_allowed: 5,
      numbers_in_use: 0,
    });
    const second = await save({ tenant_id: pilot, numbers: 1, monthly_cents: 100 });
    expect(await second.json()).toMatchObject({ numbers_allowed: 1 });

    const decide = () => db.withTenant(pilot, (tx) => checkNewInstance(tx, pilot));
    expect((await decide())?.kind).toBe('included');
    await db.withTenant(pilot, async (tx) => {
      const [project] = await tx.query<{ id: string }>(
        `INSERT INTO projects (tenant_id, name, is_default) VALUES ($1, 'Padrão', true)
         RETURNING id`,
        [pilot],
      );
      await tx.query(
        `INSERT INTO instances (tenant_id, project_id, mode, name) VALUES ($1, $2, 'live', 'Um')`,
        [pilot, project?.id],
      );
    });
    expect((await decide())?.kind).toBe('contact_sales');
  });
});
