// Os quadros de `design/telas/emails.html` como dados: a prévia (`pnpm --filter @zapet/emails
// preview`), os testes e a rodada real nos clientes de e-mail usam exatamente estes exemplos.
// Tudo fictício (a clínica e a pessoa são as do desenho; e-mail em `example.com`, RFC 2606).

import {
  type AiAllowance,
  aiAllowance,
  extraNumberCents,
  getPlan,
  planTotalCents,
  RETENTION_ADDONS,
  type RetentionAddon,
} from '@zapet/pricing';
import type { EmailConfig } from './config.js';
import type { RenderedEmail } from './layout.js';
import type { AccountEmails, NoticeEmails } from './mailer.js';
import { renderAccountEmail, renderNoticeEmail } from './mailer.js';

/** Hora de São Paulo (UTC−3) → `Date`. */
const sp = (iso: string): Date => new Date(`${iso}:00-03:00`);

export const SAMPLE_EMAIL = 'rafaela@example.com';
export const SAMPLE_ORG = 'Clínica Sorriso Odontologia Integrada';
const pay = (config: EmailConfig) => `${config.appUrl}/f/inv_8Lm2Qx9`;

// Valores da escada nova, lidos de @zapet/pricing (D-133, D-134, D-140): o teste é o do API com
// 1 número; a fatura é a de uma conta com Agentes 10, 2 números extras pelo unitário do plano e o
// histórico de 30 dias.
const TRIAL = getPlan('api');
const TRIAL_CENTS = planTotalCents('api', 1);
const INVOICE_PLAN = getPlan('agents_10');
const INVOICE_EXTRAS = 2;
const INVOICE_NUMBERS = INVOICE_PLAN.included + INVOICE_EXTRAS;
const INVOICE_ADDON = RETENTION_ADDONS.find((a) => a.days === 30) as RetentionAddon;
const INVOICE_EXTRAS_CENTS = INVOICE_EXTRAS * extraNumberCents(INVOICE_PLAN.id);
// Franquia de IA (D-136): a do Agentes 1, lida de @zapet/pricing.
const ALLOWANCE_PLAN = getPlan('agents_1');
const ALLOWANCE = aiAllowance(ALLOWANCE_PLAN.id) as AiAllowance;
const INVOICE_CENTS = INVOICE_PLAN.monthlyCents + INVOICE_EXTRAS_CENTS + INVOICE_ADDON.monthlyCents;

export function accountSamples(config: EmailConfig): {
  readonly [K in keyof AccountEmails]: readonly (readonly [string, AccountEmails[K]])[];
} {
  return {
    magic_link: [
      [
        '01a-link-magico',
        {
          email: SAMPLE_EMAIL,
          url: `${config.appUrl}/entrar?t=8f2Kq7xVbN3mP0aLz`,
          requestedAt: sp('2026-12-10T14:32'),
          device: 'do Chrome no Windows',
          location: 'perto de São Paulo',
        },
      ],
    ],
    welcome: [['01b-boas-vindas', { email: SAMPLE_EMAIL, firstName: 'Rafaela' }]],
    trial_reminder: [
      [
        '02a-teste-d5',
        {
          stage: 'd5',
          planName: TRIAL.name,
          planDetail: '1 número',
          amountCents: TRIAL_CENTS,
          chargeAt: sp('2026-12-12T09:00'),
          paymentMethod: 'Visa •••• 2207',
          cancelUrl: `${config.appUrl}/conta?cancelar=1`,
        },
      ],
      [
        '02b-teste-d6',
        {
          stage: 'd6',
          planName: TRIAL.name,
          planDetail: '1 número',
          amountCents: TRIAL_CENTS,
          chargeAt: sp('2026-12-12T09:00'),
          paymentMethod: 'Visa •••• 2207',
          cancelUrl: `${config.appUrl}/conta?cancelar=1`,
        },
      ],
    ],
    receipt: [
      [
        '03a-recibo',
        {
          lines: [
            {
              label: `Plano ${INVOICE_PLAN.name} · ${INVOICE_PLAN.included} números`,
              amountCents: INVOICE_PLAN.monthlyCents,
            },
            { label: `${INVOICE_EXTRAS} números extras`, amountCents: INVOICE_EXTRAS_CENTS },
            { label: INVOICE_ADDON.name, amountCents: INVOICE_ADDON.monthlyCents },
          ],
          totalCents: INVOICE_CENTS,
          summary: `${INVOICE_PLAN.name} + ${INVOICE_EXTRAS} extras · dezembro`,
          periodStart: sp('2026-12-05T00:00'),
          periodEnd: sp('2027-01-04T00:00'),
          paidWith: 'Pix',
          paidAt: sp('2026-12-05T08:14'),
          paidUntil: sp('2027-01-05T00:00'),
        },
      ],
    ],
    payment_failed: [
      [
        '03b-cobranca-d0',
        {
          amountCents: INVOICE_CENTS,
          paymentMethod: 'Visa •••• 2207',
          reason: 'saldo ou limite',
          pauseAt: sp('2026-12-07T00:00'),
          payUrl: pay(config),
        },
      ],
    ],
    api_paused: [
      [
        '04a-cobranca-d2',
        {
          amountCents: INVOICE_CENTS,
          instanceCount: INVOICE_NUMBERS,
          disconnectAt: sp('2026-12-10T00:00'),
          payUrl: pay(config),
        },
      ],
    ],
    trial_ended_payment_failed: [
      [
        's1-fim-do-teste-recusado',
        {
          amountCents: TRIAL_CENTS,
          instanceCount: 1,
          paymentMethod: 'cartão',
          failedAt: sp('2026-12-12T09:00'),
          disconnectAt: sp('2026-12-15T09:00'),
          payUrl: pay(config),
        },
      ],
    ],
    numbers_disconnected: [
      [
        '04b-cobranca-d5',
        {
          amountCents: INVOICE_CENTS,
          instanceCount: INVOICE_NUMBERS,
          deleteAt: sp('2027-01-04T00:00'),
          payUrl: pay(config),
        },
      ],
    ],
    data_deletion: [
      [
        '05a-cobranca-d25',
        {
          amountCents: INVOICE_CENTS,
          organization: SAMPLE_ORG,
          deleteAt: sp('2027-01-04T00:00'),
          daysLeft: 5,
          payUrl: pay(config),
          exportUrl: `${config.appUrl}/instancias`,
        },
      ],
    ],
    ai_allowance: [
      [
        '08a-franquia-ia-80',
        {
          organization: SAMPLE_ORG,
          level: 80,
          planName: ALLOWANCE_PLAN.name,
          served: Math.floor((ALLOWANCE.included * 80) / 100),
          included: ALLOWANCE.included,
          hardLimit: ALLOWANCE.hardLimit,
          resetsAt: sp('2027-01-01T00:00'),
        },
      ],
      [
        '08b-franquia-ia-100',
        {
          organization: SAMPLE_ORG,
          level: 100,
          planName: ALLOWANCE_PLAN.name,
          served: ALLOWANCE.included,
          included: ALLOWANCE.included,
          hardLimit: ALLOWANCE.hardLimit,
          resetsAt: sp('2027-01-01T00:00'),
        },
      ],
    ],
    team_invite: [
      [
        '09a-convite-de-time',
        {
          email: 'joao@example.com',
          inviterName: 'Rafaela Cristina',
          organization: SAMPLE_ORG,
          roleLabel: 'membro',
          url: `${config.appUrl}/entrar?convite=Q7xVbN3mP0aLz8f2Kq`,
          expiresAt: sp('2026-12-14T14:32'),
        },
      ],
    ],
  };
}

export function noticeSamples(config: EmailConfig): {
  readonly [K in keyof NoticeEmails]: readonly (readonly [string, NoticeEmails[K]])[];
} {
  return {
    webhook_paused: [
      [
        '05b-webhook-pausado',
        {
          organization: SAMPLE_ORG,
          name: 'Clínica Sorriso',
          url: 'https://app-agendamentos-clinica-sorriso.lovable.app/api/zapet/webhook',
          failingSince: sp('2026-12-09T03:10'),
          failingForHours: 24,
          lastError: '500: o seu servidor deu erro',
          storedEvents: 1_284,
          retentionDays: 30,
        },
      ],
    ],
    instance_disconnected: [
      [
        '06a-numeros-cairam',
        {
          organization: SAMPLE_ORG,
          instances: [
            {
              name: 'Clínica Sorriso Odontologia',
              phone: '5511977771020',
              disconnectedAt: sp('2026-12-10T14:30'),
            },
            {
              name: 'Recepção Unidade Moema — atendimento de agendamentos e retornos',
              phone: '5511954321188',
              disconnectedAt: sp('2026-12-10T14:31'),
            },
            { name: 'Cobrança', phone: '5511955554433', disconnectedAt: sp('2026-12-10T14:31') },
          ],
        },
      ],
      [
        '07a-um-numero-caiu',
        {
          organization: SAMPLE_ORG,
          instances: [
            {
              name: 'Clínica Sorriso Odontologia',
              phone: '5511977771020',
              disconnectedAt: sp('2026-12-10T14:30'),
            },
          ],
        },
      ],
    ],
    export_ready: [
      [
        '06b-exportacao-pronta',
        {
          organization: SAMPLE_ORG,
          fileName: 'zapet-agendamentos-2026-12-10.json',
          conversations: 1_318,
          sizeBytes: 14 * 1024 * 1024,
          expiresAt: sp('2026-12-17T16:20'),
          validDays: 7,
          downloadUrl: `${config.appUrl}/instancias?exportacao=1`,
        },
      ],
    ],
  };
}

export interface RenderedSample {
  readonly id: string;
  readonly kind: string;
  readonly email: RenderedEmail;
}

/** Todos os quadros renderizados, em ordem de id. */
export function renderAllSamples(config: EmailConfig): RenderedSample[] {
  const out: RenderedSample[] = [];
  const account = accountSamples(config);
  for (const kind of Object.keys(account) as (keyof AccountEmails)[]) {
    for (const [id, data] of account[kind]) {
      out.push({ id, kind, email: renderAccountEmail(kind, data as never, config) });
    }
  }
  const notices = noticeSamples(config);
  const unsubscribe = `${config.appUrl}/avisos/desligar?t=exemplo`;
  for (const kind of Object.keys(notices) as (keyof NoticeEmails)[]) {
    for (const [id, data] of notices[kind]) {
      const full = { ...data, unsubscribeUrl: unsubscribe };
      out.push({ id, kind, email: renderNoticeEmail(kind, full as never, config) });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
