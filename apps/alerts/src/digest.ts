// Resumo diário por e-mail (D-74): as issues novas das últimas 24 h no Sentry, enviadas pelo
// MillionSend (D-96). Roda no cron do wrangler.jsonc. Sai mesmo sem issue nova: o e-mail
// "nenhum erro novo" é a prova de que o resumo rodou.
//
// Ainda fora do resumo: instâncias que desconectam muito e clientes perto do limite. Os dois
// dependem do banco e entram quando os dados existirem.
//
// O e-mail leva só título, id curto, contagem e link de cada issue (o Worker da API já limpa
// o evento antes do Sentry: D-73). O envio usa `fetch` direto na API do MillionSend; quando o
// adapter de `packages/emails` existir (D-96), este módulo passa a usá-lo.

import { type Env, secret } from './env.js';
import type { Logger } from './log.js';

export const SENTRY_API = 'https://sentry.io/api/0';
export const MILLIONSEND_API = 'https://api.millionsend.com';
/** Projeto do Sentry lido no resumo (o do Worker da API). */
export const SENTRY_PROJECT = 'zapet-api';
export const DIGEST_FROM = 'Zapet <avisos@zapet.dev>';
/** Máximo de issues listadas no e-mail (limite da página da API do Sentry). */
export const DIGEST_MAX_ISSUES = 100;
const TIMEOUT_MS = 15_000;

export interface DigestIssue {
  readonly shortId: string;
  readonly title: string;
  readonly count: number;
  readonly level: string;
  readonly url: string;
}

export interface DigestDeps {
  readonly fetch: typeof fetch;
  readonly logger: Logger;
  readonly now: () => Date;
}

export type DigestResult =
  | { readonly status: 'sent'; readonly issues: number }
  | { readonly status: 'skipped' };

export class DigestError extends Error {
  override readonly name = 'DigestError';
  constructor(
    readonly step: 'sentry' | 'email',
    readonly httpStatus: number,
  ) {
    super(`Resumo diário falhou em ${step} (HTTP ${httpStatus}).`);
  }
}

export async function runDailyDigest(env: Env, deps: DigestDeps): Promise<DigestResult> {
  const org = secret(env.SENTRY_ORG);
  const sentryToken = secret(env.SENTRY_API_TOKEN);
  const emailKey = secret(env.MILLIONSEND_API_KEY);
  const to = secret(env.ALERTS_EMAIL_TO);
  if (!org || !sentryToken || !emailKey || !to) {
    deps.logger({ level: 'warn', event: 'digest_not_configured' });
    return { status: 'skipped' };
  }

  const issues = await fetchNewIssues(deps.fetch, org, sentryToken);
  const day = deps.now().toISOString().slice(0, 10);
  await sendEmail(deps.fetch, emailKey, {
    to,
    subject: digestSubject(issues.length),
    text: digestText(day, issues),
    html: digestHtml(day, issues),
    idempotencyKey: `zapet-alerts-digest-${day}`,
  });
  deps.logger({ level: 'info', event: 'digest_sent', count: issues.length });
  return { status: 'sent', issues: issues.length };
}

export async function fetchNewIssues(
  fetcher: typeof fetch,
  org: string,
  token: string,
): Promise<DigestIssue[]> {
  const params = new URLSearchParams({
    query: `is:unresolved firstSeen:-24h project:${SENTRY_PROJECT}`,
    statsPeriod: '24h',
    sort: 'freq',
    limit: String(DIGEST_MAX_ISSUES),
  });
  const url = `${SENTRY_API}/organizations/${encodeURIComponent(org)}/issues/?${params}`;
  let response: Response;
  try {
    response = await fetcher(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new DigestError('sentry', 0);
  }
  if (!response.ok) throw new DigestError('sentry', response.status);
  const body: unknown = await response.json();
  if (!Array.isArray(body)) throw new DigestError('sentry', response.status);
  return body.flatMap((raw): DigestIssue[] => {
    if (typeof raw !== 'object' || raw === null) return [];
    const issue = raw as Record<string, unknown>;
    const title = typeof issue.title === 'string' ? issue.title : undefined;
    const url = typeof issue.permalink === 'string' ? issue.permalink : undefined;
    if (!title || !url) return [];
    return [
      {
        shortId: typeof issue.shortId === 'string' ? issue.shortId : '',
        title: oneLine(title, 200),
        count: Number(issue.count) || 0,
        level: typeof issue.level === 'string' ? issue.level : 'error',
        url,
      },
    ];
  });
}

interface Email {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  readonly idempotencyKey: string;
}

export async function sendEmail(
  fetcher: typeof fetch,
  apiKey: string,
  email: Email,
): Promise<void> {
  let response: Response;
  try {
    response = await fetcher(`${MILLIONSEND_API}/emails`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        // Um cron repetido não manda o mesmo e-mail duas vezes.
        'Idempotency-Key': email.idempotencyKey,
      },
      body: JSON.stringify({
        from: DIGEST_FROM,
        to: email.to,
        subject: email.subject,
        text: email.text,
        html: email.html,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new DigestError('email', 0);
  }
  await response.arrayBuffer().catch(() => undefined);
  if (!response.ok) throw new DigestError('email', response.status);
}

export function digestSubject(count: number): string {
  if (count === 0) return 'Zapet · resumo diário: nenhum erro novo';
  return `Zapet · resumo diário: ${count} ${count === 1 ? 'erro novo' : 'erros novos'}`;
}

export function digestText(day: string, issues: readonly DigestIssue[]): string {
  const lines = [`Resumo diário do Zapet (${day}), últimas 24 h.`, ''];
  if (issues.length === 0) {
    lines.push('Nenhum erro novo no Sentry.');
  } else {
    lines.push(`Erros novos no Sentry: ${issues.length}`, '');
    for (const issue of issues) {
      lines.push(`- [${issue.level}] ${issue.shortId} ${issue.title} (${issue.count}x)`);
      lines.push(`  ${issue.url}`);
    }
  }
  return lines.join('\n');
}

export function digestHtml(day: string, issues: readonly DigestIssue[]): string {
  const head = `<p>Resumo diário do Zapet (${escapeHtml(day)}), últimas 24 h.</p>`;
  if (issues.length === 0) return `${head}<p>Nenhum erro novo no Sentry.</p>`;
  const items = issues
    .map(
      (issue) =>
        `<li>[${escapeHtml(issue.level)}] <a href="${escapeHtml(issue.url)}">${escapeHtml(
          issue.shortId,
        )}</a> ${escapeHtml(issue.title)} (${issue.count}x)</li>`,
    )
    .join('');
  return `${head}<p>Erros novos no Sentry: ${issues.length}</p><ul>${items}</ul>`;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function oneLine(value: string, max: number): string {
  const line = value.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
