// O SDK se apoia no contrato: tipos e operações saem da OpenAPI de @zapet/contracts, e toda
// operação tem método no SDK. Também garante que o código publicado não usa API só do Node.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ERROR_CODES, WEBHOOK_SIGNATURE_HEADER as SERVER_SIGNATURE_HEADER } from '@zapet/contracts';
import { describe, expect, it } from 'vitest';
import { GENERATED_PATH, generateSource, operations, readOpenApi } from '../scripts/codegen.ts';
import { ErrorCodeValues, OPERATIONS } from './generated/openapi.js';
import { RESOURCE_OPERATIONS } from './resources.js';
import { VERSION } from './version.js';
import { WEBHOOK_SIGNATURE_HEADER } from './webhooks.js';

const SRC = fileURLToPath(new URL('.', import.meta.url));

describe('contrato', () => {
  it('src/generated/openapi.ts está em dia com a OpenAPI', async () => {
    expect(readFileSync(GENERATED_PATH, 'utf8')).toBe(await generateSource());
  });

  it('toda operação da OpenAPI tem método no SDK', () => {
    const ids = operations(readOpenApi()).map((op) => op.id);
    expect(Object.keys(OPERATIONS).sort()).toEqual([...ids].sort());
    expect(Object.keys(RESOURCE_OPERATIONS).sort()).toEqual([...ids].sort());
  });

  it('catálogo de erros e header de assinatura iguais aos do servidor', () => {
    expect([...ErrorCodeValues]).toEqual([...ERROR_CODES]);
    expect(WEBHOOK_SIGNATURE_HEADER).toBe(SERVER_SIGNATURE_HEADER);
  });

  it('VERSION igual à do package.json', () => {
    const pkg = JSON.parse(readFileSync(join(SRC, '../package.json'), 'utf8')) as {
      version: string;
    };
    expect(VERSION).toBe(pkg.version);
  });
});

describe('portabilidade (Node, Deno, Bun, Edge)', () => {
  it('o código publicado não usa API exclusiva do Node', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    );
    expect(files.length).toBeGreaterThan(5);
    const forbidden = /from ['"]node:|\brequire\(|\bBuffer\b|\bprocess\.env\b|__dirname/;
    const code = (f: string) =>
      readFileSync(join(SRC, f), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
    const offenders = files.filter((f) => forbidden.test(code(f)));
    expect(offenders).toEqual([]);
  });
});
