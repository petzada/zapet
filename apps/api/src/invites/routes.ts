// Rotas dos convites do beta (F2-14, D-97), montadas dentro de `/auth` (mesma conexão por
// requisição e mesmo CORS do painel). Rotas internas do painel, fora da OpenAPI pública.
//
// - `GET /auth/signup/status?invite=<token>`: o cadastro está aberto? E o link de convite vale?
//   `{ open, invite }`, com `invite` em `valid | expired | used | revoked | not_found` ou `null`
//   sem token. O painel usa para mostrar o cadastro ou o "Pedir convite" antes de enviar.
// - `POST /auth/signup/request-invite`: "Pedir convite". Grava na mesma lista de espera do site
//   (D-97), com o mesmo corpo e as mesmas respostas de `POST /v1/waitlist` (F1-03).
import { checkBetaInvite, type Db, type InviteSql } from '@zapet/db';
import type { Context } from 'hono';
import { type FetchLike, verifyTurnstile } from '../auth/turnstile.js';
import { ApiError } from '../errors.js';
import {
  requireConsent,
  requireEmail,
  WaitlistError,
  WaitlistStoreError,
} from '../waitlist/routes.js';

export interface InviteRouteDeps {
  readonly sql: InviteSql;
  readonly db: Db;
  readonly open: boolean;
  readonly turnstileSecret: string;
  readonly fetch?: FetchLike | undefined;
}

export async function signupStatus(c: Context, deps: InviteRouteDeps): Promise<Response> {
  const token = c.req.query('invite')?.trim();
  const invite = token ? await checkBetaInvite(deps.sql, { token, email: null }) : null;
  c.header('Cache-Control', 'no-store');
  return c.json({ open: deps.open, invite });
}

export async function requestInvite(c: Context, deps: InviteRouteDeps): Promise<Response> {
  const body: unknown = await c.req.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new ApiError('invalid_request', {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      hint: 'Envie `Content-Type: application/json`.',
    });
  }
  const fields = body as Record<string, unknown>;
  // Primeiro o que não gasta o token do Turnstile, que só vale uma vez.
  const email = requireEmail(fields.email);
  const consentVersion = requireConsent(fields);
  const human = await verifyTurnstile({
    secret: deps.turnstileSecret,
    token: typeof fields.turnstile_token === 'string' ? fields.turnstile_token : undefined,
    remoteIp: c.req.header('cf-connecting-ip'),
    ...(deps.fetch && { fetch: deps.fetch }),
  });
  if (!human) {
    throw new WaitlistError('challenge_required', {
      detail: 'A verificação antirrobô desconfiou desta tentativa.',
      hint: 'Confirme que você não é um robô e envie de novo.',
    });
  }
  const result = await deps.db.joinWaitlist({ email, consentVersion }).catch(() => {
    // A mensagem do driver pode trazer a linha recusada (com o e-mail): não sobe.
    throw new WaitlistStoreError();
  });
  c.header('Cache-Control', 'no-store');
  return c.json(
    {
      status: result.created ? 'joined' : 'already_joined',
      joined_at: result.joinedAt.toISOString(),
    },
    result.created ? 201 : 200,
  );
}
