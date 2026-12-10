// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { LINKS } from '../site/links.ts';
import { PrivacyPolicy } from './PrivacyPolicy.tsx';
import { PRIVACY_POLICY_VERSION, PRIVACY_SECTIONS, pendingFields, privacyText } from './privacy.ts';

afterEach(cleanup);

describe('política de privacidade (F1-06)', () => {
  it('o HTML do prerender já traz o título, a versão e todas as seções', () => {
    const html = renderToString(<PrivacyPolicy />);
    expect(html).toContain('Política de privacidade');
    expect(html).toContain(PRIVACY_POLICY_VERSION);
    for (const section of PRIVACY_SECTIONS) expect(html).toContain(`id="${section.id}"`);
  });

  it('o sumário aponta para cada seção', () => {
    const { container } = render(<PrivacyPolicy />);
    const anchors = [...container.querySelectorAll('.legal-toc a')].map((a) =>
      a.getAttribute('href'),
    );
    expect(anchors).toEqual(PRIVACY_SECTIONS.map((section) => `#${section.id}`));
  });

  it('cita todos os fornecedores que recebem dados pessoais (D-61, ALINHAMENTO S10)', () => {
    const text = privacyText();
    for (const name of [
      'Cloudflare',
      'Neon',
      'WhatsMiau',
      'AbacatePay',
      'Woovi',
      'MillionSend',
      'Sentry',
      'Anthropic',
      'Turnstile',
      'Web Analytics',
      'Google',
    ]) {
      expect(text, name).toContain(name);
    }
  });

  it('cita o Turnstile Privacy Addendum com link (D-122.10)', () => {
    const { container } = render(<PrivacyPolicy />);
    const link = [...container.querySelectorAll('a')].find(
      (a) => a.textContent === 'Turnstile Privacy Addendum',
    );
    expect(link?.getAttribute('href')).toBe('https://www.cloudflare.com/turnstile-privacy-policy/');
  });

  it('traz os prazos de retenção da SPEC (D-20, D-23, D-42, D-93.17)', () => {
    const text = privacyText();
    expect(text).toContain('Texto e metadados ficam 90 dias; mídia fica 30 dias');
    expect(text).toContain('Arquivos enviados pela API ficam 24 horas');
    expect(text).toContain('Registro de entregas de webhook 30 dias');
    expect(text).toContain('apagado 30 dias após o vencimento, com aviso por e-mail 5 dias antes');
  });

  it('não fala em "oficial": isso fica só nos termos de uso (D-60)', () => {
    expect(privacyText().toLowerCase()).not.toContain('oficial');
  });

  it('destaca cada marcador [PREENCHER: ...] na página', () => {
    const { container } = render(<PrivacyPolicy />);
    const marked = new Set([...container.querySelectorAll('mark.fill')].map((m) => m.textContent));
    expect([...marked].sort()).toEqual([...pendingFields()].sort());
  });

  it('lista os dados que o fundador ainda precisa preencher', () => {
    // Quando o fundador preencher um dado, ele sai desta lista no mesmo PR.
    expect(pendingFields()).toEqual([
      '[PREENCHER: razão social]',
      '[PREENCHER: CNPJ]',
      '[PREENCHER: endereço completo]',
      '[PREENCHER: nome do encarregado]',
      '[PREENCHER: e-mail do encarregado]',
      '[PREENCHER: região do banco na Neon]',
      '[PREENCHER: país onde o WhatsMiau trata os dados]',
      '[PREENCHER: mecanismo de transferência adotado, por exemplo cláusulas-padrão contratuais da ANPD]',
      '[PREENCHER: prazo de guarda das conversas de suporte]',
    ]);
  });

  it('o rodapé marca Privacidade como a página atual', () => {
    const { container } = render(<PrivacyPolicy />);
    const current = container.querySelector('.sfoot a[aria-current="page"]');
    expect(current?.getAttribute('href')).toBe(LINKS.privacy);
  });
});
