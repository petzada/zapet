// Durable Object único que guarda o estado do vigia entre os minutos. A regra mora em
// monitor.ts; aqui só o armazenamento.
import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env.js';
import { consoleLogger } from './log.js';
import { type MonitorState, type MonitorStore, runMonitor } from './monitor.js';

const STATE_KEY = 'monitor';

export class HealthMonitor extends DurableObject<Env> {
  readonly #store: MonitorStore = {
    load: () => this.ctx.storage.get<MonitorState>(STATE_KEY),
    save: (state) => this.ctx.storage.put(STATE_KEY, state),
    clear: async () => {
      await this.ctx.storage.delete(STATE_KEY);
    },
  };

  /** RPC: uma verificação, chamada pelo cron. */
  async check(): Promise<void> {
    await runMonitor(this.env, this.#store, {
      fetch: (input, init) => fetch(input, init),
      logger: consoleLogger,
      now: () => new Date(),
    });
  }
}
