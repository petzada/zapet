// Opções da instância e verificação de números (F3-11, D-120).
//
// - `GET   /v1/instances/:id/settings` → opções guardadas pelo Zapet (o fornecedor não tem leitura).
// - `PATCH /v1/instances/:id/settings` → muda só os campos enviados. Em produção, manda ao
//   fornecedor primeiro e só grava depois do 2xx: o que o `GET` devolve é o que vale no WhatsApp.
// - `POST  /v1/instances/:id/numbers/check` → quais números têm WhatsApp, até 20 por chamada.
//   Cada número distinto gasta uma ficha do limite de envio da instância (D-49): varrer lista
//   custa o mesmo que mandar mensagem, e o teto por chamada é a rajada do balde.
//
// Tudo no tenant da key, com `tenant_id` em toda consulta e a RLS como segunda barreira (PLANO
// §1.2 regra 3). A mensagem de ligação recusada é texto do cliente: nunca vai para log (D-40).
import type { Db } from '@zapet/db';
import {
  type InstanceOptions,
  MAX_REJECT_CALL_MESSAGE,
  type NumberCheck,
  MAX_NUMBERS_PER_CHECK as PROVIDER_MAX_NUMBERS,
} from '@zapet/provider';
import { ApiError } from '../errors.js';
import type { ApiKeyAuth } from '../keys/middleware.js';
import { normalizePhone } from '../messages/recipient.js';
import { findInstanceForSend, type SendTarget } from '../messages/store.js';
import { SEND_POLICY } from '../ratelimit/bucket.js';
import { callProvider, type LiveOperation } from './operations.js';

/** Corpo público das opções (schema `InstanceSettings`). */
export interface InstanceSettingsBody {
  reject_calls: boolean;
  reject_call_message: string | null;
  ignore_groups: boolean;
  always_online: boolean;
  auto_read: boolean;
}

type OptionsRow = {
  reject_calls: boolean;
  reject_call_message: string | null;
  ignore_groups: boolean;
  always_online: boolean;
  auto_read: boolean;
};

const OPTION_COLUMNS = 'reject_calls, reject_call_message, ignore_groups, always_online, auto_read';

const FIELDS: Record<keyof InstanceSettingsBody, keyof InstanceOptions> = {
  reject_calls: 'rejectCalls',
  reject_call_message: 'rejectCallMessage',
  ignore_groups: 'ignoreGroups',
  always_online: 'alwaysOnline',
  auto_read: 'autoRead',
};

const SETTINGS_HINT =
  'Envie só os campos que mudam, ex.: {"reject_calls": true, "reject_call_message": "Só por mensagem."}.';

/** A instância da key (projeto e modo conferidos, `404`/`409` como em toda rota). */
export function settingsTarget(db: Db, auth: ApiKeyAuth, instanceId: string): Promise<SendTarget> {
  return findInstanceForSend(db, auth, instanceId);
}

export async function readSettings(
  db: Db,
  auth: ApiKeyAuth,
  instance: SendTarget,
): Promise<InstanceSettingsBody> {
  const [row] = await db.withTenant(auth.tenantId, (tx) =>
    tx.query<OptionsRow>(
      `SELECT ${OPTION_COLUMNS} FROM instances WHERE tenant_id = $1 AND id = $2`,
      [auth.tenantId, instance.id],
    ),
  );
  if (!row) throw instanceGone();
  return toBody(row);
}

/** Corpo do `PATCH`: só os campos que mudam, ao menos um. */
export function parseSettingsBody(body: Record<string, unknown>): Partial<InstanceOptions> {
  const known = Object.keys(FIELDS);
  const extra = Object.keys(body).filter((field) => !known.includes(field));
  if (extra.length > 0) {
    throw new ApiError('validation_failed', {
      detail: `Campo não aceito nas opções: ${extra.join(', ')}.`,
      hint: SETTINGS_HINT,
    });
  }
  if (Object.keys(body).length === 0) {
    throw new ApiError('validation_failed', {
      detail: 'Nenhuma opção para mudar.',
      hint: SETTINGS_HINT,
    });
  }
  const changes: Record<string, unknown> = {};
  for (const [field, option] of Object.entries(FIELDS) as [
    keyof InstanceSettingsBody,
    keyof InstanceOptions,
  ][]) {
    if (!(field in body)) continue;
    const value = body[field];
    if (field === 'reject_call_message') {
      if (
        value !== null &&
        (typeof value !== 'string' || value.trim() === '' || value.length > MAX_REJECT_CALL_MESSAGE)
      ) {
        throw new ApiError('validation_failed', {
          detail: `\`reject_call_message\` precisa ter de 1 a ${MAX_REJECT_CALL_MESSAGE} caracteres, ou ser null.`,
          hint: 'Use null para tirar a mensagem automática.',
        });
      }
      changes[option] = value;
      continue;
    }
    if (typeof value !== 'boolean') {
      throw new ApiError('validation_failed', {
        detail: `\`${field}\` precisa ser true ou false.`,
        hint: SETTINGS_HINT,
      });
    }
    changes[option] = value;
  }
  return changes as Partial<InstanceOptions>;
}

/**
 * Aplica a mudança: no fornecedor primeiro (produção) e, aceita, no banco. Falha do fornecedor
 * não grava nada, então o `GET` nunca mostra uma opção que não vale no WhatsApp.
 */
export async function updateSettings(
  db: Db,
  auth: ApiKeyAuth,
  instance: SendTarget,
  changes: Partial<InstanceOptions>,
  live: LiveOperation | null,
): Promise<InstanceSettingsBody> {
  if (live) await callProvider(() => live.provider.updateOptions(live.ref, changes));
  const [row] = await db.withTenant(auth.tenantId, (tx) =>
    tx.query<OptionsRow>(
      `UPDATE instances
          SET reject_calls = COALESCE($3, reject_calls),
              reject_call_message = CASE WHEN $4 THEN $5 ELSE reject_call_message END,
              ignore_groups = COALESCE($6, ignore_groups),
              always_online = COALESCE($7, always_online),
              auto_read = COALESCE($8, auto_read),
              updated_at = now()
        WHERE tenant_id = $1 AND id = $2
        RETURNING ${OPTION_COLUMNS}`,
      [
        auth.tenantId,
        instance.id,
        changes.rejectCalls ?? null,
        changes.rejectCallMessage !== undefined,
        changes.rejectCallMessage ?? null,
        changes.ignoreGroups ?? null,
        changes.alwaysOnline ?? null,
        changes.autoRead ?? null,
      ],
    ),
  );
  if (!row) throw instanceGone();
  return toBody(row);
}

// ---- Verificação de números ----

/**
 * Até quantos números por chamada: a rajada do balde de envio (cada número gasta uma ficha, e
 * um custo maior que o balde nunca passaria). Constante no código (D-110).
 */
export const MAX_NUMBERS_PER_CHECK = Math.min(SEND_POLICY.burst, PROVIDER_MAX_NUMBERS);

/** Fichas do limite de envio que a verificação gasta: uma por número distinto. */
export function checkCost(items: readonly { phone: string }[]): number {
  return new Set(items.map((item) => item.phone)).size;
}

export interface NumberCheckItem {
  input: string;
  phone: string;
  exists: boolean;
  whatsapp_phone: string | null;
}

/** `{ phones }`: de 1 a 50, cada um normalizado como o `to` do envio (D-19). */
export function parseCheckBody(body: Record<string, unknown>): { input: string; phone: string }[] {
  const extra = Object.keys(body).filter((field) => field !== 'phones');
  const phones = body.phones;
  if (
    extra.length > 0 ||
    !Array.isArray(phones) ||
    phones.length === 0 ||
    phones.length > MAX_NUMBERS_PER_CHECK
  ) {
    throw new ApiError('validation_failed', {
      detail: `Envie \`phones\` com 1 a ${MAX_NUMBERS_PER_CHECK} telefones.`,
      hint: 'Ex.: {"phones": ["11 99999-9999", "+55 21 98888-7777"]}.',
    });
  }
  return phones.map((raw, index) => {
    if (typeof raw !== 'string' || raw.trim() === '') {
      throw new ApiError('invalid_phone', {
        detail: `O item ${index} de \`phones\` não é um telefone.`,
        hint: 'Use DDD + número, ex.: 11 99999-9999, ou +DDI para outros países.',
      });
    }
    try {
      return { input: raw, phone: normalizePhone(raw) };
    } catch (error) {
      if (error instanceof ApiError) {
        // Mesmo `detail` do envio, com a posição na frente para achar o item.
        throw new ApiError(error.code, {
          detail: `Item ${index} de \`phones\`: ${error.detail}`,
          ...(error.hint !== undefined && { hint: error.hint }),
        });
      }
      throw error;
    }
  });
}

/**
 * Resultado na ordem pedida. Produção pergunta ao WhatsApp (números repetidos, uma vez só); o
 * sandbox responde que todo número válido existe, como ele mesmo.
 */
export async function checkNumbers(
  items: { input: string; phone: string }[],
  live: LiveOperation | null,
): Promise<NumberCheckItem[]> {
  if (!live) {
    return items.map(({ input, phone }) => ({
      input,
      phone,
      exists: true,
      whatsapp_phone: phone,
    }));
  }
  const unique = [...new Set(items.map((item) => item.phone))];
  const results = await callProvider(() => live.provider.checkNumbers(live.ref, unique));
  const byPhone = new Map<string, NumberCheck>(results.map((result) => [result.phone, result]));
  return items.map(({ input, phone }) => {
    const result = byPhone.get(phone);
    return {
      input,
      phone,
      exists: result?.exists ?? false,
      whatsapp_phone: result?.exists ? result.whatsappPhone : null,
    };
  });
}

function toBody(row: OptionsRow): InstanceSettingsBody {
  return {
    reject_calls: row.reject_calls,
    reject_call_message: row.reject_call_message,
    ignore_groups: row.ignore_groups,
    always_online: row.always_online,
    auto_read: row.auto_read,
  };
}

function instanceGone(): ApiError {
  return new ApiError('not_found', {
    detail: 'A instância não existe mais.',
    hint: 'Liste as instâncias com GET /v1/instances.',
  });
}
