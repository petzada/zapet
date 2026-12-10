// Textos da tela de Webhooks: horas, durações, o código de cada linha e a explicação de cada
// falha em linguagem de gente (design/telas/webhooks.html, quadros 01 e 04 e folha S1).
import { WEBHOOK_TIMEOUT_MS } from '@zapet/contracts';
import type { Attempt, Delivery, DeliveryError, UrlTest } from './api';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const two = (value: number): string => String(value).padStart(2, '0');

/** "14:31:40": a hora de uma entrega, na lista e na linha do tempo. */
export function clock(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}

/** "09h14": hora curta, nos textos corridos. */
export function shortHour(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : `${two(at.getHours())}h${two(at.getMinutes())}`;
}

/** "30 s", "4 min", "2 h", "3 dias": uma duração arredondada. */
export function duration(ms: number): string {
  const value = Math.max(0, ms);
  if (value < MINUTE) return `${Math.max(1, Math.round(value / SECOND))} s`;
  if (value < HOUR) return `${Math.round(value / MINUTE)} min`;
  if (value < DAY) return `${Math.round(value / HOUR)} h`;
  const days = Math.round(value / DAY);
  return days === 1 ? '1 dia' : `${days} dias`;
}

/** "em 4 min" para uma data no futuro; "agora" se já passou. */
export function inTime(iso: string, now: Date): string {
  const left = new Date(iso).getTime() - now.getTime();
  if (Number.isNaN(left)) return '';
  return left <= 0 ? 'agora' : `em ${duration(left)}`;
}

/** "agora", "há 3 min", "há 2 h", "há 3 dias". */
export function ago(iso: string, now: Date): string {
  const passed = now.getTime() - new Date(iso).getTime();
  if (Number.isNaN(passed)) return '';
  return passed < MINUTE ? 'agora' : `há ${duration(passed)}`;
}

/** "hoje às 09h14" ou "em 08/12 às 09h14". */
export function dayAndHour(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const sameDay =
    at.getFullYear() === now.getFullYear() &&
    at.getMonth() === now.getMonth() &&
    at.getDate() === now.getDate();
  const day = sameDay ? 'hoje' : `em ${two(at.getDate())}/${two(at.getMonth() + 1)}`;
  return `${day} às ${shortHour(iso)}`;
}

/** "88 ms", "2,1 s": o tempo de resposta do app. */
export function latency(ms: number | null): string {
  if (ms === null) return '—';
  if (ms < SECOND) return `${Math.round(ms)} ms`;
  return `${(ms / SECOND).toFixed(1).replace('.', ',')} s`;
}

/** "98,6%": a parte das entregas que chegou. */
export function percent(rate: number): string {
  const value = Math.round(Math.min(1, Math.max(0, rate)) * 1000) / 10;
  return `${String(value).replace('.', ',')}%`;
}

const HTTP_NAMES: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  307: 'Temporary Redirect',
  308: 'Permanent Redirect',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  409: 'Conflict',
  410: 'Gone',
  413: 'Payload Too Large',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

/** "500 Internal Server Error". */
export function httpLabel(status: number): string {
  const name = HTTP_NAMES[status];
  return name ? `${status} ${name}` : String(status);
}

const TIMEOUT_SECONDS = Math.round(WEBHOOK_TIMEOUT_MS / SECOND);

export type Tone = 'ok' | 'err' | 'wait' | 'run';

export interface RowCode {
  /** Texto da coluna da direita; `null` é o andamento (spinner). */
  readonly text: string | null;
  readonly tone: Tone;
}

interface Outcome {
  readonly statusCode: number | null;
  readonly error: DeliveryError | null;
}

function outcomeCode({ statusCode, error }: Outcome): string {
  if (error === 'timeout') return 'timeout';
  if (error === 'network') return 'sem conexão';
  if (error === 'blocked_url') return 'bloqueada';
  return statusCode === null ? 'falhou' : String(statusCode);
}

/** A coluna da direita de uma linha da lista: `200`, `500`, `timeout` ou o andamento. */
export function rowCode(delivery: Delivery): RowCode {
  if (delivery.status === 'succeeded') {
    return { text: String(delivery.lastStatusCode ?? 200), tone: 'ok' };
  }
  if (delivery.status === 'paused') return { text: 'guardado', tone: 'wait' };
  if (delivery.status === 'discarded') return { text: 'descartado', tone: 'run' };
  if (delivery.status === 'expired') return { text: 'expirou', tone: 'run' };
  if (delivery.attempts === 0 || delivery.status === 'sending') return { text: null, tone: 'run' };
  return {
    text: outcomeCode({ statusCode: delivery.lastStatusCode, error: delivery.lastError }),
    tone: 'err',
  };
}

/** A coluna da direita de uma tentativa na linha do tempo. */
export function attemptCode(attempt: Attempt): RowCode {
  const ok = attempt.error === null && attempt.statusCode !== null;
  return { text: ok ? String(attempt.statusCode) : outcomeCode(attempt), tone: ok ? 'ok' : 'err' };
}

/** A segunda linha de uma entrega na lista: tentativa, próxima, reenvio. */
export function rowSub(delivery: Delivery, now: Date): string | null {
  if (delivery.kind === 'redelivery' && delivery.redeliveryOf) {
    const result =
      delivery.status === 'succeeded'
        ? 'funcionou'
        : delivery.attempts === 0
          ? 'enviando'
          : 'falhou de novo';
    return `reenvio de ${delivery.redeliveryOf} · ${result}`;
  }
  if (delivery.status === 'paused') return 'webhook pausado · guardado por até 72 h';
  if (delivery.status === 'discarded') return 'descartado ao reativar o webhook';
  if (delivery.status === 'expired') return 'passou de 72 h guardado e não foi entregue';
  if (delivery.status === 'pending' && delivery.attempts > 0) {
    const lead =
      delivery.lastError === 'timeout'
        ? `${TIMEOUT_SECONDS} s sem resposta`
        : `${delivery.attempts}ª tentativa`;
    return delivery.nextAttemptAt
      ? `${lead} · próxima ${inTime(delivery.nextAttemptAt, now)}`
      : lead;
  }
  if (delivery.status === 'failed' && delivery.maxAttempts > 1) {
    return `${delivery.attempts} de ${delivery.maxAttempts} tentativas · paramos de tentar`;
  }
  if (delivery.kind === 'test') return 'evento de teste';
  return null;
}

/** Se a última tentativa falhou: é o que o "Só falhas" mostra. */
export function isFailure(delivery: Delivery): boolean {
  return delivery.lastAttemptAt !== null && delivery.status !== 'succeeded';
}

export interface Why {
  /** A frase em negrito: o que aconteceu. */
  readonly lead: string;
  /** O que fazer agora. Trechos entre crases viram código. */
  readonly rest: string;
}

/**
 * Por que a entrega falhou e o que fazer (quadros 01 e 04, folha S1). `paused`: o endpoint
 * está pausado, então não existe "próxima tentativa" para esperar.
 */
export function explainFailure(outcome: Outcome, paused = false): Why {
  const after = paused
    ? 'Corrija, edite a URL se ela mudou e reative o webhook.'
    : 'Corrija e clique em Reenviar, ou espere a próxima tentativa automática.';
  if (outcome.error === 'timeout') {
    return {
      lead: `Seu app não respondeu em ${TIMEOUT_SECONDS} segundos.`,
      rest: 'Responda 200 logo que receber e processe depois (fila ou background). Funções que "dormem" no plano grátis costumam demorar na primeira chamada.',
    };
  }
  if (outcome.error === 'network') {
    return {
      lead: 'Não conseguimos conectar no seu app.',
      rest: 'O endereço não respondeu: confira se o app está no ar e se a URL está certa.',
    };
  }
  if (outcome.error === 'blocked_url') {
    return {
      lead: 'A URL do webhook não pode receber eventos.',
      rest: 'Ela precisa ser um endereço público com https://. Edite a URL e tente de novo.',
    };
  }
  if (outcome.error === 'redirect') {
    return {
      lead: `Seu app respondeu com um redirecionamento (${outcome.statusCode ?? '3xx'}).`,
      rest: 'O Zapet não segue redirecionamento. Edite a URL para o endereço final, com https://.',
    };
  }
  const status = outcome.statusCode;
  if (status === 401 || status === 403) {
    return {
      lead: `Seu app recusou a assinatura (${status}).`,
      rest: 'Confira se o segredo é o deste modo (teste e produção têm segredos diferentes) e use `zapet.webhooks.verify(req)` com o corpo bruto.',
    };
  }
  if (status === 404) {
    return {
      lead: 'Seu app respondeu 404 (página não encontrada).',
      rest: paused
        ? 'A URL mudou? Confira se a rota existe, edite a URL e reative.'
        : 'A URL mudou? Confira se a rota existe e edite a URL.',
    };
  }
  if (status !== null && status >= 500) {
    return {
      lead: `Seu app respondeu ${status}.`,
      rest: `O erro aconteceu no seu código. ${after}`,
    };
  }
  if (status !== null) {
    return {
      lead: `Seu app respondeu ${status}.`,
      rest: `O Zapet só conta como entregue uma resposta 2xx. ${after}`,
    };
  }
  return { lead: 'A entrega falhou.', rest: after };
}

/** O resultado do teste de uma URL, na folha S3 ("Seu app respondeu 200 em 140 ms."). */
export function urlTestText(test: UrlTest): string {
  if (test.ok) {
    const time = test.latencyMs === null ? '' : ` em ${latency(test.latencyMs)}`;
    return `Seu app respondeu ${test.statusCode ?? 200}${time}.`;
  }
  const why = explainFailure({ statusCode: test.statusCode, error: test.error });
  return `${why.lead} ${why.rest}`;
}

/** "primeira entrega", "depois de 30 s": a distância entre duas tentativas. */
export function attemptGap(attempt: Attempt, previous: Attempt | undefined): string {
  if (!previous) return 'primeira entrega';
  return `depois de ${duration(new Date(attempt.at).getTime() - new Date(previous.at).getTime())}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** De quem é o evento, para o cabeçalho do detalhe: o nome do contato, se o envelope tiver. */
export function payloadContact(payload: unknown): string | null {
  if (!isRecord(payload) || !isRecord(payload.data)) return null;
  const chat = payload.data.chat;
  if (!isRecord(chat)) return null;
  const name = typeof chat.name === 'string' ? chat.name.trim() : '';
  if (name) return name;
  return typeof chat.phone === 'string' && chat.phone ? chat.phone : null;
}

/** Resumo de um evento ao vivo para a linha da lista: contato e começo do texto. */
export function payloadSummary(payload: unknown): string | null {
  const contact = payloadContact(payload);
  if (!isRecord(payload) || !isRecord(payload.data)) return contact;
  const message = payload.data.message;
  const said = isRecord(message) && typeof message.text === 'string' ? message.text : null;
  if (contact && said) return `${contact}: "${said}"`;
  return contact ?? said;
}

/** O envelope como o app recebe: JSON com dois espaços. */
export function prettyJson(payload: unknown): string {
  try {
    return JSON.stringify(payload, null, 2) ?? '';
  } catch {
    return '';
  }
}

/** Endereços `lovable.app` publicam só as telas: não recebem webhook (D-93). */
export function isLovableUrl(value: string): boolean {
  try {
    const host = new URL(value.trim()).hostname.toLowerCase();
    return host === 'lovable.app' || host.endsWith('.lovable.app');
  } catch {
    return false;
  }
}

/** Problema que dá para ver na URL antes de mandar para a API; `null` se está boa. */
export function urlProblem(value: string): string | null {
  const text = value.trim();
  if (!text) return 'Cole a URL que vai receber os eventos.';
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return 'Essa URL não parece completa. Ela começa com https://.';
  }
  if (url.protocol !== 'https:') return 'A URL precisa começar com https://.';
  if (!url.hostname.includes('.')) {
    return 'Esse endereço só existe no seu computador. Use a URL pública do seu app.';
  }
  return null;
}

export const LOVABLE_PROBLEM =
  'Endereços lovable.app não recebem eventos: o Lovable publica só as telas. Crie uma Edge Function no Supabase e cole a URL dela.';

/** Prompt para o Lovable criar o webhook no lugar certo (em inglês, D-52). Sem segredo dentro. */
export const LOVABLE_PROMPT = `Create a Supabase Edge Function named "zapet-webhook" to receive Zapet webhooks.
- Set verify_jwt = false for this function in supabase/config.toml: Zapet does not send a Supabase JWT.
- Read the raw request body, then verify the "Zapet-Signature" header (HMAC-SHA256, format "t=<unix>,v1=<hex>") with the secret stored in the Supabase secret ZAPET_WEBHOOK_SECRET. Never hardcode the secret and never expose it to the browser.
- Reply 200 right away and process the event afterwards. Deduplicate events by their "id".
- When done, tell me the function URL (https://<project-ref>.supabase.co/functions/v1/zapet-webhook) so I can paste it in the Zapet dashboard.`;
