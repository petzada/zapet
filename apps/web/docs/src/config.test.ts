import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import siteConfig from '../site.config.json';
import { normalizeDomain, resolveDomain, SITE, siteUrls } from './config.ts';

describe('configuração do domínio', () => {
  it('monta os endereços a partir do domínio raiz', () => {
    expect(siteUrls('zapet.example')).toEqual({
      domain: 'zapet.example',
      site: 'https://zapet.example',
      docs: 'https://docs.zapet.example',
      api: 'https://api.zapet.example',
      app: 'https://app.zapet.example',
    });
  });

  it('aceita o domínio com protocolo, barra, espaço e maiúsculas', () => {
    expect(normalizeDomain(' https://Zapet.Example/ ')).toBe('zapet.example');
  });

  it.each(['', 'zapet', 'zapet .example', 'zapet.example/docs', 'http://'])(
    'recusa "%s"',
    (value) => {
      expect(() => normalizeDomain(value)).toThrow(/Domínio inválido/);
    },
  );

  it('a variável de ambiente ganha do arquivo; vazia, vale o arquivo', () => {
    expect(resolveDomain('zapet.example', 'outro.example')).toBe('zapet.example');
    expect(resolveDomain(undefined, 'outro.example')).toBe('outro.example');
    expect(resolveDomain('  ', 'outro.example')).toBe('outro.example');
  });

  it('o domínio em uso sai da variável VITE_ZAPET_DOMAIN ou do site.config.json', () => {
    const fromEnv: unknown = import.meta.env.VITE_ZAPET_DOMAIN;
    const expected = resolveDomain(
      typeof fromEnv === 'string' ? fromEnv : undefined,
      siteConfig.domain,
    );
    expect(SITE.domain).toBe(expected);
  });
});

describe('domínio nunca fixo no código', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));

  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
  }

  it('nenhum arquivo de src/ ou content/ escreve o domínio à mão', () => {
    const offenders = [...files(join(root, 'src')), ...files(join(root, 'content'))]
      .filter((path) => readFileSync(path, 'utf8').includes(siteConfig.domain))
      .map((path) => relative(root, path));
    expect(offenders).toEqual([]);
  });
});
