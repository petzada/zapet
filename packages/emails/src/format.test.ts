import { describe, expect, it } from 'vitest';
import {
  checkEmailConfig,
  EmailConfigError,
  emailConfigFromEnv,
  isMailbox,
  isSafeUrl,
} from './config.js';
import { brl, count, dayMonth, dayMonthTime, escapeHtml, fileSize, hourMinute } from './format.js';
import { formatPhone } from './templates.js';

describe('formatação', () => {
  it('dinheiro em centavos', () => {
    expect(brl(3_700)).toBe('R$ 37,00');
    expect(brl(32_680)).toBe('R$ 326,80');
    expect(brl(123_456_789)).toBe('R$ 1.234.567,89');
    expect(brl(5)).toBe('R$ 0,05');
    expect(() => brl(1.5)).toThrow(RangeError);
  });

  it('datas no fuso de São Paulo, mesmo com o servidor em UTC', () => {
    const d = new Date('2026-12-10T02:10:00Z'); // 09/12 23h10 em São Paulo
    expect(dayMonth(d)).toBe('09/12');
    expect(hourMinute(d)).toBe('23h10');
    expect(dayMonthTime(d)).toBe('09/12, 23h10');
  });

  it('contagem, tamanho e telefone', () => {
    expect(count(1284)).toBe('1.284');
    expect(fileSize(14 * 1024 * 1024)).toBe('14 MB');
    expect(fileSize(820 * 1024)).toBe('820 KB');
    expect(formatPhone('5511977771020')).toBe('+55 11 97777-1020');
    expect(formatPhone('+55 11 3333-4444')).toBe('+55 11 3333-4444');
    expect(formatPhone('+1 415 555 0100')).toBe('+14155550100');
  });

  it('escape de HTML', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
    );
  });
});

describe('configuração', () => {
  it('remetente e URLs vêm do ambiente', () => {
    expect(
      emailConfigFromEnv({
        EMAIL_FROM: ' Zapet <avisos@zapet.dev> ',
        EMAIL_APP_URL: 'https://app.zapet.dev/',
        EMAIL_REPLY_TO: 'suporte@zapet.dev',
      }),
    ).toEqual({
      from: 'Zapet <avisos@zapet.dev>',
      appUrl: 'https://app.zapet.dev',
      replyTo: 'suporte@zapet.dev',
    });
    expect(emailConfigFromEnv({ EMAIL_APP_URL: 'https://app.zapet.dev' })).toBeNull();
    expect(emailConfigFromEnv({ EMAIL_FROM: 'a@b.co' })).toBeNull();
  });

  it('recusa remetente e URL inválidos', () => {
    expect(isMailbox('Zapet <avisos@zapet.dev>')).toBe(true);
    expect(isMailbox('avisos@zapet.dev')).toBe(true);
    expect(isMailbox('Zapet avisos')).toBe(false);
    expect(isSafeUrl('https://app.zapet.dev')).toBe(true);
    expect(isSafeUrl('http://localhost:5173')).toBe(true);
    expect(isSafeUrl('http://app.zapet.dev')).toBe(false);
    expect(isSafeUrl('javascript:alert(1)')).toBe(false);
    expect(() => checkEmailConfig({ from: 'x', appUrl: 'https://a.b' })).toThrow(EmailConfigError);
    expect(() => checkEmailConfig({ from: 'a@b.co', appUrl: 'ftp://a.b' })).toThrow(
      EmailConfigError,
    );
    expect(() =>
      checkEmailConfig({ from: 'a@b.co', appUrl: 'https://a.b', mascotUrl: 'http://x.y/m.png' }),
    ).toThrow(EmailConfigError);
  });
});
