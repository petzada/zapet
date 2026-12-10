// Webhook do Sentry (integração interna, "Internal Integration"). Regras:
// - Assinatura: `Sentry-Hook-Signature` é o HMAC-SHA256 em hex do corpo cru, com o Client
//   Secret da integração como chave. Sem assinatura válida, nada é repassado.
// - Só alertas viram mensagem: `event_alert` (regra de alerta de issue) e `metric_alert`
//   (alerta de métrica, ex.: taxa de 5xx). É a regra no Sentry que decide o que é crítico
//   (D-74); issue nova sem regra vai para o resumo diário, não para o Telegram.
// - Do payload sai só uma lista fechada de campos (título, nível, regra, link, request_id,
//   rota). Corpo de requisição, usuário, contexto e breadcrumbs nunca são lidos (D-40, D-73).

/** Recursos do webhook que viram alerta no Telegram. */
export const ALERT_RESOURCES = new Set(['event_alert', 'metric_alert']);

/** Teto de caracteres do título repassado (o Telegram aceita até 4096 no texto inteiro). */
export const TITLE_MAX = 200;

export interface Alert {
  readonly kind: 'issue' | 'metric';
  /** `triggered`, `critical`, `warning` ou `resolved`. */
  readonly action: string;
  readonly title: string;
  readonly level?: string;
  readonly rule?: string;
  readonly url?: string;
  readonly requestId?: string;
  readonly route?: string;
}

/** Confere a assinatura do Sentry em tempo constante (`crypto.subtle.verify`). */
export async function verifySentrySignature(
  secret: string,
  rawBody: ArrayBuffer,
  signatureHex: string | undefined,
): Promise<boolean> {
  const signature = hexToBytes(signatureHex?.trim() ?? '');
  if (signature?.length !== 32) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  return crypto.subtle.verify('HMAC', key, signature, rawBody);
}

/** Assina um corpo como o Sentry assina. Usado nos testes e para conferir à mão. */
export async function signSentryBody(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | undefined {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return undefined;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/**
 * Converte o payload do webhook num alerta. Devolve `undefined` quando o recurso não é de
 * alerta ou o payload não tem o mínimo (título).
 */
export function toAlert(resource: string, payload: unknown): Alert | undefined {
  if (!ALERT_RESOURCES.has(resource) || !isRecord(payload)) return undefined;
  const action = str(payload.action) ?? 'triggered';
  const data = isRecord(payload.data) ? payload.data : undefined;
  if (!data) return undefined;

  if (resource === 'event_alert') {
    const event = isRecord(data.event) ? data.event : undefined;
    const title = str(event?.title);
    if (!event || !title) return undefined;
    const tags = readTags(event.tags);
    return compact<Alert>({
      kind: 'issue',
      action,
      title: clip(title),
      level: str(event.level),
      rule: str(data.triggered_rule),
      url: httpsUrl(event.web_url) ?? httpsUrl(event.issue_url),
      requestId: tags.get('request_id'),
      route: joinRoute(tags.get('method'), tags.get('route')),
    });
  }

  const title = str(data.description_title);
  if (!title) return undefined;
  const metricAlert = isRecord(data.metric_alert) ? data.metric_alert : undefined;
  const alertRule = isRecord(metricAlert?.alert_rule) ? metricAlert.alert_rule : undefined;
  return compact<Alert>({
    kind: 'metric',
    action,
    title: clip(title),
    level: action === 'critical' || action === 'warning' ? action : undefined,
    rule: str(alertRule?.name),
    url: httpsUrl(data.web_url),
  });
}

/** Texto puro da mensagem do Telegram (sem `parse_mode`, nada a escapar). */
export function formatAlert(alert: Alert): string {
  const head = alert.action === 'resolved' ? '[RESOLVIDO] Zapet' : '[CRÍTICO] Zapet';
  const lines = [head, alert.title];
  if (alert.rule) lines.push(`Regra: ${alert.rule}`);
  if (alert.level) lines.push(`Nível: ${alert.level}`);
  if (alert.route) lines.push(`Rota: ${alert.route}`);
  if (alert.requestId) lines.push(`request_id: ${alert.requestId}`);
  if (alert.url) lines.push(alert.url);
  return lines.join('\n');
}

function readTags(raw: unknown): Map<string, string> {
  const tags = new Map<string, string>();
  if (!Array.isArray(raw)) return tags;
  for (const item of raw) {
    // O Sentry manda as tags do evento como pares `[chave, valor]`; aceita também `{key, value}`.
    const [key, value] = Array.isArray(item)
      ? [item[0], item[1]]
      : isRecord(item)
        ? [item.key, item.value]
        : [];
    const k = str(key);
    const v = str(value);
    if (k && v) tags.set(k, clip(v, 100));
  }
  return tags;
}

function joinRoute(method: string | undefined, route: string | undefined): string | undefined {
  if (!route) return undefined;
  return method ? `${method} ${route}` : route;
}

function httpsUrl(value: unknown): string | undefined {
  const url = str(value);
  if (!url) return undefined;
  try {
    return new URL(url).protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

function clip(value: string, max = TITLE_MAX): string {
  const oneLine = value.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Tira as chaves `undefined` (o tsconfig usa `exactOptionalPropertyTypes`). */
function compact<T extends object>(value: { [K in keyof T]: T[K] | undefined }): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}
