import { describe, expect, it } from 'vitest';
import {
  formatAlert,
  signSentryBody,
  TITLE_MAX,
  toAlert,
  verifySentrySignature,
} from './sentry-webhook.js';
import { eventAlertPayload, metricAlertPayload } from './test/fakes.js';

const encode = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

describe('verifySentrySignature', () => {
  it('aceita o HMAC-SHA256 hex do corpo cru, em maiúsculas ou minúsculas', async () => {
    const body = '{"action":"triggered"}';
    const signature = await signSentryBody('s3gredo', body);
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifySentrySignature('s3gredo', encode(body), signature)).toBe(true);
    expect(await verifySentrySignature('s3gredo', encode(body), signature.toUpperCase())).toBe(
      true,
    );
  });

  it('recusa assinatura ausente, malformada, curta ou de outro corpo', async () => {
    const body = '{"a":1}';
    expect(await verifySentrySignature('s', encode(body), undefined)).toBe(false);
    expect(await verifySentrySignature('s', encode(body), 'zz')).toBe(false);
    expect(await verifySentrySignature('s', encode(body), 'abcd')).toBe(false);
    const other = await signSentryBody('s', '{"a":2}');
    expect(await verifySentrySignature('s', encode(body), other)).toBe(false);
  });
});

describe('toAlert', () => {
  it('lê só a lista fechada de campos do alerta de issue', () => {
    const alert = toAlert('event_alert', eventAlertPayload());
    expect(alert).toEqual({
      kind: 'issue',
      action: 'triggered',
      title: 'Error: Erro forçado para conferir o Sentry (F0-06).',
      level: 'error',
      rule: 'API: erro novo em produção',
      url: 'https://exemplo.sentry.io/issues/1/events/abc/',
      requestId: 'req_AAAAAAAAAAAAAAAAAAAA',
      route: 'GET /_debug/sentry',
    });
  });

  it('aceita tags no formato {key, value}', () => {
    const alert = toAlert(
      'event_alert',
      eventAlertPayload({ tags: [{ key: 'request_id', value: 'req_B' }] }),
    );
    expect(alert?.requestId).toBe('req_B');
    expect(alert?.route).toBeUndefined();
  });

  it('corta título longo e junta quebras de linha', () => {
    const alert = toAlert('event_alert', eventAlertPayload({ title: `a\nb ${'x'.repeat(500)}` }));
    expect(alert?.title.length).toBe(TITLE_MAX);
    expect(alert?.title.startsWith('a b ')).toBe(true);
  });

  it('descarta link que não é https', () => {
    const alert = toAlert(
      'event_alert',
      eventAlertPayload({ web_url: 'javascript:alert(1)', issue_url: undefined }),
    );
    expect(alert?.url).toBeUndefined();
  });

  it('lê alerta de métrica', () => {
    expect(toAlert('metric_alert', metricAlertPayload('warning'))).toEqual({
      kind: 'metric',
      action: 'warning',
      title: 'Taxa de 5xx da API acima de 5%',
      level: 'warning',
      rule: 'API 5xx alto',
      url: 'https://exemplo.sentry.io/alerts/rules/details/1/',
    });
  });

  it('ignora recurso que não é alerta e payload sem título', () => {
    expect(toAlert('issue', eventAlertPayload())).toBeUndefined();
    expect(toAlert('event_alert', { action: 'triggered', data: { event: {} } })).toBeUndefined();
    expect(toAlert('event_alert', null)).toBeUndefined();
    expect(toAlert('metric_alert', { data: {} })).toBeUndefined();
  });
});

describe('formatAlert', () => {
  it('monta texto puro, uma informação por linha', () => {
    expect(
      formatAlert({ kind: 'metric', action: 'critical', title: 'T', rule: 'R', url: 'https://x' }),
    ).toBe('[CRÍTICO] Zapet\nT\nRegra: R\nhttps://x');
  });
});
