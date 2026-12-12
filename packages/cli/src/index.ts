// @zapet/cli: o `npx zapet` (F5-02). O binário é `bin.ts`; daqui saem as peças para os testes
// (inclusive o E2E da API) e para quem quiser embutir o túnel.
export {
  type CliConfig,
  configDir,
  configPath,
  maskKey,
  readConfig,
  writeConfig,
} from './config.js';
export { CliError, type FetchLike } from './http.js';
export { type CliIO, systemIO } from './io.js';
export {
  type ForwardResult,
  forwardEvent,
  forwardUrl,
  type ListenHandle,
  type ListenOptions,
  listen,
} from './listen.js';
export { type LoginOptions, login } from './login.js';
export { DEFAULT_API_URL, VERSION } from './protocol.js';
export { HELP, parseArgs, run } from './run.js';
export { signPayload } from './sign.js';
