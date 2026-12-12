// Política de reembolso do Zapet (F4-09; D-38, D-89, D-112, D-114, D-115, D-124). Alinhada ao
// direito de arrependimento do CDC (art. 49) e ao que o agente de suporte pode fazer (D-38, D-40).
// Redigida para o fundador revisar no PR; onde falta um dado que só ele tem, `[REVISAR: ...]`.
// A versão mora em `@zapet/contracts` (`LEGAL_DOCUMENTS.refund`).

import { type Block, docLink, type LegalDocument, type Section } from './document.ts';

const CONTACT_EMAIL = '[REVISAR: e-mail de contato]';

export const REFUND_INTRO: readonly Block[] = [
  [
    'Esta política diz quando o Zapet devolve o que você pagou, como pedir e como o dinheiro volta. Ela faz parte dos ',
    docLink('terms', 'termos de uso'),
    '.',
  ],
];

export const REFUND_SECTIONS: readonly Section[] = [
  {
    id: 'resumo',
    title: '1. Resumo',
    blocks: [
      {
        table: {
          head: ['Situação', 'O que acontece'],
          rows: [
            ['Cancelou durante o trial de 7 dias', 'Nada é cobrado'],
            ['Validação do cartão no início do trial (R$ 1,00)', 'Devolvida na hora, sempre'],
            [
              'Primeira cobrança, pedido em até 7 dias',
              'Reembolso integral, uma vez por pessoa ou cartão',
            ],
            ['Demais mensalidades', 'Sem reembolso; o cancelamento para as próximas cobranças'],
            ['Subiu de plano no meio do ciclo', 'Crédito dos dias não usados do plano anterior'],
            ['Número desconectado ou banido pelo WhatsApp', 'Sem reembolso; reconectar é grátis'],
          ],
        },
      },
    ],
  },
  {
    id: 'trial',
    title: '2. Durante o trial',
    blocks: [
      {
        list: [
          'O trial dura 7 dias e começa quando você conecta o primeiro número real. Se você cancelar antes do fim do 7º dia, nada é cobrado.',
          'No cartão, a validação de R$ 1,00 feita no início do trial é devolvida na hora. Dependendo do banco, ela pode aparecer na fatura por alguns dias antes de sumir.',
          'No Pix Automático, nada é cobrado no início: a autorização no seu banco só permite as cobranças futuras.',
        ],
      },
    ],
  },
  {
    id: 'arrependimento',
    title: '3. Arrependimento na primeira cobrança',
    blocks: [
      'Se você se arrepender, devolvemos por inteiro a primeira cobrança da sua assinatura, como garante o Código de Defesa do Consumidor (art. 49). Valem estas regras:',
      {
        list: [
          'Vale para a primeira cobrança paga: em geral, a mensalidade cobrada no fim do trial.',
          'O pedido precisa ser feito em até 7 dias corridos a partir da data dessa cobrança.',
          'A devolução é integral, sem desconto de taxa e sem precisar explicar o motivo, mesmo que você tenha usado o serviço e mesmo que tenha subido de plano durante o trial.',
          'Vale uma vez por pessoa: o mesmo CPF ou CNPJ, ou o mesmo cartão, só usa esse direito uma vez, ainda que em contas diferentes.',
          [
            'Com o reembolso, a assinatura é cancelada na hora. Os números reais deixam de funcionar e a conta segue o caminho de um cancelamento, descrito nos ',
            docLink('terms', 'termos de uso'),
            '. O modo teste continua disponível.',
          ],
        ],
      },
    ],
  },
  {
    id: 'como-pedir',
    title: '4. Como pedir',
    blocks: [
      {
        list: [
          'Pelo agente de suporte, no painel: ele confere na hora se o pedido cabe nesta política e mostra o valor. O reembolso só acontece depois que você confirma na tela.',
          `Ou por e-mail, para ${CONTACT_EMAIL}, de preferência pelo e-mail da sua conta.`,
        ],
      },
      'A conferência do prazo e das regras é automática. Se você discordar da resposta, peça a revisão pelo suporte ou por e-mail: uma pessoa revê o caso.',
      'Para nos proteger de fraude, há um limite diário de reembolsos automáticos. Se ele for atingido, o seu pedido fica registrado e uma pessoa o conclui depois. Isso não tira o seu direito: vale a data em que você pediu, mesmo que a devolução saia depois dos 7 dias.',
    ],
  },
  {
    id: 'como-volta',
    title: '5. Como o dinheiro volta',
    blocks: [
      {
        list: [
          'Cartão: se a cobrança ainda não foi repassada ao Zapet pela operadora, o estorno é feito no mesmo cartão. O prazo para aparecer na fatura depende do seu banco e pode levar até duas faturas.',
          'Cartão já repassado: a operadora repassa o valor ao Zapet no dia seguinte à cobrança, e depois disso o estorno no cartão não é mais possível. Nesse caso, devolvemos por Pix, para uma chave no nome de quem pagou, que o agente de suporte pede a você. O Pix sai em até 5 dias úteis depois do pedido aprovado.',
          'Pix Automático ou Pix avulso: devolvemos por Pix para a mesma conta que pagou, em até 5 dias úteis depois do pedido aprovado.',
        ],
      },
      'A nota fiscal da cobrança devolvida é cancelada.',
    ],
  },
  {
    id: 'plano',
    title: '6. Mudança de plano e instâncias extras',
    blocks: [
      {
        list: [
          'Subir de plano: o plano novo é cobrado cheio e você recebe crédito pelos dias não usados do plano anterior. No cartão, o crédito já sai descontado da cobrança. No Pix Automático, o plano novo pede uma nova autorização, e o crédito do plano anterior volta por Pix.',
          'Descer de plano: não gera reembolso. O painel mostra a fatura nova antes de você confirmar.',
          'Instâncias extras: são cobradas de forma proporcional ao resto do ciclo, antes de serem criadas. Remover uma extra encerra as cobranças seguintes dela, mas não devolve o que já foi pago.',
        ],
      },
    ],
  },
  {
    id: 'sem-reembolso',
    title: '7. Quando não há reembolso',
    blocks: [
      'Fora do arrependimento na primeira cobrança (seção 3), que vale em qualquer desses casos se pedido no prazo, não há reembolso de:',
      {
        list: [
          'Mensalidades depois da primeira. Ao cancelar, o serviço segue até o fim do período pago e nada mais é cobrado.',
          'Desconexão, restrição ou banimento de um número pelo WhatsApp. A instância continua sua, e você pode reconectar o mesmo número ou conectar outro sem custo.',
          'Instabilidade, falta de algum recurso ou tempo fora do ar. A meta de disponibilidade dos termos não gera crédito.',
          'Conta pausada ou encerrada por violação dos termos de uso.',
          'Pedido de arrependimento feito depois do prazo de 7 dias ou por quem já usou esse direito.',
        ],
      },
    ],
  },
  {
    id: 'proporcional',
    title: '8. Quando devolvemos o valor proporcional',
    blocks: [
      'Devolvemos o valor dos dias já pagos e não usados quando:',
      {
        list: [
          'O Zapet encerra o serviço ou a sua conta sem que você tenha violado os termos.',
          [
            'Você cancela porque não aceitou um novo suboperador de dados, nos termos do ',
            docLink('dpa', 'acordo de tratamento de dados (DPA)'),
            '.',
          ],
          'Uma cobrança foi feita por erro nosso, como em duplicidade ou com valor errado. Nesse caso devolvemos a diferença inteira, a qualquer tempo.',
        ],
      },
    ],
  },
  {
    id: 'contestacao',
    title: '9. Contestação no cartão',
    blocks: [
      'Antes de contestar uma cobrança no banco, fale com a gente: quase sempre resolvemos mais rápido pelo suporte. Uma contestação aberta cancela a assinatura de cartão, e a conta pode ficar suspensa até a contestação terminar.',
    ],
  },
  {
    id: 'mudancas',
    title: '10. Mudanças e contato',
    blocks: [
      'Quando esta política mudar, a versão e a data no topo da página mudam junto, e a mudança segue as regras de mudança dos termos de uso. A política que vale para uma cobrança é a que estava em vigor na data dela.',
      `Dúvidas sobre reembolso: ${CONTACT_EMAIL} ou o agente de suporte no painel.`,
    ],
  },
];

export const REFUND_DOCUMENT: LegalDocument = {
  id: 'refund',
  description:
    'Quando o Zapet devolve o que você pagou: trial de 7 dias, arrependimento na primeira cobrança (CDC art. 49), mudança de plano e como o dinheiro volta no cartão e no Pix.',
  intro: REFUND_INTRO,
  sections: REFUND_SECTIONS,
};
