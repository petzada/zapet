// Conexão da Google Agenda do agente (F8-05): OAuth do Google com o `state` assinado e de uso
// único (`oauth_nonce` em `agent_integrations`), preso ao tenant e ao agente, com PKCE S256. O refresh token volta só aqui e vai direto para
// a cifra (`AGENT_SECRETS_KEY`); nunca aparece em resposta, log nem URL.
import type { AgentGoogleCalendarConnect } from '@zapet/contracts';
import type { Db } from '@zapet/db';
import type { ApiKeyAuth } from '../../keys/middleware.js';
import { authorizeUrl, CALENDAR_CONNECT_TTL_SECONDS, type GoogleOAuth } from './calendar.js';
import { type CalendarConfig, lockedAgent } from './integrations.js';
import {
  pkceChallenge,
  pkceVerifier,
  randomNonce,
  sealSecret,
  signState,
  verifyState,
} from './secrets.js';

export interface ConnectDeps {
  readonly secretsKey: string;
  readonly oauth: GoogleOAuth;
  readonly redirectUri: string;
  readonly now: Date;
}

export async function startCalendarConnect(
  db: Db,
  auth: ApiKeyAuth,
  agentId: string,
  config: CalendarConfig,
  deps: ConnectDeps,
): Promise<AgentGoogleCalendarConnect> {
  const nonce = randomNonce();
  const expiresAt = Math.floor(deps.now.getTime() / 1000) + CALENDAR_CONNECT_TTL_SECONDS;
  const agent = await db.withTenant(auth.tenantId, async (tx) => {
    const id = await lockedAgent(tx, auth, agentId, 'google_calendar');
    // Reconectar: a autorização anterior para de valer na hora (só volta `connected` pelo OAuth).
    await tx.query(
      `INSERT INTO agent_integrations (tenant_id, agent_id, kind, config, status, oauth_nonce)
       VALUES ($1, $2, 'google_calendar', $3::text::jsonb, 'pending', $4)
       ON CONFLICT (agent_id, kind) DO UPDATE
         SET config = EXCLUDED.config, status = 'pending', oauth_nonce = EXCLUDED.oauth_nonce,
             updated_at = now()`,
      [auth.tenantId, id, JSON.stringify(config), nonce],
    );
    return id;
  });
  const state = await signState(deps.secretsKey, {
    tenantId: auth.tenantId,
    agentId: agent,
    nonce,
    expiresAt,
  });
  return {
    authorize_url: authorizeUrl(
      deps.oauth.clientId,
      deps.redirectUri,
      state,
      await pkceChallenge(await pkceVerifier(deps.secretsKey, nonce)),
    ),
    expires_at: new Date(expiresAt * 1000).toISOString(),
  };
}

export type ConnectOutcome = 'connected' | 'invalid' | 'denied' | 'failed';

/** Volta do Google. Nunca lança por entrada ruim: devolve o resultado para a página. */
export async function finishCalendarConnect(
  db: Db,
  query: {
    readonly state?: string | undefined;
    readonly code?: string | undefined;
    readonly error?: string | undefined;
  },
  deps: ConnectDeps,
): Promise<ConnectOutcome> {
  const state = await verifyState(
    deps.secretsKey,
    query.state,
    Math.floor(deps.now.getTime() / 1000),
  );
  if (!state) return 'invalid';
  // Consome o nonce antes de falar com o Google: o mesmo `state` não serve duas vezes.
  const claimed = await db.withTenant(state.tenantId, async (tx) => {
    const rows = await tx.query(
      `UPDATE agent_integrations SET oauth_nonce = $4, updated_at = now()
        WHERE tenant_id = $1 AND agent_id = $2 AND kind = 'google_calendar'
          AND status = 'pending' AND oauth_nonce = $3
        RETURNING agent_id`,
      [state.tenantId, state.agentId, state.nonce, randomNonce()],
    );
    return rows.length > 0;
  });
  if (!claimed) return 'invalid';
  if (query.error !== undefined || !query.code) return 'denied';
  let refreshToken: string | null;
  try {
    ({ refreshToken } = await deps.oauth.exchangeCode(
      query.code,
      deps.redirectUri,
      await pkceVerifier(deps.secretsKey, state.nonce),
    ));
  } catch {
    return 'failed';
  }
  if (!refreshToken) return 'failed';
  const sealed = await sealSecret(deps.secretsKey, refreshToken, {
    tenantId: state.tenantId,
    agentId: state.agentId,
    kind: 'google_calendar',
  });
  await db.withTenant(state.tenantId, (tx) =>
    tx.query(
      `UPDATE agent_integrations
          SET secret_ciphertext = $3, status = 'connected', oauth_nonce = NULL, updated_at = now()
        WHERE tenant_id = $1 AND agent_id = $2 AND kind = 'google_calendar'`,
      [state.tenantId, state.agentId, sealed],
    ),
  );
  return 'connected';
}
