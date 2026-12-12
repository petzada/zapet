// Modelo de IA do agente (F8-04, D-132, D-133). A execução só conhece a porta `AgentModel`; em
// produção ela chama a API da Anthropic pelo SDK oficial, e nos testes entra um modelo falso
// (nenhuma chamada real no CI, D-109).
//
// Repositório público (D-110, D-133):
// - `ANTHROPIC_API_KEY` é secret do Worker. Sem ela, o agente não responde (a execução registra
//   um aviso sem dado pessoal e o fluxo de mensagens segue igual).
// - `AGENT_MODEL` é o modelo da linha Agentes (padrão no `wrangler.jsonc`).
// - `AGENT_PREMIUM_MODEL` é o "modelo de ponta" do degrau Agência: só variável/secret, sem valor
//   no código nem no `wrangler.jsonc`, e nenhum texto cita o nome dele. Sem ela, o Agência usa o
//   modelo da linha Agentes e a execução registra um aviso.
import Anthropic from '@anthropic-ai/sdk';
import { hasFeature, type PlanId } from '@zapet/pricing';

/** Pedido ao modelo: o corpo do `POST /v1/messages`, sem streaming. */
export type ModelRequest = Anthropic.MessageCreateParamsNonStreaming;

/** Porta do modelo. Lança em falha da API (a execução decide se tenta de novo). */
export interface AgentModel {
  complete(request: ModelRequest): Promise<Anthropic.Message>;
}

export interface AgentModelEnv {
  /** Chave da API da Anthropic (secret do Worker). */
  readonly ANTHROPIC_API_KEY?: string;
  /** Id do modelo da linha Agentes. */
  readonly AGENT_MODEL?: string;
  /** Id do modelo de ponta do degrau Agência (só variável/secret, nunca no código). */
  readonly AGENT_PREMIUM_MODEL?: string;
}

/** Modelos configurados. `standard` `null`: sem modelo, o agente não responde. */
export interface ModelChoice {
  readonly standard: string | null;
  readonly premium: string | null;
}

export function modelChoiceFromEnv(env: AgentModelEnv): ModelChoice {
  return {
    standard: env.AGENT_MODEL?.trim() || null,
    premium: env.AGENT_PREMIUM_MODEL?.trim() || null,
  };
}

/**
 * Id do modelo para o plano: quem tem o recurso `frontier_model` (Agência) usa o modelo de ponta, se configurado; o resto, o da linha
 * Agentes. `premiumMissing` avisa que o Agência caiu no modelo da linha Agentes.
 */
export function modelFor(
  choice: ModelChoice,
  plan: PlanId,
): { model: string | null; premiumMissing: boolean } {
  if (hasFeature(plan, 'frontier_model')) {
    if (choice.premium) return { model: choice.premium, premiumMissing: false };
    return { model: choice.standard, premiumMissing: true };
  }
  return { model: choice.standard, premiumMissing: false };
}

/** Tempo máximo de uma chamada ao modelo. */
export const AGENT_MODEL_TIMEOUT_MS = 30_000;
/** Novas tentativas do próprio SDK numa chamada (além delas, a fila tenta de novo). */
export const AGENT_MODEL_SDK_RETRIES = 1;

/** Cliente real, pelo SDK oficial. `null` sem a chave. */
export function anthropicModelFromEnv(env: AgentModelEnv): AgentModel | null {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) return null;
  // O SDK repete uma vez o que vale repetir (429, 5xx, 529 overloaded, rede); depois disso a
  // execução volta para a fila com espera crescente (consumer.ts). Timeout curto: resposta de
  // WhatsApp é pequena, e a posse da execução (`AGENT_LEASE_SECONDS`) cobre o pior caso.
  const client = new Anthropic({
    apiKey,
    maxRetries: AGENT_MODEL_SDK_RETRIES,
    timeout: AGENT_MODEL_TIMEOUT_MS,
  });
  return {
    complete: (request) => client.messages.create(request),
  };
}

/** Erro da API que não adianta repetir (pedido inválido, chave errada, sem permissão). */
export function isPermanentModelError(error: unknown): boolean {
  return (
    error instanceof Anthropic.BadRequestError ||
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError ||
    error instanceof Anthropic.NotFoundError
  );
}
