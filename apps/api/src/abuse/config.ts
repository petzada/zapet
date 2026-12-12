// Limiares do kill-switch automático (F6-05, D-87, D-142). Ficam aqui, num objeto só, e não
// espalhados como constantes soltas: mudar um limiar é mudar este arquivo num PR (repositório
// público, D-110: gatilho antiabuso é código, não secret). Os testes passam outra config.

import type { WebhookEventSource } from '@zapet/contracts';

/** Tipos de sinal que contam para a pausa. São também os valores gravados no banco. */
export type SignalKind = 'new_number' | 'group_broadcast' | 'logged_out' | 'phone_changed';

export interface SignalRule {
  /** Janela da contagem, em milissegundos. */
  readonly windowMs: number;
  /** Contagem que pausa a conta (pausa quando `contagem >= pauseAt`). */
  readonly pauseAt: number;
}

export interface KillSwitchConfig {
  /**
   * Números que nunca mandaram mensagem para a instância, contados por conta (todas as
   * instâncias somadas). D-142: pausa com **mais de 300** em 24 h, então `pauseAt` é 301.
   */
  readonly newNumbers: SignalRule;
  /**
   * Aviso em massa em grupo: o mesmo texto enviado a muitos grupos. D-142, ponto de partida
   * aprovado pelo fundador: 20 ou mais grupos em 1 h.
   */
  readonly groupBroadcast: SignalRule;
  /** Quedas `logged_out` (D-87, D-142): 3 em 7 dias. */
  readonly loggedOut: SignalRule;
  /** Trocas de número (`instance.phone_changed`): 3 em 7 dias. */
  readonly phoneChanges: SignalRule;
  /**
   * Origens de envio que contam nos sinais de envio (números novos e aviso em grupo). D-142:
   * `mcp` conta como a API. `phone` (o dono mandando pelo celular) não conta.
   */
  readonly countedSources: readonly WebhookEventSource[];
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const KILL_SWITCH_CONFIG: KillSwitchConfig = {
  newNumbers: { windowMs: DAY_MS, pauseAt: 301 },
  groupBroadcast: { windowMs: HOUR_MS, pauseAt: 20 },
  loggedOut: { windowMs: 7 * DAY_MS, pauseAt: 3 },
  phoneChanges: { windowMs: 7 * DAY_MS, pauseAt: 3 },
  countedSources: ['api', 'mcp', 'playground'],
};

/** Regra de cada tipo de sinal, na ordem em que a avaliação confere. */
export function rulesOf(config: KillSwitchConfig): readonly [SignalKind, SignalRule][] {
  return [
    ['new_number', config.newNumbers],
    ['group_broadcast', config.groupBroadcast],
    ['logged_out', config.loggedOut],
    ['phone_changed', config.phoneChanges],
  ];
}

/** Quanto tempo um sinal ainda pode contar: a maior janela, com folga para relógio atrasado. */
export function retentionMs(config: KillSwitchConfig): number {
  return 2 * Math.max(...rulesOf(config).map(([, rule]) => rule.windowMs));
}
