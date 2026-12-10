// Durable Object por instância (nome = ref da instância) que vigia o silêncio anormal. A regra
// mora em silence.ts; aqui só o armazenamento, o alarme e o aviso (log + Sentry).
import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env.js';
import { consoleLogger } from './log.js';
import { sentryReporter } from './sentry.js';
import {
  type ActivitySignal,
  type ActivityState,
  type ActivityStore,
  checkSilence,
  type Notify,
  recordActivity,
} from './silence.js';

const STATE_KEY = 'activity';

const notify: Notify = (notice) => {
  consoleLogger({
    level: notice.kind === 'silent' ? 'error' : 'info',
    event: notice.kind === 'silent' ? 'ingress_instance_silent' : 'ingress_instance_back',
    instance_ref: notice.instanceRef,
    seconds: Math.round(notice.silentForMs / 1000),
  });
  sentryReporter.silence(notice);
};

export class InstanceActivityBase extends DurableObject<Env> {
  readonly #store: ActivityStore = {
    load: () => this.ctx.storage.get<ActivityState>(STATE_KEY),
    save: (state) => this.ctx.storage.put(STATE_KEY, state),
    setAlarm: (at) => this.ctx.storage.setAlarm(at),
    clear: async () => {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
    },
  };

  /** RPC: um evento da instância chegou ao ingress. */
  async record(signal: ActivitySignal): Promise<void> {
    await recordActivity(this.#store, signal, notify);
  }

  override async alarm(): Promise<void> {
    await checkSilence(this.#store, Date.now(), notify);
  }
}
