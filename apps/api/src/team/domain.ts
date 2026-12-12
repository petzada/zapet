// Domínio próprio da página de conexão (F7-02, D-14), atrás da flag `connect.custom_domain`.
//
// Para um domínio de cliente servir `conectar.<cliente>` com HTTPS, a Cloudflare precisa emitir o
// certificado: é o Cloudflare for SaaS (Custom Hostnames) na zona do Zapet. Nada disso é criado
// aqui sem configuração: sem a flag, a rota responde que o recurso não está liberado; com a flag e
// sem os secrets, o domínio fica `pending` (o painel mostra o CNAME) e nenhuma chamada sai.
//
// O que o fundador liga (registrado no PR):
// - Cloudflare for SaaS na zona `zapet.dev` (o plano pago cobra por hostname acima da franquia);
// - um fallback origin (ex.: `clientes.zapet.dev`) servido pelo Worker `zapet-connect`, com a rota
//   `*/*` para os hostnames de clientes;
// - secrets na API: `CF_SAAS_API_TOKEN` (permissão SSL and Certificates: Edit na zona) e
//   `CF_SAAS_ZONE_ID`; e a variável `CONNECT_CNAME_TARGET` (o fallback origin);
// - a flag `connect.custom_domain` de `internal` para `on` depois da prova no tenant interno.
import type { BrandDomainStatus } from '@zapet/contracts';
import { createFlags, parseTenantIds } from '@zapet/flags';
import { ApiError } from '../errors.js';

export const CUSTOM_DOMAIN_FLAG = 'connect.custom_domain';

const DOMAIN_FLAGS = {
  [CUSTOM_DOMAIN_FLAG]: {
    description:
      'F7-02 (D-14): domínio próprio na página de conexão, pela Cloudflare for SaaS (Custom Hostnames). Só o tenant interno até a prova real (D-109).',
    rollout: { mode: 'internal' },
  },
} as const;

/** Para onde o CNAME aponta quando `CONNECT_CNAME_TARGET` não vem configurado. */
export const DEFAULT_CNAME_TARGET = 'clientes.zapet.dev';

export interface DomainEnv {
  readonly INTERNAL_TENANT_IDS?: string;
  /** Token da API da Cloudflare com SSL and Certificates: Edit na zona do SaaS (secret). */
  readonly CF_SAAS_API_TOKEN?: string;
  /** Zona onde moram os Custom Hostnames (secret, para não ir para o repositório público). */
  readonly CF_SAAS_ZONE_ID?: string;
  /** Fallback origin dos hostnames de clientes. */
  readonly CONNECT_CNAME_TARGET?: string;
}

export function customDomainEnabled(env: DomainEnv | undefined, tenantId: string): boolean {
  return createFlags({
    internalTenantIds: parseTenantIds(env?.INTERNAL_TENANT_IDS),
    definitions: DOMAIN_FLAGS,
  }).isEnabled(CUSTOM_DOMAIN_FLAG, tenantId);
}

/**
 * Alguma conta pode ter a flag ligada? Barato e sem banco: o CORS só consulta o banco quando sim.
 */
export function customDomainPossible(env: DomainEnv | undefined): boolean {
  const mode: string = DOMAIN_FLAGS[CUSTOM_DOMAIN_FLAG].rollout.mode;
  if (mode === 'off') return false;
  if (mode === 'internal') return parseTenantIds(env?.INTERNAL_TENANT_IDS).length > 0;
  return true;
}

export function cnameTarget(env: DomainEnv | undefined): string {
  return env?.CONNECT_CNAME_TARGET?.trim() || DEFAULT_CNAME_TARGET;
}

const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
/** Domínios do próprio Zapet não viram domínio de cliente. */
const RESERVED = /(^|\.)zapet\.dev$/;

export function normalizeHostname(raw: unknown): string {
  const host = typeof raw === 'string' ? raw.trim().toLowerCase().replace(/\.$/, '') : '';
  if (!HOSTNAME.test(host) || RESERVED.test(host) || host.split('.').length < 3) {
    throw new ApiError('validation_failed', {
      detail: 'O domínio precisa ser um subdomínio seu, como conectar.suaagencia.com.br.',
      hint: 'Sem https:// nem barra. Use um subdomínio, não o domínio principal do site.',
    });
  }
  return host;
}

// ---- Cloudflare for SaaS ----

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HostnameState {
  readonly id: string;
  readonly status: BrandDomainStatus;
}

/** Cliente mínimo dos Custom Hostnames. `null` sem os dois secrets: nenhuma chamada sai. */
export interface CustomHostnames {
  create(hostname: string): Promise<HostnameState>;
  get(id: string): Promise<HostnameState>;
  remove(id: string): Promise<void>;
}

const API = 'https://api.cloudflare.com/client/v4';

export function customHostnamesFromEnv(
  env: DomainEnv | undefined,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): CustomHostnames | null {
  const token = env?.CF_SAAS_API_TOKEN?.trim();
  const zone = env?.CF_SAAS_ZONE_ID?.trim();
  if (!token || !zone || !/^[0-9a-f]{32}$/.test(zone)) return null;
  const base = `${API}/zones/${zone}/custom_hostnames`;
  const call = async (url: string, init: RequestInit): Promise<unknown> => {
    const response = await fetchImpl(url, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
    const body = (await response.json().catch(() => null)) as {
      success?: boolean;
      result?: unknown;
    } | null;
    if (!response.ok || !body?.success) {
      throw new Error(`cloudflare: custom hostnames respondeu ${response.status}`);
    }
    return body.result;
  };
  return {
    async create(hostname) {
      return stateOf(
        await call(base, {
          method: 'POST',
          body: JSON.stringify({ hostname, ssl: { method: 'http', type: 'dv' } }),
        }),
      );
    },
    async get(id) {
      return stateOf(await call(`${base}/${encodeURIComponent(id)}`, { method: 'GET' }));
    },
    async remove(id) {
      await call(`${base}/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
  };
}

/** Ativo só com o hostname e o certificado ativos; erro de validação vira `failed`. */
function stateOf(result: unknown): HostnameState {
  const r = (result ?? {}) as { id?: unknown; status?: unknown; ssl?: { status?: unknown } };
  if (typeof r.id !== 'string') throw new Error('cloudflare: resposta sem id');
  const host = String(r.status ?? '');
  const ssl = String(r.ssl?.status ?? '');
  let status: BrandDomainStatus = 'pending';
  if (host === 'active' && ssl === 'active') status = 'active';
  else if (/blocked|moved|deleted|failed|timed_out/.test(`${host} ${ssl}`)) status = 'failed';
  return { id: r.id, status };
}

export function domainNotAvailable(): ApiError {
  return new ApiError('not_found', {
    detail: 'O domínio próprio ainda não está liberado para esta conta.',
    hint: 'O link de conexão já sai com o seu nome, logo e cor em conectar.zapet.dev.',
  });
}
