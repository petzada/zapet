// O que a tela de API keys precisa do servidor. É só o contrato da tela: quem fala com a API é
// `http.ts` (rotas `/dashboard/keys`, F2-03); o servidor em memória dos testes é
// `testing/fakes.ts`.
//
// A key inteira só existe em `CreatedKey.secret`, na resposta de criar ou trocar. A tela a
// mostra uma vez e solta: nunca vai para `localStorage`, log ou URL.

export type KeyMode = 'test' | 'live';

export interface ApiKeyItem {
  /** Id público, `key_...`. */
  readonly id: string;
  /** Id público do projeto, `proj_...`. */
  readonly projectId: string;
  readonly mode: KeyMode;
  readonly name: string | null;
  /** Começo visível da key, por exemplo `zp_live_7Kx2`. */
  readonly prefix: string;
  readonly status: 'active' | 'revoked';
  /** Datas em ISO 8601. */
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
  // Os campos abaixo são avisos da linha (keys.html, folha S1). A API ainda não os manda;
  // quando mandar, a linha já mostra.
  /** De quantos IPs veio o uso recente. */
  readonly lastUsedIps?: number;
  /** De onde veio o último uso, por exemplo "n8n". */
  readonly lastUsedBy?: string;
  /** Chamadas desta key recusadas hoje por virem de um navegador (D-79). */
  readonly browserBlockedToday?: number;
  /** Key trocada: até quando a antiga continua valendo. */
  readonly expiresAt?: string;
}

export interface CreatedKey {
  readonly key: ApiKeyItem;
  /** A key inteira. Só nesta resposta. */
  readonly secret: string;
}

export interface KeysFilter {
  /** Id do projeto, ou `all` para todos (seletor global, D-80). */
  readonly projectId: string;
  readonly mode: KeyMode;
}

export interface CreateKeyInput {
  readonly projectId: string;
  readonly mode: KeyMode;
  readonly name: string;
}

export interface KeysApi {
  list(filter: KeysFilter): Promise<ApiKeyItem[]>;
  create(input: CreateKeyInput): Promise<CreatedKey>;
  /** Revoga na hora. */
  revoke(id: string): Promise<ApiKeyItem>;
  /** Só o nome muda. Sem rota na API ainda: sem este método, o menu não mostra "Renomear". */
  rename?(id: string, name: string): Promise<ApiKeyItem>;
  /**
   * Cria a key nova e mantém a antiga por 24 h. Sem rota na API ainda: sem este método, o menu
   * não mostra "Trocar key".
   */
  rotate?(id: string): Promise<CreatedKey>;
}

/** Tamanho máximo do nome (o mesmo teto da API). */
export const MAX_KEY_NAME_LENGTH = 100;
/** Key revogada continua na lista, em cinza, por 30 dias. */
export const REVOKED_VISIBLE_DAYS = 30;
/** Depois de quantos dias parada a linha sugere revogar. */
export const UNUSED_WARNING_DAYS = 60;
/** Key trocada: por quantas horas a antiga continua valendo. */
export const ROTATION_GRACE_HOURS = 24;
