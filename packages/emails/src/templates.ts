// Os e-mails transacionais (quadros 01 a 07 e folha S1 de `design/telas/emails.html`).
//
// Cada função recebe os dados prontos (datas, valores em centavos, URLs) e devolve o conteúdo em
// blocos; `layout.ts` transforma em HTML e texto puro. Nada aqui busca dado nem decide régua: quem
// chama (API, cron da régua) já sabe o que aconteceu e quando.
//
// Regras do DESIGN.md aplicadas:
// - mascote só nos e-mails bons (boas-vindas, recibo, exportação pronta);
// - régua de cobrança sobe o tom: D0 em cinza, D2, D5 e D25 em vermelho; cada um diz o que parou,
//   o que está guardado e o próximo prazo; fim do teste com cobrança recusada usa o texto do D2;
// - avisos (D-83) têm "Desligar avisos de …"; e-mails de pagamento e de conta, não;
// - nenhum fala de nota fiscal; a resposta vai para o suporte, então não há "não responda".

import { type EmailConfig, panelPaths, panelUrl } from './config.js';
import { brl, count, dayMonth, dayMonthTime, fileSize, hourMinute, plural } from './format.js';
import type { Block, EmailContent, Inline } from './layout.js';

const MASCOT_ALT = 'Mascote do Zapet comemorando';
const SUPPORT_LINE = 'Dúvida? Responda este e-mail e o suporte recebe.';

// ------------------------------------------------------------------------------------------------
// Rodapés
// ------------------------------------------------------------------------------------------------

function accountFooter(email: string): Block {
  return {
    type: 'footer',
    lines: [[`Zapet · você recebe este e-mail porque tem uma conta com ${email}.`], [SUPPORT_LINE]],
  };
}

const paymentFooter: Block = {
  type: 'footer',
  lines: [
    ['E-mail sobre o seu pagamento: é sempre enviado para quem é dono da conta.'],
    [SUPPORT_LINE],
  ],
};

export interface NoticeRecipient {
  /** Nome da organização (tenant) no Zapet. */
  readonly organization: string;
  /** Link "Desligar avisos de …" (sem login), montado por `unsubscribeUrl`. */
  readonly unsubscribeUrl: string;
}

function noticeFooter(config: EmailConfig, r: NoticeRecipient, label: string): Block {
  return {
    type: 'footer',
    lines: [
      [`Você recebe este aviso porque é da organização ${r.organization} no Zapet.`],
      [
        { a: `Desligar avisos de ${label}`, href: r.unsubscribeUrl },
        ' · ',
        { a: 'Gerenciar avisos', href: panelUrl(config, panelPaths.notificacoes) },
        ' · Responda este e-mail para falar com o suporte.',
      ],
    ],
  };
}

/** `5511977771020` ou `+55 11 97777-1020` → `+55 11 97777-1020`. Outros países: `+<dígitos>`. */
export function formatPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  const br = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(digits);
  if (br) return `+55 ${br[1]} ${br[2]}-${br[3]}`;
  return `+${digits}`;
}

// ------------------------------------------------------------------------------------------------
// 01 · Acesso
// ------------------------------------------------------------------------------------------------

export interface MagicLinkData {
  readonly email: string;
  /** Link de uso único. É uma credencial: nunca vai para log. */
  readonly url: string;
  /** Validade do link (a F2-01 usa 15 minutos). */
  readonly expiresInMinutes?: number;
  /** Origem do pedido, quando a API souber: hora, navegador e lugar aproximado. */
  readonly requestedAt?: Date;
  /** Ex.: `do Chrome no Windows`. */
  readonly device?: string;
  /** Ex.: `perto de São Paulo`. */
  readonly location?: string;
}

export const MAGIC_LINK_MINUTES = 15;

export function magicLink(data: MagicLinkData, _config: EmailConfig): EmailContent {
  const minutes = data.expiresInMinutes ?? MAGIC_LINK_MINUTES;
  const origin = [
    data.requestedAt ? `às ${hourMinute(data.requestedAt)}` : null,
    data.device ?? null,
    data.location ?? null,
  ].filter((part): part is string => Boolean(part));
  const requested = origin.length ? `Pedido feito ${origin.join(', ')}. ` : '';
  return {
    subject: 'Seu link para entrar no Zapet',
    preheader: `Vale ${minutes} minutos e funciona uma vez.`,
    blocks: [
      { type: 'title', text: 'Entre no Zapet' },
      {
        type: 'paragraph',
        parts: [
          'Clique para entrar como ',
          { b: data.email },
          `. O link vale ${minutes} minutos e funciona uma vez.`,
        ],
      },
      { type: 'button', label: 'Entrar no Zapet', href: data.url },
      { type: 'fallback', href: data.url },
      {
        type: 'paragraph',
        muted: true,
        parts: [`${requested}Não foi você? Ignore este e-mail: ninguém entra sem clicar no link.`],
      },
      accountFooter(data.email),
    ],
  };
}

// Convite de time (F7-02, D-135): o mesmo caminho de envio do link mágico. O link é de uso único e
// vale pouco; quem recebe entra com o e-mail convidado e aceita os termos.
export interface TeamInviteData {
  readonly email: string;
  readonly inviterName: string;
  readonly organization: string;
  /** Papel já em texto de tela ("administrador", "membro"). */
  readonly roleLabel: string;
  /** Link de uso único. É uma credencial: nunca vai para log. */
  readonly url: string;
  readonly expiresAt: Date;
}

export function teamInvite(data: TeamInviteData, _config: EmailConfig): EmailContent {
  return {
    subject: `${data.inviterName} te convidou para ${data.organization} no Zapet`,
    preheader: `Papel: ${data.roleLabel}. O convite vale até ${dayMonthTime(data.expiresAt)} e funciona uma vez.`,
    blocks: [
      { type: 'title', text: 'Você foi convidado para um time' },
      {
        type: 'paragraph',
        parts: [
          { b: data.inviterName },
          ' te convidou para ',
          { b: data.organization },
          ` no Zapet, como ${data.roleLabel}. Entre com `,
          { b: data.email },
          '.',
        ],
      },
      { type: 'button', label: 'Aceitar o convite', href: data.url },
      { type: 'fallback', href: data.url },
      {
        type: 'paragraph',
        muted: true,
        parts: [
          `O convite vale até ${dayMonthTime(data.expiresAt)} e funciona uma vez. Não esperava? Ignore este e-mail: ninguém entra sem clicar no link.`,
        ],
      },
      {
        type: 'footer',
        lines: [[`Zapet · convite enviado para ${data.email}.`], [SUPPORT_LINE]],
      },
    ],
  };
}

export interface WelcomeData {
  readonly email: string;
  readonly firstName?: string;
}

export function welcome(data: WelcomeData, config: EmailConfig): EmailContent {
  return {
    subject: data.firstName ? `Boas-vindas ao Zapet, ${data.firstName}` : 'Boas-vindas ao Zapet',
    preheader: 'Três passos até a sua primeira mensagem.',
    blocks: [
      { type: 'mascot', alt: MASCOT_ALT },
      { type: 'title', text: 'Sua conta está pronta' },
      {
        type: 'paragraph',
        parts: [
          'Você está no modo teste: dá para mandar mensagens de verdade para o seu WhatsApp, sem pagar nada. Faltam três passos:',
        ],
      },
      {
        type: 'steps',
        items: [
          'Mande a primeira mensagem pelo Playground',
          'Copie o código para o Lovable',
          'Conecte o seu número de verdade quando quiser',
        ],
      },
      {
        type: 'button',
        label: 'Abrir o Playground',
        href: panelUrl(config, panelPaths.playground),
      },
      accountFooter(data.email),
    ],
  };
}

// ------------------------------------------------------------------------------------------------
// 02 · Fim do teste (D5 e D6)
// ------------------------------------------------------------------------------------------------

export interface TrialReminderData {
  /** D5: faltam 2 dias. D6: último dia. */
  readonly stage: 'd5' | 'd6';
  /** Ex.: `API`. */
  readonly planName: string;
  /** Ex.: `1 número`. */
  readonly planDetail: string;
  readonly amountCents: number;
  /** Quando a 1ª cobrança sai (D7). */
  readonly chargeAt: Date;
  /** Ex.: `Visa •••• 2207` ou `Pix Automático`. */
  readonly paymentMethod: string;
  /** Link do cancelamento em 1 clique. */
  readonly cancelUrl: string;
}

export function trialReminder(data: TrialReminderData, config: EmailConfig): EmailContent {
  const amount = brl(data.amountCents);
  const date = dayMonth(data.chargeAt);
  const d5 = data.stage === 'd5';
  const table: Block = {
    type: 'table',
    rows: [
      ['Plano', `${data.planName} · ${data.planDetail}`],
      ['Cobrança', d5 ? `${date}, uma vez por mês` : `amanhã, ${date}`],
      ['Forma de pagamento', data.paymentMethod],
      ['Valor', `${amount} por mês`],
    ],
  };
  const cancel: Inline = { a: 'Cancelar em 1 clique', href: data.cancelUrl, strong: true };
  const subscription: Block = {
    type: 'button',
    label: 'Ver minha assinatura',
    href: panelUrl(config, panelPaths.conta),
    variant: 'secondary',
  };
  if (d5) {
    return {
      subject: 'Seu teste acaba em 2 dias',
      preheader: `Cobramos ${amount} no dia ${date}. Cancelar leva 1 clique.`,
      blocks: [
        { type: 'step', text: 'Teste grátis · faltam 2 dias' },
        { type: 'title', text: 'Seu teste acaba em 2 dias' },
        {
          type: 'paragraph',
          parts: [
            `No dia ${date} cobramos o plano ${data.planName} no ${paymentNoun(data.paymentMethod)}. Se quiser continuar, não precisa fazer nada.`,
          ],
        },
        table,
        subscription,
        {
          type: 'paragraph',
          muted: true,
          parts: [
            'Não quer continuar? ',
            cancel,
            '. Nada é cobrado e o modo teste continua funcionando.',
          ],
        },
        paymentFooter,
      ],
    };
  }
  return {
    subject: `Amanhã cobramos ${amount}`,
    preheader: `Último aviso antes da primeira cobrança do ${data.planName}.`,
    blocks: [
      { type: 'step', text: 'Teste grátis · último dia' },
      { type: 'title', text: `Amanhã cobramos ${amount}` },
      { type: 'paragraph', parts: ['Seu número continua conectado e nada muda para o seu app.'] },
      table,
      subscription,
      {
        type: 'paragraph',
        muted: true,
        parts: ['Mudou de ideia? ', cancel, ' até as 23h59 de hoje.'],
      },
      paymentFooter,
    ],
  };
}

function paymentNoun(method: string): string {
  return /pix/i.test(method) ? 'Pix Automático autorizado' : 'cartão cadastrado';
}

// ------------------------------------------------------------------------------------------------
// 03 · Recibo e cobrança que não passou (D0)
// ------------------------------------------------------------------------------------------------

export interface ReceiptData {
  /** Itens da fatura, ex.: `Plano Agentes 10 · 10 números`, `2 números extras`, `Histórico de 30 dias`. */
  readonly lines: readonly { readonly label: string; readonly amountCents: number }[];
  readonly totalCents: number;
  /** Resumo curto para a pré-visualização, ex.: `Agentes 10 + 2 extras · dezembro`. */
  readonly summary: string;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  /** Ex.: `Pix` ou `Visa •••• 2207`. */
  readonly paidWith: string;
  readonly paidAt: Date;
  /** Até quando está tudo em dia. */
  readonly paidUntil: Date;
}

export function receipt(data: ReceiptData, config: EmailConfig): EmailContent {
  const total = brl(data.totalCents);
  return {
    subject: `Recibo: ${total} pagos`,
    preheader: data.summary,
    blocks: [
      { type: 'mascot', alt: MASCOT_ALT },
      { type: 'title', text: 'Pagamento recebido' },
      {
        type: 'paragraph',
        parts: [`Obrigado! Está tudo em dia até ${dayMonth(data.paidUntil)}.`],
      },
      {
        type: 'table',
        total: true,
        rows: [
          ...data.lines.map((l) => [l.label, brl(l.amountCents)] as const),
          ['Período', `${dayMonth(data.periodStart)} a ${dayMonth(data.periodEnd)}`],
          ['Pago com', `${data.paidWith} · ${dayMonthTime(data.paidAt)}`],
          ['Total', total],
        ],
      },
      {
        type: 'button',
        label: 'Ver faturas',
        href: panelUrl(config, panelPaths.conta),
        variant: 'secondary',
      },
      paymentFooter,
    ],
  };
}

export interface PaymentFailedData {
  readonly amountCents: number;
  /** Ex.: `Visa •••• 2207`. */
  readonly paymentMethod: string;
  /** Motivo do banco, em português curto, ex.: `saldo ou limite`. */
  readonly reason?: string;
  /** Quando a API pausa (D2). */
  readonly pauseAt: Date;
  /** Página da fatura sem login (DESIGN.md: "Pagar" abre a fatura sem login). */
  readonly payUrl: string;
}

export function paymentFailed(data: PaymentFailedData, _config: EmailConfig): EmailContent {
  const amount = brl(data.amountCents);
  const reason = data.reason ? ` (${data.reason})` : '';
  return {
    subject: `O pagamento de ${amount} não passou`,
    preheader: 'Tudo segue funcionando. Tentamos de novo amanhã.',
    blocks: [
      { type: 'step', text: 'Cobrança · dia 0' },
      { type: 'title', text: 'O pagamento não passou' },
      {
        type: 'paragraph',
        parts: [
          `O banco recusou o ${data.paymentMethod}${reason}. `,
          { b: 'Tudo segue funcionando.' },
          ' Tentamos de novo amanhã, ou você paga agora por Pix.',
        ],
      },
      {
        type: 'table',
        rows: [
          ['Valor', amount],
          ['Se não pagar até', `${dayMonth(data.pauseAt)}, a API pausa`],
        ],
      },
      { type: 'button', label: 'Pagar agora', href: data.payUrl },
      { type: 'fallback', href: data.payUrl },
      paymentFooter,
    ],
  };
}

// ------------------------------------------------------------------------------------------------
// 04 e 05 · Régua: D2, D5, D25 (e fim do teste com cobrança recusada, D-43)
// ------------------------------------------------------------------------------------------------

export interface ApiPausedData {
  readonly amountCents: number;
  /** Quantos números seguem conectados. */
  readonly instanceCount: number;
  /** Quando os números são desligados (D5). */
  readonly disconnectAt: Date;
  readonly payUrl: string;
}

function numbers(n: number): string {
  return n === 1 ? 'Seu número segue conectado' : `Seus ${count(n)} números seguem conectados`;
}

export function apiPaused(data: ApiPausedData, _config: EmailConfig): EmailContent {
  const amount = brl(data.amountCents);
  return {
    subject: `API pausada: falta pagar ${amount}`,
    preheader: `${numbers(data.instanceCount)}. Volta na hora em que o pagamento cair.`,
    blocks: [
      { type: 'step', text: 'Cobrança · dia 2', tone: 'danger' },
      { type: 'title', text: 'Sua API está pausada' },
      {
        type: 'alert',
        parts: [
          'Chamadas à API voltam ',
          { b: '402 payment_required' },
          ` e os webhooks estão pausados. ${numbers(data.instanceCount)}.`,
        ],
      },
      {
        type: 'paragraph',
        parts: ['Assim que o pagamento cair, tudo volta na hora, sem reconectar nada.'],
      },
      {
        type: 'table',
        rows: [
          ['Valor', amount],
          [
            'Se não pagar até',
            `${dayMonth(data.disconnectAt)}, ${data.instanceCount === 1 ? 'o número é desligado' : 'os números são desligados'}`,
          ],
        ],
      },
      { type: 'button', label: `Pagar ${amount}`, href: data.payUrl },
      { type: 'fallback', href: data.payUrl },
      paymentFooter,
    ],
  };
}

export interface TrialEndedPaymentFailedData extends ApiPausedData {
  /** Ex.: `o cartão` ou `o Visa •••• 2207`. */
  readonly paymentMethod: string;
  readonly reason?: string;
  readonly failedAt: Date;
}

/** D-43: sem carência; vai direto ao estado D2, com o texto do D2 e o motivo. */
export function trialEndedPaymentFailed(
  data: TrialEndedPaymentFailedData,
  _config: EmailConfig,
): EmailContent {
  const amount = brl(data.amountCents);
  const reason = data.reason ? ` (${data.reason})` : '';
  return {
    subject: `O teste acabou e o pagamento de ${amount} não passou`,
    preheader: 'A API está pausada até o pagamento cair. Seus números seguem conectados.',
    blocks: [
      { type: 'step', text: 'Fim do teste', tone: 'danger' },
      { type: 'title', text: 'O teste acabou e o pagamento não passou' },
      {
        type: 'paragraph',
        parts: [
          `O banco recusou o ${data.paymentMethod}${reason} no dia ${dayMonth(data.failedAt)}. A API está pausada até o pagamento cair.`,
        ],
      },
      {
        type: 'alert',
        parts: [
          'Chamadas à API voltam ',
          { b: '402 payment_required' },
          ` e os webhooks estão pausados. ${numbers(data.instanceCount)}.`,
        ],
      },
      {
        type: 'table',
        rows: [
          ['Valor', amount],
          [
            'Se não pagar até',
            `${dayMonth(data.disconnectAt)}, ${data.instanceCount === 1 ? 'o número é desligado' : 'os números são desligados'}`,
          ],
        ],
      },
      { type: 'button', label: `Pagar ${amount}`, href: data.payUrl },
      { type: 'fallback', href: data.payUrl },
      paymentFooter,
    ],
  };
}

export interface NumbersDisconnectedData {
  readonly amountCents: number;
  readonly instanceCount: number;
  /** Quando os dados são apagados (D30). */
  readonly deleteAt: Date;
  readonly payUrl: string;
}

/** D5 da régua: os números foram desligados por falta de pagamento. */
export function numbersDisconnected(
  data: NumbersDisconnectedData,
  _config: EmailConfig,
): EmailContent {
  const amount = brl(data.amountCents);
  const one = data.instanceCount === 1;
  return {
    subject: one ? 'Seu número foi desligado' : 'Seus números foram desligados',
    preheader: 'Pague para reconectar. Conversas e configurações estão guardadas.',
    blocks: [
      { type: 'step', text: 'Cobrança · dia 5', tone: 'danger' },
      { type: 'title', text: one ? 'Seu número foi desligado' : 'Seus números foram desligados' },
      {
        type: 'alert',
        parts: [
          one
            ? 'O número foi desconectado por falta de pagamento. '
            : `Os ${count(data.instanceCount)} números foram desconectados por falta de pagamento. `,
          'Conversas, configurações, keys e webhooks estão guardados.',
        ],
      },
      {
        type: 'paragraph',
        parts: [
          one
            ? 'Para voltar: pague e reconecte o número pelo QR ou pelo código.'
            : 'Para voltar: pague e reconecte cada número pelo QR ou pelo código.',
        ],
      },
      {
        type: 'table',
        rows: [
          ['Valor', amount],
          ['Dados apagados em', dayMonth(data.deleteAt)],
        ],
      },
      { type: 'button', label: `Pagar ${amount}`, href: data.payUrl },
      paymentFooter,
    ],
  };
}

export interface DataDeletionData {
  readonly amountCents: number;
  readonly organization: string;
  readonly deleteAt: Date;
  /** Dias até apagar (o D25 manda com 5). */
  readonly daysLeft: number;
  readonly payUrl: string;
  /** Onde exportar as conversas (o painel, com login). */
  readonly exportUrl: string;
}

export function dataDeletion(data: DataDeletionData, _config: EmailConfig): EmailContent {
  const amount = brl(data.amountCents);
  const when = dayMonth(data.deleteAt);
  const days = `${data.daysLeft} ${plural(data.daysLeft, 'dia', 'dias')}`;
  return {
    subject: `Seus dados serão apagados em ${days}`,
    preheader: `Exporte as conversas antes de ${when} ou pague para manter tudo.`,
    blocks: [
      { type: 'step', text: 'Cobrança · dia 25', tone: 'danger' },
      { type: 'title', text: `Seus dados serão apagados em ${days}` },
      {
        type: 'alert',
        parts: [
          'Em ',
          { b: when },
          ` apagamos de vez as conversas, contatos, keys e webhooks da ${data.organization}. Isso não dá para desfazer.`,
        ],
      },
      {
        type: 'paragraph',
        parts: ['Para guardar uma cópia, exporte as conversas. Para manter tudo, pague a fatura.'],
      },
      {
        type: 'button',
        label: 'Exportar conversas',
        href: data.exportUrl,
        variant: 'secondary',
      },
      { type: 'button', label: `Pagar ${amount}`, href: data.payUrl },
      paymentFooter,
    ],
  };
}

// ------------------------------------------------------------------------------------------------
// 08 · Franquia de IA da linha Agentes (D-136, D-95): avisos de 80% e 100%
// ------------------------------------------------------------------------------------------------

export interface AiAllowanceData {
  /** Nome da organização (tenant) no Zapet. */
  readonly organization: string;
  /** Qual aviso: 80% da franquia ou a franquia inteira. */
  readonly level: 80 | 100;
  /** Nome do plano, ex.: `Agentes 1`. */
  readonly planName: string;
  /** Clientes atendidos no mês até agora. */
  readonly served: number;
  /** Franquia do mês (clientes atendidos). */
  readonly included: number;
  /** Franquia mais a tolerância de 20%: a partir dele o agente para. */
  readonly hardLimit: number;
  /** Quando a franquia volta (dia 1 do mês seguinte). */
  readonly resetsAt: Date;
  /** Onde mudar de plano. Padrão: Conta do painel. */
  readonly upgradeUrl?: string;
}

/**
 * Aviso da franquia de IA (D-136). É e-mail do plano: vai sempre para donos e admins (sem
 * "desligar"), como os de pagamento. Nunca cita o modelo de IA (D-133).
 */
export function aiAllowance(data: AiAllowanceData, config: EmailConfig): EmailContent {
  const served = count(data.served);
  const included = count(data.included);
  const hardLimit = count(data.hardLimit);
  const resets = dayMonth(data.resetsAt);
  const upgrade: Block = {
    type: 'button',
    label: 'Ver planos',
    href: data.upgradeUrl ?? panelUrl(config, panelPaths.conta),
  };
  const footer: Block = {
    type: 'footer',
    lines: [
      [
        `E-mail sobre o plano da organização ${data.organization}: é sempre enviado para quem é dono ou admin.`,
      ],
      [SUPPORT_LINE],
    ],
  };
  const table: Block = {
    type: 'table',
    rows: [
      ['Plano', data.planName],
      ['Clientes atendidos no mês', `${served} de ${included}`],
      ['Tolerância até', `${hardLimit} clientes`],
      ['A franquia volta em', resets],
    ],
  };
  if (data.level === 80) {
    return {
      subject: 'Seus agentes já atenderam 80% da franquia do mês',
      preheader: `${served} de ${included} clientes atendidos. A franquia volta em ${resets}.`,
      blocks: [
        { type: 'title', text: 'Você já usou 80% da franquia de IA' },
        {
          type: 'paragraph',
          parts: [
            `Seus agentes atenderam ${served} de ${included} clientes neste mês. Cada contato conta uma vez no mês, não importa o tamanho da conversa.`,
          ],
        },
        table,
        {
          type: 'paragraph',
          parts: [
            `Passando de ${included}, eles seguem atendendo até ${hardLimit} clientes. Depois disso, o agente para até a franquia voltar ou até você subir de plano. `,
            { b: 'O número, a API e o MCP continuam funcionando.' },
          ],
        },
        upgrade,
        footer,
      ],
    };
  }
  return {
    subject: 'Seus agentes chegaram à franquia do mês',
    preheader: `${served} de ${included} clientes atendidos. Tolerância até ${hardLimit}.`,
    blocks: [
      { type: 'title', text: 'A franquia de IA do mês chegou ao fim' },
      {
        type: 'alert',
        tone: 'warn',
        parts: [
          `Seus agentes atenderam ${served} clientes, a franquia inteira do plano. Eles seguem na tolerância até `,
          { b: `${hardLimit} clientes` },
          '; depois param de atender clientes novos.',
        ],
      },
      table,
      {
        type: 'paragraph',
        parts: [
          `Para não parar, suba de plano. Sem isso, o agente volta em ${resets}. `,
          { b: 'O número, a API e o MCP continuam funcionando.' },
        ],
      },
      upgrade,
      footer,
    ],
  };
}

// ------------------------------------------------------------------------------------------------
// 05 e 06 · Avisos (D-83): webhook pausado, número caiu, exportação pronta
// ------------------------------------------------------------------------------------------------

export interface WebhookPausedData extends NoticeRecipient {
  /** Nome curto que vai no assunto (projeto ou organização). */
  readonly name: string;
  readonly url: string;
  readonly failingSince: Date;
  /** Horas seguidas de falha até pausar. */
  readonly failingForHours: number;
  /** Último erro em português, ex.: `500: o seu servidor deu erro`. */
  readonly lastError: string;
  readonly storedEvents: number;
  /** Por quantos dias os eventos ficam guardados. */
  readonly retentionDays: number;
  /** Onde ver as entregas. Padrão: Webhooks do painel. */
  readonly deliveriesUrl?: string;
}

export function webhookPaused(data: WebhookPausedData, config: EmailConfig): EmailContent {
  const hours = `${data.failingForHours} ${plural(data.failingForHours, 'hora', 'horas')}`;
  return {
    subject: `Webhook pausado: ${data.name}`,
    preheader: `Seu endpoint falhou por ${data.failingForHours} h. Os eventos estão guardados por ${data.retentionDays} dias.`,
    blocks: [
      { type: 'title', text: 'Paramos de mandar eventos para o seu webhook' },
      {
        type: 'paragraph',
        parts: [
          `O endpoint abaixo falhou por ${hours} seguidas, então pausamos as entregas. `,
          { b: 'Os eventos estão guardados' },
          ' e são reenviados quando você reativar.',
        ],
      },
      {
        type: 'table',
        rows: [
          ['URL', data.url],
          ['Falhando desde', dayMonthTime(data.failingSince)],
          ['Último erro', data.lastError],
          ['Eventos guardados', count(data.storedEvents)],
        ],
      },
      {
        type: 'button',
        label: 'Ver as entregas',
        href: data.deliveriesUrl ?? panelUrl(config, panelPaths.webhooks),
      },
      noticeFooter(config, data, 'webhook pausado'),
    ],
  };
}

export interface FallenInstance {
  readonly name: string;
  /** Telefone em E.164 ou já formatado. Sem ele (`null`, vazio), o e-mail omite o número. */
  readonly phone?: string | null;
  readonly disconnectedAt: Date;
}

export interface InstancesDisconnectedData extends NoticeRecipient {
  readonly instances: readonly FallenInstance[];
  /** Onde reconectar. Padrão: Instâncias do painel. */
  readonly reconnectUrl?: string;
  /** "Por que isso acontece?" (doc). Sem ele, a frase sai sem link. */
  readonly whyUrl?: string;
}

/** Vários números caídos juntos geram um e-mail só (D-83). Com um só, assunto e título com o nome. */
export function instancesDisconnected(
  data: InstancesDisconnectedData,
  config: EmailConfig,
): EmailContent {
  const list = data.instances;
  const first = list[0];
  if (!first) throw new RangeError('instancesDisconnected: lista vazia');
  const reconnect: Block = {
    type: 'button',
    label: 'Reconectar',
    href: data.reconnectUrl ?? panelUrl(config, panelPaths.instancias),
  };
  const footer = noticeFooter(config, data, 'número desconectado');
  if (list.length === 1) {
    const phone = fallenPhone(first);
    const at = hourMinute(first.disconnectedAt);
    return {
      subject: `${first.name} caiu`,
      preheader: phone ? `${phone} às ${at}. Envios voltam 409.` : `Às ${at}. Envios voltam 409.`,
      blocks: [
        { type: 'title', text: `${first.name} caiu` },
        {
          type: 'paragraph',
          parts: phone
            ? [
                'O WhatsApp encerrou a sessão de ',
                { nowrap: phone },
                ` às ${at}. Reconecte pelo celular mesmo, com um código.`,
              ]
            : [
                `O WhatsApp encerrou a sessão deste número às ${at}. Reconecte pelo celular mesmo, com um código.`,
              ],
        },
        reconnect,
        footer,
      ],
    };
  }
  const n = list.length;
  const names = list.map((i) => i.name);
  const preheader =
    n === 2 ? `${names[0]} e ${names[1]}.` : `${names[0]}, ${names[1]} e mais ${count(n - 2)}.`;
  const why: Inline[] = data.whyUrl
    ? [' ', { a: 'Por que isso acontece?', href: data.whyUrl }]
    : [];
  return {
    subject: `${count(n)} números caíram`,
    preheader,
    blocks: [
      { type: 'title', text: `${count(n)} números caíram` },
      {
        type: 'paragraph',
        parts: [
          'O WhatsApp encerrou a sessão destes números. Envios para eles voltam erro 409 até reconectar.',
        ],
      },
      {
        type: 'items',
        rows: list.map((i) => ({
          title: i.name,
          detail: [fallenPhone(i), hourMinute(i.disconnectedAt)].filter(Boolean).join(' · '),
        })),
      },
      reconnect,
      {
        type: 'paragraph',
        muted: true,
        parts: ['Quando vários números caem juntos, mandamos um e-mail só.', ...why],
      },
      footer,
    ],
  };
}

/** Número formatado, ou `null` quando não há (o e-mail nunca mostra um "+" sozinho). */
function fallenPhone(instance: FallenInstance): string | null {
  const digits = instance.phone?.replace(/\D/g, '') ?? '';
  return digits ? formatPhone(digits) : null;
}

export interface ExportReadyData extends NoticeRecipient {
  readonly fileName: string;
  readonly conversations: number;
  readonly sizeBytes: number;
  readonly expiresAt: Date;
  /** Por quantos dias o link vale. */
  readonly validDays: number;
  /** Download no painel: exige login (o arquivo tem conversas de clientes). */
  readonly downloadUrl: string;
}

export function exportReady(data: ExportReadyData, config: EmailConfig): EmailContent {
  const size = fileSize(data.sizeBytes);
  return {
    subject: 'Sua exportação está pronta',
    preheader: `${data.fileName} · ${size} · vale ${data.validDays} ${plural(data.validDays, 'dia', 'dias')}`,
    blocks: [
      { type: 'mascot', alt: MASCOT_ALT },
      { type: 'title', text: 'Sua exportação está pronta' },
      {
        type: 'table',
        rows: [
          ['Arquivo', data.fileName],
          [
            'Conteúdo',
            `${count(data.conversations)} ${plural(data.conversations, 'conversa', 'conversas')} · ${size}`,
          ],
          ['Baixar até', dayMonth(data.expiresAt)],
        ],
      },
      { type: 'button', label: 'Baixar', href: data.downloadUrl },
      {
        type: 'paragraph',
        muted: true,
        parts: ['O link exige estar logado no Zapet: o arquivo tem conversas dos seus clientes.'],
      },
      noticeFooter(config, data, 'exportação pronta'),
    ],
  };
}

// ------------------------------------------------------------------------------------------------
// Lista de espera do site (F1-04, D-66 fase 1)
// ------------------------------------------------------------------------------------------------

export interface WaitlistConfirmationData {
  readonly email: string;
  /** Origem do site (ex.: `https://zapet.dev`). Sem ela, o e-mail sai sem o link do site. */
  readonly siteUrl?: string;
  /**
   * Página de preferências do contato no MillionSend, com o "sair de tudo" (o aceite promete
   * "Dá para sair com 1 clique"). É uma credencial do contato: nunca vai para log. Sem ela, o
   * rodapé diz para responder pedindo para sair.
   */
  readonly leaveUrl?: string;
}

/**
 * Confirmação de quem entrou na lista. Sem bônus nem cupom (D-98): só confirma, diz como a lista
 * anda (turmas, por ordem de chegada, o mesmo texto do site) e como sair.
 */
export function waitlistConfirmation(
  data: WaitlistConfirmationData,
  _config: EmailConfig,
): EmailContent {
  const blocks: Block[] = [
    { type: 'mascot', alt: MASCOT_ALT },
    { type: 'title', text: 'Você está na lista do Zapet' },
    {
      type: 'paragraph',
      parts: [
        'Recebemos ',
        { b: data.email },
        '. Chamamos a lista em turmas, por ordem de chegada, e avisamos neste e-mail quando for a sua vez de entrar no beta.',
      ],
    },
  ];
  if (data.siteUrl) {
    blocks.push({
      type: 'paragraph',
      muted: true,
      parts: [
        'Enquanto isso, veja como o seu app vai conversar no WhatsApp: ',
        { a: displayUrl(data.siteUrl), href: data.siteUrl },
        '.',
      ],
    });
  }
  blocks.push({
    type: 'footer',
    lines: [
      [`Zapet · você recebe este e-mail porque entrou na lista de espera com ${data.email}.`],
      data.leaveUrl
        ? [{ a: 'Sair da lista', href: data.leaveUrl }, ' · ', SUPPORT_LINE]
        : ['Para sair da lista, responda este e-mail pedindo para sair.'],
    ],
  });
  return {
    subject: 'Você está na lista do Zapet',
    preheader: 'Chamamos a lista em turmas, por ordem de chegada.',
    blocks,
  };
}

/** `https://zapet.dev/` → `zapet.dev`. */
function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/+$/, '');
}
