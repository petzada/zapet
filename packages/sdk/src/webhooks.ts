// `zapet.webhooks.verify(req)` (D-25): confere a assinatura `Zapet-Signature` (D-24) e
// devolve o evento tipado.
//
// Esquema (o mesmo de apps/api/src/webhooks/crypto.ts, que assina as entregas):
//   Zapet-Signature: t=<unix>,v1=<hex>
//   v1 = HMAC-SHA256(chave = segredo inteiro `whsec_...` em UTF-8, mensagem = `<t>.<corpo cru>`)
// O `t` precisa estar a até 5 minutos de agora (proteção contra replay). A comparação do
// HMAC é em tempo constante. Só Web Crypto: roda em Node, Deno, Bun e Edge.
import { readEnv } from './core.js';
import { ZapetWebhookVerificationError } from './errors.js';
import type { WebhookEvent } from './generated/openapi.js';

/** Header da assinatura (D-24). */
export const WEBHOOK_SIGNATURE_HEADER = 'Zapet-Signature';
/** Tolerância padrão entre o `t` da assinatura e agora. */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

const SIGNATURE_PATTERN = /^t=(\d+),v1=([0-9a-f]{64})$/;
const encoder = new TextEncoder();

export interface VerifyOptions {
  /** Segredo `whsec_...`. Padrão: o do `new Zapet({ webhookSecret })` ou env `ZAPET_WEBHOOK_SECRET`. */
  secret?: string | undefined;
  /** Segundos de tolerância do `t`. Padrão: 300. */
  toleranceSeconds?: number | undefined;
  /** Agora, em segundos Unix (para testes). */
  nowSeconds?: number | undefined;
}

/** Corpo cru e header, para frameworks que já leram a requisição (Express com `express.raw`). */
export interface RawWebhook {
  payload: string;
  signature: string | null | undefined;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
  return [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export class Webhooks {
  constructor(private readonly defaultSecret?: string) {}

  private secret(options: VerifyOptions): string {
    const secret = options.secret ?? this.defaultSecret ?? readEnv('ZAPET_WEBHOOK_SECRET');
    if (!secret) {
      throw new ZapetWebhookVerificationError(
        'missing_secret',
        'Falta o segredo do webhook: passe `webhookSecret` ou defina a env `ZAPET_WEBHOOK_SECRET`.',
      );
    }
    return secret;
  }

  /**
   * Confere a assinatura e devolve o evento. Recebe o `Request` do runtime (Deno, Bun,
   * Workers, Next.js, Supabase) ou `{ payload, signature }` com o corpo cru.
   * Lança `ZapetWebhookVerificationError` (responda 400) se algo não bater.
   *
   * O corpo do `Request` é lido aqui: não leia antes com `req.json()`.
   */
  async verify(input: Request | RawWebhook, options: VerifyOptions = {}): Promise<WebhookEvent> {
    const { payload, signature } = isRequestLike(input)
      ? { payload: await input.text(), signature: input.headers.get(WEBHOOK_SIGNATURE_HEADER) }
      : input;
    await this.assertSignature(payload, signature, options);
    try {
      const event = JSON.parse(payload) as WebhookEvent;
      if (typeof event !== 'object' || event === null || typeof event.type !== 'string') {
        throw new Error('envelope sem `type`');
      }
      return event;
    } catch {
      throw new ZapetWebhookVerificationError(
        'invalid_payload',
        'A assinatura bate, mas o corpo não é um evento do Zapet em JSON.',
      );
    }
  }

  /** Só a conferência da assinatura, sem lançar: `true` se o header vale para o corpo. */
  async verifySignature(
    payload: string,
    signature: string | null | undefined,
    options: VerifyOptions = {},
  ): Promise<boolean> {
    try {
      await this.assertSignature(payload, signature, options);
      return true;
    } catch (error) {
      if (error instanceof ZapetWebhookVerificationError && error.reason !== 'missing_secret') {
        return false;
      }
      throw error;
    }
  }

  /**
   * Gera um `Zapet-Signature` válido para um corpo, para testar o seu endpoint sem o Zapet
   * (mesmo formato das entregas reais).
   */
  async sign(
    payload: string,
    options: { secret?: string; timestampSeconds?: number } = {},
  ): Promise<string> {
    const secret = this.secret(options);
    const t = options.timestampSeconds ?? Math.floor(Date.now() / 1000);
    return `t=${t},v1=${await hmacHex(secret, `${t}.${payload}`)}`;
  }

  private async assertSignature(
    payload: string,
    signature: string | null | undefined,
    options: VerifyOptions,
  ): Promise<void> {
    const secret = this.secret(options);
    if (!signature) {
      throw new ZapetWebhookVerificationError(
        'missing_signature',
        `Requisição sem o header ${WEBHOOK_SIGNATURE_HEADER}: não veio do Zapet.`,
      );
    }
    const match = SIGNATURE_PATTERN.exec(signature);
    if (!match) {
      throw new ZapetWebhookVerificationError(
        'invalid_signature',
        `${WEBHOOK_SIGNATURE_HEADER} fora do formato t=<unix>,v1=<hex>.`,
      );
    }
    const t = Number(match[1]);
    const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    const tolerance = options.toleranceSeconds ?? WEBHOOK_TOLERANCE_SECONDS;
    if (Math.abs(now - t) > tolerance) {
      throw new ZapetWebhookVerificationError(
        'timestamp_out_of_tolerance',
        `Assinatura de ${Math.abs(now - t)} s atrás, fora da tolerância de ${tolerance} s (replay?). Confira o relógio do servidor.`,
      );
    }
    const expected = await hmacHex(secret, `${t}.${payload}`);
    if (!constantTimeEqual(expected, match[2] ?? '')) {
      throw new ZapetWebhookVerificationError(
        'invalid_signature',
        'Assinatura não confere: segredo errado ou corpo alterado (use o corpo cru, sem reformatar o JSON).',
      );
    }
  }
}

/** `Request` de outro realm (polyfill, undici de outra versão) não passa no `instanceof`. */
function isRequestLike(value: unknown): value is Request {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Request).text === 'function' &&
    typeof (value as Request).headers?.get === 'function'
  );
}
