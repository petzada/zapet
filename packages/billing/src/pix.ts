// Pix pela Woovi (D-106, D-116, D-124): tipos, constantes e validação que o `WooviGateway` e o
// `FakePixGateway` dividem, para o fake recusar exatamente o que o adapter recusa.
//
// - Trial: mandato do Pix Automático na jornada 2 (`ONLY_RECURRENCY`), 1ª cobrança em D+7, valor
//   fixo = valor do plano, sem `minimumValue` (D-116). Só vale depois do `PIX_AUTOMATIC_APPROVED`.
// - Upgrade e extra: mandato novo na jornada 3 (`PAYMENT_ON_APPROVAL`), que autoriza o valor novo e
//   paga o 1º mês na hora; o antigo é encerrado antes; o crédito volta por reembolso parcial (D-124).
// - Pix avulso por QR (extra, upgrade, fatura em aberto): `POST /api/v1/charge` (D-86).
// - Tudo leva o `correlationID` com o prefixo `zapet-` (D-126): é a marca e a idempotência.
import { GatewayError } from './errors.js';
import { correlationIdFor } from './key.js';
import { normalizePayer, onlyDigits, sanitizeText } from './payer.js';
import type { Charge, GatewayCore, Payer, RefundReceipt } from './types.js';

/** Mínimo de uma cobrança Pix no Zapet (a taxa mínima da Woovi é R$ 0,50 por Pix). */
export const MIN_PIX_CENTS = 100;
/** O QR avulso vale no mínimo 5 minutos (regra da Woovi). */
export const PIX_QR_MIN_EXPIRES_S = 5 * 60;
/** Validade padrão do QR avulso: 24 h. */
export const PIX_QR_DEFAULT_EXPIRES_S = 24 * 60 * 60;
/** Teto da validade do QR avulso (regra do Zapet: fatura em aberto não fica pendurada). */
export const PIX_QR_MAX_EXPIRES_S = 30 * 24 * 60 * 60;
/** Dias do trial (D-08). A 1ª cobrança do mandato do trial cai em D+7. */
export const TRIAL_DAYS = 7;
/** Nas jornadas 1 e 2 a Woovi recusa 1ª cobrança a menos de 3 dias. */
export const MANDATE_MIN_LEAD_DAYS = 3;
/**
 * O QR de autorização continua aceito pela Woovi depois do prazo do Zapet; o Garimpo aplica um teto
 * de 3 dias (D-127). No trial isso casa com a regra do BC: a Woovi cria a cobrança 4 dias antes da
 * data (D+3), e o mandato precisa estar aprovado até lá, ou a cobrança falha com `MSUC`.
 */
export const MANDATE_APPROVAL_TTL_MS = 3 * 24 * 60 * 60_000;
/** A Woovi recusa o `comment` do mandato com 30 caracteres ou mais. */
export const MANDATE_COMMENT_MAX = 29;
/** Texto do contrato que o pagador vê na autorização. */
export const DEFAULT_MANDATE_COMMENT = 'Zapet assinatura mensal';
/**
 * A Woovi desiste de entregar o webhook depois de 8 tentativas (~42 min) e não reenvia sozinha:
 * uma conferência a cada 5 min consulta as parcelas (`findUnrecordedPaidInstallments`).
 */
export const PIX_RECONCILE_INTERVAL_MS = 5 * 60_000;
/** Quanto tempo a Woovi insiste num webhook (10 + 20 + ... + 1280 s). */
export const WOOVI_WEBHOOK_GIVE_UP_MS = 2_550_000;
/**
 * O webhook pode chegar antes de a parcela aparecer na consulta. A triagem responde 503 (a Woovi
 * repete) e a conferência cobre o resto: reprocessar por até 30 min.
 */
export const PIX_REPROCESS_WINDOW_MS = 30 * 60_000;

const DAY_MS = 24 * 60 * 60_000;

/**
 * - `ONLY_RECURRENCY` (jornada 2): só autoriza; a 1ª cobrança é na data pedida (trial).
 * - `PAYMENT_ON_APPROVAL` (jornada 3): autoriza e paga a 1ª parcela no mesmo QR (upgrade, extra).
 */
export type MandateJourney = 'ONLY_RECURRENCY' | 'PAYMENT_ON_APPROVAL';

/**
 * - `pending`: criado, esperando o pagador autorizar no banco.
 * - `approved`: autorizado (`PIX_AUTOMATIC_APPROVED`). Só aqui o número real é liberado.
 * - `rejected`: recusado ou revogado pelo pagador.
 * - `canceled`: encerrado pelo Zapet, ou pela Woovi depois das 3 retentativas do BC.
 * - `expired`: vencido sem uso.
 */
export type MandateStatus = 'pending' | 'approved' | 'rejected' | 'canceled' | 'expired';

export interface PixAddress {
  /** CEP, só dígitos. */
  readonly zipcode: string;
  readonly street: string;
  /** Número; vazio vira `s/n`. */
  readonly number: string;
  readonly neighborhood: string;
  readonly city: string;
  /** UF com duas letras. */
  readonly state: string;
  readonly complement?: string;
}

/** O Pix Automático exige o endereço (o checkout pede CEP e número só no Pix, D-116). */
export interface PixPayer extends Payer {
  readonly address: PixAddress;
}

export interface PixChargeRequest {
  /** Chave da cobrança; vira o `correlationID` (`zapet-...`), que é a idempotência. */
  readonly key: string;
  readonly amountCents: number;
  /** Validade do QR em segundos (mínimo 300). Padrão: 24 h. */
  readonly expiresInSeconds?: number;
  /** Opcional no Pix avulso. */
  readonly payer?: Payer;
}

/** Cobrança Pix: QR avulso ou parcela do Pix Automático. */
export interface PixCharge extends Charge {
  readonly method: 'pix';
  /** Pix copia e cola (o QR é este texto). Só no QR avulso ainda em aberto. */
  readonly brCode: string | null;
  readonly paymentLinkUrl: string | null;
  /** Fim da validade do QR avulso, em ms. */
  readonly expiresAt: number | null;
  /** Identificador do Pix recebido; o reembolso da parcela pede este. */
  readonly endToEndId: string | null;
  /** Mandato dono da parcela (`globalID`). `null` no QR avulso. */
  readonly mandateId: string | null;
  /** Já devolvido, em centavos (reembolsos em andamento ou concluídos). */
  readonly refundedCents: number;
}

export interface MandateRequest {
  /** Chave do mandato; vira o `correlationID`. Uma chave por autorização pedida. */
  readonly key: string;
  /** Valor fixo de cada mês: o valor do plano (D-116). */
  readonly amountCents: number;
  readonly payer: PixPayer;
  readonly journey: MandateJourney;
  /**
   * 1ª cobrança, em ms. Obrigatória na `ONLY_RECURRENCY` (pelo menos 3 dias à frente: no trial,
   * `trialFirstChargeAt`). Ignorada na `PAYMENT_ON_APPROVAL`, que cobra hoje.
   */
  readonly firstChargeAt?: number;
  /** Texto do contrato (menos de 30 caracteres, sem emoji). */
  readonly comment?: string;
}

export interface Mandate {
  /** `globalID` do mandato na Woovi. */
  readonly id: string;
  readonly key: string | null;
  readonly amountCents: number | null;
  readonly status: MandateStatus;
  readonly journey: MandateJourney | null;
  /** Pix copia e cola da autorização (o QR é este texto). */
  readonly emv: string | null;
  readonly paymentLinkUrl: string | null;
  readonly live: boolean;
}

export interface PixRefundRequest {
  /** Cobrança paga (`charge:...` ou `installment:...`). */
  readonly chargeId: string;
  /** Parte a devolver; o crédito do upgrade (D-124). */
  readonly amountCents: number;
  /** Chave do reembolso; vira o `correlationID` dele (idempotência). */
  readonly key: string;
  readonly reason?: string;
}

/**
 * O gateway Pix. Cumpre o núcleo comum (consulta, listagem, reembolso total, webhook) e o que é
 * só do Pix. Toda implementação passa na suíte de contrato comum e na do Pix
 * (`src/testing/pix-contract.ts`).
 */
export interface PixGateway extends GatewayCore {
  /** QR avulso. Idempotente pela chave: a mesma chave devolve a mesma cobrança. */
  createPixCharge(request: PixChargeRequest): Promise<PixCharge>;
  getCharge(id: string): Promise<PixCharge>;
  /** Apaga um QR avulso ainda não pago. Já apagado é sucesso. */
  deleteCharge(id: string): Promise<void>;
  /** Mandato do Pix Automático. Idempotente pela chave. */
  createMandate(request: MandateRequest): Promise<Mandate>;
  /** Pelo `globalID` ou pela chave do Zapet. */
  getMandate(id: string): Promise<Mandate>;
  /** Encerra se ainda estiver vivo. Repetir é seguro. */
  cancelMandate(id: string): Promise<void>;
  listInstallments(mandateId: string): Promise<PixCharge[]>;
  /** Reembolso parcial. Idempotente pela chave do reembolso. */
  refundPix(request: PixRefundRequest): Promise<RefundReceipt>;
}

// ------------------------------------------------------------------------------------------------
// Referências das cobranças Pix
// ------------------------------------------------------------------------------------------------

const CHARGE_REF = 'charge:';
const INSTALLMENT_REF = 'installment:';

export function pixChargeRef(correlationId: string): string {
  return `${CHARGE_REF}${correlationId}`;
}

export function installmentRef(globalId: string): string {
  return `${INSTALLMENT_REF}${globalId}`;
}

export type ParsedPixRef =
  | { readonly type: 'charge'; readonly id: string }
  | { readonly type: 'installment'; readonly id: string };

/** Lê `charge:<correlationID>` ou `installment:<globalID>`. Lança `invalid_input` fora disso. */
export function parsePixRef(ref: string): ParsedPixRef {
  if (ref.startsWith(CHARGE_REF) && ref.length > CHARGE_REF.length) {
    return { type: 'charge', id: ref.slice(CHARGE_REF.length) };
  }
  if (ref.startsWith(INSTALLMENT_REF) && ref.length > INSTALLMENT_REF.length) {
    return { type: 'installment', id: ref.slice(INSTALLMENT_REF.length) };
  }
  throw new GatewayError('invalid_input', 'Referência de cobrança Pix desconhecida.');
}

// ------------------------------------------------------------------------------------------------
// Datas (a Woovi confere pelo dia em UTC, D-127)
// ------------------------------------------------------------------------------------------------

/** Dia do mês em UTC. Entre 21h e 0h de Brasília, o dia de Brasília dava 400 na Woovi. */
export function utcDay(instant: number): number {
  return new Date(instant).getUTCDate();
}

/** 1ª cobrança do mandato do trial: D+7. */
export function trialFirstChargeAt(now: number): number {
  return now + TRIAL_DAYS * DAY_MS;
}

/** O QR de autorização passou do teto de 3 dias (gerar outro). */
export function mandateApprovalExpired(createdAt: number, now: number): boolean {
  return now - createdAt >= MANDATE_APPROVAL_TTL_MS;
}

// ------------------------------------------------------------------------------------------------
// Validação antes de enviar (adapter e fake)
// ------------------------------------------------------------------------------------------------

/** Sem emoji nem travessão (a Woovi recusa) e com menos de 30 caracteres. */
export function mandateComment(comment: string): string {
  const clean = sanitizeText(comment)
    .normalize('NFC')
    .replace(/[^\p{L}\p{N} .,\-$]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(clean).slice(0, MANDATE_COMMENT_MAX).join('').trim();
}

function checkAmount(amountCents: number): void {
  if (!Number.isSafeInteger(amountCents) || amountCents < MIN_PIX_CENTS) {
    throw new GatewayError('invalid_input', 'Valor abaixo de R$ 1,00 ou não inteiro.');
  }
}

export interface CheckedPixCharge {
  readonly correlationId: string;
  readonly amountCents: number;
  readonly expiresInSeconds: number;
  readonly payer: Payer | null;
}

export function checkPixChargeRequest(request: PixChargeRequest): CheckedPixCharge {
  const correlationId = correlationIdFor(request.key);
  checkAmount(request.amountCents);
  const expiresInSeconds = request.expiresInSeconds ?? PIX_QR_DEFAULT_EXPIRES_S;
  if (
    !Number.isInteger(expiresInSeconds) ||
    expiresInSeconds < PIX_QR_MIN_EXPIRES_S ||
    expiresInSeconds > PIX_QR_MAX_EXPIRES_S
  ) {
    throw new GatewayError('invalid_input', 'Validade do QR fora de 5 min a 30 dias.');
  }
  return {
    correlationId,
    amountCents: request.amountCents,
    expiresInSeconds,
    payer: request.payer ? normalizePayer(request.payer) : null,
  };
}

/** Valida e normaliza o endereço. A mensagem diz qual campo falhou, nunca o valor. */
export function normalizeAddress(address: PixAddress): PixAddress {
  const zipcode = onlyDigits(address.zipcode);
  if (zipcode.length !== 8) throw new GatewayError('invalid_input', 'CEP do titular inválido.');
  const text = (value: string, field: string, max = 100) => {
    const clean = sanitizeText(value).slice(0, max);
    if (!clean) throw new GatewayError('invalid_input', `${field} do titular ausente.`);
    return clean;
  };
  const state = sanitizeText(address.state).toUpperCase();
  if (!/^[A-Z]{2}$/.test(state)) throw new GatewayError('invalid_input', 'UF do titular inválida.');
  const complement = address.complement ? sanitizeText(address.complement).slice(0, 100) : '';
  return {
    zipcode,
    street: text(address.street, 'Rua'),
    number: sanitizeText(address.number).slice(0, 20) || 's/n',
    neighborhood: text(address.neighborhood, 'Bairro'),
    city: text(address.city, 'Cidade'),
    state,
    ...(complement ? { complement } : {}),
  };
}

export function normalizePixPayer(payer: PixPayer): PixPayer {
  return { ...normalizePayer(payer), address: normalizeAddress(payer.address) };
}

export interface CheckedMandate {
  readonly correlationId: string;
  readonly amountCents: number;
  readonly payer: PixPayer;
  readonly journey: MandateJourney;
  /** Data ISO da 1ª cobrança (jornada 2) ou o dia do mês em UTC (jornada 3). */
  readonly dayGenerateCharge: string | number;
  readonly comment: string;
}

export function checkMandateRequest(request: MandateRequest, now: number): CheckedMandate {
  const correlationId = correlationIdFor(request.key);
  checkAmount(request.amountCents);
  const payer = normalizePixPayer(request.payer);
  const comment = mandateComment(request.comment ?? DEFAULT_MANDATE_COMMENT);
  if (comment.length < 3) throw new GatewayError('invalid_input', 'Texto do contrato vazio.');
  let dayGenerateCharge: string | number;
  if (request.journey === 'ONLY_RECURRENCY') {
    const first = request.firstChargeAt;
    if (first === undefined || !Number.isFinite(first)) {
      throw new GatewayError('invalid_input', 'Data da 1ª cobrança ausente.');
    }
    if (first - now < MANDATE_MIN_LEAD_DAYS * DAY_MS) {
      throw new GatewayError('invalid_input', '1ª cobrança a menos de 3 dias.');
    }
    dayGenerateCharge = new Date(first).toISOString();
  } else if (request.journey === 'PAYMENT_ON_APPROVAL') {
    dayGenerateCharge = utcDay(now);
  } else {
    throw new GatewayError('invalid_input', 'Jornada do Pix Automático desconhecida.');
  }
  return {
    correlationId,
    amountCents: request.amountCents,
    payer,
    journey: request.journey,
    dayGenerateCharge,
    comment,
  };
}

export function checkRefundAmount(amountCents: number, remainingCents: number): void {
  if (!Number.isSafeInteger(amountCents) || amountCents < 1) {
    throw new GatewayError('invalid_input', 'Valor do reembolso inválido.');
  }
  if (amountCents > remainingCents) {
    throw new GatewayError('invalid_input', 'Reembolso acima do que falta devolver.');
  }
}

/** Mensagem que a regra `isAlreadyRefunded` reconhece. */
export const ALREADY_REFUNDED_MESSAGE = 'Esta cobrança já foi reembolsada.';
export const NOT_PAID_MESSAGE = 'Cobrança Pix ainda não paga: nada a devolver.';

/** Parcela ou QR já recebido (e não devolvido por inteiro). */
export function pixPaid(charge: Pick<Charge, 'status'>): boolean {
  return charge.status === 'paid';
}
