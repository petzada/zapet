import { describe, expect, it } from 'vitest';
import { checkWebhookUrl, rejectionDetail } from './url.js';

describe('URL do webhook: só https público (SSRF)', () => {
  it.each([
    'https://abc.supabase.co/functions/v1/zapet-webhook',
    'https://meuapp.com.br/api/webhook?fonte=zapet',
    'https://8.8.8.8/hook',
    'https://exemplo.com:443/x',
  ])('aceita %s', (raw) => {
    expect(checkWebhookUrl(raw).ok).toBe(true);
  });

  it('normaliza e tira o fragmento', () => {
    expect(checkWebhookUrl('  https://Exemplo.com/a#b ')).toEqual({
      ok: true,
      url: 'https://exemplo.com/a',
    });
  });

  it.each([
    ['http://exemplo.com/hook', 'not_https'],
    ['ftp://exemplo.com', 'not_https'],
    ['https://user:pass@exemplo.com', 'credentials'],
    ['https://exemplo.com:8443/hook', 'port'],
    ['https://localhost/hook', 'private_host'],
    ['https://api.localhost/hook', 'private_host'],
    ['https://127.0.0.1/hook', 'private_host'],
    ['https://2130706433/hook', 'private_host'],
    ['https://0x7f.1/hook', 'private_host'],
    ['https://10.0.0.5/hook', 'private_host'],
    ['https://172.16.3.4/hook', 'private_host'],
    ['https://192.168.0.1/hook', 'private_host'],
    ['https://169.254.169.254/latest/meta-data', 'private_host'],
    ['https://100.64.0.1/hook', 'private_host'],
    ['https://0.0.0.0/hook', 'private_host'],
    ['https://[::1]/hook', 'private_host'],
    ['https://[::ffff:127.0.0.1]/hook', 'private_host'],
    ['https://[2001:db8::1]/hook', 'private_host'],
    ['https://intranet/hook', 'private_host'],
    ['https://servidor.internal/hook', 'private_host'],
    ['https://impressora.local/hook', 'private_host'],
    ['https://api.zapet.com.br/v1/health', 'private_host'],
    ['https://zapet.dev', 'private_host'],
    ['nada a ver', 'invalid'],
    [`https://exemplo.com/${'a'.repeat(2050)}`, 'too_long'],
  ])('recusa %s (%s)', (raw, reason) => {
    expect(checkWebhookUrl(raw)).toEqual({ ok: false, reason });
  });

  it('recusa o que não é texto e explica em pt-BR sem ecoar a URL', () => {
    expect(checkWebhookUrl(42)).toEqual({ ok: false, reason: 'invalid' });
    expect(rejectionDetail('private_host')).toBe(
      'A URL do webhook precisa ser um endereço público na internet.',
    );
  });
});
