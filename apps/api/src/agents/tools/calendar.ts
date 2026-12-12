// Google Agenda do agente (F8-05, D-135, D-138). Duas portas, para os testes usarem fakes
// (nenhuma chamada real ao Google no CI, D-109):
//
// - `GoogleOAuth`: troca o `code` do OAuth por tokens e o refresh token por um access token.
// - `CalendarApi`: horários ocupados (`freeBusy`) e criar evento, com um access token.
//
// A implementação real fala com `oauth2.googleapis.com` e `www.googleapis.com/calendar/v3` com
// o cliente OAuth do Zapet (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, os mesmos do login, com o
// redirect `/oauth/google-calendar/callback` cadastrado). Escopos mínimos: ver disponibilidade e
// criar eventos. Tudo atrás da flag `agents.google_calendar` (só tenant interno até a prova).
//
// O servidor decide (D-37): o modelo só pede "horários livres entre datas" e "marcar às X"; o
// servidor confere a janela de datas, o horário do agente, a duração, o futuro e (de novo) se o
// horário está livre antes de marcar. Nada de token nem dado do contato vai para log.
import type { AgentSchedule } from '@zapet/contracts';
import { inSchedule } from '../runtime/routing.js';

export const GOOGLE_CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.freebusy',
  'https://www.googleapis.com/auth/calendar.events',
] as const;
export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
export const CALENDAR_CALLBACK_PATH = '/oauth/google-calendar/callback';
/** Validade do link de autorização. */
export const CALENDAR_CONNECT_TTL_SECONDS = 600;
/** Até quantos dias à frente o agente consulta e marca. */
export const CALENDAR_MAX_DAYS_AHEAD = 60;
/** Janela máxima de uma consulta de horários livres. */
export const CALENDAR_MAX_RANGE_DAYS = 14;
/** Horários livres devolvidos ao modelo por consulta. */
export const CALENDAR_MAX_SLOTS = 20;
/** Tempo máximo de uma chamada ao Google. */
export const GOOGLE_TIMEOUT_MS = 8_000;

export interface BusyInterval {
  readonly start: Date;
  readonly end: Date;
}

export interface CalendarApi {
  freeBusy(
    accessToken: string,
    calendarId: string,
    from: Date,
    to: Date,
  ): Promise<readonly BusyInterval[]>;
  createEvent(
    accessToken: string,
    calendarId: string,
    event: {
      readonly start: Date;
      readonly end: Date;
      readonly summary: string;
      readonly description: string;
    },
  ): Promise<{ readonly id: string }>;
}

export interface GoogleOAuth {
  readonly clientId: string;
  /** Troca o `code` (com o `code_verifier` do PKCE) pelo refresh token. `null` sem refresh token. */
  exchangeCode(
    code: string,
    redirectUri: string,
    codeVerifier: string,
  ): Promise<{ refreshToken: string | null }>;
  /** Access token de curta duração a partir do refresh token. */
  accessToken(refreshToken: string): Promise<string>;
}

/** Link de autorização do Google para a agenda (offline: devolve refresh token; PKCE S256). */
export function authorizeUrl(
  clientId: string,
  redirectUri: string,
  state: string,
  codeChallenge: string,
): string {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GOOGLE_CALENDAR_SCOPES.join(' '));
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

type Fetch = typeof fetch;

/** Cliente OAuth real. `null` sem as credenciais. */
export function googleOAuthFromEnv(
  env: { readonly GOOGLE_CLIENT_ID?: string; readonly GOOGLE_CLIENT_SECRET?: string },
  fetcher: Fetch = fetch,
): GoogleOAuth | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const token = async (params: Record<string, string>): Promise<Record<string, unknown>> => {
    const response = await fetcher(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
      redirect: 'manual',
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    if (!response.ok) throw new GoogleError(`token_${response.status}`);
    return (await response.json()) as Record<string, unknown>;
  };
  return {
    clientId,
    async exchangeCode(code, redirectUri, codeVerifier) {
      const body = await token({
        code,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: codeVerifier,
      });
      return {
        refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : null,
      };
    },
    async accessToken(refreshToken) {
      const body = await token({ refresh_token: refreshToken, grant_type: 'refresh_token' });
      if (typeof body.access_token !== 'string') throw new GoogleError('token_missing');
      return body.access_token;
    },
  };
}

/** API real da Google Agenda. */
export function googleCalendarApi(fetcher: Fetch = fetch): CalendarApi {
  const call = async (
    accessToken: string,
    path: string,
    body: unknown,
  ): Promise<Record<string, unknown>> => {
    const response = await fetcher(`${GOOGLE_CALENDAR_API}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    if (!response.ok) throw new GoogleError(`calendar_${response.status}`);
    return (await response.json()) as Record<string, unknown>;
  };
  return {
    async freeBusy(accessToken, calendarId, from, to) {
      const body = await call(accessToken, '/freeBusy', {
        timeMin: from.toISOString(),
        timeMax: to.toISOString(),
        items: [{ id: calendarId }],
      });
      const calendars = body.calendars as Record<string, { busy?: unknown; errors?: unknown }>;
      const entry = calendars?.[calendarId];
      if (!entry || entry.errors) throw new GoogleError('calendar_not_found');
      const busy = Array.isArray(entry.busy) ? entry.busy : [];
      return busy.map((b) => ({
        start: new Date((b as { start: string }).start),
        end: new Date((b as { end: string }).end),
      }));
    },
    async createEvent(accessToken, calendarId, event) {
      const body = await call(accessToken, `/calendars/${encodeURIComponent(calendarId)}/events`, {
        summary: event.summary,
        description: event.description,
        start: { dateTime: event.start.toISOString() },
        end: { dateTime: event.end.toISOString() },
      });
      if (typeof body.id !== 'string') throw new GoogleError('calendar_event_missing');
      return { id: body.id };
    },
  };
}

/** Falha do Google, com um código curto (vai para log; nunca o corpo). */
export class GoogleError extends Error {
  override readonly name = 'GoogleError';
  constructor(readonly code: string) {
    super(`google: ${code}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Horários livres

/** Meia-noite de `date` (AAAA-MM-DD) no fuso dado, em UTC. `null` se a data é inválida. */
export function zonedMidnight(date: string, timeZone: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const guess = Date.UTC(y, m - 1, d);
  if (new Date(guess).getUTCDate() !== d) return null;
  // Duas passadas corrigem o deslocamento do fuso (inclusive em troca de horário de verão).
  let at = guess;
  for (let i = 0; i < 2; i++) at = guess - offsetMs(new Date(at), timeZone);
  return new Date(at);
}

function offsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24,
    get('minute'),
    get('second'),
  );
  return asUtc - (at.getTime() - at.getUTCMilliseconds());
}

/** O horário `[start, start + minutes)` cabe inteiro numa faixa do `schedule`? */
export function slotFits(schedule: AgentSchedule, start: Date, minutes: number): boolean {
  const last = new Date(start.getTime() + (minutes - 1) * 60_000);
  if (!inSchedule(schedule, start) || !inSchedule(schedule, last)) return false;
  // Começo e fim na mesma faixa contínua: confere cada passo de 15 minutos.
  for (let t = start.getTime(); t < last.getTime(); t += 15 * 60_000) {
    if (!inSchedule(schedule, new Date(t))) return false;
  }
  return true;
}

/**
 * Horários livres de `slotMinutes` entre `from` e `to`, alinhados ao passo da duração a partir
 * da meia-noite local, dentro do `schedule`, depois de `notBefore` e fora dos ocupados.
 */
export function freeSlots(input: {
  readonly schedule: AgentSchedule;
  readonly slotMinutes: number;
  readonly from: Date;
  readonly to: Date;
  readonly notBefore: Date;
  readonly busy: readonly BusyInterval[];
  readonly limit: number;
}): Date[] {
  const step = input.slotMinutes * 60_000;
  const out: Date[] = [];
  for (let t = input.from.getTime(); t + step <= input.to.getTime(); t += step) {
    if (out.length >= input.limit) break;
    const start = new Date(t);
    if (start.getTime() < input.notBefore.getTime()) continue;
    if (!slotFits(input.schedule, start, input.slotMinutes)) continue;
    const end = t + step;
    if (input.busy.some((b) => b.start.getTime() < end && b.end.getTime() > t)) continue;
    out.push(start);
  }
  return out;
}

/** "seg 15/12 09:00" no fuso da agenda, para o modelo falar com o contato. */
export function localLabel(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone,
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('weekday').replace('.', '')} ${get('day')}/${get('month')} ${get('hour')}:${get('minute')}`;
}
