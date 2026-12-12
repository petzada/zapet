// Agentes e o plano da conta (F8-03, D-135, D-137). O cadastro (CRUD) mora em `apps/api/agents`;
// aqui fica o que muda os agentes quando o plano muda, dentro da transação da troca de plano,
// com a assinatura travada.
//
// - Plano sem agente (API, ou sem assinatura): todo agente vira `kept` (desligado, configuração
//   guardada). Nada é apagado.
// - Plano com limite de agentes por número (Agentes 1): em cada número fica o agente ligado mais
//   antigo (ou, sem ligado, o mais antigo); os outros viram `kept`.
// - Subiu de novo: os guardados voltam como `disabled` (desligados), até o limite por número.
//   Ninguém volta a responder sozinho: quem liga é o dono.
// O limite por número vem de `agentsPerNumber` (`@zapet/pricing`), nunca de constante aqui.
import { agentsPerNumber, type PlanId } from '@zapet/pricing';
import type { TenantTx } from './client.js';

export interface AgentPlanSync {
  /** Agentes desligados pelo plano agora (viraram `kept`). */
  kept: number;
  /** Agentes guardados que voltaram como `disabled`. */
  restored: number;
}

/**
 * Ajusta os agentes da conta ao plano `plan` (`null` = sem assinatura). Rode dentro da mesma
 * transação que grava o plano novo, depois de travar a assinatura.
 */
export async function syncAgentsWithPlan(
  tx: TenantTx,
  tenantId: string,
  plan: PlanId | null,
): Promise<AgentPlanSync> {
  const perNumber = plan === null ? 0 : agentsPerNumber(plan);

  if (perNumber === 0) {
    const kept = await tx.query(
      `UPDATE agents SET status = 'kept', kept_at = now(), updated_at = now()
        WHERE tenant_id = $1 AND status <> 'kept'
        RETURNING id`,
      [tenantId],
    );
    return { kept: kept.length, restored: 0 };
  }

  // Passou do limite por número: fica o ligado mais antigo; os outros são guardados.
  const kept =
    perNumber === null
      ? []
      : await tx.query(
          `WITH ranked AS (
             SELECT id,
                    row_number() OVER (
                      PARTITION BY instance_id
                      ORDER BY (status = 'enabled') DESC, created_at, id
                    ) AS rn
               FROM agents
              WHERE tenant_id = $1 AND status <> 'kept' AND instance_id IS NOT NULL
           )
           UPDATE agents a SET status = 'kept', kept_at = now(), updated_at = now()
             FROM ranked r
            WHERE a.tenant_id = $1 AND a.id = r.id AND r.rn > $2
           RETURNING a.id`,
          [tenantId, perNumber],
        );

  // Os guardados voltam desligados enquanto couber no número (sem número, sempre cabe).
  const restored = await tx.query(
    `WITH active AS (
       SELECT instance_id, count(*)::int AS n
         FROM agents
        WHERE tenant_id = $1 AND status <> 'kept' AND instance_id IS NOT NULL
        GROUP BY instance_id
     ),
     ranked AS (
       SELECT id, instance_id,
              row_number() OVER (PARTITION BY instance_id ORDER BY created_at, id) AS rn
         FROM agents
        WHERE tenant_id = $1 AND status = 'kept'
     )
     UPDATE agents a SET status = 'disabled', kept_at = NULL, updated_at = now()
       FROM ranked r
       LEFT JOIN active x ON x.instance_id = r.instance_id
      WHERE a.tenant_id = $1 AND a.id = r.id
        AND (r.instance_id IS NULL OR $2::int IS NULL OR r.rn + coalesce(x.n, 0) <= $2::int)
     RETURNING a.id`,
    [tenantId, perNumber],
  );

  return { kept: kept.length, restored: restored.length };
}
