// Durable Object do sandbox (D-26, SPEC §Durable Objects): um por instância de teste de um
// tenant, endereçado por `sandboxObjectName`. Só repassa para o `SandboxEngine`; o alarme do DO
// entrega os eventos atrasados (`delivered`, `read`, `message.failed`).
//
// Classe sem herdar de `DurableObject` (API por `fetch`): assim o módulo carrega também no Node,
// onde `cloudflare:workers` não existe, e os testes cobrem o mesmo código.
import type { LiveNamespace } from '../live/protocol.js';
import { publishLiveEvent } from '../live/publish.js';
import { SandboxEngine, type SandboxStorage } from './engine.js';
import { handleSandboxRequest } from './protocol.js';

export class SandboxInstance {
  readonly #engine: SandboxEngine;

  constructor(ctx: DurableObjectState, env: { readonly LIVE_INSPECTOR?: LiveNamespace }) {
    // Cada evento gravado vai também para o inspetor ao vivo do projeto (F2-12).
    this.#engine = new SandboxEngine(storageOf(ctx.storage), Date.now, (tenantId, event) =>
      ctx.waitUntil(publishLiveEvent(env?.LIVE_INSPECTOR, tenantId, event)),
    );
  }

  fetch(request: Request): Promise<Response> {
    return handleSandboxRequest(this.#engine, request);
  }

  alarm(): Promise<void> {
    return this.#engine.alarm();
  }
}

function storageOf(storage: DurableObjectStorage): SandboxStorage {
  return {
    get: <T>(key: string) => storage.get<T>(key),
    put: <T>(key: string, value: T) => storage.put<T>(key, value),
    delete: async (keys: string[]) => {
      if (keys.length > 0) await storage.delete(keys);
    },
    deleteAll: () => storage.deleteAll(),
    list: <T>(prefix: string) => storage.list<T>({ prefix }),
    setAlarm: (time: number) => storage.setAlarm(time),
    deleteAlarm: () => storage.deleteAlarm(),
  };
}
