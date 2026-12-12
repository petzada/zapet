// A marca na página pública do link de conexão (F7-02, D-14): só do Agentes 3 em diante e só com
// valores já validados (nome, cor com contraste, logo servido pela API). Abaixo do degrau, ou sem
// nada configurado, `null`: a página fica com a marca do Zapet.
import type { ConnectBrand } from '@zapet/contracts';
import { connectionStringFromEnv, type Db, loadPlan, openSql } from '@zapet/db';
import { hasFeature } from '@zapet/pricing';
import type { Env } from '../env.js';
import { accentOn, type BrandRow, loadBrand } from './brand.js';
import { customDomainEnabled, customDomainPossible } from './domain.js';

/** A conta pode mostrar a marca própria no link? */
export async function brandAllowed(db: Db, tenantId: string): Promise<boolean> {
  const plan = await loadPlan(db, tenantId);
  return plan !== null && hasFeature(plan.state.plan, 'branded_connect_link');
}

/** Marca da conta para a página, ou `null`. `logoUrl` monta o endereço do logo pelo token. */
export async function connectBrand(
  db: Db,
  tenantId: string,
  logoUrl: (version: number) => string,
): Promise<ConnectBrand | null> {
  if (!(await brandAllowed(db, tenantId))) return null;
  return publicBrand(await loadBrand(db, tenantId), logoUrl);
}

export function publicBrand(
  row: BrandRow,
  logoUrl: (version: number) => string,
): ConnectBrand | null {
  const accent = row.accent_color ? accentOn(row.accent_color) : null;
  const usable = accent?.usable === true;
  const logo = row.logo_key ? logoUrl(new Date(row.logo_updated_at ?? 0).getTime()) : null;
  if (!row.display_name && !logo && !usable) return null;
  return {
    name: row.display_name,
    logo_url: logo,
    accent_color: usable ? row.accent_color : null,
    accent_on: usable && accent ? accent.on : null,
  };
}

/** Logo da conta, se o degrau ainda permite. */
export async function brandLogo(db: Db, tenantId: string): Promise<BrandRow | null> {
  if (!(await brandAllowed(db, tenantId))) return null;
  const row = await loadBrand(db, tenantId);
  return row.logo_key ? row : null;
}

/** Quanto tempo a resposta do banco vale por origem (sim e não), no isolate. */
export const CONNECT_DOMAIN_CACHE_MS = 60_000;
/** Teto de origens guardadas: origem inventada não enche a memória. */
const CONNECT_DOMAIN_CACHE_MAX = 500;
const domainCache = new Map<string, { ok: boolean; until: number }>();

/** Só para os testes: esquece o que o CORS já consultou. */
export function clearConnectDomainCache(): void {
  domainCache.clear();
}

/**
 * A origem é o domínio próprio ativo de alguma conta, com a flag ligada para ela? Usado pelo CORS
 * da página de conexão (a página no domínio do cliente chama a API do Zapet). Erro no banco: não.
 * Sem a flag possível para ninguém, nem chega ao banco; com ela, a resposta fica em cache curto
 * (`CONNECT_DOMAIN_CACHE_MS`) para uma origem desconhecida não abrir conexão a cada requisição.
 */
export async function isActiveConnectDomain(
  env: Env | undefined,
  origin: string,
  now: number = Date.now(),
): Promise<boolean> {
  if (!customDomainPossible(env)) return false;
  const cached = domainCache.get(origin);
  if (cached && cached.until > now) return cached.ok;
  const ok = await lookupConnectDomain(env, origin);
  if (domainCache.size >= CONNECT_DOMAIN_CACHE_MAX) {
    for (const [key, entry] of domainCache) {
      if (entry.until <= now) domainCache.delete(key);
    }
    if (domainCache.size >= CONNECT_DOMAIN_CACHE_MAX) domainCache.clear();
  }
  domainCache.set(origin, { ok, until: now + CONNECT_DOMAIN_CACHE_MS });
  return ok;
}

async function lookupConnectDomain(env: Env | undefined, origin: string): Promise<boolean> {
  let host: string;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.port !== '' || url.origin !== origin) return false;
    host = url.hostname;
  } catch {
    return false;
  }
  let sql: ReturnType<typeof openSql> | null = null;
  try {
    sql = openSql(connectionStringFromEnv(env ?? {}), 1);
    const [row] = await sql.unsafe('SELECT tenant_id FROM app.resolve_connect_domain($1)', [host]);
    return row ? customDomainEnabled(env, String(row.tenant_id)) : false;
  } catch {
    return false;
  } finally {
    await sql?.end().catch(() => undefined);
  }
}
