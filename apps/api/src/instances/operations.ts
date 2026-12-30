// Fornecedor das operações além do envio (F3-11, D-120), comum às rotas de mensagens e de
// instâncias. Mesma porta da F3-04 (`LiveProviderFactory`): o adapter real pelos secrets e, nos
// testes, o `FakeProvider`. Nada do fornecedor sai daqui: o erro dele vira problem+json do
// catálogo com texto nosso (D-02, D-21).
//
// Regras de toda operação de produção:
// - conta suspensa (kill-switch, F6-05) → `403 account_suspended`, antes de tocar o fornecedor;
// - flag `instances.operations` desligada para a conta → `503 provider_unavailable` (D-109);
// - fornecedor não configurado ou instância ainda sem referência → `503 provider_unavailable`.
import { type Provider, type ProviderAlert, ProviderError } from '@zapet/provider';
import { ApiError } from '../errors.js';
import type { ApiKeyAuth } from '../keys/middleware.js';
import { consoleLogger } from '../log.js';
import {
  type LiveEnv,
  type LiveProviderFactory,
  liveOperationsEnabled,
  whatsMiauFromEnv,
} from './live.js';

export interface OperationsOptions {
  /** Provider de produção. Padrão: `WhatsMiauProvider` pelos secrets `WHATSMIAU_*`. */
  readonly provider?: LiveProviderFactory;
  /** A flag da F3-11 está ligada para a conta? Padrão: `liveOperationsEnabled`. */
  readonly enabled?: (env: LiveEnv, tenantId: string) => boolean;
  /** Alerta crítico do fornecedor (conta mestre suspensa, credencial recusada). Só metadados. */
  readonly onProviderAlert?: (alert: ProviderAlert) => void;
}

export interface LiveOperation {
  readonly provider: Provider;
  readonly ref: string;
}

/** Alerta padrão: só o tipo, nos Workers Logs (o crítico sai do mesmo jeito que na F3-04). */
function logAlert(alert: ProviderAlert): void {
  consoleLogger({
    level: 'error',
    event: `provider_${alert.kind}`,
    request_id: 'none',
    method: 'ANY',
    route: '/v1/instances/:id/*',
    status: 0,
  });
}

/** Fornecedor e referência para uma operação numa instância de produção. */
export function liveOperation(
  options: OperationsOptions,
  env: LiveEnv | undefined,
  auth: ApiKeyAuth,
  providerRef: string | null,
): LiveOperation {
  if (auth.tenantStatus === 'suspended') {
    // Faixa neutra (D-87): não acusa nem explica o gatilho; o caminho é o suporte.
    throw new ApiError('account_suspended', {
      detail: 'A conta está suspensa: as operações em instâncias de produção estão paradas.',
      hint: 'Fale com o suporte pelo painel para revisar a conta. Keys de teste continuam funcionando.',
    });
  }
  const config = env ?? {};
  const enabled = (options.enabled ?? liveOperationsEnabled)(config, auth.tenantId);
  if (!enabled) {
    throw new ApiError('provider_unavailable', {
      detail: 'Esta operação ainda não está disponível para instâncias de produção nesta conta.',
      hint: 'Use uma key zp_test_ com uma instância de teste enquanto isso.',
    });
  }
  const provider = (options.provider ?? whatsMiauFromEnv)(
    config,
    options.onProviderAlert ?? logAlert,
  );
  if (!provider) {
    throw new ApiError('provider_unavailable', {
      detail: 'O WhatsApp de produção está indisponível no momento.',
      hint: 'Tente de novo em alguns minutos. Se repetir, mande o request_id ao suporte.',
      retryAfter: 60,
    });
  }
  if (providerRef === null) {
    throw new ApiError('provider_unavailable', {
      detail: 'A instância ainda está sendo criada no WhatsApp de produção.',
      hint: 'Tente de novo em alguns segundos.',
      retryAfter: 5,
    });
  }
  return { provider, ref: providerRef };
}

/**
 * Roda a chamada ao fornecedor e traduz a falha (D-02). `not_found` do fornecedor não é `404`
 * aqui: a instância e a mensagem existem no Zapet, quem falhou foi o outro lado.
 */
export async function callProvider<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof ProviderError && error.code === 'provider_unavailable') {
      consoleLogger({
        level: 'warn',
        event: 'provider_operation_failed',
        request_id: 'none',
        method: 'PROVIDER',
        route: 'instances/operations',
        status: 503,
        // Texto fixo do adapter (operação e status HTTP), nunca o corpo do fornecedor (D-40).
        reason: error.message,
      });
    }
    throw operationError(error);
  }
}

function operationError(error: unknown): unknown {
  if (!(error instanceof ProviderError)) return error;
  switch (error.code) {
    case 'invalid_phone':
      return new ApiError('invalid_phone', {
        detail: 'O WhatsApp não aceitou o número.',
        hint: 'Use DDD + número, ex.: 11 99999-9999, ou +DDI para outros países.',
      });
    case 'validation_failed':
      return new ApiError('validation_failed', {
        detail: 'O WhatsApp recusou o pedido.',
        hint: 'Confira os campos enviados. Mensagem antiga demais pode não aceitar edição nem exclusão.',
      });
    case 'instance_disconnected':
      return new ApiError('instance_disconnected', {
        detail: 'O WhatsApp desta instância está desconectado.',
        hint: 'Reconecte a instância pelo link de conexão do painel e tente de novo.',
      });
    case 'rate_limited':
      return new ApiError('rate_limited', {
        detail: 'Muitas chamadas ao WhatsApp em pouco tempo.',
        hint: 'Espere o tempo do Retry-After e tente de novo, sem repetir em laço.',
        retryAfter: error.retryAfter ?? 30,
      });
    case 'not_found':
    case 'provider_unavailable':
      return new ApiError('provider_unavailable', {
        detail: 'Instabilidade no fornecedor do WhatsApp, não é o seu código.',
        hint: 'Tente de novo em instantes. Se repetir, mande o request_id ao suporte.',
        retryAfter: error.retryAfter ?? 30,
      });
  }
}
