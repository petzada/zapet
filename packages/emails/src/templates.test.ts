import { describe, expect, it } from 'vitest';
import { checkEmailConfig } from './config.js';
import { renderAllSamples } from './samples.js';
import { light } from './tokens.js';

const config = checkEmailConfig({
  from: 'Zapet <avisos@example.com>',
  appUrl: 'https://app.example.com/',
  mascotUrl: 'https://cdn.example.com/comemorando.png',
});
const samples = renderAllSamples(config);
const byId = (id: string) => {
  const found = samples.find((s) => s.id === id);
  if (!found) throw new Error(`amostra ${id} não existe`);
  return found.email;
};

describe('quadros de emails.html', () => {
  it('cobre todos os quadros e a folha S1 (fim do teste recusado, um número só)', () => {
    expect(samples.map((s) => s.id)).toEqual([
      '01a-link-magico',
      '01b-boas-vindas',
      '02a-teste-d5',
      '02b-teste-d6',
      '03a-recibo',
      '03b-cobranca-d0',
      '04a-cobranca-d2',
      '04b-cobranca-d5',
      '05a-cobranca-d25',
      '05b-webhook-pausado',
      '06a-numeros-cairam',
      '06b-exportacao-pronta',
      '07a-um-numero-caiu',
      '08a-franquia-ia-80',
      '08b-franquia-ia-100',
      '09a-convite-de-time',
      's1-fim-do-teste-recusado',
    ]);
  });

  it.each(samples.map((s) => [s.id, s.email] as const))('%s: molde completo', (_id, email) => {
    expect(email.subject.length).toBeGreaterThan(0);
    expect(email.preheader.length).toBeGreaterThan(0);
    expect(email.html).toMatch(/^<!DOCTYPE html>/);
    expect(email.html).toContain('lang="pt-BR"');
    expect(email.html).toContain('>zapet</td>');
    expect(email.html).toContain('<h1');
    // Cliente de e-mail não entende variável CSS: tudo resolvido a partir dos tokens.
    expect(email.html).not.toContain('var(--');
    // Todo `style="…"` fecha onde deve (aspas duplas dentro dele quebram o atributo).
    expect(email.html).not.toMatch(/style="[^"]*"[^\s>]/);
    expect(email.html).toContain("font-family:'Figtree'");
    // Modo escuro e celular.
    expect(email.html).toContain('prefers-color-scheme: dark');
    expect(email.html).toContain('max-width:600px');
    // Rodapé com o motivo; nunca "não responda" nem nota fiscal (DESIGN.md).
    expect(email.text).toMatch(/Responda este e-mail/);
    expect(`${email.html}${email.text}`).not.toMatch(/não responda|nota fiscal|NFS-e/i);
    // Texto puro: começa pela marca e traz os links inteiros.
    expect(email.text.startsWith('Zapet\n')).toBe(true);
    const hrefs = [...email.html.matchAll(/href="([^"]+)"/g)].map((m) =>
      (m[1] ?? '').replaceAll('&amp;', '&'),
    );
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) expect(email.text).toContain(href);
    // Nenhum domínio fixo: os links vêm da configuração.
    for (const href of hrefs) {
      expect(href.startsWith('https://app.example.com/') || href.includes('lovable.app')).toBe(
        true,
      );
    }
  });

  it('mascote só nos e-mails bons, com alt', () => {
    const withMascot = samples.filter((s) => s.email.html.includes('comemorando.png'));
    expect(withMascot.map((s) => s.id)).toEqual([
      '01b-boas-vindas',
      '03a-recibo',
      '06b-exportacao-pronta',
    ]);
    for (const s of withMascot) {
      expect(s.email.html).toContain('alt="Mascote do Zapet comemorando"');
    }
  });

  it('sem URL do mascote, o e-mail sai completo sem a imagem', () => {
    const plain = renderAllSamples(checkEmailConfig({ ...config, mascotUrl: undefined } as never));
    for (const s of plain) expect(s.email.html).not.toContain('<img');
  });

  it('avisos têm "Desligar"; pagamento e conta não', () => {
    const notices = ['05b-webhook-pausado', '06a-numeros-cairam', '06b-exportacao-pronta'];
    for (const s of samples) {
      const has = s.email.text.includes('Desligar avisos de');
      expect(has, s.id).toBe(notices.includes(s.id) || s.id === '07a-um-numero-caiu');
    }
    expect(byId('05b-webhook-pausado').text).toContain('Desligar avisos de webhook pausado');
    expect(byId('06a-numeros-cairam').text).toContain('Desligar avisos de número desconectado');
    expect(byId('03a-recibo').text).toContain('é sempre enviado para quem é dono da conta');
  });

  it('a régua sobe o tom: D0 em cinza; D2, D5, D25 e fim do teste em vermelho', () => {
    const danger = `color:${light['color-danger-text']}`;
    expect(byId('03b-cobranca-d0').html).not.toContain(danger);
    for (const id of [
      '04a-cobranca-d2',
      '04b-cobranca-d5',
      '05a-cobranca-d25',
      's1-fim-do-teste-recusado',
    ]) {
      expect(byId(id).html, id).toContain(danger);
    }
  });

  it('link mágico: sem mascote, com a origem do pedido e validade', () => {
    const email = byId('01a-link-magico');
    expect(email.subject).toBe('Seu link para entrar no Zapet');
    expect(email.preheader).toBe('Vale 15 minutos e funciona uma vez.');
    expect(email.text).toContain(
      'Pedido feito às 14h32, do Chrome no Windows, perto de São Paulo. Não foi você?',
    );
    expect(email.text).toContain('Entrar no Zapet: https://app.example.com/entrar?t=');
    expect(email.html).toContain('Se o botão não abrir, copie este endereço');
  });

  it('textos e valores batem com os quadros', () => {
    expect(byId('02a-teste-d5').preheader).toBe(
      'Cobramos R$ 37,00 no dia 12/12. Cancelar leva 1 clique.',
    );
    expect(byId('02b-teste-d6').subject).toBe('Amanhã cobramos R$ 37,00');
    expect(byId('02b-teste-d6').text).toContain('Cobrança: amanhã, 12/12');
    expect(byId('03a-recibo').subject).toBe('Recibo: R$ 606,30 pagos');
    expect(byId('03a-recibo').text).toContain('Pago com: Pix · 05/12, 08h14');
    expect(byId('03a-recibo').text).toContain('Período: 05/12 a 04/01');
    expect(byId('03b-cobranca-d0').text).toContain('Se não pagar até: 07/12, a API pausa');
    expect(byId('04a-cobranca-d2').subject).toBe('API pausada: falta pagar R$ 606,30');
    expect(byId('04a-cobranca-d2').text).toContain('402 payment_required');
    expect(byId('04a-cobranca-d2').text).toContain('Seus 12 números seguem conectados');
    expect(byId('04b-cobranca-d5').text).toContain('Dados apagados em: 04/01');
    expect(byId('05a-cobranca-d25').subject).toBe('Seus dados serão apagados em 5 dias');
    expect(byId('05b-webhook-pausado').text).toContain('Eventos guardados: 1.284');
    expect(byId('05b-webhook-pausado').text).toContain('Falhando desde: 09/12, 03h10');
    expect(byId('06a-numeros-cairam').subject).toBe('3 números caíram');
    expect(byId('06a-numeros-cairam').preheader).toBe(
      'Clínica Sorriso Odontologia, Recepção Unidade Moema — atendimento de agendamentos e retornos e mais 1.',
    );
    expect(byId('06a-numeros-cairam').text).toContain('+55 11 97777-1020 · 14h30');
    expect(byId('07a-um-numero-caiu').subject).toBe('Clínica Sorriso Odontologia caiu');
    expect(byId('07a-um-numero-caiu').preheader).toBe(
      '+55 11 97777-1020 às 14h30. Envios voltam 409.',
    );
    expect(byId('06b-exportacao-pronta').preheader).toBe(
      'zapet-agendamentos-2026-12-10.json · 14 MB · vale 7 dias',
    );
    expect(byId('06b-exportacao-pronta').text).toContain('Conteúdo: 1.318 conversas · 14 MB');
    expect(byId('s1-fim-do-teste-recusado').text).toContain(
      'O banco recusou o cartão no dia 12/12. A API está pausada até o pagamento cair.',
    );
  });

  it('escapa o que vem de fora (nome de instância, organização)', async () => {
    const { renderNoticeEmail } = await import('./mailer.js');
    const email = renderNoticeEmail(
      'instance_disconnected',
      {
        organization: '<b>Org</b> & "cia"',
        unsubscribeUrl: 'https://app.example.com/avisos/desligar?t=a&b',
        instances: [
          {
            name: '<script>alert(1)</script>',
            phone: '5511999990000',
            disconnectedAt: new Date('2026-12-10T17:30:00Z'),
          },
        ],
      },
      config,
    );
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(email.html).toContain('&lt;b&gt;Org&lt;/b&gt; &amp; &quot;cia&quot;');
    expect(email.html).toContain('href="https://app.example.com/avisos/desligar?t=a&amp;b"');
    expect(email.subject).toBe('<script>alert(1)</script> caiu');
  });

  it('sem o número da queda, omite o número em vez de mostrar um "+" sozinho', async () => {
    const { renderNoticeEmail } = await import('./mailer.js');
    const at = new Date('2026-12-10T17:30:00Z');
    const unsubscribeUrl = 'https://app.example.com/avisos/desligar?t=x';
    const one = renderNoticeEmail(
      'instance_disconnected',
      {
        organization: 'Org',
        unsubscribeUrl,
        instances: [{ name: 'Recepção', phone: null, disconnectedAt: at }],
      },
      config,
    );
    expect(one.preheader).toBe('Às 14h30. Envios voltam 409.');
    expect(one.text).toContain('O WhatsApp encerrou a sessão deste número às 14h30.');
    expect(one.text).not.toMatch(/\+(\s|$)/);
    const many = renderNoticeEmail(
      'instance_disconnected',
      {
        organization: 'Org',
        unsubscribeUrl,
        instances: [
          { name: 'Recepção', phone: '', disconnectedAt: at },
          { name: 'Cobrança', phone: '5511955554433', disconnectedAt: at },
        ],
      },
      config,
    );
    expect(many.text).toContain('+55 11 95555-4433 · 14h30');
    expect(many.text).not.toMatch(/\+(\s|$)/);
    expect(many.text).not.toContain(' · 14h30 ·');
  });

  it('link que não é https não vira link clicável', async () => {
    const { renderAccountEmail } = await import('./mailer.js');
    for (const url of ['javascript:alert(1)', 'data:text/html,oi', 'http://example.com/x']) {
      expect(() =>
        renderAccountEmail('magic_link', { email: 'ana@example.com', url }, config),
      ).toThrow(RangeError);
    }
  });
});
