// Política de privacidade do Zapet (F1-06, D-61, D-112). Texto redigido a partir da SPEC e de
// fornecedores/*.md, para o fundador revisar no PR. Onde falta um dado que só o fundador tem,
// o texto leva um marcador visível `[PREENCHER: ...]`; a página destaca o marcador e o teste
// lista todos eles, para nenhum ir ao ar esquecido.
//
// A versão muda por PR junto com o texto. A lista de espera e o cadastro gravam a versão
// aceita (D-60, D-93.16).
//
// Os endereços (site, painel, página de conexão) vêm do domínio de `site/config.ts`.

import { SITE } from '../site/config.ts';

/** Versão vigente da política (data do texto, no mesmo formato da versão dos termos). */
export const PRIVACY_POLICY_VERSION = '2026-12-10';

/** Data da versão, por extenso, para o topo da página. */
export const PRIVACY_POLICY_DATE_LABEL = '10 de dezembro de 2026';

/** Trecho de texto ou link. */
export type Inline = string | { readonly text: string; readonly href: string };

/** Parágrafo (texto ou trechos com link), lista, tabela ou subtítulo. */
export type Block =
  | string
  | readonly Inline[]
  | { readonly list: readonly (string | readonly Inline[])[] }
  | {
      readonly table: {
        readonly head: readonly string[];
        readonly rows: readonly (readonly string[])[];
      };
    }
  | { readonly h3: string };

export interface Section {
  /** Âncora do título (`#id`). */
  readonly id: string;
  readonly title: string;
  readonly blocks: readonly Block[];
}

/** Marcador de dado que só o fundador pode dar. */
export const PLACEHOLDER = /\[PREENCHER: [^\]]+\]/g;

const TURNSTILE_ADDENDUM = {
  text: 'Turnstile Privacy Addendum',
  href: 'https://www.cloudflare.com/turnstile-privacy-policy/',
} as const;

const ANPD = { text: 'gov.br/anpd', href: 'https://www.gov.br/anpd' } as const;

const DPO_EMAIL = '[PREENCHER: e-mail do encarregado]';

export const PRIVACY_INTRO: readonly Block[] = [
  'Esta política explica quais dados pessoais o Zapet trata, para quê, com quem compartilha, por quanto tempo guarda e como você exerce os seus direitos pela Lei Geral de Proteção de Dados (LGPD, Lei 13.709/2018).',
  'Hoje o Zapet está na fase de lista de espera. As partes sobre o site e a lista já valem agora. As partes sobre conta, painel, API, cobrança e suporte passam a valer quando você criar uma conta, no beta ou depois dele.',
];

export const PRIVACY_SECTIONS: readonly Section[] = [
  {
    id: 'quem-somos',
    title: '1. Quem somos e o que esta política cobre',
    blocks: [
      'O Zapet é uma API para apps mandarem e receberem mensagens no WhatsApp. Quem responde pelo tratamento dos seus dados é:',
      {
        list: [
          'Razão social: [PREENCHER: razão social]',
          'CNPJ: [PREENCHER: CNPJ]',
          'Endereço: [PREENCHER: endereço completo]',
          `Encarregado de dados (DPO): [PREENCHER: nome do encarregado], pelo e-mail ${DPO_EMAIL}`,
        ],
      },
      `Esta política vale para o site ${SITE.domain}, a lista de espera, o painel (app.${SITE.domain}), a API, a documentação, a página de conexão (conectar.${SITE.domain}), os e-mails que mandamos e o suporte.`,
      { h3: 'Os dois papéis do Zapet' },
      {
        list: [
          'Controlador: para os dados sobre você, que visita o site, entra na lista de espera ou tem uma conta. Nós decidimos como esses dados são usados, e esta política explica como.',
          'Operador: para as mensagens, os contatos e as mídias que passam pelos números que você conecta. Quem decide sobre esses dados é você, cliente do Zapet, e nós tratamos só para entregar o serviço, conforme os termos de uso e o anexo de tratamento de dados (DPA). A seção 4 explica o que fazemos com eles.',
        ],
      },
    ],
  },
  {
    id: 'dados',
    title: '2. Que dados tratamos e para quê',
    blocks: [
      { h3: 'Quando você visita o site' },
      {
        list: [
          'Métricas de visita pelo Cloudflare Web Analytics, que não usa cookies: página vista, site de origem, tipo de navegador e de dispositivo, país e tempo de carregamento. Vemos só números somados, nunca uma pessoa.',
          'Endereço IP e dados técnicos da conexão, tratados pela Cloudflare para entregar a página e proteger o site contra ataques.',
        ],
      },
      'Para quê: manter o site no ar, seguro e rápido, e saber quais páginas ajudam. Base legal: legítimo interesse (art. 7º, IX).',
      { h3: 'Quando você entra na lista de espera' },
      {
        list: [
          'Seu e-mail.',
          'O registro do seu aceite: data, hora e versão do texto que você aceitou.',
          'Sinais do navegador lidos pelo Cloudflare Turnstile, que separa pessoas de robôs sem pedir que você resolva um desafio (o desafio só aparece quando a verificação desconfia).',
        ],
      },
      'Para quê: confirmar a sua entrada, mandar novidades sobre o beta e o seu convite. Base legal: consentimento (art. 7º, I). Todo e-mail tem um link para sair da lista com 1 clique.',
      { h3: 'Quando você cria e usa uma conta' },
      {
        list: [
          'Nome e e-mail. Se você entrar com o Google, recebemos dele também a foto do perfil.',
          'Seu número de WhatsApp, confirmado por código, para avisos da conta e como proteção contra abuso.',
          'As respostas do primeiro acesso: o que você está construindo e com qual ferramenta.',
          'O registro do aceite dos termos de uso e desta política: data, hora e versão.',
          'Dados da sessão do painel: endereço IP, navegador e datas de acesso.',
          'Dados de uso do serviço: projetos, instâncias, número conectado em cada instância, chaves de API (guardadas só como hash, com o prefixo visível), endereços de webhook, registros técnicos das chamadas à API (identificador da requisição, rota, horário e resultado) e o registro de entregas de webhook.',
          'Marcos do seu começo no Zapet, como a criação da primeira instância de teste e o envio da primeira mensagem, com a hora de cada um.',
        ],
      },
      'Para quê: criar e manter a sua conta, entregar o serviço, mandar avisos sobre ele (como número desconectado ou webhook pausado), prevenir fraude e abuso, resolver erros e melhorar o produto. Bases legais: execução de contrato (art. 7º, V), legítimo interesse (art. 7º, IX) e exercício regular de direitos (art. 7º, VI), no caso dos registros de aceite.',
      { h3: 'Quando você paga' },
      {
        list: [
          'Nome, e-mail, CPF ou CNPJ e celular.',
          'No Pix Automático, também o CEP e o número do endereço (o resto do endereço vem do CEP).',
          'No cartão, o número, a validade e o código de segurança vão direto do seu navegador para o AbacatePay. O Zapet não recebe nem guarda o número do cartão: guarda só uma referência (token) para as próximas cobranças.',
          'Histórico de cobranças, reembolsos e notas fiscais.',
        ],
      },
      'Para quê: cobrar, reembolsar e emitir nota fiscal. Bases legais: execução de contrato (art. 7º, V) e cumprimento de obrigação legal (art. 7º, II), no caso dos dados fiscais.',
      { h3: 'Quando você fala com o suporte' },
      'O suporte é feito por um agente de inteligência artificial. Ele recebe o que você escreve e consulta dados técnicos da sua conta (status das instâncias, erros e entregas de webhook). Ele não tem acesso ao conteúdo das mensagens. Quando o agente não resolve, ele abre um chamado com o contexto da conversa, respondido por e-mail. Base legal: execução de contrato (art. 7º, V).',
      'Não vendemos dados pessoais. O site não usa cookies de publicidade nem pixels de rastreamento.',
    ],
  },
  {
    id: 'cookies',
    title: '3. Cookies e armazenamento no navegador',
    blocks: [
      {
        list: [
          'Site: nenhum cookie nosso. O Cloudflare Web Analytics funciona sem cookies.',
          'Painel: um cookie de sessão, necessário para manter você conectado, que vale até 30 dias. Quem começa o cadastro pelo Google recebe também um cookie que guarda o aceite dos termos por até 1 hora, até o login terminar.',
          'Preferência de tema: se você escolher tema claro ou escuro, a escolha fica guardada no seu navegador, não nos nossos servidores.',
          [
            'Formulários: o Cloudflare Turnstile trata os sinais descritos no ',
            TURNSTILE_ADDENDUM,
            ' da Cloudflare.',
          ],
        ],
      },
    ],
  },
  {
    id: 'mensagens',
    title: '4. Mensagens e contatos dos seus números',
    blocks: [
      'Quando você conecta um número ao Zapet, passam por nós as mensagens enviadas e recebidas, as mídias, os chats e os contatos (nome, telefone e, quando você pede pela API, a foto de perfil) de quem conversa com esse número. Aqui o Zapet é operador: trata esses dados só para entregar o serviço, conforme as suas instruções.',
      {
        list: [
          'Inbox: guardamos as mensagens para você listar pela API. Texto e metadados ficam 90 dias; mídia fica 30 dias. Depois disso, são apagados.',
          'Histórico: a Inbox começa quando o número é conectado. Não buscamos mensagens anteriores.',
          'Arquivos enviados pela API ficam 24 horas, só o tempo de entregar a mensagem.',
          'Modo só relay: você pode desligar a Inbox por instância. Aí nada é guardado; as mensagens só passam para o seu webhook, e o registro de entregas esconde o conteúdo depois da entrega.',
          'Apagar e exportar: você pode apagar ou exportar os dados de um contato a qualquer momento, para atender um pedido dele.',
          'O conteúdo das mensagens nunca vai para registros de erro nem para o agente de suporte.',
        ],
      },
      'Se você conversa com um número conectado ao Zapet e quer exercer seus direitos, fale com a empresa dona daquele número: é ela que decide sobre os seus dados. Se o pedido chegar a nós, repassamos para ela.',
    ],
  },
  {
    id: 'compartilhamento',
    title: '5. Com quem compartilhamos',
    blocks: [
      'Usamos fornecedores para operar o Zapet. Cada um recebe só o necessário para a sua parte do serviço:',
      {
        table: {
          head: ['Fornecedor', 'Para quê', 'Dados', 'Onde'],
          rows: [
            [
              'Cloudflare',
              'Hospedagem do site, da API e do painel, filas, armazenamento de arquivos, proteção contra ataques e robôs (Turnstile) e métricas do site (Web Analytics)',
              'Endereço IP, dados técnicos de acesso, dados da conta, mídias e arquivos',
              'Rede global; empresa dos EUA',
            ],
            [
              'Neon',
              'Banco de dados',
              'Dados da conta, de uso, de cobrança e da Inbox',
              'Brasil (AWS São Paulo)',
            ],
            [
              'WhatsMiau',
              'Infraestrutura de conexão com o WhatsApp',
              'Número conectado, mensagens, mídias e contatos das instâncias',
              '[PREENCHER: país onde o WhatsMiau trata os dados]',
            ],
            [
              'AbacatePay',
              'Pagamento por cartão',
              'Nome, e-mail, CPF ou CNPJ, celular e dados do cartão',
              'Brasil',
            ],
            [
              'Woovi',
              'Pix Automático e Pix avulso',
              'Nome, e-mail, CPF ou CNPJ, celular e endereço',
              'Brasil',
            ],
            [
              'MillionSend',
              'Envio de e-mails (confirmação, link de acesso e avisos)',
              'E-mail e conteúdo do e-mail',
              'EUA',
            ],
            [
              'Sentry',
              'Registro de erros técnicos',
              'Identificadores técnicos (da requisição, da conta e da instância), rota, método, resultado e navegador. Sem corpo da requisição, cookies ou conteúdo de mensagem',
              'EUA',
            ],
            [
              'Anthropic',
              'Modelo de inteligência artificial do agente de suporte',
              'O que você escreve ao suporte e dados técnicos da conta. Sem conteúdo de mensagem',
              'EUA',
            ],
          ],
        },
      },
      'Se você entrar com o Google, o Google confirma a sua identidade e nos passa nome, e-mail e foto do perfil, conforme a política de privacidade dele.',
      'Os e-mails do Zapet não rastreiam abertura nem clique.',
      'Também podemos compartilhar dados quando a lei ou uma ordem de autoridade exigir, ou para defender os direitos do Zapet em processo.',
    ],
  },
  {
    id: 'transferencia',
    title: '6. Transferência para fora do Brasil',
    blocks: [
      'Parte dos fornecedores acima é dos EUA ou opera em rede global (Cloudflare, MillionSend, Sentry, Anthropic e Google), então alguns dados são tratados fora do Brasil. Essas transferências seguem o art. 33 da LGPD, com base em [PREENCHER: mecanismo de transferência adotado, por exemplo cláusulas-padrão contratuais da ANPD].',
    ],
  },
  {
    id: 'retencao',
    title: '7. Por quanto tempo guardamos',
    blocks: [
      {
        table: {
          head: ['Dado', 'Prazo'],
          rows: [
            ['E-mail da lista de espera', 'Até você sair da lista ou pedir a exclusão'],
            [
              'Conta e dados de uso',
              'Enquanto a conta existir. Depois do cancelamento ou de uma fatura sem pagamento, tudo é apagado 30 dias após o vencimento, com aviso por e-mail 5 dias antes. Ficam só os registros que as linhas abaixo mandam guardar por mais tempo',
            ],
            ['Mensagens e metadados da Inbox', '90 dias'],
            ['Mídia da Inbox', '30 dias'],
            ['Arquivos enviados pela API', '24 horas'],
            ['Registro de entregas de webhook', '30 dias'],
            ['Sessão do painel', 'Até 30 dias'],
            ['Conversas com o suporte', '[PREENCHER: prazo de guarda das conversas de suporte]'],
            [
              'Registros de acesso (IP, data e hora)',
              '6 meses, como exige o Marco Civil da Internet (art. 15)',
            ],
            ['Cobranças e notas fiscais', 'Pelo prazo da legislação fiscal (em regra, 5 anos)'],
            [
              'Registros de aceite dos termos e desta política',
              'Enquanto puderem ser necessários para defender direitos em processo',
            ],
          ],
        },
      },
      'Enquanto a conta existir, você pode exportar a Inbox a qualquer momento.',
    ],
  },
  {
    id: 'seguranca',
    title: '8. Como protegemos os dados',
    blocks: [
      {
        list: [
          'Conexões cifradas (TLS) em tudo e dados cifrados quando guardados.',
          'Cada conta é isolada das outras na aplicação e, de novo, no banco de dados.',
          'Chaves de API guardadas só como hash; tokens de login do Google guardados cifrados.',
          'Acesso interno restrito, sem acesso ao conteúdo das mensagens, e com as ações registradas.',
        ],
      },
      'Se acontecer um incidente de segurança que possa trazer risco ou dano relevante a você, avisamos você e a Autoridade Nacional de Proteção de Dados (ANPD), como manda o art. 48 da LGPD.',
    ],
  },
  {
    id: 'direitos',
    title: '9. Seus direitos',
    blocks: [
      'Pela LGPD (art. 18), você pode pedir:',
      {
        list: [
          'Confirmação de que tratamos dados seus, e acesso a eles.',
          'Correção de dados incompletos, errados ou desatualizados.',
          'Anonimização, bloqueio ou eliminação de dados desnecessários, excessivos ou tratados fora da lei.',
          'Portabilidade dos dados para outro fornecedor.',
          'Eliminação dos dados tratados com o seu consentimento.',
          'Informação sobre com quem compartilhamos seus dados.',
          'Informação sobre a possibilidade de não dar o consentimento, e o que acontece se não der.',
          'Revogação do consentimento, a qualquer momento.',
          'Oposição a um tratamento feito sem consentimento, se ele não cumprir a lei.',
        ],
      },
      `Para pedir, escreva para ${DPO_EMAIL}. Podemos pedir uma confirmação de que o pedido é seu antes de responder. Respondemos em até 15 dias (art. 19).`,
      ['Se não ficar satisfeito com a resposta, você pode reclamar na ANPD, em ', ANPD, '.'],
    ],
  },
  {
    id: 'automatizadas',
    title: '10. Decisões automatizadas',
    blocks: [
      'Algumas decisões seguem regras automáticas: o agente de suporte confere se um pedido de reembolso cabe no prazo, e sinais de envio em massa ou de abuso geram alertas que podem levar à pausa da conta. Você pode pedir a revisão de qualquer decisão tomada só com base em tratamento automatizado que afete os seus interesses (art. 20), pelo e-mail do encarregado.',
    ],
  },
  {
    id: 'menores',
    title: '11. Menores de idade',
    blocks: [
      'O Zapet é feito para pessoas com 18 anos ou mais e para empresas. Não coletamos de propósito dados de menores de idade.',
    ],
  },
  {
    id: 'mudancas',
    title: '12. Mudanças nesta política',
    blocks: [
      'Quando esta política mudar, a versão e a data no topo da página mudam junto. Se a mudança for relevante, avisamos por e-mail antes de ela valer e, quando a lei exigir, pedimos um novo aceite.',
    ],
  },
  {
    id: 'contato',
    title: '13. Contato',
    blocks: [
      `Dúvidas sobre esta política ou sobre os seus dados: ${DPO_EMAIL}, aos cuidados de [PREENCHER: nome do encarregado].`,
    ],
  },
];

/** Todos os textos da política, na ordem, para busca e testes. */
export function privacyText(): string {
  const parts: string[] = [];
  const inline = (item: Inline) => (typeof item === 'string' ? item : item.text);
  const paragraph = (value: string | readonly Inline[]) =>
    typeof value === 'string' ? value : value.map(inline).join('');
  const block = (value: Block) => {
    if (typeof value === 'string' || Array.isArray(value)) {
      parts.push(paragraph(value as string | readonly Inline[]));
    } else if ('list' in value) {
      for (const item of value.list) parts.push(paragraph(item));
    } else if ('table' in value) {
      parts.push(value.table.head.join(' '));
      for (const row of value.table.rows) parts.push(row.join(' '));
    } else if ('h3' in value) {
      parts.push(value.h3);
    }
  };
  for (const item of PRIVACY_INTRO) block(item);
  for (const section of PRIVACY_SECTIONS) {
    parts.push(section.title);
    for (const item of section.blocks) block(item);
  }
  return parts.join('\n');
}

/** Marcadores `[PREENCHER: ...]` ainda no texto, sem repetição, na ordem em que aparecem. */
export function pendingFields(): string[] {
  return [...new Set(privacyText().match(PLACEHOLDER) ?? [])];
}
