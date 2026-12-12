// Comandos do CLI: `login`, `listen`, `logout`, `whoami`, `--help` e `--version`. Mensagens em
// pt-BR. Erro esperado (`CliError`) sai como texto na saída de erro e código 1; nunca com a key.
import { configPath, deleteConfig, readConfig } from './config.js';
import { apiRequest, CliError } from './http.js';
import type { CliIO } from './io.js';
import { listen } from './listen.js';
import { login, modeLabel, revokeQuietly } from './login.js';
import { CLI_WHOAMI_PATH, type CliWhoamiBody, DEFAULT_API_URL, VERSION } from './protocol.js';

export const HELP = `zapet ${VERSION}: CLI do Zapet

Uso:
  npx zapet login                     Autoriza este terminal pelo navegador (código de confirmação)
  npx zapet listen --forward <url>    Recebe os eventos do projeto e entrega no seu localhost
  npx zapet whoami                    Mostra o projeto e o modo autorizados
  npx zapet logout                    Revoga a key deste terminal e apaga a configuração

Opções:
  --forward <url>      Endereço local, ex.: localhost:3000/api/webhook
  --events <tipos>     Só estes tipos de evento, separados por vírgula
  --no-browser         No login, não abre o navegador (só mostra o endereço)
  --api-url <url>      Outra API (padrão: ${DEFAULT_API_URL}, ou ZAPET_API_URL)
  -h, --help           Esta ajuda
  -v, --version        Versão`;

export interface ParsedArgs {
  readonly command: string | null;
  readonly flags: Readonly<Record<string, string | true>>;
}

const VALUE_FLAGS = new Set(['forward', 'events', 'api-url']);

export function parseArgs(argv: readonly string[]): ParsedArgs {
  let command: string | null = null;
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '-h') flags.help = true;
    else if (arg === '-v') flags.version = true;
    else if (arg.startsWith('--')) {
      const [name = '', inline] = arg.slice(2).split(/=(.*)/s, 2);
      if (VALUE_FLAGS.has(name)) {
        const value = inline ?? argv[i + 1];
        if (inline === undefined) i += 1;
        if (value === undefined || value.startsWith('--')) {
          throw new CliError(`Falta o valor de --${name}.`);
        }
        flags[name] = value;
      } else {
        flags[name] = true;
      }
    } else if (command === null) command = arg;
    else throw new CliError(`Argumento inesperado: ${arg}. Veja npx zapet --help.`);
  }
  return { command, flags };
}

/** Roda um comando e devolve o código de saída. */
export async function run(argv: readonly string[], io: CliIO): Promise<number> {
  try {
    const { command, flags } = parseArgs(argv);
    if (flags.version) {
      io.out(VERSION);
      return 0;
    }
    if (flags.help || command === null || command === 'help') {
      io.out(HELP);
      return 0;
    }
    const apiUrl =
      (typeof flags['api-url'] === 'string' ? flags['api-url'] : undefined) ?? io.env.ZAPET_API_URL;
    switch (command) {
      case 'login':
        await login(io, { apiUrl: apiUrl ?? DEFAULT_API_URL, openBrowser: !flags['no-browser'] });
        return 0;
      case 'listen': {
        const forward = typeof flags.forward === 'string' ? flags.forward : undefined;
        const events =
          typeof flags.events === 'string'
            ? flags.events
                .split(',')
                .map((t) => t.trim())
                .filter(Boolean)
            : undefined;
        const handle = await listen(io, { forward, events, apiUrl });
        const stop = () => handle.stop();
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        try {
          await handle.done;
        } finally {
          process.off('SIGINT', stop);
          process.off('SIGTERM', stop);
        }
        return 0;
      }
      case 'whoami': {
        const config = await readConfig(configPath(io.env));
        if (!config) throw new CliError('Você ainda não entrou. Rode npx zapet login.');
        const who = await apiRequest<CliWhoamiBody>(
          io.fetch,
          apiUrl ?? config.api_url,
          CLI_WHOAMI_PATH,
          {
            apiKey: config.api_key,
          },
        );
        io.out(
          `${config.email} · projeto ${who.body.project_name} · modo ${modeLabel(who.body.mode)}`,
        );
        return 0;
      }
      case 'logout': {
        const path = configPath(io.env);
        const config = await readConfig(path);
        if (!config) {
          io.out('Este terminal não estava autorizado.');
          return 0;
        }
        const revoked = await revokeQuietly(io, config);
        await deleteConfig(path);
        io.out(
          revoked
            ? 'Key revogada e configuração apagada. Este terminal não acessa mais o Zapet.'
            : 'Configuração apagada. Não foi possível revogar a key agora: revogue em API keys › Ferramentas de IA.',
        );
        return 0;
      }
      default:
        throw new CliError(`Comando desconhecido: ${command}. Veja npx zapet --help.`);
    }
  } catch (error) {
    if (error instanceof CliError) {
      io.err(`✗ ${error.message}`);
      return 1;
    }
    io.err('✗ Erro inesperado no CLI. Tente de novo; se repetir, fale com o suporte.');
    return 1;
  }
}
