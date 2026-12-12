// Subdomínio da agência na página de conexão (F7-02b, D-14, issue #78): `<slug>.zapet.dev`.
//
// No lugar do domínio próprio (Cloudflare for SaaS, custo por hostname), cada agência do Agentes 3
// em diante escolhe um endereço nosso. O certificado é o Universal SSL da zona (`*.zapet.dev`, um
// nível) e a rota `*.zapet.dev/*` leva ao Worker `zapet-connect`, que lê o slug do `Host`.
//
// - Slug: 3 a 30 de `[a-z0-9-]`, sem hífen no começo, no fim nem dois seguidos, fora da lista de
//   reservados (`@zapet/contracts`), único no Zapet inteiro (migration 0028).
// - Troca ou remoção: o endereço antigo fica em quarentena por
//   `CONNECT_SUBDOMAIN_QUARANTINE_DAYS` dias, ainda da conta (os links já enviados seguem valendo
//   nele) e fora do alcance das outras contas.
// - O link só vale no endereço da própria conta: o de A aberto em `b.zapet.dev` dá `404`.
import {
  type BrandSubdomain,
  type BrandSubdomainCheckBody,
  type BrandSubdomainUnavailable,
  connectSubdomainUrl,
  isReservedConnectSubdomain,
  isValidConnectSubdomain,
  normalizeConnectSubdomain,
} from '@zapet/contracts';
import type { Db, TenantTx } from '@zapet/db';
import { ApiError } from '../errors.js';

const UNIQUE_VIOLATION = '23505';

/** Endereço atual da conta, ou `null`. */
export async function readSubdomain(
  tx: TenantTx,
  tenantId: string,
): Promise<BrandSubdomain | null> {
  const [row] = await tx.query<{ slug: string }>(
    'SELECT slug FROM connect_subdomains WHERE tenant_id = $1 AND released_at IS NULL',
    [tenantId],
  );
  return row ? { slug: row.slug, url: connectSubdomainUrl(row.slug) } : null;
}

export function loadSubdomain(db: Db, tenantId: string): Promise<BrandSubdomain | null> {
  return db.withTenant(tenantId, (tx) => readSubdomain(tx, tenantId));
}

/**
 * A conta segura este endereço: é o atual ou foi largado há menos de 30 dias (a quarentena vale
 * para os links já enviados nele). Pela RLS, só olha as linhas da própria conta.
 */
export function holdsSubdomain(db: Db, tenantId: string, slug: string): Promise<boolean> {
  return db.withTenant(tenantId, async (tx) => {
    const rows = await tx.query(
      `SELECT 1 FROM connect_subdomains
        WHERE tenant_id = $1 AND slug = $2
          AND (released_at IS NULL OR released_at > now() - interval '30 days')`,
      [tenantId, slug],
    );
    return rows.length > 0;
  });
}

/** Formato e reservados, sem banco. `null`: serve. */
function shapeProblem(slug: string): BrandSubdomainUnavailable | null {
  if (!isValidConnectSubdomain(slug)) return 'invalid';
  if (isReservedConnectSubdomain(slug)) return 'reserved';
  return null;
}

/** O endereço serve para a conta? Não muda nada. */
export async function checkSubdomain(
  db: Db,
  tenantId: string,
  raw: string,
): Promise<BrandSubdomainCheckBody> {
  const slug = normalizeConnectSubdomain(raw).slice(0, 64);
  const shape = shapeProblem(slug);
  if (shape) {
    return {
      slug,
      available: false,
      current: false,
      reason: shape,
      url: shape === 'invalid' ? null : connectSubdomainUrl(slug),
    };
  }
  const [holder] = await db.withTenant(tenantId, (tx) =>
    tx.query<{ tenant_id: string; is_current: boolean }>(
      'SELECT tenant_id, is_current FROM app.connect_subdomain_holder($1)',
      [slug],
    ),
  );
  const mine = holder !== undefined && String(holder.tenant_id) === tenantId;
  const taken = holder !== undefined && !mine;
  return {
    slug,
    available: !taken,
    current: mine && holder?.is_current === true,
    reason: taken ? 'taken' : null,
    url: connectSubdomainUrl(slug),
  };
}

/**
 * Passa a usar o endereço. O anterior entra na quarentena; um endereço da própria conta ainda em
 * quarentena volta a ser o atual. Tudo numa transação: se o endereço for de outra conta, nada muda.
 */
export async function claimSubdomain(
  db: Db,
  tenantId: string,
  raw: unknown,
): Promise<BrandSubdomain> {
  const slug = typeof raw === 'string' ? normalizeConnectSubdomain(raw) : '';
  const shape = shapeProblem(slug);
  if (shape) throw unavailable(shape);
  try {
    return await db.withTenant(tenantId, async (tx) => {
      const current = await readSubdomain(tx, tenantId);
      if (current?.slug === slug) return current;
      // Largado por qualquer conta há mais de 30 dias: apaga o registro para poder usar de novo.
      await tx.query('SELECT app.purge_connect_subdomain($1)', [slug]);
      const [holder] = await tx.query<{ tenant_id: string }>(
        'SELECT tenant_id FROM app.connect_subdomain_holder($1)',
        [slug],
      );
      if (holder && String(holder.tenant_id) !== tenantId) throw unavailable('taken');
      await tx.query(
        `UPDATE connect_subdomains SET released_at = now()
          WHERE tenant_id = $1 AND released_at IS NULL`,
        [tenantId],
      );
      const reused = await tx.query(
        `UPDATE connect_subdomains SET released_at = NULL
          WHERE tenant_id = $1 AND slug = $2 RETURNING slug`,
        [tenantId, slug],
      );
      if (reused.length === 0) {
        await tx.query('INSERT INTO connect_subdomains (slug, tenant_id) VALUES ($1, $2)', [
          slug,
          tenantId,
        ]);
      }
      return { slug, url: connectSubdomainUrl(slug) };
    });
  } catch (error) {
    // Duas contas pedindo o mesmo endereço ao mesmo tempo: a segunda bate na chave primária.
    if (isUniqueViolation(error)) throw unavailable('taken');
    throw error;
  }
}

/** Para de usar o endereço: os links novos voltam a sair em `conectar.zapet.dev`. */
export async function releaseSubdomain(db: Db, tenantId: string): Promise<void> {
  await db.withTenant(tenantId, (tx) =>
    tx.query(
      `UPDATE connect_subdomains SET released_at = now()
        WHERE tenant_id = $1 AND released_at IS NULL`,
      [tenantId],
    ),
  );
}

function unavailable(reason: BrandSubdomainUnavailable): ApiError {
  const text: Record<BrandSubdomainUnavailable, { detail: string; hint: string }> = {
    invalid: {
      detail: 'O endereço precisa ter de 3 a 30 letras minúsculas, números ou hífens.',
      hint: 'Sem acento, ponto ou espaço, e sem hífen no começo ou no fim. Ex.: "agencia-pixel".',
    },
    reserved: {
      detail: 'Este endereço é reservado do Zapet.',
      hint: 'Use o nome da sua agência, ex.: "agencia-pixel".',
    },
    taken: {
      detail: 'Este endereço já é de outra conta do Zapet.',
      hint: 'Tente uma variação, como o nome da agência com a cidade.',
    },
  };
  return new ApiError('validation_failed', text[reason]);
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION
  );
}
