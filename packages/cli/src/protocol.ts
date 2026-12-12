// O que o CLI fala com a API (F5-02). Os formatos vêm de `@zapet/contracts` (`cli.ts`), só como
// tipos: o pacote publicado não depende de nada privado do monorepo. As constantes são repetidas
// aqui e um teste confere que batem com as do contrato.
export type {
  CliListenMessage,
  CliLoginStartBody,
  CliLoginTokenBody,
  CliMode,
  CliWhoamiBody,
} from '@zapet/contracts';

export const VERSION = '0.0.0';
export const DEFAULT_API_URL = 'https://api.zapet.dev';

export const CLI_LOGIN_PATH = '/cli/login';
export const CLI_LOGIN_TOKEN_PATH = '/cli/login/token';
export const CLI_LOGOUT_PATH = '/cli/logout';
export const CLI_WHOAMI_PATH = '/cli/whoami';
export const CLI_LISTEN_PATH = '/cli/listen';
export const CLI_LISTEN_PING = 'ping';
/** O servidor fechou o túnel para conferir a key de novo: reconecta já. */
export const CLI_LISTEN_CLOSE_EXPIRED = 4001;
export const CLI_DEVICE_NAME_MAX_LENGTH = 60;

/** Header da assinatura das entregas (D-24), o mesmo que o `zapet.webhooks.verify` confere. */
export const WEBHOOK_SIGNATURE_HEADER = 'Zapet-Signature';
/** O endpoint local tem 8 s para responder, como nas entregas reais (D-93.17). */
export const FORWARD_TIMEOUT_MS = 8_000;

export const USER_AGENT = `zapet-cli/${VERSION}`;
