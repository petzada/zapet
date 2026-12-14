// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { CURRENT_TERMS_VERSION, LEGAL_DOCUMENTS } from '@zapet/contracts';
import { EXTRA_INSTANCE_CENTS, formatBRL, PLANS } from '@zapet/pricing';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import config from '../../react-router.config.ts';
import routes from '../routes.ts';
import { LINKS } from '../site/links.ts';
import {
  documentPendingFields,
  documentText,
  type LegalDocument,
  versionLabel,
} from './document.ts';
import { DPA_DOCUMENT } from './dpa.ts';
import { LegalPage } from './LegalPage.tsx';
import { legalMeta } from './meta.ts';
import { PRIVACY_DOCUMENT } from './privacy.ts';
import { REFUND_DOCUMENT } from './refund.ts';
import { TERMS_DOCUMENT } from './terms.ts';

afterEach(cleanup);

const ALL: readonly LegalDocument[] = [
  TERMS_DOCUMENT,
  PRIVACY_DOCUMENT,
  DPA_DOCUMENT,
  REFUND_DOCUMENT,
];

describe.each(ALL.map((doc) => [doc.id, doc] as const))('página legal %s', (_id, doc) => {
  const info = LEGAL_DOCUMENTS[doc.id];

  it('o HTML do prerender traz o título, a versão, a data e todas as seções', () => {
    const html = renderToString(<LegalPage doc={doc} />);
    expect(html).toContain(info.title);
    expect(html).toContain(info.version);
    expect(html).toContain(versionLabel(info.version));
    for (const section of doc.sections) expect(html).toContain(`id="${section.id}"`);
  });

  it('o sumário aponta para cada seção, sem âncora repetida', () => {
    const { container } = render(<LegalPage doc={doc} />);
    const anchors = [...container.querySelectorAll('.legal-toc a')].map((a) =>
      a.getAttribute('href'),
    );
    expect(anchors).toEqual(doc.sections.map((section) => `#${section.id}`));
    expect(new Set(anchors).size).toBe(anchors.length);
  });

  it('destaca cada marcador pendente na página', () => {
    const { container } = render(<LegalPage doc={doc} />);
    const marked = new Set([...container.querySelectorAll('mark.fill')].map((m) => m.textContent));
    expect([...marked].sort()).toEqual([...documentPendingFields(doc)].sort());
  });

  it('o rodapé liga os quatro documentos e marca a página atual', () => {
    const { container } = render(<LegalPage doc={doc} />);
    const links = [...container.querySelectorAll('.sfoot a')].map((a) => a.getAttribute('href'));
    for (const other of Object.values(LEGAL_DOCUMENTS)) expect(links).toContain(other.path);
    const current = container.querySelector('.sfoot a[aria-current="page"]');
    expect(current?.getAttribute('href')).toBe(info.path);
  });

  it('a rota existe, sai no prerender e tem título e canonical próprios', () => {
    expect(routes.map((route) => `/${route.path ?? ''}`)).toContain(info.path);
    expect(config.prerender).toContain(info.path);
    const meta = legalMeta(doc);
    expect(meta).toContainEqual({ title: `${info.title} · Zapet` });
    expect(meta).toContainEqual(
      expect.objectContaining({ rel: 'canonical', href: expect.stringMatching(`${info.path}$`) }),
    );
  });

  it('os links internos levam a páginas legais que existem', () => {
    const { container } = render(<LegalPage doc={doc} />);
    const paths = Object.values(LEGAL_DOCUMENTS).map((other) => other.path);
    for (const a of container.querySelectorAll('.legal a[href^="/"]')) {
      const href = a.getAttribute('href') ?? '';
      if (href === '/') continue;
      expect(paths).toContain(href);
    }
  });
});

describe('termos de uso (F4-09)', () => {
  const text = documentText(TERMS_DOCUMENT);

  it('o clickwrap grava a versão destes termos (D-60, D-93.16)', () => {
    expect(CURRENT_TERMS_VERSION).toBe(LEGAL_DOCUMENTS.terms.version);
  });

  it('diz com clareza que o Zapet não é oficial e que o número pode ser banido (D-60, D-33, D-34)', () => {
    expect(text).toContain('O Zapet não é um produto oficial do WhatsApp nem da Meta');
    expect(text).toContain('O risco de banimento é seu');
    expect(text).toContain('conectar outro na mesma instância, sem custo');
  });

  it('traz os preços de @zapet/pricing e a regra da instância extra (D-09, D-10, D-86)', () => {
    for (const plan of PLANS) {
      expect(text).toContain(plan.name);
      expect(text).toContain(formatBRL(plan.monthlyCents));
    }
    expect(text).toContain(formatBRL(EXTRA_INSTANCE_CENTS));
    expect(text).toContain('até 5 extras sem análise');
  });

  it('traz o trial, a régua 2/5/30 e o cancelamento (D-08, D-29, D-42, D-43, D-46, D-114, D-116)', () => {
    expect(text).toContain('Dura 7 dias');
    expect(text).toContain('cobrança de validação de R$ 1,00, devolvida na hora');
    expect(text).toContain('os 7 dias contam a partir dessa aprovação');
    for (const day of ['Dia 2', 'Dia 5', 'Dia 30']) expect(text).toContain(day);
    expect(text).toContain('O serviço continua até o fim do período já pago');
  });

  it('traz o kill-switch, a meta de disponibilidade e o suporte por IA (D-71, D-87, D-39)', () => {
    expect(text).toContain('podemos pausar o envio da sua conta');
    expect(text).toContain('99,5%');
    expect(text).toContain('48 horas úteis');
  });

  it('lista os dados que o fundador ainda precisa revisar', () => {
    expect(documentPendingFields(TERMS_DOCUMENT)).toEqual([
      '[REVISAR: razão social]',
      '[REVISAR: CNPJ]',
      '[REVISAR: endereço completo]',
      '[REVISAR: e-mail de contato]',
      '[REVISAR: comarca do foro]',
    ]);
  });
});

describe('DPA (F4-09)', () => {
  const text = documentText(DPA_DOCUMENT);

  it('põe o cliente como controlador e o Zapet como operador', () => {
    expect(text).toContain('Controlador: você, cliente do Zapet');
    expect(text).toContain('Operador: o Zapet');
  });

  it('lista todos os suboperadores da D-61 e da política de privacidade (ALINHAMENTO S10)', () => {
    for (const name of [
      'WhatsMiau',
      'Cloudflare',
      'Neon',
      'AbacatePay',
      'Woovi',
      'MillionSend',
      'Sentry',
      'Anthropic',
    ]) {
      expect(text, name).toContain(name);
      expect(documentText(PRIVACY_DOCUMENT), name).toContain(name);
    }
  });

  it('traz os prazos de guarda e as ferramentas de LGPD da SPEC (D-20, D-23, D-63, D-93.9, D-93.17)', () => {
    expect(text).toContain('Mensagens e metadados da Inbox 90 dias');
    expect(text).toContain('Mídia da Inbox 30 dias');
    expect(text).toContain('Arquivos enviados pela API 24 horas');
    expect(text).toContain('Registro de entregas de webhook 30 dias');
    expect(text).toContain('72 horas');
    expect(text).toContain('Apagar todos os dados de um contato');
    expect(text).toContain('modo só relay');
  });

  it('o conteúdo das mensagens nunca vai para log, Sentry nem suporte (D-40, D-73)', () => {
    expect(text).toContain(
      'O conteúdo das mensagens nunca vai para registros de erro, para o Sentry nem para o agente de suporte',
    );
  });

  it('lista os dados que o fundador ainda precisa revisar', () => {
    expect(documentPendingFields(DPA_DOCUMENT)).toEqual([
      '[REVISAR: país onde o WhatsMiau trata os dados]',
      '[REVISAR: mecanismo de transferência adotado, o mesmo da política de privacidade]',
      '[REVISAR: prazo em que os backups do banco expiram]',
      '[REVISAR: e-mail do encarregado]',
    ]);
  });
});

describe('política de reembolso (F4-09)', () => {
  const text = documentText(REFUND_DOCUMENT);

  it('segue a D-38 e a D-89: 1ª cobrança, 7 dias, integral, uma vez por pessoa ou cartão', () => {
    expect(text).toContain('art. 49');
    expect(text).toContain('em até 7 dias corridos a partir da data dessa cobrança');
    expect(text).toContain('A devolução é integral');
    expect(text).toContain('mesmo que tenha subido de plano durante o trial');
    expect(text).toContain('o mesmo CPF ou CNPJ, ou o mesmo cartão, só usa esse direito uma vez');
  });

  it('explica a volta pelo cartão e, depois do repasse em D+1, por Pix (D-114, D-115, D-124)', () => {
    expect(text).toContain('estorno é feito no mesmo cartão');
    expect(text).toContain('devolvemos por Pix');
    expect(text).toContain('Devolvida na hora, sempre');
  });

  it('lista os dados que o fundador ainda precisa revisar', () => {
    expect(documentPendingFields(REFUND_DOCUMENT)).toEqual(['[REVISAR: e-mail de contato]']);
  });
});

describe('"oficial" só nos termos (D-60)', () => {
  it.each([PRIVACY_DOCUMENT, DPA_DOCUMENT, REFUND_DOCUMENT].map((doc) => [doc.id, doc] as const))(
    '%s não fala em "oficial"',
    (_id, doc) => {
      expect(documentText(doc).toLowerCase()).not.toContain('oficial');
    },
  );
});

describe('links do site', () => {
  it('o rodapé do site aponta para as páginas legais', () => {
    expect(LINKS.terms).toBe(LEGAL_DOCUMENTS.terms.path);
    expect(LINKS.privacy).toBe(LEGAL_DOCUMENTS.privacy.path);
    expect(LINKS.dpa).toBe(LEGAL_DOCUMENTS.dpa.path);
    expect(LINKS.refund).toBe(LEGAL_DOCUMENTS.refund.path);
  });
});
