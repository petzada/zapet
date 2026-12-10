// Cliente do sandbox para as rotas da API (envio da F2-07, painel, entrega da F2-10). Quem
// chama já autorizou a instância pela key ou pela sessão (store de instâncias: tenant, projeto
// e modo `test`); o cliente só endereça o DO certo e devolve erros como `ApiError`.
//
// O nome do DO leva tenant e instância: uma instância de outro tenant nunca cai no mesmo DO,
// mesmo com o mesmo uuid (PLANO §1.2 regra 3).
import type { WebhookEvent } from '@zapet/contracts';
import type {
  DisconnectReason,
  SandboxInboundInput,
  SandboxInboundResult,
  SandboxSendInput,
  SandboxSendResult,
  SandboxStatusResult,
  SandboxTarget,
} from './engine.js';
import {
  apiErrorFrom,
  SANDBOX_ORIGIN,
  type SandboxOp,
  type SandboxRequestBody,
} from './protocol.js';

/** O que o cliente usa do binding `DurableObjectNamespace` (e o fake dos testes). */
export interface SandboxNamespace {
  idFromName(name: string): unknown;
  get(id: never): { fetch(request: Request): Promise<Response> };
}

/** Nome do DO de uma instância de teste de um tenant. */
export function sandboxObjectName(target: Pick<SandboxTarget, 'tenantId' | 'instanceId'>): string {
  return `sandbox:${target.tenantId}:${target.instanceId}`;
}

/** Cliente do binding `SANDBOX`, ou `null` se o Worker rodar sem ele (testes de rota). */
export function sandboxFromEnv(
  env: { readonly SANDBOX?: SandboxNamespace } | undefined,
): SandboxClient | null {
  return env?.SANDBOX ? new SandboxClient(env.SANDBOX) : null;
}

export class SandboxClient {
  readonly #namespace: SandboxNamespace;

  constructor(namespace: SandboxNamespace) {
    this.#namespace = namespace;
  }

  /** A instância de teste "conecta" na hora (D-26). Idempotente. */
  connect(target: SandboxTarget): Promise<SandboxStatusResult> {
    return this.#call('connect', { target });
  }

  status(target: SandboxTarget): Promise<SandboxStatusResult> {
    return this.#call('status', { target });
  }

  /** Envio simulado; números mágicos (D-93.10) viram `ApiError` ou `message.failed`. */
  send(target: SandboxTarget, input: SandboxSendInput): Promise<SandboxSendResult> {
    return this.#call('send', { target, send: input });
  }

  /** "Simular mensagem recebida" (D-26). */
  simulateInbound(
    target: SandboxTarget,
    input: SandboxInboundInput,
  ): Promise<SandboxInboundResult> {
    return this.#call('inbound', { target, inbound: input });
  }

  disconnect(target: SandboxTarget, reason?: DisconnectReason): Promise<SandboxStatusResult> {
    return this.#call('disconnect', { target, ...(reason !== undefined && { reason }) });
  }

  /** Eventos gravados no sandbox, do mais antigo ao mais novo (depois de `after`, se dado). */
  async events(target: SandboxTarget, after?: string): Promise<WebhookEvent[]> {
    const body = await this.#call<{ data: WebhookEvent[] }>('events', {
      target,
      ...(after !== undefined && { after }),
    });
    return body.data;
  }

  async delete(target: SandboxTarget): Promise<void> {
    await this.#call('delete', { target });
  }

  async #call<T>(op: SandboxOp, body: SandboxRequestBody): Promise<T> {
    const id = this.#namespace.idFromName(sandboxObjectName(body.target));
    const stub = this.#namespace.get(id as never);
    const response = await stub.fetch(
      new Request(`${SANDBOX_ORIGIN}/${op}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
    if (!response.ok) throw await apiErrorFrom(response);
    return (await response.json()) as T;
  }
}
