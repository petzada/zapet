// Entrada e saída do CLI, injetáveis para os testes: terminal, navegador, relógio e rede.
import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import type { FetchLike } from './http.js';

export interface CliIO {
  /** Uma linha na saída padrão. */
  out(line: string): void;
  /** Uma linha na saída de erro. */
  err(line: string): void;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: FetchLike;
  /** Abre a URL no navegador; falha em silêncio (a URL também é impressa). */
  openBrowser(url: string): void;
  sleep(ms: number): Promise<void>;
  /** Nome do aparelho, vira o nome da key no painel. */
  hostname(): string;
}

export function systemIO(): CliIO {
  return {
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
    env: process.env,
    fetch: (input, init) => fetch(input, init),
    openBrowser,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    hostname: () => {
      try {
        return hostname();
      } catch {
        return 'terminal';
      }
    },
  };
}

function openBrowser(url: string): void {
  // Só abre http(s), e nunca passa por um shell (a URL vem da API, mas não confiamos nela).
  if (!/^https?:\/\//i.test(url)) return;
  const [command, args]: [string, string[]] =
    process.platform === 'win32'
      ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // Sem navegador (servidor, SSH): a URL já está na tela.
  }
}
