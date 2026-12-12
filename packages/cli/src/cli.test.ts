// CLI (F5-02) em Node, sem a API: argumentos, arquivo de configuração com permissão restrita,
// assinatura conferida pelo SDK, entrega no localhost e o login contra uma API falsa. O caminho
// inteiro (API de verdade no workerd, túnel e localhost) está no E2E de `apps/api/src/tunnel`.
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as contracts from '@zapet/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Webhooks } from 'zapet';
import { configDir, configPath, maskKey, readConfig, writeConfig } from './config.js';
import type { CliIO } from './io.js';
import { forwardEvent, forwardUrl } from './listen.js';
import * as protocol from './protocol.js';
import { parseArgs, run } from './run.js';
import { signPayload } from './sign.js';

const KEY = 'zp_test_4fK9abcdefghijklmnopqrstuvwxyz12';

function fakeIO(fetchImpl: CliIO['fetch'], env: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const opened: string[] = [];
  const io: CliIO = {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    env,
    fetch: fetchImpl,
    openBrowser: (url) => opened.push(url),
    sleep: async () => {},
    hostname: () => 'MacBook da Ana',
  };
  return { io, out, err, opened };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('@zapet/cli', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'zapet-cli-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('as constantes repetidas no CLI batem com o contrato', () => {
    expect(protocol.CLI_LOGIN_PATH).toBe(contracts.CLI_LOGIN_PATH);
    expect(protocol.CLI_LOGIN_TOKEN_PATH).toBe(contracts.CLI_LOGIN_TOKEN_PATH);
    expect(protocol.CLI_LOGOUT_PATH).toBe(contracts.CLI_LOGOUT_PATH);
    expect(protocol.CLI_WHOAMI_PATH).toBe(contracts.CLI_WHOAMI_PATH);
    expect(protocol.CLI_LISTEN_PATH).toBe(contracts.CLI_LISTEN_PATH);
    expect(protocol.CLI_LISTEN_PING).toBe(contracts.CLI_LISTEN_PING);
    expect(protocol.CLI_LISTEN_CLOSE_EXPIRED).toBe(contracts.CLI_LISTEN_CLOSE_EXPIRED);
    expect(protocol.CLI_DEVICE_NAME_MAX_LENGTH).toBe(contracts.CLI_DEVICE_NAME_MAX_LENGTH);
    expect(protocol.WEBHOOK_SIGNATURE_HEADER).toBe(contracts.WEBHOOK_SIGNATURE_HEADER);
    expect(protocol.FORWARD_TIMEOUT_MS).toBe(contracts.WEBHOOK_TIMEOUT_MS);
  });

  it('lê os argumentos', () => {
    expect(parseArgs(['listen', '--forward', 'localhost:3000/hook', '--events=a,b'])).toEqual({
      command: 'listen',
      flags: { forward: 'localhost:3000/hook', events: 'a,b' },
    });
    expect(parseArgs(['login', '--no-browser'])).toEqual({
      command: 'login',
      flags: { 'no-browser': true },
    });
    expect(() => parseArgs(['listen', '--forward'])).toThrow('Falta o valor de --forward.');
  });

  it('ajuda, versão e comando desconhecido', async () => {
    const { io, out, err } = fakeIO(async () => json({}), { ZAPET_CONFIG_DIR: dir });
    expect(await run(['--help'], io)).toBe(0);
    expect(out.join('\n')).toContain('npx zapet listen --forward <url>');
    expect(await run(['-v'], io)).toBe(0);
    expect(out.at(-1)).toBe(protocol.VERSION);
    expect(await run(['voar'], io)).toBe(1);
    expect(err.at(-1)).toBe('✗ Comando desconhecido: voar. Veja npx zapet --help.');
    expect(await run(['listen'], io)).toBe(1);
    expect(err.at(-1)).toBe('✗ Você ainda não entrou. Rode npx zapet login.');
  });

  it('pasta de configuração por sistema', () => {
    expect(configDir({ ZAPET_CONFIG_DIR: '/x' }, 'linux')).toBe('/x');
    expect(configDir({ XDG_CONFIG_HOME: '/home/a/.cfg' }, 'linux')).toBe(
      join('/home/a/.cfg', 'zapet'),
    );
    expect(configDir({ APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'win32')).toBe(
      join('C:\\Users\\a\\AppData\\Roaming', 'zapet'),
    );
  });

  it('a key fica no arquivo com permissão restrita e só o começo aparece', async () => {
    const path = join(dir, 'sub', 'config.json');
    const config = {
      api_url: 'https://api.zapet.dev',
      api_key: KEY,
      key_id: 'key_1',
      project_id: 'proj_1',
      project_name: 'Clínica',
      mode: 'test' as const,
      email: 'ana@exemplo.test',
      webhook_secret: 'whsec_x',
    };
    await writeConfig(path, config);
    expect(await readConfig(path)).toEqual(config);
    if (process.platform !== 'win32') {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await stat(join(dir, 'sub'))).mode & 0o777).toBe(0o700);
    }
    expect(maskKey(KEY)).toBe('zp_test_4fK9…');
    expect(maskKey('qualquer')).toBe('…');
    expect(await readConfig(join(dir, 'nao-existe.json'))).toBeNull();
  });

  it('a assinatura local é aceita pelo zapet.webhooks.verify do SDK', async () => {
    const secret = 'whsec_teste_local';
    const body = JSON.stringify({ id: 'evt_1', type: 'message.received' });
    const now = Math.floor(Date.now() / 1000);
    const signature = await signPayload(secret, body, now);
    expect(signature).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    const webhooks = new Webhooks(secret);
    expect(await webhooks.verifySignature(body, signature)).toBe(true);
    expect(await webhooks.sign(body, { timestampSeconds: now })).toBe(signature);
    expect(await webhooks.verifySignature(`${body} `, signature)).toBe(false);
  });

  it('endereço do --forward', () => {
    expect(forwardUrl('localhost:3000/api/webhook')).toBe('http://localhost:3000/api/webhook');
    expect(forwardUrl('https://dev.exemplo.test/hook')).toBe('https://dev.exemplo.test/hook');
    expect(() => forwardUrl('ftp://localhost/x')).toThrow('http ou https');
  });

  describe('entrega no localhost', () => {
    let server: Server;
    let port = 0;
    const received: { headers: IncomingMessage['headers']; body: string }[] = [];
    let status = 200;

    beforeEach(async () => {
      received.length = 0;
      status = 200;
      server = createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          received.push({ headers: req.headers, body });
          res.statusCode = status;
          res.end('ok');
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      port = (server.address() as { port: number }).port;
    });

    afterEach(async () => {
      await new Promise((resolve) => server.close(resolve));
    });

    it('POST assinado, com o status do endpoint; endpoint fora do ar não derruba', async () => {
      const body = JSON.stringify({ id: 'evt_2', type: 'message.received' });
      const result = await forwardEvent(
        { fetch },
        `http://127.0.0.1:${port}/api/webhook`,
        'whsec_a',
        body,
      );
      expect(result.status).toBe(200);
      expect(received).toHaveLength(1);
      expect(received[0]?.body).toBe(body);
      expect(received[0]?.headers['user-agent']).toBe(protocol.USER_AGENT);
      const signature = String(received[0]?.headers['zapet-signature']);
      expect(await new Webhooks('whsec_a').verifySignature(body, signature)).toBe(true);

      status = 500;
      expect(
        (await forwardEvent({ fetch }, `http://127.0.0.1:${port}/x`, 'whsec_a', body)).status,
      ).toBe(500);

      const down = await forwardEvent({ fetch }, 'http://127.0.0.1:1/x', 'whsec_a', body);
      expect(down).toMatchObject({ status: null, error: 'não conectou' });
    });
  });

  describe('login contra uma API falsa', () => {
    const start = {
      device_code: `zpcli_WDJBMJHT_${'a'.repeat(40)}`,
      user_code: 'WDJB-MJHT',
      verification_uri: 'https://app.zapet.dev/cli',
      verification_uri_complete: 'https://app.zapet.dev/cli?code=WDJB-MJHT',
      expires_in: 600,
      interval: 5,
    };
    const approved = {
      status: 'approved',
      api_key: KEY,
      key_id: 'key_9',
      project_id: 'proj_1',
      project_name: 'Clínica Sorriso',
      mode: 'test',
      email: 'ana@exemplo.test',
    };

    it('pendente, 429, autorizado: salva, mostra só o começo da key e revoga a anterior', async () => {
      const calls: { url: string; init: RequestInit | undefined }[] = [];
      const answers = [
        json(start, 201),
        json({ status: 'pending', interval: 5 }),
        json({ code: 'rate_limited' }, 429, { 'Retry-After': '7' }),
        json(approved),
        new Response(null, { status: 204 }),
      ];
      const { io, out, opened } = fakeIO(
        async (url, init) => {
          calls.push({ url, init });
          const answer = answers.shift();
          if (!answer) throw new Error('chamada a mais');
          return answer;
        },
        { ZAPET_CONFIG_DIR: dir },
      );
      // Login anterior: a key antiga é revogada depois do novo.
      await writeConfig(configPath(io.env), {
        api_url: 'http://api.exemplo.test',
        api_key: 'zp_test_ANTIGAabcdefghijklmnopqrstuvwxyz',
        key_id: 'key_old',
        project_id: 'proj_1',
        project_name: 'x',
        mode: 'test',
        email: 'ana@exemplo.test',
        webhook_secret: 'whsec_mesmo',
      });

      expect(await run(['login', '--api-url', 'http://api.exemplo.test'], io)).toBe(0);
      expect(opened).toEqual([start.verification_uri_complete]);
      expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
        '/cli/login',
        '/cli/login/token',
        '/cli/login/token',
        '/cli/login/token',
        '/cli/logout',
      ]);
      expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ device_name: 'MacBook da Ana' });
      expect((calls[4]?.init?.headers as Record<string, string> | undefined)?.Authorization).toBe(
        'Bearer zp_test_ANTIGAabcdefghijklmnopqrstuvwxyz',
      );

      const text = out.join('\n');
      expect(text).toContain('Seu código: WDJB-MJHT');
      expect(text).toContain('✓ Autorizado como ana@exemplo.test');
      expect(text).toContain('Projeto Clínica Sorriso · modo teste');
      expect(text).toContain('zp_test_4fK9…');
      expect(text).not.toContain(KEY);
      expect(text).not.toContain(start.device_code);

      const saved = await readConfig(configPath(io.env));
      expect(saved).toMatchObject({ api_key: KEY, webhook_secret: 'whsec_mesmo', mode: 'test' });
      expect(await readFile(configPath(io.env), 'utf8')).toContain(KEY);
    });

    it('cancelado e vencido encerram com mensagem em pt-BR', async () => {
      for (const [status, message] of [
        ['denied', '✗ Autorização cancelada no navegador. Nada foi conectado.'],
        ['expired', '✗ O pedido de login expirou. Rode npx zapet login de novo.'],
      ] as const) {
        const answers = [json(start, 201), json({ status })];
        const { io, err } = fakeIO(async () => answers.shift() ?? json({}), {
          ZAPET_CONFIG_DIR: dir,
        });
        expect(
          await run(['login', '--no-browser', '--api-url', 'http://api.exemplo.test'], io),
        ).toBe(1);
        expect(err.at(-1)).toBe(message);
      }
      expect(await readConfig(join(dir, 'config.json'))).toBeNull();
    });

    it('erro da API vira a mensagem do problem+json', async () => {
      const { io, err } = fakeIO(
        async () =>
          json(
            { code: 'browser_requests_blocked', detail: 'Bloqueado.', hint: 'Use o terminal.' },
            403,
          ),
        { ZAPET_CONFIG_DIR: dir },
      );
      expect(await run(['login', '--api-url', 'http://api.exemplo.test'], io)).toBe(1);
      expect(err.at(-1)).toBe('✗ Bloqueado.\nUse o terminal.');
    });
  });
});
