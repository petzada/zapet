// Páginas de erro (D-21). A lista de `code`, o status e o título vêm do catálogo de
// `@zapet/contracts`; aqui mora só a explicação de cada um. O `Record` abaixo não
// compila se um `code` do catálogo ficar sem guia, e o exemplo de resposta é montado
// pelo mesmo `buildProblem` que a API usa.
import { buildProblem, ERROR_CATALOG, ERROR_CODES, type ErrorCode } from '@zapet/contracts';
import { formatBRL, getPlan } from '@zapet/pricing';
import { errorPagePath } from './paths.ts';

export interface ErrorGuide {
  /** Uma frase: o que o erro quer dizer. Vira a descrição da página e a linha do índice. */
  readonly summary: string;
  readonly causes: readonly string[];
  readonly fixes: readonly string[];
  /** Resposta para "posso tentar de novo?". */
  readonly retry: string;
  /** Dados do exemplo de resposta; `type`, `title` e `status` saem do catálogo. */
  readonly example: {
    readonly detail: string;
    readonly instance: string;
    readonly hint?: string;
    readonly retry_after?: number;
  };
}

const EXAMPLE_REQUEST_ID = 'req_9fA3kQ2xLm8P';
const MESSAGES_PATH = '/v1/instances/inst_7Kx2/messages';

export const ERROR_GUIDES: Record<ErrorCode, ErrorGuide> = {
  invalid_request: {
    summary: 'A requisição chegou num formato que a API não consegue ler.',
    causes: [
      'O corpo não é um objeto JSON válido (faltou uma aspa, sobrou uma vírgula, veio texto puro).',
      'Faltou o header `Content-Type: application/json` num `POST`.',
    ],
    fixes: [
      'Envie `Content-Type: application/json`.',
      'Monte o corpo com `JSON.stringify(...)` em vez de escrever o JSON à mão.',
      'Leia o `detail` e o `hint` da resposta: eles dizem o que não foi entendido.',
    ],
    retry: 'Só depois de corrigir a requisição. Repetir igual devolve o mesmo erro.',
    example: {
      detail: 'O corpo da requisição precisa ser um objeto JSON.',
      instance: MESSAGES_PATH,
      hint: 'Envie `Content-Type: application/json`.',
    },
  },
  validation_failed: {
    summary: 'O JSON foi lido, mas algum campo tem valor fora do que a API aceita.',
    causes: [
      'Um campo obrigatório não veio, ou veio com o tipo errado.',
      'Um valor passou do limite (tamanho do nome, `limit` da lista, quantidade de keys).',
      'Dois parâmetros que não andam juntos vieram na mesma chamada, como `starting_after` e `ending_before`.',
      'A busca de mensagens (`q`) veio com menos de 3 ou mais de 100 caracteres.',
      'Você tentou ligar um agente sem número ou sem instruções, ou iniciar conversa com um agente desligado, guardado ou de teste.',
    ],
    fixes: [
      'Leia o `detail`: ele cita o campo e a regra que falhou.',
      'Siga o `hint`: ele traz um exemplo do valor certo.',
      'Confira o formato do campo na referência da API.',
    ],
    retry: 'Só depois de corrigir os dados. Repetir igual devolve o mesmo erro.',
    example: {
      detail: 'Use `starting_after` ou `ending_before`, não os dois juntos.',
      instance: '/v1/instances',
      hint: 'Para a próxima página, mande só `starting_after` com o id do último item.',
    },
  },
  invalid_phone: {
    summary: 'O número de telefone não foi entendido ou não tem WhatsApp.',
    causes: [
      'O campo `to` está num formato ambíguo, sem DDD ou com dígitos a menos.',
      'O número existe, mas não tem conta no WhatsApp.',
      'No pareamento por código, o `phone` não está no formato E.164 (com `+` e DDI).',
    ],
    fixes: [
      'Envie o número com DDD, ex.: `(11) 99999-0000`, ou completo com `+` e DDI, ex.: `+5511999990000`.',
      'Para número de fora do Brasil, mande sempre com `+` e o código do país.',
      'Peça para a pessoa conferir o número antes de salvar no seu app.',
    ],
    retry: 'Não com o mesmo número. Corrija o número e envie de novo.',
    example: {
      detail: 'O número informado não tem WhatsApp.',
      instance: MESSAGES_PATH,
      hint: 'Confira o número com a pessoa. Envie com DDD, ex.: "(11) 99999-0000".',
    },
  },
  idempotency_key_reused: {
    summary: 'A mesma `Idempotency-Key` foi usada com um corpo diferente.',
    causes: [
      'O seu app reaproveitou a `Idempotency-Key` de outra mensagem.',
      'A key é fixa no código (por exemplo, o id do usuário) em vez de ser única por mensagem.',
    ],
    fixes: [
      'Gere uma `Idempotency-Key` nova (um UUID serve) para cada mensagem diferente.',
      'Reuse a mesma key só para repetir exatamente a mesma requisição, depois de um timeout ou de um `503`.',
    ],
    retry:
      'Sim, com uma `Idempotency-Key` nova. A key antiga continua presa ao primeiro corpo por 24 h.',
    example: {
      detail: 'Esta Idempotency-Key já foi usada com outro corpo nas últimas 24 h.',
      instance: MESSAGES_PATH,
      hint: 'Gere uma key nova para cada mensagem diferente e reuse a mesma só ao repetir a mesma requisição.',
    },
  },
  invalid_api_key: {
    summary: 'A key não foi enviada, não existe ou foi revogada.',
    causes: [
      'Faltou o header `Authorization: Bearer ...`.',
      'A key foi copiada pela metade ou com espaço sobrando.',
      'A key foi revogada no painel.',
      'A variável de ambiente com a key não está definida onde o código roda.',
    ],
    fixes: [
      'Envie `Authorization: Bearer zp_test_...` (sandbox) ou `Bearer zp_live_...` (produção).',
      'Copie a key de novo no painel, em API keys. Se ela foi revogada, crie outra.',
      'Confira se a variável `ZAPET_API_KEY` existe no servidor ou na Edge Function que faz a chamada.',
    ],
    retry: 'Só depois de trocar a key. Repetir com a mesma devolve o mesmo erro.',
    example: {
      detail: 'A key não foi enviada, não existe ou foi revogada.',
      instance: MESSAGES_PATH,
      hint: 'Envie `Authorization: Bearer zp_test_...` com uma key ativa do painel, em API keys.',
    },
  },
  payment_required: {
    summary: 'A ação exige um plano ativo ou uma cobrança em dia.',
    causes: [
      'Você tentou criar ou conectar uma instância de produção sem plano ativo.',
      'A cobrança da conta está pendente.',
    ],
    fixes: [
      'Assine um plano ou regularize a cobrança no painel.',
      'Para testar de graça, use uma key `zp_test_`: a instância de teste conecta na hora.',
    ],
    retry: 'Depois de resolver a cobrança no painel. O sandbox segue funcionando enquanto isso.',
    example: {
      detail: 'Instância de produção exige um plano ativo.',
      instance: '/v1/instances',
      hint: 'Para testar de graça, use uma key zp_test_: a instância de teste conecta na hora.',
    },
  },
  quota_exceeded: {
    summary: 'A conta já usa todas as instâncias de produção que o plano inclui.',
    causes: [
      'Você tentou criar uma instância de produção acima da franquia do plano.',
      'A conta chegou ao teto de instâncias extras liberadas sem análise.',
    ],
    fixes: [
      'Confirme a instância extra no painel, em Instâncias. Pela API, nenhuma instância é criada acima da franquia.',
      'Exclua uma instância que não está em uso.',
      'Se precisa de mais extras, fale com o suporte pelo painel.',
    ],
    retry: 'Depois de liberar uma vaga ou confirmar a extra no painel.',
    example: {
      detail: 'O plano inclui 1 instância de produção e a conta já usa 1.',
      instance: '/v1/instances',
      hint: 'Confirme a instância extra no painel, em Instâncias. Pela API, nenhuma instância é criada acima da franquia.',
    },
  },
  account_suspended: {
    summary: 'A conta está suspensa e a produção está parada.',
    causes: [
      'Uma cobrança ficou em aberto além do prazo.',
      'A conta foi pausada para revisão pela proteção automática da plataforma.',
      'A conta foi suspensa por descumprir os termos de uso.',
    ],
    fixes: [
      'Fale com o suporte pelo painel e mande o `request_id`: a equipe revisa a conta e libera o envio.',
      'Se houver cobrança em aberto, a faixa no topo do painel mostra o que está pendente.',
    ],
    retry:
      'Depois que o suporte liberar a conta. O sandbox (keys `zp_test_`) segue funcionando enquanto isso.',
    example: {
      detail: 'A conta está suspensa: o envio por instâncias de produção está parado.',
      instance: '/v1/instances/inst_01JDZ8Q5W7Y3K2N4M6P8R0T2V4/messages',
      hint: 'Fale com o suporte pelo painel para revisar a conta. Keys de teste continuam funcionando.',
    },
  },
  browser_requests_blocked: {
    summary: 'A chamada saiu do navegador, e a key nunca pode ficar no navegador.',
    causes: [
      'O `fetch` para a API do Zapet está no código do front-end (React, Vue, HTML).',
      'A key está numa variável pública, como `VITE_...` ou `NEXT_PUBLIC_...`.',
    ],
    fixes: [
      'Mova a chamada para o servidor: uma Edge Function do Supabase, uma rota de API do Next.js ou o seu backend.',
      'Guarde a key numa variável secreta do servidor, sem prefixo público.',
      'O `hint` da resposta traz um prompt pronto: cole na sua ferramenta de IA para ela mover a chamada.',
      'Se a key já foi para o navegador, revogue no painel e crie outra.',
    ],
    retry:
      'Do navegador, nunca: a resposta é sempre esta, com key de teste ou de produção. Do servidor, sim.',
    example: {
      detail:
        'Chamadas à API do Zapet vindas do navegador são bloqueadas: a API key ficaria exposta no código do site.',
      instance: MESSAGES_PATH,
      hint: 'Mova a chamada para o servidor. Prompt para a sua IA: "Tire a chamada à API do Zapet do código do navegador. Crie uma Edge Function (ou rota de servidor) que chame a API do Zapet com o header Authorization: Bearer lido do secret ZAPET_API_KEY, e faça o front chamar essa função no lugar da API do Zapet."',
    },
  },
  not_found: {
    summary: 'A rota ou o recurso não existe para esta key.',
    causes: [
      'O caminho ou o método HTTP está errado.',
      'O id (`inst_...`, por exemplo) foi digitado errado ou o recurso foi excluído.',
      'O recurso é de outro projeto: cada key alcança só o projeto dela.',
      'Rotas de grupo e comunidade numa instância de teste, ou numa conta em que os grupos ainda não foram liberados.',
    ],
    fixes: [
      'Confira o método e o caminho na referência da API.',
      'Confira o id no painel ou liste os recursos com `GET /v1/instances`.',
      'Use a key do projeto onde o recurso foi criado.',
    ],
    retry: 'Só depois de corrigir o caminho, o id ou a key.',
    example: {
      detail: 'O recurso não existe no projeto desta key.',
      instance: '/v1/instances/inst_0000',
      hint: 'Cada key alcança só o projeto dela. Use a key do projeto certo.',
    },
  },
  instance_disconnected: {
    summary: 'O WhatsApp desta instância não está conectado.',
    causes: [
      'A instância ainda não foi conectada (ninguém leu o QR nem digitou o código).',
      'Alguém desconectou o aparelho pelo celular, em Dispositivos conectados.',
      'O celular ficou muitos dias sem abrir o WhatsApp e a sessão caiu.',
    ],
    fixes: [
      'Chame `POST /v1/instances/{instance_id}/connect` e mostre o QR ou o link de conexão para o dono do número.',
      'Ouça o evento `instance.disconnected` no webhook para avisar o dono do número na hora.',
      'No sandbox, envie para um número que não termine em `0409`: esse final simula este erro.',
    ],
    retry:
      'Depois de reconectar. A mensagem recusada não fica guardada: envie de novo com a instância conectada.',
    example: {
      detail: 'A instância não está conectada.',
      instance: MESSAGES_PATH,
      hint: 'Conecte de novo com POST /v1/instances/{instance_id}/connect.',
    },
  },
  instance_mode_mismatch: {
    summary: 'A instância é de um modo (teste ou produção) e a key é do outro.',
    causes: [
      'A key `zp_test_` foi usada com uma instância de produção, ou a `zp_live_` com uma de teste.',
      'O app foi para produção com a key nova, mas o `ZAPET_INSTANCE_ID` ainda é o da instância de teste.',
    ],
    fixes: [
      'Use key e instância do mesmo modo: `zp_test_` com instância de teste, `zp_live_` com instância de produção.',
      'Troque `ZAPET_API_KEY` e `ZAPET_INSTANCE_ID` juntos ao ir para produção.',
    ],
    retry: 'Só depois de alinhar a key e a instância.',
    example: {
      detail: 'A instância inst_7Kx2 é de teste e a key é de produção (zp_live_).',
      instance: MESSAGES_PATH,
      hint: 'Use uma key zp_test_ com esta instância, ou troque ZAPET_INSTANCE_ID pelo id de uma instância de produção.',
    },
  },
  rate_limited: {
    summary: 'Chegaram requisições demais em pouco tempo.',
    causes: [
      'O app disparou muitas chamadas de uma vez, como um laço de envio sem pausa.',
      'Várias cópias do mesmo código estão rodando ao mesmo tempo.',
      'A conta usou todos os testes de agente no sandbox do mês (`test_agent` do MCP): o teto volta no dia 1.',
    ],
    fixes: [
      'Espere os segundos do `retry_after` (o header `Retry-After` traz o mesmo valor) e tente de novo.',
      'Espace os envios em vez de mandar tudo de uma vez.',
      'Acompanhe os headers `RateLimit-Limit`, `RateLimit-Remaining` e `RateLimit-Reset` das respostas.',
    ],
    retry:
      'Sim, depois do tempo do `retry_after`. Em `POST`, repita com a mesma `Idempotency-Key`.',
    example: {
      detail: 'Muitas requisições para esta instância em pouco tempo.',
      instance: MESSAGES_PATH,
      hint: 'Espere o tempo do Retry-After e tente de novo.',
      retry_after: 30,
    },
  },
  internal_error: {
    summary: 'Algo falhou do lado do Zapet. Não é o seu código.',
    causes: ['Um erro inesperado no servidor do Zapet.'],
    fixes: [
      'Tente de novo em alguns segundos.',
      'Se repetir, fale com o suporte pelo painel e mande o `request_id` da resposta.',
    ],
    retry:
      'Sim. Em `POST`, repita com a mesma `Idempotency-Key`: se o primeiro envio tiver saído, a mensagem não vai em dobro.',
    example: {
      detail: 'Algo falhou do nosso lado ao processar a requisição.',
      instance: MESSAGES_PATH,
      hint: 'Tente de novo em instantes. Se repetir, mande o request_id ao suporte.',
    },
  },
  provider_unavailable: {
    summary: 'O fornecedor do WhatsApp está instável. Não é o seu código.',
    causes: [
      'O serviço que liga o Zapet ao WhatsApp não respondeu.',
      'A instância ainda está sendo criada no WhatsApp de produção.',
      'A execução do agente de IA (gatilho ou `test_agent` do MCP) ainda não foi liberada para a sua conta: ela chega conta a conta.',
    ],
    fixes: [
      'Espere os segundos do `retry_after` e tente de novo.',
      'Se houver um incidente, o aviso aparece no topo do painel.',
      'Se durar mais que alguns minutos, fale com o suporte e mande o `request_id`.',
    ],
    retry:
      'Sim, depois do tempo do `retry_after`. O estado do envio é desconhecido: repita com a mesma `Idempotency-Key` para não mandar em dobro.',
    example: {
      detail: 'O WhatsApp de produção não respondeu.',
      instance: MESSAGES_PATH,
      hint: 'Tente de novo em instantes. Se repetir, mande o request_id ao suporte.',
      retry_after: 30,
    },
  },
  connect_link_expired: {
    summary: 'O link de conexão passou das 24 horas de validade ou já foi usado para conectar.',
    causes: [
      'O link foi gerado há mais de 24 horas.',
      'O link já conectou um WhatsApp: cada link vale uma conexão.',
    ],
    fixes: [
      'Gere um link novo no painel, na instância, em "Link de conexão".',
      'Mande o link novo para quem tem o celular do número.',
    ],
    retry: 'Não com o mesmo link. Um link novo funciona na hora.',
    example: {
      detail: 'Este link de conexão expirou.',
      instance: '/connect/q8Lm2vT9',
      hint: 'Peça um link novo para quem te enviou este.',
    },
  },
  connect_link_revoked: {
    summary: 'Quem gerou o link de conexão cancelou o link, ou gerou outro no lugar dele.',
    causes: [
      'O link foi cancelado no painel.',
      'Um link novo foi gerado para a mesma instância: o anterior para de funcionar na hora.',
    ],
    fixes: [
      'Use o link mais recente da instância.',
      'Se não tiver, gere um link novo no painel e mande para quem vai conectar.',
    ],
    retry: 'Não com o mesmo link. Um link novo funciona na hora.',
    example: {
      detail: 'Este link de conexão foi cancelado.',
      instance: '/connect/q8Lm2vT9',
      hint: 'Peça um link novo para quem te enviou este.',
    },
  },
  plan_upgrade_required: {
    summary: 'O que você pediu é de um plano acima do da sua conta.',
    causes: [
      'Você tentou criar ou ligar um agente de IA no plano API, que não tem agente.',
      'No Agentes 1, você tentou pôr um segundo agente no mesmo número, dividir o número por horário ou assunto, ou ligar uma ferramenta de integração.',
      'O gatilho (`POST /v1/agents/{agent_id}/start`) pediu um contato novo depois que a franquia de clientes atendidos do mês e a tolerância acabaram.',
    ],
    fixes: [
      'Mude de plano no painel, em Plano. O `hint` da resposta diz qual plano libera o recurso.',
      'Sem mudar de plano, ajuste o pedido ao que o seu plano tem (ex.: um agente por número no Agentes 1).',
      'Franquia esgotada: o agente volta a atender contatos novos no mês seguinte ou depois do upgrade. O número, a API e o MCP seguem funcionando.',
    ],
    retry: 'Depois de mudar de plano (ou, na franquia, no mês seguinte), a mesma chamada funciona.',
    example: {
      detail: 'O plano API não tem agente de IA.',
      instance: '/v1/agents',
      hint: `Mude para um plano Agentes no painel, em Plano: a partir de ${formatBRL(getPlan('agents_1').monthlyCents)}/mês com 1 número. Os agentes guardados voltam desligados.`,
    },
  },
  permission_denied: {
    summary: 'O seu papel no time não permite esta ação no painel.',
    causes: [
      'Você entrou como membro de um time e tentou mudar algo (criar, editar ou apagar). O papel membro só consulta.',
      'Você é administrador e tentou mexer em quem é dono, ou convidar outro administrador. Só o dono faz isso.',
    ],
    fixes: [
      'Peça a quem é dono ou administrador da conta para fazer a mudança.',
      'Ou peça um papel com mais permissões, em Time e marca, no painel.',
    ],
    retry: 'Não com o mesmo papel. Depois que o dono mudar o seu papel, a mesma ação funciona.',
    example: {
      detail: 'O seu papel no time (membro) só consulta: não muda nada na conta.',
      instance: '/dashboard/keys',
      hint: 'Peça a quem é dono ou administrador da conta para fazer esta mudança.',
    },
  },
};

/** O problem+json de exemplo de um `code`, igual ao que a API devolve. */
export function errorExample(code: ErrorCode): string {
  const { example } = ERROR_GUIDES[code];
  const problem = buildProblem({
    code,
    detail: example.detail,
    instance: example.instance,
    request_id: EXAMPLE_REQUEST_ID,
    ...(example.hint !== undefined && { hint: example.hint }),
    ...(example.retry_after !== undefined && { retry_after: example.retry_after }),
  });
  return JSON.stringify(problem, null, 2);
}

const bullets = (items: readonly string[]) => items.map((item) => `- ${item}`).join('\n');
const steps = (items: readonly string[]) =>
  items.map((item, index) => `${index + 1}. ${item}`).join('\n');

/** Título da página de um `code`: o próprio `code`, que é o que a pessoa copia e busca. */
export function errorPageTitle(code: ErrorCode): string {
  return code;
}

/** Descrição da página: status, título do catálogo e o resumo. */
export function errorPageDescription(code: ErrorCode): string {
  const entry = ERROR_CATALOG[code];
  return `${entry.status} · ${entry.title}. ${ERROR_GUIDES[code].summary}`;
}

/** Corpo em Markdown da página de um `code`. */
export function errorPageMarkdown(code: ErrorCode): string {
  const entry = ERROR_CATALOG[code];
  const guide = ERROR_GUIDES[code];
  return [
    // O resumo já é a descrição da página (logo abaixo do título e no `llms-full.txt`).
    `**Status HTTP:** \`${entry.status}\` · **code:** \`${code}\` · **title:** ${entry.title}`,
    '## Por que acontece',
    bullets(guide.causes),
    '## Como resolver',
    steps(guide.fixes),
    '## Posso tentar de novo?',
    guide.retry,
    '## Exemplo de resposta',
    `A resposta vem com \`Content-Type: application/problem+json\` e status \`${entry.status}\`.`,
    `\`\`\`json\n${errorExample(code)}\n\`\`\``,
    'No seu código, compare sempre o campo `code`. O `detail` e o `hint` são para ler, e o texto deles pode mudar.',
  ].join('\n\n');
}

export const ERRORS_INDEX_TITLE = 'Erros';
export const ERRORS_INDEX_DESCRIPTION =
  'Todo erro da API vem no mesmo formato, com um code fixo que o seu código pode tratar.';

/** Corpo em Markdown do índice: o formato do erro e a tabela do catálogo inteiro. */
export function errorsIndexMarkdown(): string {
  const rows = ERROR_CODES.map((code) => {
    const entry = ERROR_CATALOG[code];
    return `| [\`${code}\`](${errorPagePath(code)}) | \`${entry.status}\` | ${entry.title} | ${ERROR_GUIDES[code].summary} |`;
  });
  return [
    'Quando uma chamada falha, a API responde com `Content-Type: application/problem+json` (o formato da RFC 9457) e sempre com os mesmos campos.',
    '## Campos do erro',
    [
      '| Campo | O que traz |',
      '| --- | --- |',
      '| `type` | Link da página deste erro nesta documentação. |',
      '| `title` | Resumo curto, em português. Igual para todo erro com o mesmo `code`. |',
      '| `status` | O mesmo status HTTP da resposta. |',
      '| `detail` | O que aconteceu nesta chamada, em português. |',
      '| `instance` | O caminho da requisição que falhou. |',
      '| `code` | O identificador fixo do erro, em inglês. É por ele que o seu código decide o que fazer. |',
      '| `hint` | O que fazer em seguida. Nem todo erro traz. |',
      '| `retry_after` | Segundos para esperar antes de tentar de novo. Vem junto do header `Retry-After`. |',
      '| `request_id` | Id da requisição. Mande ao suporte se precisar de ajuda. |',
    ].join('\n'),
    '## Como tratar',
    steps([
      'Compare o campo `code`, nunca o texto do `detail` ou do `hint`.',
      'Mostre o `hint` para quem está desenvolvendo: ele diz o próximo passo.',
      'Se vier `retry_after`, espere esses segundos e repita. Em `POST`, repita com a mesma `Idempotency-Key`.',
      'Guarde o `request_id` no seu log. Ele não contém dado da mensagem.',
    ]),
    '## Catálogo',
    `O catálogo é fechado: a API só usa os ${ERROR_CODES.length} valores abaixo. Um \`code\` novo pode entrar com o tempo, então trate um valor desconhecido pelo \`status\`.`,
    ['| code | Status | Título | Quando acontece |', '| --- | --- | --- | --- |', ...rows].join(
      '\n',
    ),
  ].join('\n\n');
}
