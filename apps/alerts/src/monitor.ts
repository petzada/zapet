// Vigia da API e do banco (D-74): a cada minuto o cron lê a `/_internal/status` da API, que
// responde 503 quando não alcança o banco. Avisa na queda e na volta, uma vez cada.
//
// Duas falhas seguidas antes de avisar: um deploy ou uma falha isolada de rede não vira alerta.
// O aviso só conta como dado quando algum canal o aceitou; senão, tenta de novo no minuto
// seguinte. Telegram primeiro; e-mail se o Telegram falhar ou não estiver configurado.
import { DigestError, escapeHtml, sendEmail } from './digest.js';
import { type Env, secret } from './env.js';
import type { Logger } from './log.js';
import { sendTelegram } from './telegram.js';

export const STATUS_URL = 'https://api.zapet.dev/_internal/status';
/** Acima do limite da sonda da API (5 s), para a API ter tempo de dizer que é o banco. */
export const CHECK_TIMEOUT_MS = 15_000;
/** Verificações seguidas com falha antes do aviso. */
export const FAILURES_BEFORE_ALERT = 2;

export type Health = 'ok' | 'database_down' | 'api_down';

export interface MonitorState {
  /** Falhas seguidas até agora. */
  readonly failures: number;
  /** Primeira falha da sequência, em ms. */
  readonly since: number;
  /** O aviso de queda já foi entregue. */
  readonly alerted: boolean;
}

export interface MonitorStore {
  load(): Promise<MonitorState | undefined>;
  save(state: MonitorState): Promise<void>;
  clear(): Promise<void>;
}

export interface MonitorDeps {
  readonly fetch: typeof fetch;
  readonly logger: Logger;
  readonly now: () => Date;
}

export async function checkHealth(fetcher: typeof fetch): Promise<Health> {
  try {
    const response = await fetcher(STATUS_URL, {
      headers: { 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    const body: unknown = await response.json().catch(() => null);
    const database =
      typeof body === 'object' && body !== null
        ? (body as Record<string, unknown>).database
        : undefined;
    if (response.ok && database === 'ok') return 'ok';
    return response.status === 503 && database === 'down' ? 'database_down' : 'api_down';
  } catch {
    return 'api_down';
  }
}

export async function runMonitor(env: Env, store: MonitorStore, deps: MonitorDeps): Promise<void> {
  const health = await checkHealth(deps.fetch);
  const previous = await store.load();
  const now = deps.now().getTime();

  if (health === 'ok') {
    if (!previous) return;
    if (previous.alerted) {
      const delivered = await notify(env, deps, recoveryNotice(previous.since, now));
      // Sem entrega, o estado fica: a volta é avisada no próximo minuto.
      if (!delivered) return;
    }
    await store.clear();
    return;
  }

  const failures = (previous?.failures ?? 0) + 1;
  const since = previous?.since ?? now;
  deps.logger({ level: 'error', event: `monitor_${health}`, count: failures });
  let alerted = previous?.alerted ?? false;
  if (!alerted && failures >= FAILURES_BEFORE_ALERT) {
    alerted = await notify(env, deps, downNotice(health, since));
  }
  await store.save({ failures, since, alerted });
}

interface Notice {
  readonly subject: string;
  readonly text: string;
  readonly idempotencyKey: string;
}

function downNotice(health: Exclude<Health, 'ok'>, since: number): Notice {
  const what =
    health === 'database_down'
      ? 'A API está no ar, mas não alcança o banco de dados. Envio, recebimento e painel estão parados.'
      : 'A API não está respondendo. Envio, recebimento e painel podem estar parados.';
  return {
    subject: health === 'database_down' ? 'Zapet: banco fora do ar' : 'Zapet: API fora do ar',
    text: `${what}\nDesde ${clock(since)} (horário de Brasília). Aviso de novo quando voltar.`,
    idempotencyKey: `zapet-alerts-down-${since}`,
  };
}

function recoveryNotice(since: number, now: number): Notice {
  const minutes = Math.max(1, Math.round((now - since) / 60_000));
  return {
    subject: 'Zapet: voltou ao normal',
    text: `A API e o banco estão respondendo. Ficou fora por cerca de ${minutes} min, desde ${clock(since)} (horário de Brasília).`,
    idempotencyKey: `zapet-alerts-up-${since}`,
  };
}

function clock(at: number): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);
}

/** Entrega por um canal. `true` se o Telegram ou o e-mail aceitou. */
async function notify(env: Env, deps: MonitorDeps, notice: Notice): Promise<boolean> {
  const botToken = secret(env.TELEGRAM_BOT_TOKEN);
  const chatId = secret(env.TELEGRAM_CHAT_ID);
  if (botToken && chatId) {
    const result = await sendTelegram(
      deps.fetch,
      { botToken, chatId },
      `${notice.subject}\n\n${notice.text}`,
    );
    if (result.ok) {
      deps.logger({ level: 'info', event: 'monitor_notified_telegram' });
      return true;
    }
    deps.logger({ level: 'error', event: 'telegram_failed', status: result.status });
  }

  const emailKey = secret(env.MILLIONSEND_API_KEY);
  const to = secret(env.ALERTS_EMAIL_TO);
  if (!emailKey || !to) {
    deps.logger({ level: 'error', event: 'monitor_not_delivered' });
    return false;
  }
  try {
    await sendEmail(deps.fetch, emailKey, {
      to,
      subject: notice.subject,
      text: notice.text,
      html: `<p>${escapeHtml(notice.text).replaceAll('\n', '<br>')}</p>`,
      idempotencyKey: notice.idempotencyKey,
    });
    deps.logger({ level: 'info', event: 'monitor_notified_email' });
    return true;
  } catch (error) {
    deps.logger({
      level: 'error',
      event: 'monitor_not_delivered',
      ...(error instanceof DigestError ? { status: error.httpStatus } : {}),
    });
    return false;
  }
}
