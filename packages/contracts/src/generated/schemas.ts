// ARQUIVO GERADO por scripts/generate.ts a partir de openapi.yaml. Não edite à mão.
// Para mudar um tipo, edite a OpenAPI e rode `pnpm --filter @zapet/contracts generate`.

/**
 * Catálogo fechado de `code` de erro (D-93.3). Todo erro da API usa um destes
 * valores; um `code` novo entra aqui antes de ser usado (PLANO.md §1.2, regra 4).
 * Cada um tem página em `https://docs.zapet.dev/errors/<code>`.
 */
export type ErrorCode =
  | 'invalid_request'
  | 'validation_failed'
  | 'invalid_phone'
  | 'idempotency_key_reused'
  | 'invalid_api_key'
  | 'payment_required'
  | 'quota_exceeded'
  | 'account_suspended'
  | 'browser_requests_blocked'
  | 'not_found'
  | 'instance_disconnected'
  | 'instance_mode_mismatch'
  | 'rate_limited'
  | 'internal_error'
  | 'provider_unavailable'
  | 'connect_link_expired'
  | 'connect_link_revoked'
  | 'plan_upgrade_required'
  | 'permission_denied';
/**
 * Tipos de evento (D-24, D-93.6, D-119). Novos tipos podem surgir dentro da
 * v1: ignore os que você não conhece (D-48).
 */
export type WebhookEventType =
  | 'message.received'
  | 'message.sent'
  | 'message.status'
  | 'message.failed'
  | 'message.edited'
  | 'message.deleted'
  | 'instance.connected'
  | 'instance.disconnected'
  | 'instance.phone_changed'
  | 'group.participants_changed';
/**
 * De onde partiu a ação que gerou o evento.
 */
export type WebhookEventSource = 'api' | 'phone' | 'playground' | 'mcp';
/**
 * `test` para o sandbox (`zp_test_`), `live` para produção (`zp_live_`).
 */
export type InstanceMode = 'test' | 'live';
/**
 * Estado da conexão. Instância de teste já nasce `connected` (D-26). Novos
 * valores podem surgir dentro da v1: trate os desconhecidos (D-48).
 */
export type InstanceStatus = 'created' | 'connecting' | 'connected' | 'disconnected';
/**
 * Tipo da mensagem (D-22). Novos tipos podem surgir dentro da v1: trate os
 * desconhecidos (D-48).
 */
export type MessageType =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'document'
  | 'sticker'
  | 'location'
  | 'contact'
  | 'reaction';
/**
 * Estado público da mensagem (D-78): `queued → sent → delivered → read | failed`.
 * O envio responde `sent` ou `queued`; os demais chegam por webhook.
 */
export type MessageStatus = 'queued' | 'sent' | 'delivered' | 'read' | 'failed';
/**
 * Mídia de saída (D-23), por **exatamente uma** destas origens: `url` (https pública),
 * `base64` (o arquivo no corpo) ou `media_id` (de `POST /v1/media`). Nenhuma ou mais
 * de uma gera `422 validation_failed`. `base64` e `media_id` viram uma URL assinada
 * do Zapet, que o WhatsApp baixa.
 *
 * **Tamanho (D-129):** até 16 MB para `image`, `video`, `audio` e `sticker`; até
 * 100 MB para `document`.
 */
export type MediaInput = MediaInput1 & MediaInput2;
export type MediaInput1 =
  | {
      url: unknown;
    }
  | {
      base64: unknown;
    }
  | {
      media_id: unknown;
    };
/**
 * Tipo de mídia, o mesmo nome da chave no corpo do envio (D-22).
 */
export type MediaType = 'image' | 'video' | 'audio' | 'document' | 'sticker';
/**
 * Modelo de partida do agente, por tipo de atendimento. Cada um já vem com nome,
 * instruções e ferramentas:
 * - `support`: atendimento e dúvidas (base de conhecimento e transbordo);
 * - `scheduling`: agendamento na Google Agenda (Agentes 3+);
 * - `reminders`: cobrança e lembretes, falando só quando o seu sistema chama (Agentes 3+);
 * - `lead_qualification`: qualificar contatos, salvar lead e etiquetas (Agentes 3+);
 * - `post_sale`: pós-venda consultando o seu sistema (Agentes 3+);
 * - `blank`: do zero, sem instruções nem ferramentas.
 */
export type AgentTemplate =
  | 'support'
  | 'scheduling'
  | 'reminders'
  | 'lead_qualification'
  | 'post_sale'
  | 'blank';
/**
 * Ferramenta que o agente pode pedir (D-138; o LLM pede, o servidor decide, D-37).
 * Em todo plano Agentes: `knowledge_base` (base de conhecimento) e `handoff` (passar
 * para uma pessoa). Do Agentes 3 em diante: `customer_api` (chamar o seu sistema),
 * `google_calendar`, `save_lead` e `labels` (D-135).
 */
export type AgentTool =
  | 'knowledge_base'
  | 'handoff'
  | 'customer_api'
  | 'google_calendar'
  | 'save_lead'
  | 'labels';
/**
 * - `draft`: criado e nunca ligado;
 * - `enabled`: ligado, respondendo no número;
 * - `disabled`: desligado por você;
 * - `kept`: desligado pelo plano (voltou para o API, ou desceu para um degrau com menos
 *   agentes por número). A configuração fica guardada (D-137); ligue de novo num plano
 *   Agentes.
 * Novos valores podem surgir dentro da v1: trate os desconhecidos (D-48).
 */
export type AgentStatus = 'draft' | 'enabled' | 'disabled' | 'kept';
export type AgentWeekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
/**
 * Quem pode fazer algo no grupo. `null` quando o WhatsApp não informou.
 */
export type GroupAccess = 'all' | 'admins' | null;
/**
 * Mensagens temporárias, em segundos: `0` desliga, `86400` (24 h), `604800` (7 dias)
 * ou `7776000` (90 dias). São os únicos valores que o WhatsApp aceita.
 */
export type DisappearingMessages = 0 | 86400 | 604800 | 7776000;
/**
 * Nome do grupo ou da comunidade, de 1 a 25 caracteres (limite do WhatsApp).
 */
export type GroupName = string;
/**
 * Pessoas, como o `to` do envio (D-19): telefone em qualquer formato
 * (`11 99999-9999`, `+5511999999999`) ou `chat_id` de contato.
 *
 *
 * @minItems 1
 * @maxItems 256
 */
export type GroupMemberInput = [string, ...string[]];

/**
 * Erro no formato RFC 9457 (`application/problem+json`) com os membros de
 * extensão do Zapet (D-21, D-93.3). `title`, `detail` e `hint` em português;
 * `code` em inglês (D-17). Não existe campo `message`: o texto vai em `detail`.
 */
export interface Problem {
  /**
   * Página da documentação deste erro, escrita para humanos e IA.
   */
  type: string;
  /**
   * Resumo curto do erro, em português. Igual para todo erro com o mesmo `code`.
   */
  title: string;
  /**
   * O mesmo status HTTP da resposta.
   */
  status: number;
  /**
   * O que aconteceu nesta requisição, em português.
   */
  detail: string;
  /**
   * Path da requisição que falhou.
   */
  instance: string;
  code: ErrorCode;
  /**
   * Próximo passo concreto para resolver, em português.
   */
  hint?: string;
  /**
   * Id da requisição, para buscar no suporte.
   */
  request_id: string;
  /**
   * Segundos até poder tentar de novo (429 e 503). Igual ao header `Retry-After`.
   */
  retry_after?: number;
}
/**
 * Formato de toda lista paginada (D-50). Cada rota de lista estende este
 * schema com o tipo dos itens de `data`. Ordem decrescente por padrão
 * (D-93.14); o cursor da próxima página é o `id` do último item.
 */
export interface ListEnvelope {
  data: unknown[];
  /**
   * `true` se existem mais itens depois desta página.
   */
  has_more: boolean;
}
/**
 * Envelope único de todo evento de webhook (D-93.6). O conteúdo específico do
 * tipo fica em `data`. Entrega at-least-once, sem ordem: deduplique pelo `id`.
 */
export interface WebhookEvent {
  /**
   * Id único do evento. Use para deduplicar.
   */
  id: string;
  type: WebhookEventType;
  /**
   * Quando o evento aconteceu (ISO 8601, UTC).
   */
  created_at: string;
  /**
   * `true` para produção (`zp_live_`), `false` para o sandbox (`zp_test_`).
   */
  livemode: boolean;
  /**
   * Id do projeto dono da instância.
   */
  project_id: string;
  /**
   * Id imutável da instância (D-18).
   */
  instance_id: string;
  /**
   * Número conectado na instância (E.164), ou `null` se nenhum estiver conectado.
   */
  connected_phone: string | null;
  /**
   * Versão da API que montou o payload.
   */
  api_version: string;
  /**
   * Se a mensagem saiu da própria instância. `null` em eventos que não são de mensagem.
   */
  from_me: boolean | null;
  /**
   * Origem da ação. `null` quando não se aplica (ex.: eventos de conexão).
   */
  source: WebhookEventSource | null;
  /**
   * `true` quando o evento é um reenvio de backlog pausado (D-93.9).
   */
  redelivered: boolean;
  /**
   * Conteúdo do evento; o formato depende de `type`.
   */
  data: {
    [k: string]: unknown | undefined;
  };
}
/**
 * Uma instância (um número de WhatsApp) do projeto (D-18, D-80).
 */
export interface Instance {
  /**
   * Id imutável da instância (D-18).
   */
  id: string;
  /**
   * Id do projeto dono da instância. Nunca muda (D-105).
   */
  project_id: string;
  /**
   * Nome de exibição. Renomear não muda o id.
   */
  name: string;
  mode: InstanceMode;
  status: InstanceStatus;
  /**
   * Número conectado (E.164), ou `null` se nenhum estiver conectado. No sandbox é um número simulado.
   */
  connected_phone: string | null;
  /**
   * Quando a instância foi criada (ISO 8601, UTC).
   */
  created_at: string;
  /**
   * Última alteração (ISO 8601, UTC).
   */
  updated_at: string;
}
/**
 * Corpo opcional de `connect`.
 */
export interface InstanceConnectRequest {
  /**
   * Número que vai ser conectado (E.164). Com ele, a resposta traz também o
   * código de pareamento (D-107). Sem ele, só o QR.
   */
  phone?: string;
}
/**
 * Resposta de `connect`.
 */
export interface InstanceConnect {
  instance: Instance;
  /**
   * QR como data URI PNG, ou `null` se a instância já está conectada (e no sandbox).
   */
  qr_code: string | null;
  /**
   * Código de pareamento, quando pedido com `phone` e disponível (D-107).
   */
  pairing_code: string | null;
}
/**
 * Resposta de `GET /v1/instances/{instance_id}/qr`.
 */
export interface InstanceQr {
  instance: Instance;
  /**
   * QR atual como data URI PNG, ou `null` se conectada ou sem conexão aberta.
   */
  qr_code: string | null;
}
/**
 * Página de instâncias no formato do `ListEnvelope` (D-50).
 */
export interface InstanceList {
  data: Instance[];
  /**
   * `true` se existem mais itens depois desta página.
   */
  has_more: boolean;
}
/**
 * Corpo opcional da criação. Sem `name`, a instância se chama "Instância de teste".
 */
export interface InstanceCreateRequest {
  /**
   * Nome de exibição, de 1 a 100 caracteres.
   */
  name?: string;
}
export interface InstanceUpdateRequest {
  /**
   * Nome de exibição novo, de 1 a 100 caracteres.
   */
  name: string;
}
export interface MediaInput2 {
  /**
   * URL `https` do arquivo.
   */
  url?: string;
  /**
   * O arquivo em Base64, puro ou como data URL (`data:image/png;base64,...`). Fica
   * hospedado por 24 h, como um upload. Sem data URL, mande `mime_type`.
   */
  base64?: string;
  /**
   * Id de uma mídia ainda guardada (`POST /v1/media` ou recebida).
   */
  media_id?: string;
  /**
   * Tipo do arquivo em `base64` (ex.: `image/png`). Ignorado com `url`.
   */
  mime_type?: string;
  /**
   * Legenda (imagem, vídeo e documento).
   */
  caption?: string;
  /**
   * Nome do arquivo. Obrigatório em `document`.
   */
  filename?: string;
  /**
   * Em `audio`, `true` manda como mensagem de voz (gravada na hora).
   */
  voice?: boolean;
}
/**
 * Corpo `multipart/form-data` de `POST /v1/media`.
 */
export interface MediaUploadRequest {
  /**
   * O arquivo. O `Content-Type` da parte vira o `mime_type`.
   */
  file: string;
  type?: MediaType;
}
/**
 * Mídia hospedada pelo Zapet (D-23). `url` é uma URL assinada para baixar o arquivo,
 * válida até `url_expires_at` (no máximo 24 h). Depois de `expires_at` o arquivo é
 * apagado e o `id` responde `404 not_found`.
 */
export interface Media {
  /**
   * Id da mídia (`med_...`), para `media_id` no envio.
   */
  id: string;
  type: MediaType;
  /**
   * `upload` (subida pela API, 24 h) ou `received` (recebida numa instância).
   */
  source: 'upload' | 'received';
  /**
   * Instância que recebeu a mídia (só em `received`).
   */
  instance_id?: string;
  /**
   * Tipo do arquivo, quando conhecido.
   */
  mime_type: string | null;
  /**
   * Tamanho em bytes. Na mídia recebida, `null` enquanto a cópia do WhatsApp ainda
   * não terminou (a URL responde `404` até lá).
   */
  size_bytes: number | null;
  /**
   * Nome do arquivo, quando veio.
   */
  filename: string | null;
  /**
   * URL assinada para baixar o arquivo, sem key.
   */
  url: string;
  /**
   * Até quando `url` vale (ISO 8601, UTC).
   */
  url_expires_at: string;
  /**
   * Até quando a mídia fica guardada (ISO 8601, UTC).
   */
  expires_at: string;
  created_at: string;
}
/**
 * Uma faixa de horário nos dias dados. Para passar da meia-noite, use duas faixas.
 */
export interface AgentScheduleWindow {
  /**
   * De 1 a 7 dias, sem repetir.
   */
  days: AgentWeekday[];
  /**
   * Início, `HH:MM` (24 h).
   */
  start: string;
  /**
   * Fim, `HH:MM` (24 h), depois do início. `24:00` vale até o fim do dia.
   */
  end: string;
}
/**
 * Quando o agente responde. Fora das faixas, ele não responde.
 */
export interface AgentSchedule {
  /**
   * Fuso IANA das faixas, por exemplo `America/Sao_Paulo`.
   */
  timezone: string;
  /**
   * De 1 a 14 faixas.
   */
  windows: AgentScheduleWindow[];
}
/**
 * Como o número é dividido entre os agentes dele (Agentes 3+, D-135). Todos os agentes
 * do mesmo número dividem do mesmo jeito (`by`):
 * - `schedule`: cada agente responde no próprio horário (`schedule`);
 * - `topic`: cada agente responde os assuntos de `topics`.
 * `fallback: true` marca o agente que responde o resto (fora do horário dos outros, ou
 * assunto que ninguém cobre). No máximo um por número.
 */
export interface AgentRouting {
  by: 'schedule' | 'topic';
  /**
   * Até 20 assuntos deste agente (com `by` = `topic`), por exemplo vendas ou segunda via de boleto.
   */
  topics?: string[];
  fallback: boolean;
}
/**
 * Um agente de IA do projeto (D-132).
 */
export interface Agent {
  /**
   * Id imutável do agente.
   */
  id: string;
  project_id: string;
  mode: InstanceMode;
  /**
   * Número onde o agente responde. `null` se a instância foi excluída.
   */
  instance_id: string | null;
  /**
   * Nome para você. O cliente não vê.
   */
  name: string;
  template: AgentTemplate;
  /**
   * O que o agente faz e como fala, em português comum.
   */
  instructions: string;
  /**
   * Horário em que responde. `null` é o tempo todo.
   */
  schedule: AgentSchedule | null;
  /**
   * Ferramentas ligadas.
   */
  tools: AgentTool[];
  /**
   * Divisão do número com outros agentes (Agentes 3+). `null` é atender sozinho.
   */
  routing: AgentRouting | null;
  status: AgentStatus;
  created_at: string;
  updated_at: string;
}
/**
 * Página de agentes no formato do `ListEnvelope` (D-50).
 */
export interface AgentList {
  data: Agent[];
  /**
   * `true` se existem mais itens depois desta página.
   */
  has_more: boolean;
}
/**
 * Corpo da criação. `instance_id` e `template` são obrigatórios; o resto, quando
 * omitido, vem do modelo.
 */
export interface AgentCreateRequest {
  instance_id: string;
  template: AgentTemplate;
  name?: string;
  instructions?: string;
  schedule?: AgentSchedule | null;
  tools?: AgentTool[];
  routing?: AgentRouting | null;
}
/**
 * Campos a mudar. `enabled` liga (`true`) ou desliga (`false`) o agente.
 */
export interface AgentUpdateRequest {
  instance_id?: string;
  name?: string;
  instructions?: string;
  schedule?: AgentSchedule | null;
  tools?: AgentTool[];
  routing?: AgentRouting | null;
  enabled?: boolean;
}
/**
 * Gatilho do agente (D-138).
 */
export interface AgentStartRequest {
  /**
   * Telefone do contato em qualquer formato (DDD + número, ou +DDI), ou o `chat_id` de
   * uma conversa individual do número do agente.
   */
  to: string;
  /**
   * Por que o agente está escrevendo, para ele usar na primeira mensagem. Não é enviado
   * ao contato como está.
   */
  context: string;
}
/**
 * Uma execução do agente iniciada por gatilho.
 */
export interface AgentRun {
  id: string;
  agent_id: string;
  instance_id: string;
  /**
   * Conversa do contato (D-19), a mesma dos eventos.
   */
  chat_id: string;
  /**
   * `queued` na fila; `sending` escrevendo; `replied` mensagem enviada; `skipped` o
   * agente não escreveu (pausado, fora do horário, franquia); `failed` falhou.
   */
  status: 'queued' | 'sending' | 'replied' | 'skipped' | 'failed';
  created_at: string;
}
/**
 * Um documento da base de conhecimento do agente (sem o texto).
 */
export interface AgentKnowledgeDocument {
  id: string;
  agent_id: string;
  title: string;
  /**
   * `text` (texto colado) ou `file` (arquivo de texto).
   */
  source: 'text' | 'file';
  /**
   * Nome do arquivo enviado. `null` para texto colado.
   */
  filename: string | null;
  /**
   * Tamanho do texto guardado, em caracteres.
   */
  characters: number;
  created_at: string;
}
/**
 * Documentos da base no formato do `ListEnvelope` (D-50).
 */
export interface AgentKnowledgeList {
  data: AgentKnowledgeDocument[];
  /**
   * Sempre `false`, porque a base tem no máximo 50 documentos.
   */
  has_more: boolean;
}
/**
 * Arquivo de texto (`.txt`, `.md` ou `.csv`), UTF-8, em base64.
 */
export interface AgentKnowledgeFile {
  filename: string;
  content_base64: string;
}
/**
 * Um documento novo. Mande exatamente um de `text` ou `file`.
 */
export interface AgentKnowledgeCreateRequest {
  title: string;
  text?: string;
  file?: AgentKnowledgeFile;
}
/**
 * Configuração da chamada ao seu sistema (`customer_api`).
 */
export interface AgentCustomerApiRequest {
  /**
   * Endereço `https` público, porta 443, sem usuário e senha.
   */
  url: string;
  /**
   * Para o agente: o que o seu sistema responde e quando consultar (ex.: "Situação do
   * pedido pelo número do pedido ou pelo telefone do cliente").
   */
  description: string;
  /**
   * Token enviado como `Authorization: Bearer`. `null` apaga o guardado.
   */
  auth_token?: string | null;
  /**
   * JSON Schema que a resposta precisa seguir (subconjunto: `type`, `properties`,
   * `required`, `items`, `enum`, `maxLength`, `additionalProperties`). Resposta fora
   * dele não chega ao agente. Padrão: `{"type": "object"}`.
   */
  response_schema?: {
    [k: string]: unknown | undefined;
  };
}
/**
 * Chamada ao seu sistema configurada.
 */
export interface AgentCustomerApi {
  url: string;
  description: string;
  /**
   * `true` se há token guardado (o valor nunca volta).
   */
  auth_token_set: boolean;
  response_schema: {
    [k: string]: unknown | undefined;
  };
  updated_at: string;
}
/**
 * Google Agenda do agente.
 */
export interface AgentGoogleCalendar {
  /**
   * `pending` até a autorização voltar; `connected` pronta para uso.
   */
  status: 'pending' | 'connected';
  calendar_id: string;
  slot_minutes: number;
  schedule: AgentSchedule;
  updated_at: string;
}
/**
 * Integrações do agente.
 */
export interface AgentIntegrations {
  agent_id: string;
  customer_api: AgentCustomerApi | null;
  google_calendar: AgentGoogleCalendar | null;
  /**
   * Etiquetas que o agente pode usar. Vazia desliga a ferramenta `labels`.
   */
  labels: string[];
}
/**
 * A lista inteira de etiquetas (substitui a anterior).
 */
export interface AgentLabelsRequest {
  /**
   * @maxItems 20
   */
  labels:
    | []
    | [string]
    | [string, string]
    | [string, string, string]
    | [string, string, string, string]
    | [string, string, string, string, string]
    | [string, string, string, string, string, string]
    | [string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string, string, string]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ];
}
/**
 * Agenda usada e quando o agente pode marcar.
 */
export interface AgentGoogleCalendarRequest {
  /**
   * Agenda do Google. Padrão `primary` (a agenda principal da conta).
   */
  calendar_id?: string;
  /**
   * Duração de cada horário marcado, em minutos. Padrão 60.
   */
  slot_minutes?: number;
  schedule?: AgentSchedule1;
}
/**
 * Quando o agente responde. Fora das faixas, ele não responde.
 */
export interface AgentSchedule1 {
  /**
   * Fuso IANA das faixas, por exemplo `America/Sao_Paulo`.
   */
  timezone: string;
  /**
   * De 1 a 14 faixas.
   */
  windows: AgentScheduleWindow[];
}
/**
 * Link para autorizar a Google Agenda.
 */
export interface AgentGoogleCalendarConnect {
  authorize_url: string;
  expires_at: string;
}
/**
 * Contato salvo pelo agente numa conversa do número.
 */
export interface AgentLead {
  id: string;
  /**
   * Último agente que salvou. `null` se ele foi excluído.
   */
  agent_id: string | null;
  instance_id: string;
  chat_id: string;
  /**
   * Telefone da conversa (E.164), quando o número é conhecido.
   */
  phone: string | null;
  name: string | null;
  email: string | null;
  interest: string | null;
  notes: string | null;
  labels: string[];
  created_at: string;
  updated_at: string;
}
/**
 * Página de leads no formato do `ListEnvelope` (D-50).
 */
export interface AgentLeadList {
  data: AgentLead[];
  /**
   * `true` se existem mais itens depois desta página.
   */
  has_more: boolean;
}
/**
 * Corpo do envio (D-22): `to` e **exatamente uma** chave de tipo (`text`, `image`,
 * `video`, `audio`, `document`, `sticker`, `location`, `contact` ou `reaction`).
 * Nenhuma ou mais de uma gera `422 validation_failed`. `type` é opcional e, se
 * vier, precisa ser igual à chave presente.
 */
export interface MessageSendRequest {
  /**
   * Destino (D-19): telefone em qualquer formato ou `chat_id` (`chat_...`)
   * recebido num evento.
   */
  to: string;
  type?: MessageType;
  /**
   * Texto da mensagem, até 4.096 caracteres.
   */
  text?: string;
  image?: MediaInput;
  video?: MediaInput;
  audio?: MediaInput;
  document?: MediaInput;
  sticker?: MediaInput;
  location?: {
    latitude: number;
    longitude: number;
    name?: string;
    address?: string;
  };
  contact?: {
    /**
     * Nome do contato compartilhado.
     */
    name: string;
    /**
     * Telefone do contato, nos mesmos formatos aceitos em `to`.
     */
    phone: string;
  };
  reaction?: {
    /**
     * Id da mensagem que recebe a reação.
     */
    message_id: string;
    /**
     * Emoji da reação. String vazia remove a reação.
     */
    emoji: string;
  };
}
/**
 * Conversa de destino (D-19). O `chat_id` é estável e opaco: o mesmo contato tem
 * sempre o mesmo `chat_id` no envio e nos eventos recebidos.
 */
export interface Chat {
  chat_id: string;
  type: 'user' | 'group';
  /**
   * Telefone do contato (E.164), ou `null` em grupos.
   */
  phone: string | null;
  /**
   * Nome do contato, quando conhecido.
   */
  name: string | null;
}
/**
 * Mensagem enviada (D-22, D-78).
 */
export interface Message {
  /**
   * Id da mensagem. É o `message_id` dos eventos `message.*`.
   */
  id: string;
  instance_id: string;
  status: MessageStatus;
  type: MessageType;
  chat: Chat;
  /**
   * Quando o Zapet recebeu o envio (ISO 8601, UTC).
   */
  created_at: string;
}
/**
 * Conversa da Inbox (D-15, D-19).
 */
export interface InboxChat {
  /**
   * `chat_id` estável da conversa, o mesmo dos eventos e do envio (`to`).
   */
  id: string;
  type: 'user' | 'group';
  /**
   * Telefone do contato (E.164); `null` em grupos ou enquanto não é conhecido.
   */
  phone: string | null;
  /**
   * Nome do contato ou do grupo, quando conhecido.
   */
  name: string | null;
  /**
   * Data da última mensagem da conversa (ISO 8601, UTC).
   */
  last_message_at: string;
  /**
   * Quando o Zapet conheceu a conversa (ISO 8601, UTC).
   */
  created_at: string;
}
/**
 * Página de conversas no formato do `ListEnvelope` (D-50).
 */
export interface InboxChatList {
  data: InboxChat[];
  /**
   * `true` se existem mais itens depois desta página.
   */
  has_more: boolean;
}
/**
 * Contato da Inbox (D-15, D-19).
 */
export interface InboxContact {
  /**
   * `chat_id` estável do contato, o mesmo dos eventos e do envio (`to`).
   */
  id: string;
  /**
   * Telefone (E.164), ou `null` enquanto o WhatsApp não informou.
   */
  phone: string | null;
  /**
   * Nome do contato, quando conhecido.
   */
  name: string | null;
  /**
   * Quando o Zapet conheceu o contato (ISO 8601, UTC).
   */
  created_at: string;
  /**
   * Última mudança de nome ou telefone (ISO 8601, UTC).
   */
  updated_at: string;
}
/**
 * Página de contatos no formato do `ListEnvelope` (D-50).
 */
export interface InboxContactList {
  data: InboxContact[];
  /**
   * `true` se existem mais itens depois desta página.
   */
  has_more: boolean;
}
/**
 * Configurações do grupo (D-139): quem envia mensagens (`send_messages`; `admins` = grupo
 * só de avisos), quem muda nome, descrição e foto (`edit_info`) e quem adiciona
 * participantes (`add_members`).
 */
export interface GroupSettings {
  send_messages: GroupAccess;
  edit_info: GroupAccess;
  add_members: GroupAccess;
  /**
   * Mensagens temporárias em segundos (`0` = desligadas), ou `null` se não informado.
   */
  disappearing_messages: 0 | 86400 | 604800 | 7776000 | null;
}
/**
 * Grupo ou comunidade do WhatsApp (D-139). O `chat_id` é o mesmo dos eventos, da Inbox
 * e do envio (D-19); identificador do WhatsApp nunca sai da API.
 */
export interface Group {
  chat_id: string;
  /**
   * Nome do grupo, quando conhecido.
   */
  name: string | null;
  /**
   * Descrição do grupo, ou `null` sem descrição.
   */
  description: string | null;
  /**
   * `true` quando é uma comunidade (o grupo pai dos subgrupos).
   */
  is_community: boolean;
  /**
   * `chat_id` da comunidade a que o grupo pertence, ou `null`.
   */
  community_chat_id: string | null;
  /**
   * Quantos participantes o grupo tem, quando informado.
   */
  size: number | null;
  settings: GroupSettings;
}
/**
 * Lista de grupos no formato do `ListEnvelope` (D-50).
 */
export interface GroupList {
  data: Group[];
  /**
   * Sempre `false`: a lista vem inteira.
   */
  has_more: boolean;
}
/**
 * Grupo novo (D-139).
 */
export interface GroupCreateRequest {
  name: GroupName;
  /**
   * Descrição do grupo.
   */
  description?: string;
  participants?: GroupMemberInput;
  /**
   * `true` para os participantes já entrarem como admins.
   */
  admins?: boolean;
}
/**
 * Foto do grupo em JPEG, por `url` pública (https) ou `base64`. Mande só um.
 */
export interface GroupPicture {
  url?: string;
  /**
   * Bytes do JPEG em base64, com ou sem o prefixo `data:image/jpeg;base64,`.
   */
  base64?: string;
}
/**
 * Configurações a mudar. Mande só o que muda.
 */
export interface GroupSettingsUpdate {
  send_messages?: 'all' | 'admins';
  edit_info?: 'all' | 'admins';
  add_members?: 'all' | 'admins';
}
/**
 * O que muda no grupo (D-139). Pelo menos um campo.
 */
export interface GroupUpdateRequest {
  name?: GroupName;
  /**
   * Descrição nova. String vazia remove a descrição.
   */
  description?: string;
  picture?: GroupPicture;
  settings?: GroupSettingsUpdate;
  disappearing_messages?: DisappearingMessages;
}
/**
 * Participante do grupo.
 */
export interface GroupParticipant {
  chat: Chat;
  /**
   * `owner` é quem criou o grupo; `admin`, os outros admins.
   */
  role: 'member' | 'admin' | 'owner';
}
/**
 * Participantes no formato do `ListEnvelope` (D-50).
 */
export interface GroupParticipantList {
  data: GroupParticipant[];
  /**
   * Sempre `false`: a lista vem inteira.
   */
  has_more: boolean;
}
/**
 * Mudança de participantes.
 */
export interface GroupParticipantsUpdateRequest {
  action: 'add' | 'remove' | 'promote' | 'demote';
  participants: GroupMemberInput;
}
/**
 * Convite do grupo.
 */
export interface GroupInvite {
  code: string;
  /**
   * Link para mandar a quem vai entrar.
   */
  url: string;
}
/**
 * O grupo de um convite, visto de fora.
 */
export interface GroupInviteInfo {
  name: string | null;
  description: string | null;
  size: number | null;
}
/**
 * Comunidade nova (D-139).
 */
export interface CommunityCreateRequest {
  name: GroupName;
  description?: string;
}
/**
 * O que muda na comunidade. Pelo menos um campo.
 */
export interface CommunityUpdateRequest {
  /**
   * `true`: quem entra pelo link espera um admin aprovar.
   */
  join_approval?: boolean;
  /**
   * Quem pode vincular grupos à comunidade.
   */
  add_groups?: 'all' | 'admins';
}
/**
 * Grupo novo, já dentro da comunidade.
 */
export interface CommunityGroupCreateRequest {
  name: GroupName;
  participants?: GroupMemberInput;
}
/**
 * Pedido de entrada pendente.
 */
export interface CommunityJoinRequest {
  chat: Chat;
  /**
   * Quando a pessoa pediu (ISO 8601, UTC), se informado.
   */
  requested_at: string | null;
}
/**
 * Pedidos pendentes no formato do `ListEnvelope` (D-50).
 */
export interface CommunityJoinRequestList {
  data: CommunityJoinRequest[];
  /**
   * Sempre `false`: a lista vem inteira.
   */
  has_more: boolean;
}
/**
 * Resposta aos pedidos de entrada.
 */
export interface CommunityJoinRequestsAnswer {
  action: 'approve' | 'reject';
  /**
   * `chat_id` de quem pediu (da lista de pedidos). Sem o campo, todos.
   *
   * @minItems 1
   * @maxItems 256
   */
  participants?: [string, ...string[]];
}
/**
 * Mensagem da Inbox (D-15). O conteúdo segue o `message` dos eventos e o corpo do
 * envio (D-22): `type` e uma chave com o mesmo nome (`text`, `image`, `location`...),
 * mais `reply_to` quando é resposta. Tipos novos podem surgir dentro da v1: ignore as
 * chaves que você não conhece (D-48).
 */
export interface InboxMessage {
  /**
   * Id da mensagem, o mesmo `message_id` dos eventos `message.*`.
   */
  id: string;
  instance_id: string;
  /**
   * Conversa da mensagem.
   */
  chat_id: string;
  /**
   * Em grupo, o `chat_id` de quem mandou; `null` na conversa individual.
   */
  sender_chat_id: string | null;
  /**
   * `true` se a instância mandou (pela API ou pelo celular).
   */
  from_me: boolean;
  source: WebhookEventSource;
  /**
   * Estado da enviada (D-78); `null` nas recebidas.
   */
  status: MessageStatus | null;
  /**
   * Tipo da mensagem (D-22). Trate os desconhecidos (D-48).
   */
  type: string;
  /**
   * Texto, quando `type` é `text`.
   */
  text?: string;
  /**
   * Id da mensagem respondida.
   */
  reply_to?: string;
  /**
   * Data da mensagem (ISO 8601, UTC).
   */
  created_at: string;
  /**
   * Quando foi editada pela última vez, ou `null`.
   */
  edited_at: string | null;
  /**
   * Quando foi apagada para todos (o conteúdo sai junto), ou `null`.
   */
  deleted_at: string | null;
}
/**
 * Página de mensagens no formato do `ListEnvelope` (D-50).
 */
export interface InboxMessageList {
  data: InboxMessage[];
  /**
   * `true` se existem mais itens depois desta página.
   */
  has_more: boolean;
}
/**
 * Exportação dos dados de uma conversa (LGPD, D-63).
 */
export interface InboxChatExport {
  chat: InboxChatExportChat;
  /**
   * `chat_id`s fundidos nesta conversa (LID + telefone do mesmo contato, D-19).
   */
  merged_chat_ids: string[];
  /**
   * As mensagens guardadas, da mais antiga para a mais nova.
   */
  messages: InboxMessage[];
  /**
   * Lead e etiquetas que o agente de IA salvou nesta conversa (F8-05). Vazio se não há.
   */
  agent_leads: AgentLead[];
  /**
   * `true` se a conversa tem mais de 10.000 mensagens e só as primeiras vieram.
   */
  truncated: boolean;
  /**
   * Quando a exportação foi gerada (ISO 8601, UTC).
   */
  exported_at: string;
}
/**
 * A conversa exportada, com o que a Inbox sabe do contato ou do grupo.
 */
export interface InboxChatExportChat {
  /**
   * `chat_id` estável da conversa.
   */
  id: string;
  type: 'user' | 'group';
  /**
   * Telefone do contato (E.164); `null` em grupos ou enquanto não é conhecido.
   */
  phone: string | null;
  /**
   * Nome do contato ou do grupo, quando conhecido.
   */
  name: string | null;
  /**
   * Data da última mensagem guardada (ISO 8601, UTC), ou `null`.
   */
  last_message_at: string | null;
  /**
   * Quando o Zapet conheceu a conversa (ISO 8601, UTC).
   */
  created_at: string;
  /**
   * Última mudança de nome ou telefone (ISO 8601, UTC).
   */
  updated_at: string;
}
/**
 * Resultado de apagar os dados de uma conversa (LGPD, D-63).
 */
export interface InboxChatDeletion {
  /**
   * O `chat_id` pedido.
   */
  chat_id: string;
  deleted: true;
  /**
   * A conversa e as fundidas nela (D-19), todas apagadas.
   */
  deleted_chat_ids: string[];
  /**
   * Quantas mensagens saíram da Inbox.
   */
  deleted_messages: number;
  /**
   * Quantas mídias recebidas da conversa (e, em grupo, mandadas pelo contato) saíram.
   * O `media_id` delas responde 404 na hora; o arquivo sai do armazenamento junto.
   */
  deleted_media: number;
  /**
   * Quantas entregas de webhook já terminadas tiveram o `data` mascarado no log.
   */
  masked_deliveries: number;
}
/**
 * Configuração da Inbox da instância (D-63).
 */
export interface InboxSettings {
  instance_id: string;
  /**
   * `false` no modo só relay: nada é guardado e o log de entregas mascara o `data`.
   */
  enabled: boolean;
}
export interface InboxSettingsUpdateRequest {
  /**
   * `false` desliga a Inbox (modo só relay); `true` volta a guardar.
   */
  enabled: boolean;
  /**
   * Ao desligar, o que fazer com o que já está guardado: `expire` (padrão) deixa sair
   * na retenção normal; `delete` apaga agora as mensagens e as mídias recebidas e
   * mascara o log de entregas já terminadas. Ignorado com `enabled: true`.
   */
  existing_data?: 'expire' | 'delete';
}
export interface MessageEditRequest {
  /**
   * Texto novo, de 1 a 4096 caracteres.
   */
  text: string;
}
/**
 * Mensagem editada (D-120). O texto novo não volta na resposta.
 */
export interface MessageEdit {
  id: string;
  instance_id: string;
  /**
   * Quando o WhatsApp aceitou a edição (ISO 8601, UTC).
   */
  edited_at: string;
}
export interface ChatPresenceRequest {
  /**
   * `typing` mostra "digitando…"; `recording`, "gravando áudio…".
   */
  type: 'typing' | 'recording';
  /**
   * Quanto tempo o aviso fica, em milissegundos (de 500 a 60000).
   */
  duration_ms?: number;
}
export interface ChatPicture {
  chat_id: string;
  /**
   * URL https da foto no WhatsApp, que expira em pouco tempo; `null` sem foto.
   */
  url: string | null;
}
export interface NumberCheckRequest {
  /**
   * De 1 a 20 telefones, em qualquer formato aceito no `to` do envio (D-19).
   *
   * @minItems 1
   * @maxItems 20
   */
  phones:
    | [string]
    | [string, string]
    | [string, string, string]
    | [string, string, string, string]
    | [string, string, string, string, string]
    | [string, string, string, string, string, string]
    | [string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string, string, string]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ]
    | [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ];
}
export interface NumberCheck {
  /**
   * O número como foi enviado.
   */
  input: string;
  /**
   * O número normalizado (E.164).
   */
  phone: string;
  /**
   * `true` se o número tem WhatsApp.
   */
  exists: boolean;
  /**
   * O número como o WhatsApp o registrou (E.164), que pode diferir de `phone` no 9º
   * dígito; `null` se não existe.
   */
  whatsapp_phone: string | null;
}
export interface NumberCheckList {
  data: NumberCheck[];
}
/**
 * Opções de comportamento do número (D-120).
 */
export interface InstanceSettings {
  /**
   * Recusa as ligações recebidas.
   */
  reject_calls: boolean;
  /**
   * Mensagem enviada a quem ligou, quando `reject_calls` está ligado; `null` sem mensagem.
   */
  reject_call_message: string | null;
  /**
   * Ignora grupos. Eventos de grupo não chegam no webhook.
   */
  ignore_groups: boolean;
  /**
   * Mantém o número sempre "online" para os contatos.
   */
  always_online: boolean;
  /**
   * Marca como lida toda mensagem recebida, assim que chega.
   */
  auto_read: boolean;
}
/**
 * Só os campos que mudam; pelo menos um.
 */
export interface InstanceSettingsPatch {
  reject_calls?: boolean;
  reject_call_message?: string | null;
  ignore_groups?: boolean;
  always_online?: boolean;
  auto_read?: boolean;
}
export interface HealthResponse {
  status: 'ok';
}

export const ErrorCodeValues = [
  'invalid_request',
  'validation_failed',
  'invalid_phone',
  'idempotency_key_reused',
  'invalid_api_key',
  'payment_required',
  'quota_exceeded',
  'account_suspended',
  'browser_requests_blocked',
  'not_found',
  'instance_disconnected',
  'instance_mode_mismatch',
  'rate_limited',
  'internal_error',
  'provider_unavailable',
  'connect_link_expired',
  'connect_link_revoked',
  'plan_upgrade_required',
  'permission_denied',
] as const satisfies readonly ErrorCode[];

export const WebhookEventTypeValues = [
  'message.received',
  'message.sent',
  'message.status',
  'message.failed',
  'message.edited',
  'message.deleted',
  'instance.connected',
  'instance.disconnected',
  'instance.phone_changed',
  'group.participants_changed',
] as const satisfies readonly WebhookEventType[];

export const WebhookEventSourceValues = [
  'api',
  'phone',
  'playground',
  'mcp',
] as const satisfies readonly WebhookEventSource[];

export const InstanceModeValues = ['test', 'live'] as const satisfies readonly InstanceMode[];

export const InstanceStatusValues = [
  'created',
  'connecting',
  'connected',
  'disconnected',
] as const satisfies readonly InstanceStatus[];

export const MessageTypeValues = [
  'text',
  'image',
  'video',
  'audio',
  'document',
  'sticker',
  'location',
  'contact',
  'reaction',
] as const satisfies readonly MessageType[];

export const MessageStatusValues = [
  'queued',
  'sent',
  'delivered',
  'read',
  'failed',
] as const satisfies readonly MessageStatus[];

export const MediaTypeValues = [
  'image',
  'video',
  'audio',
  'document',
  'sticker',
] as const satisfies readonly MediaType[];

export const AgentTemplateValues = [
  'support',
  'scheduling',
  'reminders',
  'lead_qualification',
  'post_sale',
  'blank',
] as const satisfies readonly AgentTemplate[];

export const AgentToolValues = [
  'knowledge_base',
  'handoff',
  'customer_api',
  'google_calendar',
  'save_lead',
  'labels',
] as const satisfies readonly AgentTool[];

export const AgentStatusValues = [
  'draft',
  'enabled',
  'disabled',
  'kept',
] as const satisfies readonly AgentStatus[];

export const AgentWeekdayValues = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const satisfies readonly AgentWeekday[];
