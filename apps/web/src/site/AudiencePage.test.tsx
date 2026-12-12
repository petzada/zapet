// @vitest-environment jsdom
import { cleanup, render, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { AudiencePage } from './AudiencePage.tsx';
import { AUDIENCE_PAGE_LIST, AUDIENCE_PAGES } from './content.ts';
import { Landing } from './Landing.tsx';

afterEach(cleanup);

const out = (container: HTMLElement) => container.querySelector('.reco .out')?.textContent ?? '';

describe('páginas por público (D-144)', () => {
  it.each(AUDIENCE_PAGE_LIST.map((page) => [page.path, page] as const))(
    '%s traz topo do público, formulário, preços e rodapé',
    (_path, page) => {
      const { container } = render(<AudiencePage page={page} />);
      const order = [...container.querySelectorAll('.site > *, main > *')]
        .map((el) => el.className.split(' ')[0])
        .filter((name) => name !== '');
      expect(order).toEqual([
        'snav',
        'shero',
        'bento',
        'sfaq',
        'sprice',
        'sfaq',
        'sclose',
        'sfoot',
      ]);
      expect(container.querySelector('h1')?.textContent).toBe(page.title);
      expect(container.querySelector('.shero form#lista')).not.toBeNull();
      expect(container.querySelector('.sclose form#lista-fim')).not.toBeNull();
      for (const tile of page.tiles) expect(container.textContent).toContain(tile.text);
      // "Como funciona" volta para a página inicial; "Preços" fica na própria página.
      const nav = container.querySelector('.snav') as HTMLElement;
      expect(within(nav).getByRole('link', { name: 'Como funciona' }).getAttribute('href')).toBe(
        '/#como',
      );
      expect(within(nav).getByRole('link', { name: 'Preços' }).getAttribute('href')).toBe(
        '#precos',
      );
    },
  );

  it('os preços abrem na quantidade e na linha de cada público', () => {
    const agencias = render(<AudiencePage page={AUDIENCE_PAGES.agencias} />).container;
    expect(out(agencias)).toBe('Agentes 10: R$ 497/mês, R$ 49,70 por número.');
    cleanup();
    const devs = render(<AudiencePage page={AUDIENCE_PAGES.devs} />).container;
    expect(out(devs)).toBe(
      'API: R$ 37/mês, R$ 37 por número. Com agente de IA, o Agentes 1 sai R$ 97.',
    );
    expect(devs.querySelector('.plan.apiband.rec')).not.toBeNull();
    cleanup();
    const empresas = render(<AudiencePage page={AUDIENCE_PAGES.empresas} />).container;
    expect(out(empresas)).toBe('Agentes 1: R$ 97/mês, R$ 97 por número.');
  });

  it('o rodapé de todas as páginas leva às páginas por público', () => {
    const { container } = render(<Landing />);
    const foot = container.querySelector('.sfoot') as HTMLElement;
    expect(
      within(foot)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(expect.arrayContaining(['/agencias', '/devs', '/empresas']));
  });
});

describe('texto público na escada nova (D-133)', () => {
  const pages: [string, string][] = [
    ['/', renderToString(<Landing />)],
    ...AUDIENCE_PAGE_LIST.map((page): [string, string] => [
      page.path,
      renderToString(<AudiencePage page={page} />),
    ]),
  ];

  it.each(pages)('%s não cita nome de modelo de IA', (_path, html) => {
    // "Claude" só aparece como ferramenta do cliente (Claude Code, "direto do Claude").
    // Só o texto: atributos (como o caminho das imagens no dev) ficam de fora.
    const text = html.replace(/<[^>]*>/g, ' ').replace(/Claude Code|do Claude/g, '');
    expect(text).not.toMatch(/claude|haiku|sonnet|opus|fable|gpt-?\d|gemini|llama/i);
    expect(html).toContain('modelo de ponta');
  });

  it.each(pages)('%s não traz a escada antiga', (_path, html) => {
    expect(html).not.toMatch(/\b(Solo|Builder|Constructor)\b/);
    expect(html).not.toMatch(/R\$ ?39,90/);
    expect(html).not.toMatch(/Inbox com 90 dias|90 dias de conversas/);
    expect(html).not.toMatch(/Tudo em todos os planos|Sem versão "lite"/);
  });
});
