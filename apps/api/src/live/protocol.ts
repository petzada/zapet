// Inspetor ao vivo (F2-12, D-27): o que viaja no WebSocket do painel e entre o Worker e o
// Durable Object `LiveInspector`. Um DO por projeto de um tenant (`liveObjectName`); o nome leva
// os dois, então um projeto de outro tenant nunca cai no mesmo DO (PLANO §1.2 regra 3).
//
// Mensagens do servidor para o painel, sempre JSON em texto:
// - `{ type: 'ready', project_id }`: a conexão foi aceita; os eventos chegam a partir daqui.
// - `{ type: 'event', event }`: um evento do projeto, no mesmo envelope público do webhook
//   (D-93.6). É exatamente o que o endpoint do cliente recebe: nada além disso.
//
// O painel pode mandar `ping` (texto) e recebe `pong` sem acordar o DO (Hibernation API).
// Qualquer outra mensagem do painel é ignorada.
import {
  DASHBOARD_LIVE_PING,
  DASHBOARD_LIVE_PONG,
  type DashboardLiveMessage,
} from '@zapet/contracts';

/** Formato no pacote de contratos (regra 1 do PLANO §1.2): o painel lê o mesmo tipo. */
export type LiveMessage = DashboardLiveMessage;

/** Origem fictícia das requisições internas ao DO (só o path importa). */
export const LIVE_ORIGIN = 'https://live.internal';

/** Cabeçalho interno com o id público do projeto, para a mensagem `ready`. */
export const LIVE_PROJECT_HEADER = 'X-Zapet-Project';

/** Texto que o painel manda para manter a conexão; a resposta é `LIVE_PONG`. */
export const LIVE_PING = DASHBOARD_LIVE_PING;
export const LIVE_PONG = DASHBOARD_LIVE_PONG;

/** Conexões abertas por projeto. Acima disso, a mais antiga é fechada (a aba nova vence). */
export const MAX_LIVE_SOCKETS = 20;
/**
 * Idade máxima de uma conexão. A sessão foi conferida só na abertura: depois disso, o painel
 * precisa reconectar (e passar de novo pela sessão).
 */
export const MAX_LIVE_SOCKET_AGE_MS = 12 * 60 * 60 * 1_000;
/**
 * Idade máxima do túnel do `zapet listen` (conexão presa a um modo, F5-02). A key foi conferida
 * só na abertura: um alarme do DO fecha o túnel com `LIVE_CLOSE_EXPIRED` e o CLI reconecta,
 * passando de novo pela key. Key revogada (logout ou "Desconectar", D-94) para de receber
 * eventos em até 5 minutos, sem consulta ao banco a cada evento.
 */
export const MAX_TUNNEL_SOCKET_AGE_MS = 5 * 60 * 1_000;

/** Códigos de fechamento (faixa 4000–4999, livre para a aplicação). */
export const LIVE_CLOSE_REPLACED = 4000;
export const LIVE_CLOSE_EXPIRED = 4001;
/** Estado final avisado (link de conexão, F3-05): o servidor fecha depois de mandar. */
export const LIVE_CLOSE_DONE = 4002;

// Reuso do mesmo DO pela página pública do link de conexão (F3-05), com outro nome de objeto
// (`connect:<tenant>:<link>`), sem misturar com o inspetor do projeto:
/** Cabeçalho interno do `/connect` com a 1ª mensagem já pronta (JSON); substitui o `ready`. */
export const LIVE_READY_HEADER = 'X-Zapet-Ready';
/** Cabeçalho interno do `/broadcast`: `1` fecha as conexões depois de mandar (`LIVE_CLOSE_DONE`). */
export const LIVE_CLOSE_HEADER = 'X-Zapet-Close';

// Túnel do `zapet listen` (F5-02): a mesma conexão, presa a um modo.
/** Cabeçalho interno do `/connect`: `test` ou `live` recebe só os eventos daquele modo. */
export const LIVE_MODE_HEADER = 'X-Zapet-Mode';

export type LiveMode = 'test' | 'live';

/** Modo do cabeçalho, ou `undefined` (ausente ou desconhecido: os dois modos). */
export function parseLiveMode(raw: string | null | undefined): LiveMode | undefined {
  return raw === 'test' || raw === 'live' ? raw : undefined;
}

/** A conexão presa a `mode` recebe o evento? Sem modo, recebe todos. */
export function liveModeAccepts(
  mode: LiveMode | undefined,
  event: { readonly livemode: boolean },
): boolean {
  if (!mode) return true;
  return event.livemode === (mode === 'live');
}

/** Nome do DO do inspetor de um projeto (uuid interno) de um tenant. */
export function liveObjectName(tenantId: string, projectId: string): string {
  return `live:${tenantId}:${projectId}`;
}

/** O que o código usa do binding `LIVE_INSPECTOR` (e o fake dos testes). */
export interface LiveNamespace {
  idFromName(name: string): unknown;
  get(id: never): { fetch(request: Request): Promise<Response> };
}

export function liveStub(
  namespace: LiveNamespace,
  tenantId: string,
  projectId: string,
): { fetch(request: Request): Promise<Response> } {
  return namespace.get(namespace.idFromName(liveObjectName(tenantId, projectId)) as never);
}
