// `npx zapet login` (D-94): código de confirmação, como o `stripe login`.
//
// 1. Pede um código à API e mostra na tela; abre a página do painel com o código preenchido.
// 2. A pessoa confere se o código é o mesmo, escolhe o projeto e autoriza (modo teste marcado).
// 3. O CLI pergunta pelo resultado a cada `interval` segundos (respeita o `Retry-After`) até
//    autorizar, cancelar ou vencer (10 min).
// 4. Autorizado: a key vem uma vez só e vai para o arquivo de configuração com permissão `0600`.
//    Na tela, só o começo dela. A key do login anterior, se havia, é revogada.
import {
  type CliConfig,
  configPath,
  generateWebhookSecret,
  maskKey,
  readConfig,
  writeConfig,
} from './config.js';
import { apiRequest, CliError, retryAfterSeconds } from './http.js';
import type { CliIO } from './io.js';
import {
  CLI_DEVICE_NAME_MAX_LENGTH,
  CLI_LOGIN_PATH,
  CLI_LOGIN_TOKEN_PATH,
  CLI_LOGOUT_PATH,
  type CliLoginStartBody,
  type CliLoginTokenBody,
} from './protocol.js';

export interface LoginOptions {
  readonly apiUrl: string;
  /** `--no-browser`: só mostra a URL. */
  readonly openBrowser: boolean;
}

export async function login(io: CliIO, options: LoginOptions): Promise<CliConfig> {
  const path = configPath(io.env);
  const previous = await readConfig(path);

  const started = await apiRequest<CliLoginStartBody>(io.fetch, options.apiUrl, CLI_LOGIN_PATH, {
    method: 'POST',
    body: { device_name: [...io.hostname()].slice(0, CLI_DEVICE_NAME_MAX_LENGTH).join('') },
  });
  if (started.status === 429) {
    throw new CliError(
      `Muitos pedidos de login em pouco tempo. Tente de novo em ${retryAfterSeconds(started.headers, 30)} s.`,
    );
  }
  const start = started.body;
  const minutes = Math.round(start.expires_in / 60);
  io.out(
    options.openBrowser
      ? 'Abrindo o navegador para autorizar…'
      : 'Abra a página abaixo para autorizar.',
  );
  io.out(`Seu código: ${start.user_code}`);
  io.out(
    `${options.openBrowser ? 'Se o navegador não abrir: ' : ''}${start.verification_uri_complete}`,
  );
  io.out(`Aguardando autorização (vale ${minutes} min)…`);
  if (options.openBrowser) io.openBrowser(start.verification_uri_complete);

  const deadline = Date.now() + start.expires_in * 1_000;
  let wait = start.interval;
  for (;;) {
    await io.sleep(wait * 1_000);
    if (Date.now() > deadline + 5_000) throw expired();
    const polled = await apiRequest<CliLoginTokenBody>(
      io.fetch,
      options.apiUrl,
      CLI_LOGIN_TOKEN_PATH,
      { method: 'POST', body: { device_code: start.device_code } },
    );
    if (polled.status === 429) {
      wait = retryAfterSeconds(polled.headers, start.interval);
      continue;
    }
    const result = polled.body;
    switch (result.status) {
      case 'pending':
        wait = result.interval;
        continue;
      case 'denied':
        throw new CliError('Autorização cancelada no navegador. Nada foi conectado.');
      case 'expired':
        throw expired();
      case 'approved': {
        const config: CliConfig = {
          api_url: options.apiUrl,
          api_key: result.api_key,
          key_id: result.key_id,
          project_id: result.project_id,
          project_name: result.project_name,
          mode: result.mode,
          email: result.email,
          // O segredo local continua o mesmo entre logins: o `.env` do projeto não muda.
          webhook_secret: previous?.webhook_secret ?? generateWebhookSecret(),
        };
        await writeConfig(path, config);
        if (previous && previous.api_key !== config.api_key) {
          await revokeQuietly(io, previous);
        }
        io.out('');
        io.out(`✓ Autorizado como ${config.email}`);
        io.out(`  Projeto ${config.project_name} · modo ${modeLabel(config.mode)}`);
        io.out(`  Key salva em ${path} (${maskKey(config.api_key)})`);
        io.out('');
        io.out('Próximo passo:');
        io.out('  npx zapet listen --forward localhost:3000/api/webhook');
        return config;
      }
    }
  }
}

/** `npx zapet logout`: revoga a key do CLI no Zapet e apaga o arquivo. */
export async function revokeQuietly(io: CliIO, config: CliConfig): Promise<boolean> {
  try {
    await apiRequest(io.fetch, config.api_url, CLI_LOGOUT_PATH, {
      method: 'POST',
      apiKey: config.api_key,
    });
    return true;
  } catch {
    return false;
  }
}

export function modeLabel(mode: string): string {
  return mode === 'live' ? 'produção' : 'teste';
}

function expired(): CliError {
  return new CliError('O pedido de login expirou. Rode npx zapet login de novo.');
}
