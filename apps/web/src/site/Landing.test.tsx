// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { Landing } from './Landing.tsx';

afterEach(cleanup);

const section = (container: HTMLElement, selector: string): HTMLElement => {
  const el = container.querySelector<HTMLElement>(selector);
  if (el === null) throw new Error(`Seção não encontrada: ${selector}`);
  return el;
};

describe('landing (quadro 01 de site.html)', () => {
  it('traz as seções na ordem do quadro', () => {
    const { container } = render(<Landing />);
    const order = [...container.querySelectorAll('.site > *, main > *')]
      .map((el) => el.className.split(' ')[0])
      .filter((name) => name !== '');
    expect(order).toEqual([
      'snav',
      'shero',
      'bento',
      'swho',
      'sfaq',
      'sprice',
      'sfaq',
      'sclose',
      'sfoot',
    ]);
  });

  it('o HTML do prerender já tem título, perguntas com resposta e preços', () => {
    const html = renderToString(<Landing />);
    expect(html).toContain('no WhatsApp em 5 minutos');
    expect(html).toContain('Quem escreve o código é a sua IA.');
    expect(html).toContain('Devolvemos a primeira cobrança inteira');
    expect(html).toContain('Preço por número, com ou sem agente');
    expect(html).toContain('um agente de IA que responde por você');
    expect(html).toContain('Compare os planos');
  });

  it('o formulário aparece no topo e de novo no fechamento', () => {
    const { container } = render(<Landing />);
    expect(section(container, '.shero').querySelector('form#lista')).not.toBeNull();
    expect(section(container, '.sclose').querySelector('form#lista-fim')).not.toBeNull();
  });

  it('"Entrar na lista" leva ao formulário do topo e deixa o cursor no e-mail', () => {
    const { container } = render(<Landing />);
    const field = container.querySelector('#lista-email') as HTMLInputElement;
    field.scrollIntoView = () => {};
    const cta = section(container, '.snav a.btn');
    expect(cta.textContent).toBe('Entrar na lista');
    expect(cta.getAttribute('href')).toBe('#lista');
    fireEvent.click(cta);
    expect(document.activeElement).toBe(field);
  });

  it('"Preços" e "Ver planos" rolam até a seção de preços', () => {
    const { container } = render(<Landing />);
    expect(screen.getByRole('link', { name: 'Preços' }).getAttribute('href')).toBe('#precos');
    expect(screen.getByRole('link', { name: 'Ver planos ↓' }).getAttribute('href')).toBe('#precos');
    expect(screen.getByRole('link', { name: 'Como funciona' }).getAttribute('href')).toBe('#como');
    expect(container.querySelector('#precos')).not.toBeNull();
    expect(container.querySelector('#como')).not.toBeNull();
  });

  it('"Para quem é" troca a frase de uso pelo perfil', () => {
    const { container } = render(<Landing />);
    const use = section(container, '.swho .use');
    expect(screen.getByRole('button', { name: 'Freelancer' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(use.textContent).toContain('API · 3 números · R$ 111/mês');
    expect(within(use).getByRole('link').getAttribute('href')).toBe('/agencias');
    fireEvent.click(screen.getByRole('button', { name: 'Vibecoder' }));
    expect(use.textContent).toContain('Um prompt e pronto.');
    expect(use.textContent).toContain('API · 1 número · R$ 37/mês');
    expect(within(use).getByRole('link').getAttribute('href')).toBe('/devs');
    fireEvent.click(screen.getByRole('button', { name: 'Agência' }));
    expect(use.textContent).toContain('Agentes 10 · 10 números · R$ 497/mês');
    fireEvent.click(screen.getByRole('button', { name: 'Empresa' }));
    expect(use.textContent).toContain('Agentes 1 · 1 número · R$ 97/mês');
    expect(within(use).getByRole('link').getAttribute('href')).toBe('/empresas');
    expect(container.querySelectorAll('.seg3 .s')).toHaveLength(1);
  });

  it('em cada bloco de perguntas só a primeira começa aberta', () => {
    const { container } = render(<Landing />);
    for (const faq of container.querySelectorAll('.faq')) {
      const open = [...faq.querySelectorAll('details')].map((d) => d.open);
      expect(open).toEqual([true, ...open.slice(1).map(() => false)]);
    }
  });

  it('não promete o que o produto não faz (D-64, D-85, D-95, D-98)', () => {
    const { container } = render(<Landing />);
    const text = container.textContent ?? '';
    expect(text).not.toMatch(/R\$ ?17|a partir de R\$ ?(17|19|22)/);
    expect(text).not.toMatch(/bônus|cupom|mês grátis/i);
    expect(text).not.toMatch(/API oficial/i);
    expect(text).not.toMatch(/e-mail e WhatsApp/i);
  });
});

describe('preços (quadros 06 e 07)', () => {
  const pricing = () => {
    const { container } = render(<Landing />);
    const root = section(container, '.sprice');
    const more = within(root).getByRole('button', { name: 'Um número a mais' });
    const less = within(root).getByRole('button', { name: 'Um número a menos' });
    const out = section(root, '.reco .out');
    const picked = () => [...root.querySelectorAll('.plan.rec')].map((el) => el.textContent ?? '');
    const press = (button: HTMLElement, times: number) => {
      for (let i = 0; i < times; i += 1) fireEvent.click(button);
    };
    return { root, more, less, out, picked, press };
  };

  it('abre com 3 números e o Agentes 3 em destaque', () => {
    const { root, out, picked } = pricing();
    expect(section(root, '.stepper .v').textContent).toBe('3');
    expect(out.textContent).toBe('Agentes 3: R$ 197/mês, R$ 65,67 por número.');
    expect(picked()).toHaveLength(1);
    expect(picked()[0]).toContain('Recomendado para você');
    expect(picked()[0]).toContain('Agentes 3');
  });

  it('4 números: Agentes 3 + 1 extra, e só o destaque e o selo mudam (quadro 06)', () => {
    const { root, more, out, picked, press } = pricing();
    const before = [...root.querySelectorAll('.plans .plan h3')].map((el) => el.textContent);
    press(more, 1);
    expect(out.textContent).toBe(
      'Agentes 3 + 1 número extra: R$ 262,67/mês, R$ 65,67 por número. Sai R$ 234,33 mais barato que o Agentes 10.',
    );
    expect(picked()[0]).toContain('Recomendado + 1 extra');
    expect([...root.querySelectorAll('.plans .plan h3')].map((el) => el.textContent)).toEqual(
      before,
    );
    expect(root.querySelectorAll('.plans .plan')).toHaveLength(4);
  });

  it('8 números: o destaque passa para o Agentes 10', () => {
    const { more, picked, press } = pricing();
    press(more, 5);
    expect(picked()).toHaveLength(1);
    expect(picked()[0]).toContain('Agentes 10');
  });

  it('o botão de menos desliga em 1 e o de mais em 16+', () => {
    const { root, more, less, press } = pricing();
    press(less, 5);
    expect(section(root, '.stepper .v').textContent).toBe('1');
    expect((less as HTMLButtonElement).disabled).toBe(true);
    press(more, 60);
    expect(section(root, '.stepper .v').textContent).toBe('16+');
    expect((more as HTMLButtonElement).disabled).toBe(true);
  });

  it('16+: Agência, com "Falar com a gente" e nenhum preço (D-85)', () => {
    const { root, more, out, picked, press } = pricing();
    press(more, 60);
    expect(out.textContent).toBe(
      'Com 16+ números, o plano é o Agência, com modelo de ponta e preço combinado por volume. Fale com a gente pelo chat.',
    );
    expect(
      within(section(root, '.reco')).getByRole('link', { name: 'Falar com a gente' }),
    ).toBeTruthy();
    expect(picked()[0]).toContain('Agência');
    expect(picked()[0]).toContain('Sob medida');
    expect(picked()[0]).not.toMatch(/R\$/);
  });

  it('Agência nunca mostra valor: card, comparativo e lista do celular', () => {
    const { root } = pricing();
    const card = [...root.querySelectorAll('.plan')].at(-1)?.textContent ?? '';
    expect(card).toContain('Sob medida');
    expect(card).not.toMatch(/R\$/);
    for (const row of root.querySelectorAll('.cmp tbody tr')) {
      expect(row.lastElementChild?.textContent).not.toMatch(/R\$/);
    }
    const mobile = [...root.querySelectorAll('.plist .pl')].at(-1)?.textContent ?? '';
    expect(mobile).toContain('modelo de ponta');
    expect(mobile).toContain('Agência · sob medida');
    expect(mobile).not.toMatch(/R\$/);
  });

  it('só os extras de agência saem como "em breve" (D-68)', () => {
    const { root } = pricing();
    const soon = [...root.querySelectorAll('.plan li.soon')].map((el) => el.textContent);
    expect(soon).toEqual([
      'Link de conexão com a sua marcaem breve',
      'Membros de timeem breve',
      'Painel do cliente com a sua marcaem breve',
    ]);
  });

  it('cards do quadro 06: faixa "Só a API" e os quatro planos com franquia de IA', () => {
    const { root } = pricing();
    const band = section(root, '.plan.apiband');
    expect(band.textContent).toContain('Só a API');
    expect(band.textContent).toContain('R$ 37 /mês por número');
    const cards = [...root.querySelectorAll('.plans .plan')].map((el) => el.textContent ?? '');
    expect(cards[0]).toContain('1 número com agente');
    expect(cards[0]).toContain('R$ 97');
    expect(cards[0]).toContain('1.000 clientes atendidos por mês');
    expect(cards[1]).toContain('R$ 65,67 por número · 3.000 clientes atendidos');
    expect(cards[2]).toContain('R$ 49,70 por número · 8.000 clientes atendidos');
    expect(cards[3]).toContain('Agentes com o modelo de ponta');
    expect(section(root, '.allin').textContent).toContain('Até 5 extras, é só somar.');
  });

  it('comparativo tem as 13 linhas e as 5 colunas do quadro 06; a lista do celular abre no Agentes 3', () => {
    const { root } = pricing();
    const head = [...root.querySelectorAll('.cmp thead th')].map((el) => el.textContent);
    expect(head).toEqual(['API', 'Agentes 1', 'Agentes 3', 'Agentes 10', 'Agência']);
    const rows = [...root.querySelectorAll('.cmp tbody tr')];
    expect(rows).toHaveLength(13);
    const cells = (label: string) => {
      const row = rows.find((r) => r.querySelector('th')?.textContent === label);
      return [...(row?.querySelectorAll('td') ?? [])].map(
        (td) => td.firstElementChild?.getAttribute('aria-label') ?? td.textContent,
      );
    };
    expect(cells('Preço por número e número extra')).toEqual([
      'R$ 37',
      'R$ 97',
      'R$ 65,67',
      'R$ 49,70',
      'combinado',
    ]);
    expect(cells('Clientes atendidos pelo agente por mês')).toEqual([
      'Não incluído',
      '1.000',
      '3.000',
      '8.000',
      'combinado',
    ]);
    expect(cells('Histórico das conversas')).toEqual(Array(5).fill('7 dias'));
    expect(cells('Histórico de 30 ou 90 dias (R$ 9,90 ou R$ 19,90)')).toEqual(
      Array(5).fill('Incluído'),
    );
    expect(cells('Agente consulta seu sistema, agenda, leads e etiquetas')).toEqual([
      'Não incluído',
      'Não incluído',
      'Incluído',
      'Incluído',
      'Incluído',
    ]);
    expect(cells('Membros de time')).toEqual([
      'Não incluído',
      'Não incluído',
      'Não incluído',
      'em breve',
      'em breve',
    ]);
    expect(cells('Modelo de ponta nos agentes')).toEqual([
      'Não incluído',
      'Não incluído',
      'Não incluído',
      'Não incluído',
      'Incluído',
    ]);
    const list = [...root.querySelectorAll<HTMLDetailsElement>('.plist .pl')];
    expect(list.map((d) => d.querySelector('.qh')?.textContent)).toEqual([
      'API · R$ 37',
      'Agentes 1 · R$ 97',
      'Agentes 3 · R$ 197',
      'Agentes 10 · R$ 497',
      'Agência · sob medida',
    ]);
    expect(list.map((d) => d.open)).toEqual([false, false, true, false, false]);
  });

  it('"Com agente" desligado: a conta vira API por número e a faixa "Só a API" ganha o destaque (S4)', () => {
    const { root, out, picked } = pricing();
    const sw = within(root).getByRole('switch', { name: 'Com agente' });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(out.textContent).toBe(
      'API: R$ 111/mês, R$ 37 por número. Com agente de IA, o Agentes 3 sai R$ 197.',
    );
    expect(picked()).toHaveLength(1);
    expect(picked()[0]).toContain('Só a API');
    expect(picked()[0]).toContain('Recomendado para você');
    fireEvent.click(sw);
    expect(picked()[0]).toContain('Agentes 3');
  });
});
