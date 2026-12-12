// A marca na página pública do link de conexão (F7-02, D-14): só do Agentes 3 em diante e só com
// valores já validados (nome, cor com contraste, logo servido pela API). Abaixo do degrau, ou sem
// nada configurado, `null`: a página fica com a marca do Zapet.
import type { ConnectBrand } from '@zapet/contracts';
import { type Db, loadPlan } from '@zapet/db';
import { hasFeature } from '@zapet/pricing';
import { accentOn, type BrandRow, loadBrand } from './brand.js';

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
