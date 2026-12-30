// Flag da F8-06 (D-109, PLANO §1.2 regra 9): grupos e comunidades na API e a menção em grupo
// (`mentions_me`) tocam o fornecedor real e só valem depois da prova real (F8-14). Fica aqui,
// junto da fatia, como a `instances.live` da F3-04; o alcance abre em outro PR.
import { createFlags, parseTenantIds } from '@zapet/flags';

export const GROUPS_FLAG = 'groups.live';

const GROUPS_FLAGS = {
  [GROUPS_FLAG]: {
    description:
      'F8-06: grupos e comunidades na API (sobre /group e /community do fornecedor) e `mentions_me` no message.received de grupo. Tenant interno e contas do piloto até a prova real (F8-14, D-109).',
    rollout: { mode: 'pilot' },
  },
} as const;

export interface GroupsFlagEnv {
  readonly INTERNAL_TENANT_IDS?: string | undefined;
  readonly PILOT_TENANT_IDS?: string | undefined;
}

/** Grupos e comunidades (e a menção em grupo) estão liberados para a conta? */
export function groupsEnabled(env: GroupsFlagEnv, tenantId: string): boolean {
  return createFlags({
    internalTenantIds: parseTenantIds(env.INTERNAL_TENANT_IDS),
    pilotTenantIds: parseTenantIds(env.PILOT_TENANT_IDS),
    definitions: GROUPS_FLAGS,
  }).isEnabled(GROUPS_FLAG, tenantId);
}
