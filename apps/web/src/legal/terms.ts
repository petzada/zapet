// Termos de uso do Zapet (F4-09; D-60, D-61, D-112). Redigidos a partir da SPEC e de modelos de
// SaaS, de API de WhatsApp não oficial e da LGPD, para o fundador revisar no PR. Onde falta um
// dado que só o fundador tem, o texto leva `[REVISAR: ...]`.
//
// D-60: é aqui, e só aqui, que o Zapet diz que usa um protocolo não oficial do WhatsApp. O aceite
// é ativo (caixa não marcada) no cadastro e no checkout, com a versão gravada; a versão mora em
// `@zapet/contracts` (`LEGAL_DOCUMENTS.terms`). Mudou o texto (ou a privacidade, o DPA ou o
// reembolso, que fazem parte destes termos), muda a versão.
//
// Preços e franquias vêm de `@zapet/pricing`, a mesma fonte do site e do painel.

import { AGENCY_NAME, EXTRA_INSTANCE_CENTS, formatBRL, PLANS } from '@zapet/pricing';
import { SITE } from '../site/config.ts';
import { type Block, docLink, type LegalDocument, type Section } from './document.ts';

const CONTACT_EMAIL = '[REVISAR: e-mail de contato]';

const instances = (n: number) => (n === 1 ? '1 número' : `${n} números`);

const PLAN_ROWS = [
  ...PLANS.map((plan) => [plan.name, instances(plan.included), `${formatBRL(plan.monthlyCents)}`]),
  [AGENCY_NAME, 'Sob medida', 'Preço combinado com a gente'],
];

export const TERMS_INTRO: readonly Block[] = [
  'Estes termos são o contrato entre você e o Zapet. Eles dizem o que o Zapet faz, o que não faz, quanto custa, o que você pode e não pode fazer com ele e o que acontece quando algo dá errado.',
  'Leia com atenção a seção 3: o Zapet conecta números ao WhatsApp por um caminho que não é oficial, e o WhatsApp pode desconectar ou banir um número a qualquer momento.',
];

export const TERMS_SECTIONS: readonly Section[] = [
  {
    id: 'aceite',
    title: '1. Quem somos e como você aceita estes termos',
    blocks: [
      'O Zapet é oferecido por:',
      {
        list: [
          'Razão social: [REVISAR: razão social]',
          'CNPJ: [REVISAR: CNPJ]',
          'Endereço: [REVISAR: endereço completo]',
          `Contato: ${CONTACT_EMAIL}`,
        ],
      },
      'Você aceita estes termos quando marca a caixa de aceite no cadastro e, de novo, no checkout, antes de conectar um número real. Guardamos a data, a hora e a versão do texto que você aceitou. A versão e a data estão no topo desta página.',
      [
        'Fazem parte destes termos, e são aceitos junto com eles: a ',
        docLink('privacy', 'política de privacidade'),
        ', o ',
        docLink('dpa', 'acordo de tratamento de dados (DPA)'),
        ' e a ',
        docLink('refund', 'política de reembolso'),
        '.',
      ],
      'Para usar o Zapet você precisa ter 18 anos ou mais. Se você aceita em nome de uma empresa, declara que pode representá-la, e "você" passa a ser também a empresa.',
    ],
  },
  {
    id: 'servico',
    title: '2. O que é o Zapet',
    blocks: [
      'O Zapet é uma API para apps mandarem e receberem mensagens no WhatsApp. Cada número conectado ocupa uma instância. Junto da API vêm:',
      {
        list: [
          `Painel (app.${SITE.domain}), com projetos, instâncias, chaves de API e webhooks.`,
          'Modo teste, com instâncias simuladas, de graça e sem número real.',
          `Página de conexão (conectar.${SITE.domain}), para você ou o seu cliente conectar um número por QR ou código.`,
          'Inbox: as mensagens, conversas e contatos de cada instância, guardados para você listar pela API.',
          'Webhooks assinados, com novas tentativas e registro de entregas.',
          'SDK, CLI, servidor MCP, prompts prontos e documentação.',
          'Suporte por um agente de inteligência artificial dentro do painel.',
        ],
      },
      'O produto muda com o tempo: recursos entram, mudam e, às vezes, saem. A API pública tem uma regra própria de estabilidade, descrita na seção 11.',
    ],
  },
  {
    id: 'nao-oficial',
    title: '3. WhatsApp: o Zapet não é oficial, e o número pode ser banido',
    blocks: [
      'O Zapet não é um produto oficial do WhatsApp nem da Meta. Não é parceiro, revendedor autorizado ou provedor da API oficial (WhatsApp Business Platform), e não tem nenhuma ligação com essas empresas. WhatsApp é marca da Meta Platforms, Inc., citada aqui só para descrever o serviço.',
      'O Zapet conecta números pelo protocolo do WhatsApp Web, o mesmo do WhatsApp no computador, por meio de um fornecedor de infraestrutura. Esse uso não é autorizado pelo WhatsApp. Na prática, isso quer dizer que:',
      {
        list: [
          'O WhatsApp pode desconectar, restringir ou banir qualquer número conectado ao Zapet, a qualquer momento, pelos critérios dele e sem aviso. O Zapet não controla essa decisão, não consegue revertê-la e não sabe dizer a causa.',
          'O risco de banimento é seu. Antes de conectar um número, avalie se você pode perdê-lo. Não conecte um número do qual o seu negócio não pode ficar sem.',
          'Se um número cair, a instância continua sua: você pode reconectar o mesmo número ou conectar outro na mesma instância, sem custo.',
          'Desconexão ou banimento de número não dá direito a reembolso, crédito ou indenização, fora do que a política de reembolso já garante (o arrependimento na primeira cobrança vale mesmo nesse caso).',
          'Uma mudança do WhatsApp pode tirar recursos do ar, por um tempo ou de vez. Quando isso acontecer, avisamos e adaptamos o que for possível.',
        ],
      },
      'Algumas práticas reduzem o risco: usar números com histórico de uso normal, aumentar o volume aos poucos, falar com quem espera a sua mensagem e evitar listas de contatos frios. A documentação traz mais detalhes, mas nenhuma prática elimina o risco.',
    ],
  },
  {
    id: 'conta',
    title: '4. Sua conta e suas chaves',
    blocks: [
      {
        list: [
          'Você entra com o Google ou com um link mágico por e-mail. Confirmamos também o seu número de WhatsApp, para avisos da conta e como proteção contra abuso.',
          'Mantenha os seus dados de cadastro certos e atualizados.',
          'Você responde por tudo o que é feito com a sua conta e com as suas chaves de API. Guarde as chaves no servidor, como segredo, nunca no código do navegador nem em prompts. Chamadas feitas direto do navegador são bloqueadas.',
          `Se uma chave vazar, revogue-a no painel e avise a gente em ${CONTACT_EMAIL}.`,
          'Uma pessoa ou empresa pode ter mais de uma conta, mas não pode criar contas para repetir o período de teste ou o reembolso.',
        ],
      },
    ],
  },
  {
    id: 'modo-teste',
    title: '5. Modo teste',
    blocks: [
      'O modo teste é gratuito e não pede cartão. As instâncias de teste são simuladas: conectam na hora, aceitam os envios e geram webhooks de exemplo, sem passar pelo WhatsApp.',
      'A primeira mensagem do modo teste pode ser entregue de verdade, por um número do próprio Zapet, só para o WhatsApp que você confirmou no cadastro e com limite diário. Acima do limite, o envio continua simulado. Esse recurso existe para você ver o Zapet funcionando e pode mudar ou sair sem aviso.',
    ],
  },
  {
    id: 'planos',
    title: '6. Planos, preços e período de teste',
    blocks: [
      { h3: 'Planos' },
      'Os planos são mensais. A franquia vale para a conta inteira, e você distribui as instâncias entre os projetos como quiser. Todos os planos têm a API completa, webhooks, Inbox, MCP e playground.',
      {
        table: {
          head: ['Plano', 'Franquia', 'Preço por mês'],
          rows: PLAN_ROWS,
        },
      },
      `Cada instância acima da franquia custa ${formatBRL(EXTRA_INSTANCE_CENTS)} por mês, cobrados de forma proporcional aos dias que faltam no ciclo. A instância extra só é criada depois que essa cobrança é paga. A API e o MCP nunca criam instância acima da franquia: a extra é confirmada por você no painel, com o valor na tela. Uma conta pode ter até 5 extras sem análise.`,
      'Os preços estão em reais e são o valor final cobrado. Emitimos nota fiscal de serviço para cada cobrança paga e mandamos por e-mail.',
      { h3: 'Período de teste (trial)' },
      {
        list: [
          'O trial começa quando você conecta o primeiro número real e cadastra um meio de pagamento: cartão de crédito Visa ou Mastercard, ou Pix Automático.',
          'Dura 7 dias, com tudo o que o plano escolhido inclui.',
          'No cartão, fazemos uma cobrança de validação de R$ 1,00, devolvida na hora.',
          'No Pix Automático, o número real só é liberado depois que você aprova a autorização no seu banco, e os 7 dias contam a partir dessa aprovação. O Pix Automático pede CEP e número do endereço.',
          'Mandamos aviso por e-mail no 5º e no 6º dia.',
          'Se você cancelar antes do fim do 7º dia, nada é cobrado.',
          'Se não cancelar, a primeira mensalidade é cobrada no 7º dia. Se essa cobrança falhar, a conta é suspensa na hora (seção 7), sem a tolerância de quem já é cliente, e os números são desconectados 3 dias depois.',
        ],
      },
      { h3: 'Mudança de plano' },
      {
        list: [
          'Subir de plano: o plano novo é cobrado cheio na data da mudança, com crédito dos dias não usados do plano anterior, e o dia de vencimento passa a ser o dia da mudança. O plano novo só é liberado depois do pagamento. No Pix Automático, a mudança pede uma nova autorização no seu banco, paga na hora; o crédito do plano anterior volta por Pix.',
          'Descer de plano: nenhuma instância é desligada. O que passar da nova franquia vira instância extra. O painel mostra o valor da fatura nova antes de você confirmar, e ele pode ficar maior que o atual.',
        ],
      },
      { h3: 'Reajuste' },
      'Se o preço do seu plano mudar, avisamos por e-mail com pelo menos 30 dias de antecedência. O preço novo vale a partir do primeiro ciclo depois desse prazo, e você pode cancelar antes dele sem nenhuma multa.',
    ],
  },
  {
    id: 'pagamento',
    title: '7. Pagamento em atraso',
    blocks: [
      'Contamos os dias a partir do vencimento da fatura (dia 0):',
      {
        table: {
          head: ['Quando', 'O que acontece', 'Como volta'],
          rows: [
            [
              'Dias 0 a 2',
              'Novas tentativas de cobrança e avisos por e-mail e no painel. Tudo funciona',
              'Pagar',
            ],
            [
              'Dia 2',
              'A API para de enviar (erro 402) e os webhooks ficam pausados. Os números seguem conectados',
              'Pagar: volta na hora',
            ],
            [
              'Dia 5',
              'Os números são desconectados e a vaga no fornecedor é liberada. Inbox, configurações, chaves e webhooks continuam guardados',
              'Pagar e conectar os números de novo',
            ],
            [
              'Dia 30',
              'Os dados da conta são apagados de vez, com aviso por e-mail no dia 25',
              'Começar do zero',
            ],
          ],
        },
      },
      'Enquanto a conta estiver suspensa, você continua entrando no painel e pode ver e exportar a Inbox até os dados serem apagados.',
    ],
  },
  {
    id: 'cancelamento',
    title: '8. Cancelamento',
    blocks: [
      {
        list: [
          'Você cancela quando quiser, pelo painel ou pelo agente de suporte, sem multa e sem precisar explicar.',
          'O serviço continua até o fim do período já pago. Não há reembolso proporcional do período restante, fora dos casos da política de reembolso.',
          'Depois do fim do período pago, a conta segue o caminho da seção 7: suspensão, desconexão dos números no dia 5 e dados apagados no dia 30, com aviso no dia 25.',
          'Você pode exportar a Inbox (JSON ou CSV) a qualquer momento, inclusive depois de cancelar, até os dados serem apagados.',
        ],
      },
    ],
  },
  {
    id: 'reembolso',
    title: '9. Reembolso',
    blocks: [
      [
        'Se você se arrepender, a primeira cobrança paga pode ser devolvida por inteiro, se pedida em até 7 dias, como garante o Código de Defesa do Consumidor (art. 49). Esse reembolso vale uma vez por pessoa (CPF ou CNPJ) ou cartão. As regras completas, incluindo como e quando o dinheiro volta, estão na ',
        docLink('refund', 'política de reembolso'),
        '.',
      ],
    ],
  },
  {
    id: 'uso',
    title: '10. Uso aceitável',
    blocks: [
      'O Zapet não limita o volume de envio além dos limites técnicos da API. Em troca, você responde pelo que manda e para quem manda. Você se compromete a não usar o Zapet para:',
      {
        list: [
          'Mandar mensagens a quem não quer recebê-las, sem base legal ou sem dar um jeito simples de parar de receber.',
          'Golpes, fraude, phishing, falsidade ideológica ou se passar por outra pessoa ou empresa.',
          'Conteúdo ilegal, incluindo abuso de menores, discurso de ódio, ameaça, assédio, ou que viole direitos autorais, marcas ou a privacidade de alguém.',
          'Vender, comprar ou usar listas de contatos obtidas sem base legal.',
          'Espalhar vírus ou código malicioso, ou atacar, sobrecarregar ou tentar burlar a segurança, os limites ou o isolamento entre contas do Zapet.',
          'Copiar, revender ou dar acesso ao Zapet como se fosse um produto seu, fora do que o seu plano permite.',
          'Qualquer coisa que viole a lei brasileira, em especial a LGPD e o Código de Defesa do Consumidor.',
        ],
      },
      'Todos os clientes compartilham a mesma infraestrutura de conexão com o WhatsApp. Por isso, quando há sinais de disparo em massa ou de abuso (por exemplo, muitos contatos novos em pouco tempo, quedas seguidas de número ou trocas de número em série), podemos pausar o envio da sua conta, sem afetar as outras. Você vê um aviso no painel, a API responde com o erro 403 account_suspended e o agente de suporte explica o próximo passo. Também podemos pausar por ordem de autoridade ou para proteger a infraestrutura comum.',
      `Se você achar que a pausa foi um engano, peça a revisão por ${CONTACT_EMAIL} ou pelo suporte. Uma pessoa revê o caso.`,
      'Em violação grave ou repetida destes termos, podemos encerrar a conta. Avisamos antes, salvo quando o aviso atrapalhar uma investigação ou a lei mandar agir na hora. Encerramento por violação não dá direito a reembolso, fora do arrependimento na primeira cobrança.',
    ],
  },
  {
    id: 'disponibilidade',
    title: '11. Disponibilidade e estabilidade da API',
    blocks: [
      {
        list: [
          'Nossa meta é manter a API e os webhooks do Zapet no ar 99,5% do tempo em cada mês. É uma meta, não uma garantia: ficar abaixo dela não gera crédito nem desconto.',
          'A conexão com o fornecedor e com o WhatsApp não depende só da gente e é oferecida no melhor esforço, sem meta de disponibilidade.',
          'Quando houver um incidente, avisamos no topo do painel. Se o fornecedor estiver fora, a API responde com o erro 503 provider_unavailable, para você saber que o problema não é o seu código.',
          'Dentro da versão 1 da API (/v1), só entram adições: nada é removido e nenhum tipo muda. Se um dia houver uma versão 2, ela convive com a 1 por pelo menos 12 meses, com aviso por e-mail e changelog público.',
          'A API tem limites de uso para proteger a infraestrutura, os mesmos em todos os planos, descritos na documentação.',
        ],
      },
    ],
  },
  {
    id: 'dados',
    title: '12. Dados pessoais',
    blocks: [
      [
        'Sobre os seus dados (cadastro, uso, pagamento), o Zapet é controlador, e a ',
        docLink('privacy', 'política de privacidade'),
        ' explica o que fazemos com eles.',
      ],
      [
        'Sobre as mensagens, mídias e contatos que passam pelos números que você conecta, você é o controlador e o Zapet é operador: tratamos esses dados só para entregar o serviço, como diz o ',
        docLink('dpa', 'acordo de tratamento de dados (DPA)'),
        '. Cabe a você ter base legal para tratá-los e informar as pessoas com quem conversa.',
      ],
      'As mensagens ficam na Inbox por 90 dias (mídia, 30 dias). Se você precisa guardar por mais tempo, receba pelo webhook e guarde do seu lado.',
    ],
  },
  {
    id: 'suporte',
    title: '13. Suporte',
    blocks: [
      'O suporte é feito por um agente de inteligência artificial dentro do painel. Ele consulta o status da sua conta e pode fazer algumas ações por você, como gerar um link de conexão, reenviar webhooks, cancelar a assinatura ou pedir um reembolso dentro do prazo. Ações importantes só acontecem depois que você confirma na tela.',
      'O agente pode errar numa explicação. O que vale são estes termos e as regras do sistema, que conferem cada ação antes de executá-la. Quando o agente não resolve, ele abre um chamado, respondido por e-mail em até 48 horas úteis. Não há atendimento ao vivo.',
    ],
  },
  {
    id: 'propriedade',
    title: '14. Propriedade intelectual',
    blocks: [
      {
        list: [
          'O que você manda e recebe pelo Zapet é seu. Você nos dá só a permissão necessária para processar esse conteúdo e entregar o serviço.',
          'A marca Zapet, o mascote Zapinho, o site, o painel e a documentação são do Zapet. Usar o serviço não transfere nenhum desses direitos para você.',
          'O código do Zapet é público no GitHub. SDK, CLI, starters e demais repositórios seguem a licença publicada em cada um deles.',
          'Se você mandar sugestões, podemos usá-las sem nenhuma obrigação com você.',
        ],
      },
    ],
  },
  {
    id: 'responsabilidade',
    title: '15. Limites da nossa responsabilidade',
    blocks: [
      'O Zapet é oferecido como está. Fazemos o possível para que ele funcione bem, mas não prometemos que vai funcionar sem interrupções ou erros. Na medida em que a lei permite, o Zapet não responde por:',
      {
        list: [
          'Desconexão, restrição ou banimento de números, ou qualquer decisão do WhatsApp ou da Meta.',
          'Falhas do fornecedor de conexão, de redes, de provedores de internet ou de serviços de terceiros fora do nosso controle.',
          'O conteúdo das mensagens que você manda e as consequências de mandá-las.',
          'Dados apagados depois dos prazos de guarda destes termos e da política de privacidade.',
          'Lucros cessantes, perda de clientes ou de oportunidades, e outros danos indiretos.',
        ],
      },
      'Quando o Zapet tiver de indenizar, o valor fica limitado ao total que você pagou ao Zapet nos 12 meses anteriores ao fato.',
      'Esses limites não valem para dano causado com dolo e não tiram nenhum direito que a lei garante ao consumidor e que não possa ser afastado por contrato.',
      'Você responde pelos danos que o uso do Zapet em violação destes termos ou da lei causar ao Zapet ou a terceiros, incluindo as despesas de defesa.',
    ],
  },
  {
    id: 'mudancas',
    title: '16. Mudanças nestes termos',
    blocks: [
      'Quando estes termos mudarem, a versão e a data no topo da página mudam junto. Se a mudança for relevante, avisamos por e-mail pelo menos 15 dias antes de ela valer, e o painel pede que você aceite a nova versão. Se você não concordar, pode cancelar antes, sem multa.',
      'Mudanças pedidas por lei ou para corrigir um problema de segurança podem valer na hora.',
    ],
  },
  {
    id: 'geral',
    title: '17. Disposições gerais',
    blocks: [
      {
        list: [
          'Se uma cláusula destes termos for considerada inválida, as outras continuam valendo.',
          'Se deixarmos de exigir uma regra uma vez, isso não quer dizer que abrimos mão dela.',
          'Você não pode transferir esta conta ou este contrato a outra pessoa sem a nossa concordância. Podemos transferir o contrato a quem assumir o Zapet, com aviso a você.',
          'Os avisos do Zapet vão para o e-mail da sua conta.',
          'Estes termos seguem a lei brasileira. Fica eleito o foro da comarca de [REVISAR: comarca do foro], salvo quando a lei garantir a você, consumidor, o foro do seu domicílio.',
        ],
      },
      `Dúvidas sobre estes termos: ${CONTACT_EMAIL}.`,
    ],
  },
];

export const TERMS_DOCUMENT: LegalDocument = {
  id: 'terms',
  description:
    'O contrato de uso do Zapet: o que o serviço faz, o aviso sobre o WhatsApp não oficial, planos, trial, cobrança, cancelamento, uso aceitável e responsabilidades.',
  intro: TERMS_INTRO,
  sections: TERMS_SECTIONS,
};
