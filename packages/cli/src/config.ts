// Arquivo de configuração do CLI: a key do login fica só aqui, com permissão restrita.
//
// - Onde: `ZAPET_CONFIG_DIR`, senão `%APPDATA%\zapet` no Windows e `$XDG_CONFIG_HOME/zapet` (ou
//   `~/.config/zapet`) no resto. Arquivo `config.json`.
// - Permissão: pasta `0700` e arquivo `0600` (só o dono lê). A escrita vai para um arquivo
//   temporário já com `0600` e depois troca de nome: a key nunca fica legível por outro usuário,
//   nem por um instante. No Windows, o arquivo herda as permissões da pasta do perfil, que só o
//   dono (e administradores) leem.
// - A key nunca é impressa inteira: só o começo (`maskKey`).
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { CliMode } from './protocol.js';

export interface CliConfig {
  readonly api_url: string;
  readonly api_key: string;
  readonly key_id: string;
  readonly project_id: string;
  readonly project_name: string;
  readonly mode: CliMode;
  readonly email: string;
  /** Segredo local que assina o que o `listen` entrega (`whsec_...`). Não é a key. */
  readonly webhook_secret: string;
}

export const CONFIG_FILE = 'config.json';

type Env = Readonly<Record<string, string | undefined>>;

export function configDir(env: Env = process.env, platform: string = process.platform): string {
  if (env.ZAPET_CONFIG_DIR) return env.ZAPET_CONFIG_DIR;
  if (platform === 'win32')
    return join(env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'zapet');
  return join(env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'zapet');
}

export function configPath(env: Env = process.env, platform: string = process.platform): string {
  return join(configDir(env, platform), CONFIG_FILE);
}

/** A configuração salva, ou `null` se não existe ou está ilegível. */
export async function readConfig(path: string): Promise<CliConfig | null> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(text) as Partial<CliConfig>;
    if (typeof parsed.api_key !== 'string' || typeof parsed.api_url !== 'string') return null;
    return parsed as CliConfig;
  } catch {
    return null;
  }
}

export async function writeConfig(path: string, config: CliConfig): Promise<void> {
  const dir = join(path, '..');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  try {
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  if (process.platform !== 'win32') {
    // Arquivo antigo com permissão mais aberta: o `rename` já trocou, mas garante de novo.
    await chmod(path, 0o600);
    await chmod(dir, 0o700).catch(() => {});
  }
}

export async function deleteConfig(path: string): Promise<void> {
  await rm(path, { force: true });
}

/** `zp_test_4fK9Xy...` → `zp_test_4fK9…`: o começo que o painel também mostra. */
export function maskKey(key: string): string {
  const match = /^(zp_(?:test|live)_)(.{0,4})/.exec(key);
  return match ? `${match[1]}${match[2]}…` : '…';
}

/** Segredo novo para assinar as entregas locais, no formato dos webhooks (`whsec_`). */
export function generateWebhookSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `whsec_${Buffer.from(bytes).toString('base64url')}`;
}
