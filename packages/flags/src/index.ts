// Feature flags por tenant (D-109, PLANO §1.2 regra 9).
//
// Só existe produção. Tudo que toca fornecedor ou gateway real nasce atrás de uma flag
// e liga primeiro para o tenant interno da equipe. As definições ficam no código (repositório
// público, D-110): mudar o alcance de uma flag é um PR, revisado e publicado pelo CI.
//
// O id do tenant interno não é segredo, mas também não é constante do código: ele vem da
// configuração do Worker (`INTERNAL_TENANT_IDS`, lista separada por vírgula), lida com
// `parseTenantIds`. Sem ele configurado, as flags `internal` ficam desligadas para todos.
// As contas do piloto vêm do mesmo jeito, em `PILOT_TENANT_IDS`, e só abrem as flags `pilot`.
//
// Regra de segurança: na dúvida, desliga. Tenant vazio, flag sem tenant interno configurado
// ou lista vazia sempre dão `false`.

/** Alcance de uma flag, do mais fechado para o mais aberto. */
export type Rollout =
  /** Desligada para todos. */
  | { readonly mode: 'off' }
  /** Ligada só para os tenants internos da equipe. */
  | { readonly mode: 'internal' }
  /** Ligada para os tenants internos e para as contas do piloto (`PILOT_TENANT_IDS`). */
  | { readonly mode: 'pilot' }
  /** Ligada para os tenants internos e para os tenants listados (beta por convite). */
  | { readonly mode: 'tenants'; readonly tenantIds: readonly string[] }
  /** Ligada para todos. */
  | { readonly mode: 'on' };

export interface FlagDefinition {
  /** Para que serve e quando sai do código. */
  readonly description: string;
  readonly rollout: Rollout;
}

export type FlagDefinitions = Readonly<Record<string, FlagDefinition>>;

/**
 * Catálogo de flags do Zapet. Cada fatia que toca fornecedor ou gateway real acrescenta a
 * sua aqui, começando em `internal`, e abre o alcance em outro PR depois da prova real.
 */
export const FLAGS = {
  'internal.smoke': {
    description:
      'Flag de prova da F0-02: liga só para o tenant interno. Serve para conferir a configuração de INTERNAL_TENANT_IDS em produção.',
    rollout: { mode: 'internal' },
  },
} as const satisfies FlagDefinitions;

export type FlagName = keyof typeof FLAGS;

export interface FlagsConfig<D extends FlagDefinitions> {
  /** Ids dos tenants internos da equipe (D-109). */
  readonly internalTenantIds: readonly string[];
  /** Ids das contas do piloto. Só contam nas flags em modo `pilot`. Padrão: nenhuma. */
  readonly pilotTenantIds?: readonly string[];
  /** Catálogo de flags. Padrão: `FLAGS`. Em teste, um catálogo próprio. */
  readonly definitions: D;
}

export interface Flags<Name extends string> {
  /** A flag está ligada para este tenant? */
  isEnabled(name: Name, tenantId: string): boolean;
  /** Todas as flags ligadas para este tenant, em ordem alfabética. */
  enabledFor(tenantId: string): Name[];
}

/** Lê `INTERNAL_TENANT_IDS` ou `PILOT_TENANT_IDS` ("a, b,c") como lista; ignora vazios e repetidos. */
export function parseTenantIds(raw: string | undefined | null): string[] {
  if (!raw) return [];
  const ids = raw
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  return [...new Set(ids)];
}

export function createFlags(config: {
  readonly internalTenantIds: readonly string[];
  readonly pilotTenantIds?: readonly string[];
}): Flags<FlagName>;
export function createFlags<D extends FlagDefinitions>(
  config: FlagsConfig<D>,
): Flags<Extract<keyof D, string>>;
export function createFlags(
  config: Partial<FlagsConfig<FlagDefinitions>> & { readonly internalTenantIds: readonly string[] },
): Flags<string> {
  const definitions: FlagDefinitions = config.definitions ?? FLAGS;
  const internal = new Set(config.internalTenantIds.map((id) => id.trim()).filter(Boolean));
  const pilot = new Set((config.pilotTenantIds ?? []).map((id) => id.trim()).filter(Boolean));

  const isEnabled = (name: string, tenantId: string): boolean => {
    const definition = Object.hasOwn(definitions, name) ? definitions[name] : undefined;
    if (!definition) return false;
    const tenant = tenantId.trim();
    if (tenant.length === 0) return false;

    const { rollout } = definition;
    switch (rollout.mode) {
      case 'off':
        return false;
      case 'internal':
        return internal.has(tenant);
      case 'pilot':
        return internal.has(tenant) || pilot.has(tenant);
      case 'tenants':
        return internal.has(tenant) || rollout.tenantIds.includes(tenant);
      case 'on':
        return true;
    }
  };

  return {
    isEnabled,
    enabledFor: (tenantId) =>
      Object.keys(definitions)
        .filter((name) => isEnabled(name, tenantId))
        .sort(),
  };
}
