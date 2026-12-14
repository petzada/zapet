// Acordo de tratamento de dados (DPA) do Zapet (F4-09; D-61, D-63, D-112). O cliente é o
// controlador das mensagens, mídias e contatos dos números que conecta; o Zapet é operador. Texto
// redigido a partir da SPEC, de fornecedores/*.md e de modelos de DPA sob a LGPD, para o fundador
// revisar no PR. Onde falta um dado que só o fundador tem, o texto leva `[REVISAR: ...]`.
//
// Coerente com a política de privacidade: mesmos fornecedores, prazos e marcadores pendentes.
// A versão mora em `@zapet/contracts` (`LEGAL_DOCUMENTS.dpa`).

import { type Block, docLink, type LegalDocument, type Section } from './document.ts';

const DPO_EMAIL = '[REVISAR: e-mail do encarregado]';

export const DPA_INTRO: readonly Block[] = [
  [
    'Este acordo diz como o Zapet trata os dados pessoais que passam pelos números que você conecta: mensagens, mídias e contatos. Ele faz parte dos ',
    docLink('terms', 'termos de uso'),
    ' e é aceito junto com eles. Em assunto de dados pessoais, se houver conflito, vale este acordo.',
  ],
  [
    'Os dados sobre você, cliente do Zapet (cadastro, uso e pagamento), não entram aqui: para eles o Zapet é controlador, e quem explica é a ',
    docLink('privacy', 'política de privacidade'),
    '.',
  ],
];

export const DPA_SECTIONS: readonly Section[] = [
  {
    id: 'papeis',
    title: '1. Quem é quem',
    blocks: [
      {
        list: [
          'Controlador: você, cliente do Zapet. Você decide para que e como os dados das suas conversas são tratados.',
          'Operador: o Zapet, identificado nos termos de uso. Tratamos esses dados em seu nome, só para entregar o serviço.',
          'Suboperadores: os fornecedores que o Zapet usa para operar o serviço, listados na seção 8.',
        ],
      },
      'Este acordo segue a Lei Geral de Proteção de Dados (LGPD, Lei 13.709/2018). Dado pessoal, titular, tratamento, controlador, operador, incidente de segurança e ANPD têm o sentido dado por ela.',
    ],
  },
  {
    id: 'tratamento',
    title: '2. O que tratamos em seu nome',
    blocks: [
      {
        table: {
          head: ['Item', 'Descrição'],
          rows: [
            [
              'Titulares',
              'As pessoas e os grupos que conversam com os números conectados às suas instâncias, e o dono de cada número conectado',
            ],
            [
              'Dados',
              'Número conectado; mensagens enviadas e recebidas (texto, mídias, localização, contatos compartilhados, reações, edições e exclusões); chats; contatos (nome, telefone e, quando você pede pela API, a foto de perfil); status de entrega e leitura; eventos de webhook',
            ],
            [
              'Dados sensíveis',
              'O Zapet não pede nem procura dados sensíveis, mas eles podem aparecer no conteúdo das mensagens. É você quem decide se o seu uso envolve esse tipo de dado (veja a seção 3)',
            ],
            [
              'Finalidade',
              'Entregar o serviço: conectar números, enviar e receber mensagens, guardar a Inbox para você listar pela API, entregar eventos no seu webhook e manter o registro de entregas',
            ],
            [
              'Operações',
              'Receber, transmitir, armazenar, organizar, consultar, exportar e eliminar',
            ],
            ['Duração', 'Enquanto a sua conta existir, dentro dos prazos de guarda da seção 12'],
          ],
        },
      },
      'Instâncias do modo teste são simuladas e não passam pelo WhatsApp. A primeira mensagem real do modo teste vai só para o WhatsApp que você confirmou no cadastro.',
    ],
  },
  {
    id: 'controlador',
    title: '3. O que cabe a você',
    blocks: [
      {
        list: [
          'Ter base legal para tratar os dados das suas conversas e para contatar cada pessoa.',
          'Informar as pessoas com quem conversa sobre o tratamento, inclusive que usa um fornecedor como o Zapet.',
          'Atender os pedidos dos titulares. O Zapet dá as ferramentas para isso (seção 10).',
          'Não mandar pelo Zapet dados sensíveis ou de crianças e adolescentes sem a base legal e os cuidados que a LGPD exige. Se o seu uso envolve dados de saúde, jurídicos ou parecidos, considere ligar o modo só relay, em que nada é guardado.',
          'Dar instruções que estejam de acordo com a lei.',
        ],
      },
    ],
  },
  {
    id: 'instrucoes',
    title: '4. Suas instruções',
    blocks: [
      'O Zapet trata os dados só conforme as suas instruções. As instruções são os termos de uso, este acordo, as configurações que você escolhe no painel e as chamadas que você faz à API. Se acharmos que uma instrução viola a LGPD, avisamos você.',
      'O Zapet não usa os dados das suas conversas para fins próprios:',
      {
        list: [
          'Não vende nem compartilha esses dados, fora dos suboperadores da seção 8.',
          'Não usa o conteúdo das mensagens para treinar modelos de inteligência artificial, para publicidade ou para criar perfis.',
          'O conteúdo das mensagens nunca vai para registros de erro, para o Sentry nem para o agente de suporte.',
        ],
      },
      'Se uma lei ou uma ordem de autoridade obrigar o Zapet a tratar ou entregar esses dados, avisamos você antes, salvo quando a própria lei ou a ordem proibir o aviso.',
    ],
  },
  {
    id: 'sigilo',
    title: '5. Sigilo',
    blocks: [
      'Só têm acesso aos sistemas pessoas autorizadas, obrigadas a manter sigilo. As ferramentas internas do Zapet mostram a sua conta sem o conteúdo das mensagens, e cada ação feita nelas fica registrada.',
    ],
  },
  {
    id: 'seguranca',
    title: '6. Segurança',
    blocks: [
      'Adotamos medidas técnicas e administrativas para proteger os dados (art. 46 da LGPD), entre elas:',
      {
        list: [
          'Conexões cifradas (TLS) em tudo e dados cifrados quando guardados.',
          'Cada conta isolada das outras na aplicação e, de novo, no banco de dados.',
          'Banco de dados hospedado no Brasil.',
          'Chaves de API guardadas só como hash. Webhooks assinados (HMAC-SHA256), com proteção contra reenvio.',
          'Acesso interno restrito, sem acesso ao conteúdo das mensagens, e com as ações registradas.',
          'Arquivos de mídia servidos por links temporários.',
        ],
      },
    ],
  },
  {
    id: 'apoio',
    title: '7. Apoio ao controlador',
    blocks: [
      'Ajudamos você a cumprir a LGPD no que depender do Zapet: respondemos perguntas sobre como o serviço trata os dados, damos as informações de que você precisar para um relatório de impacto e apoiamos a sua resposta à ANPD.',
      'Para mostrar que cumprimos este acordo, mandamos, a seu pedido, as informações e a documentação necessárias, até uma vez por ano, ou a qualquer tempo depois de um incidente ou de um pedido da ANPD. Por enquanto não fazemos auditoria presencial.',
    ],
  },
  {
    id: 'suboperadores',
    title: '8. Suboperadores',
    blocks: [
      'Você autoriza o Zapet a usar os fornecedores abaixo. Cada um recebe só o necessário para a sua parte do serviço, com obrigações de proteção de dados equivalentes às deste acordo, e o Zapet responde por eles perante você.',
      {
        table: {
          head: ['Fornecedor', 'Para quê', 'Dados das suas conversas', 'Onde'],
          rows: [
            [
              'WhatsMiau',
              'Infraestrutura de conexão com o WhatsApp',
              'Número conectado, mensagens, mídias e contatos das instâncias',
              '[REVISAR: país onde o WhatsMiau trata os dados]',
            ],
            [
              'Cloudflare',
              'Hospedagem da API e do painel, filas, armazenamento de mídias e proteção contra ataques',
              'Mensagens e mídias em trânsito, mídias guardadas e eventos de webhook',
              'Rede global; empresa dos EUA',
            ],
            [
              'Neon',
              'Banco de dados',
              'Inbox (mensagens, chats e contatos) e registro de entregas de webhook',
              'Brasil (AWS São Paulo)',
            ],
            [
              'Sentry',
              'Registro de erros técnicos',
              'Só identificadores técnicos (da requisição, da conta e da instância). Nenhum conteúdo de mensagem',
              'EUA',
            ],
            [
              'Anthropic',
              'Modelo de inteligência artificial do agente de suporte',
              'Só dados técnicos da conta (status das instâncias e entregas). Nenhum conteúdo de mensagem',
              'EUA',
            ],
            [
              'MillionSend',
              'Envio dos e-mails do Zapet para você',
              'Nenhum: os e-mails avisam sobre a conta, sem dados das conversas',
              'EUA',
            ],
            [
              'AbacatePay',
              'Pagamento por cartão',
              'Nenhum: recebe só os seus dados de pagamento, como explica a política de privacidade',
              'Brasil',
            ],
            [
              'Woovi',
              'Pix Automático e Pix avulso',
              'Nenhum: recebe só os seus dados de pagamento, como explica a política de privacidade',
              'Brasil',
            ],
          ],
        },
      },
      'Antes de incluir ou trocar um suboperador que receba dados das suas conversas, avisamos por e-mail com pelo menos 30 dias de antecedência. Se você tiver um motivo razoável ligado à proteção de dados para não aceitar, fale com a gente nesse prazo. Se não chegarmos a uma solução, você pode cancelar sem multa e recebe de volta o valor proporcional aos dias já pagos e não usados.',
    ],
  },
  {
    id: 'transferencia',
    title: '9. Transferência para fora do Brasil',
    blocks: [
      'Parte dos suboperadores é dos EUA ou opera em rede global, então alguns dados são tratados fora do Brasil. Essas transferências seguem o art. 33 da LGPD, com base em [REVISAR: mecanismo de transferência adotado, o mesmo da política de privacidade].',
    ],
  },
  {
    id: 'titulares',
    title: '10. Pedidos dos titulares',
    blocks: [
      'Você tem no painel e na API as ferramentas para atender quem conversa com os seus números:',
      {
        list: [
          'Apagar todos os dados de um contato.',
          'Exportar os dados de um contato, em JSON ou CSV.',
          'Ligar o modo só relay numa instância: nada é guardado, as mensagens só passam para o seu webhook, e o registro de entregas esconde o conteúdo depois da entrega. Ao ligar, você escolhe se o que já está guardado expira no prazo normal ou é apagado na hora.',
        ],
      },
      'Se um titular pedir algo direto ao Zapet sobre os dados das suas conversas, repassamos o pedido a você em até 5 dias úteis e não respondemos no seu lugar, salvo se você pedir.',
    ],
  },
  {
    id: 'incidentes',
    title: '11. Incidentes de segurança',
    blocks: [
      'Se confirmarmos um incidente de segurança que afete dados das suas conversas, avisamos você por e-mail em até 48 horas depois da confirmação, com o que soubermos até ali:',
      {
        list: [
          'O que aconteceu e quando.',
          'Que dados e quantos titulares podem ter sido afetados.',
          'Os riscos que vemos e o que já fizemos para conter e corrigir.',
          'Quem procurar no Zapet.',
        ],
      },
      'Completamos as informações à medida que a apuração avançar. Como controlador, é você quem decide se comunica a ANPD e os titulares (art. 48 da LGPD), e nós ajudamos com o que for preciso.',
    ],
  },
  {
    id: 'retencao',
    title: '12. Prazos de guarda e eliminação',
    blocks: [
      {
        table: {
          head: ['Dado', 'Prazo'],
          rows: [
            ['Mensagens e metadados da Inbox', '90 dias'],
            ['Mídia da Inbox', '30 dias'],
            ['Arquivos enviados pela API', '24 horas'],
            ['Registro de entregas de webhook', '30 dias'],
            ['Eventos de webhook pausados, à espera de reenvio', '72 horas'],
          ],
        },
      },
      'Quando a conta é cancelada ou fica sem pagamento, todos os dados das suas conversas são apagados 30 dias após o vencimento, com aviso por e-mail 5 dias antes. Até lá, você pode exportar a Inbox.',
      'Cópias de segurança do banco expiram sozinhas em até [REVISAR: prazo em que os backups do banco expiram]. Só guardamos algo por mais tempo quando a lei mandar, e só pelo tempo que ela mandar.',
    ],
  },
  {
    id: 'responsabilidade',
    title: '13. Responsabilidade e vigência',
    blocks: [
      'Cada parte responde pelos danos que causar por descumprir a LGPD ou este acordo, como dizem os arts. 42 a 45 da LGPD. Os limites de responsabilidade dos termos de uso valem também aqui, salvo naquilo que a lei não permite limitar.',
      'Este acordo vale enquanto o Zapet tratar dados das suas conversas. O sigilo e a eliminação continuam valendo depois do fim da conta.',
    ],
  },
  {
    id: 'contato',
    title: '14. Contato',
    blocks: [
      `Dúvidas sobre este acordo ou sobre o tratamento dos dados das suas conversas: ${DPO_EMAIL}, aos cuidados do encarregado de dados do Zapet.`,
    ],
  },
];

export const DPA_DOCUMENT: LegalDocument = {
  id: 'dpa',
  description:
    'Como o Zapet, como operador, trata as mensagens, mídias e contatos dos números que você conecta: instruções, segurança, suboperadores, incidentes e prazos de guarda pela LGPD.',
  intro: DPA_INTRO,
  sections: DPA_SECTIONS,
};
