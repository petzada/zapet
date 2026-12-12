// Alerta da pausa automática para o fundador (D-74, D-87). O caminho já existente da F6-07: o
// Worker da API manda um evento ao Sentry, uma regra de alerta no Sentry (tag
// `alert:kill_switch`) chama o webhook do Worker `apps/alerts`, e ele repassa ao Telegram. O bot
// do Telegram (#88) é do fundador: enquanto ele não existe, o Worker de alertas responde que o
// Telegram não está configurado e nada quebra aqui. Sem `SENTRY_DSN`, o SDK fica desligado e o
// alerta só fica no log.
//
// O alerta leva só metadados: id da conta, sinal, contagem e limiar. Nunca telefone, conteúdo ou
// hash de texto (D-40, D-73).
import * as Sentry from '@sentry/cloudflare';
import type { SignalKind } from './config.js';

export interface PauseAlert {
  readonly tenantId: string;
  readonly signal: SignalKind;
  readonly observed: number;
  readonly threshold: number;
  readonly windowMs: number;
  readonly pausedAt: Date;
}

/** Para onde vai o alerta da pausa. Em teste, `memoryAlerter`. */
export interface KillSwitchAlerter {
  paused(alert: PauseAlert): void | Promise<void>;
}

const SIGNAL_LABEL: Record<SignalKind, string> = {
  new_number: 'números novos',
  group_broadcast: 'aviso em massa em grupos',
  logged_out: 'quedas logged_out',
  phone_changed: 'trocas de número',
};

/** Título do alerta (vira o título no Telegram). Sem dado de cliente além do id da conta. */
export function pauseTitle(alert: PauseAlert): string {
  return `Kill-switch: conta ${alert.tenantId} pausada (${SIGNAL_LABEL[alert.signal]}: ${alert.observed} em ${windowLabel(alert.windowMs)}, limiar ${alert.threshold})`;
}

function windowLabel(ms: number): string {
  const hours = ms / (60 * 60 * 1000);
  if (hours >= 24 && hours % 24 === 0) return `${hours / 24} d`;
  if (hours >= 1 && Number.isInteger(hours)) return `${hours} h`;
  return `${Math.round(ms / 60_000)} min`;
}

/** Evento `fatal` no Sentry com a tag que a regra de alerta crítico filtra (D-74). */
export const sentryAlerter: KillSwitchAlerter = {
  paused(alert) {
    Sentry.withScope((scope) => {
      scope.setLevel('fatal');
      scope.setTags({
        alert: 'kill_switch',
        signal: alert.signal,
        tenant_id: alert.tenantId,
      });
      scope.setContext('kill_switch', {
        observed: alert.observed,
        threshold: alert.threshold,
        window_seconds: Math.round(alert.windowMs / 1000),
        paused_at: alert.pausedAt.toISOString(),
      });
      // Uma issue por conta: cada pausa nova da mesma conta é um evento novo nela.
      scope.setFingerprint(['kill-switch', alert.tenantId]);
      Sentry.captureMessage(pauseTitle(alert), 'fatal');
    });
  },
};

/** Alertas guardados em memória, para os testes. */
export function memoryAlerter(): KillSwitchAlerter & { readonly sent: PauseAlert[] } {
  const sent: PauseAlert[] = [];
  return {
    sent,
    paused(alert) {
      sent.push(alert);
    },
  };
}
