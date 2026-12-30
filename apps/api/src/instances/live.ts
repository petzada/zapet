// Fornecedor das instâncias de produção (F3-04, D-02, D-109).
//
// A API só conhece a interface `Provider`. O adapter real (`WhatsMiauProvider`, F3-01) nasce da
// configuração do Worker, por secrets (D-110); em teste, entra um `FakeProvider` pela mesma porta.
//
// Regra 9 do PLANO: o que toca o fornecedor real nasce atrás de flag por tenant, ligada primeiro
// só para o tenant interno e o piloto (`INTERNAL_TENANT_IDS`, `PILOT_TENANT_IDS`). Com a flag desligada, a key de produção segue
// recebendo `402 payment_required`, como antes da F3-04.
import { createFlags, parseTenantIds } from '@zapet/flags';
import { type Provider, type ProviderAlert, WhatsMiauProvider } from '@zapet/provider';

/** Configuração do fornecedor no Worker (todos via `wrangler secret put`, D-110). */
export interface WhatsMiauEnv {
  /** Chave da conta mestre no fornecedor. */
  readonly WHATSMIAU_API_KEY?: string;
  /** URL https pública do `apps/ingress`, para onde o fornecedor manda os webhooks. */
  readonly WHATSMIAU_INGRESS_URL?: string;
  /** Segredo (32+ caracteres) que o ingress confere em toda entrega. */
  readonly WHATSMIAU_INGRESS_SECRET?: string;
  /** Base da API do fornecedor. Opcional; padrão do adapter. */
  readonly WHATSMIAU_API_URL?: string;
}

export interface LiveEnv extends WhatsMiauEnv {
  readonly INTERNAL_TENANT_IDS?: string;
  readonly PILOT_TENANT_IDS?: string;
}

/**
 * Provider das instâncias de produção para a requisição. `null` quando o fornecedor não está
 * configurado: a rota responde `503 provider_unavailable`.
 */
export type LiveProviderFactory = (
  env: LiveEnv,
  onAlert: (alert: ProviderAlert) => void,
) => Provider | null;

/** Adapter real a partir dos secrets. Sem os três obrigatórios (ou inválidos), `null`. */
export const whatsMiauFromEnv: LiveProviderFactory = (env, onAlert) => {
  const apiKey = env.WHATSMIAU_API_KEY?.trim();
  const ingressUrl = env.WHATSMIAU_INGRESS_URL?.trim();
  const ingressSecret = env.WHATSMIAU_INGRESS_SECRET;
  if (!apiKey || !ingressUrl || !ingressSecret) return null;
  try {
    return new WhatsMiauProvider({
      apiKey,
      ingressUrl,
      ingressSecret,
      baseUrl: env.WHATSMIAU_API_URL,
      onAlert,
    });
  } catch {
    // Configuração inválida (URL sem https, segredo curto): tratada como ausente, sem vazar valor.
    return null;
  }
};

/**
 * Flag da F3-04. Fica aqui, junto da fatia, até a prova real no tenant interno; o alcance abre em
 * outro PR (e a definição pode migrar para o catálogo de `@zapet/flags`).
 */
export const LIVE_INSTANCES_FLAG = 'instances.live';

const LIVE_FLAGS = {
  [LIVE_INSTANCES_FLAG]: {
    description:
      'F3-04: instâncias de produção no fornecedor real (criar na franquia, conectar, QR, status, desconectar). Tenant interno e contas do piloto (D-109).',
    rollout: { mode: 'pilot' },
  },
} as const;

/** A conta pode criar instância de produção no fornecedor real? */
export function liveInstancesEnabled(env: LiveEnv, tenantId: string): boolean {
  return createFlags({
    internalTenantIds: parseTenantIds(env.INTERNAL_TENANT_IDS),
    pilotTenantIds: parseTenantIds(env.PILOT_TENANT_IDS),
    definitions: LIVE_FLAGS,
  }).isEnabled(LIVE_INSTANCES_FLAG, tenantId);
}

/**
 * Flag da F3-11: operações além do envio nas instâncias de produção (editar, apagar para todos,
 * marcar como lida, digitando/gravando, verificar números, foto de perfil e opções da instância,
 * D-120). Cada uma tem prova real no tenant interno antes de abrir o alcance (D-109).
 */
export const LIVE_OPERATIONS_FLAG = 'instances.operations';

const OPERATIONS_FLAGS = {
  [LIVE_OPERATIONS_FLAG]: {
    description:
      'F3-11: editar, apagar para todos, marcar como lida, digitando/gravando, verificar números, foto de perfil e opções da instância no fornecedor real. Tenant interno e contas do piloto (D-109).',
    rollout: { mode: 'pilot' },
  },
} as const;

/** A conta pode usar as operações além do envio no fornecedor real? */
export function liveOperationsEnabled(env: LiveEnv, tenantId: string): boolean {
  return createFlags({
    internalTenantIds: parseTenantIds(env.INTERNAL_TENANT_IDS),
    pilotTenantIds: parseTenantIds(env.PILOT_TENANT_IDS),
    definitions: OPERATIONS_FLAGS,
  }).isEnabled(LIVE_OPERATIONS_FLAG, tenantId);
}
