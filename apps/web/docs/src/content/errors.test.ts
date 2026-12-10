import { ERROR_CATALOG, ERROR_CODES, type Problem, problemTypeUrl } from '@zapet/contracts';
import { describe, expect, it } from 'vitest';
import { ERROR_GUIDES, errorExample, errorPageMarkdown, errorsIndexMarkdown } from './errors.ts';
import { errorPagePath, errorsIndexPath } from './paths.ts';
import { source } from './source.ts';

describe('páginas de erro', () => {
  it('o catálogo tem os codes que a doc espera cobrir (não está vazio)', () => {
    expect(ERROR_CODES.length).toBeGreaterThan(0);
    expect(Object.keys(ERROR_CATALOG).sort()).toEqual([...ERROR_CODES].sort());
  });

  it.each(ERROR_CODES)('%s tem página no caminho do `type` que a API devolve', (code) => {
    const path = new URL(problemTypeUrl(code)).pathname;
    expect(errorPagePath(code)).toBe(path);

    const page = source.getPageByUrl(path);
    expect(page, `falta a página de ${code}`).toBeDefined();
    expect(page?.data.title).toBe(code);
    expect(page?.data.description).toContain(String(ERROR_CATALOG[code].status));
    expect(page?.data.description).toContain(ERROR_CATALOG[code].title);
  });

  it.each(ERROR_CODES)('%s explica causa, solução e traz o exemplo do catálogo', (code) => {
    const markdown = errorPageMarkdown(code);
    for (const heading of [
      '## Por que acontece',
      '## Como resolver',
      '## Posso tentar de novo?',
      '## Exemplo de resposta',
    ]) {
      expect(markdown).toContain(heading);
    }

    const guide = ERROR_GUIDES[code];
    expect(guide.summary.length).toBeGreaterThan(10);
    expect(guide.causes.length).toBeGreaterThan(0);
    expect(guide.fixes.length).toBeGreaterThan(0);

    const problem = JSON.parse(errorExample(code)) as Problem;
    expect(problem.code).toBe(code);
    expect(problem.status).toBe(ERROR_CATALOG[code].status);
    expect(problem.title).toBe(ERROR_CATALOG[code].title);
    expect(problem.type).toBe(problemTypeUrl(code));
    expect(markdown).toContain(errorExample(code));
  });

  it('não existe página de erro fora do catálogo', () => {
    const dir = `${errorsIndexPath()}/`;
    const pages = source
      .getPages()
      .map((page) => page.url)
      .filter((url) => url.startsWith(dir));
    expect(pages.sort()).toEqual(ERROR_CODES.map(errorPagePath).sort());
  });

  it('os guias cobrem exatamente os codes do catálogo', () => {
    expect(Object.keys(ERROR_GUIDES).sort()).toEqual([...ERROR_CODES].sort());
  });

  it('o índice lista todos os codes com link para a página', () => {
    expect(source.getPageByUrl(errorsIndexPath())).toBeDefined();
    const markdown = errorsIndexMarkdown();
    for (const code of ERROR_CODES) {
      expect(markdown).toContain(`[\`${code}\`](${errorPagePath(code)})`);
    }
  });

  it('exemplo com retry_after só nos erros que mandam esperar', () => {
    const withRetry = ERROR_CODES.filter(
      (code) => ERROR_GUIDES[code].example.retry_after !== undefined,
    );
    expect(withRetry.sort()).toEqual(['provider_unavailable', 'rate_limited']);
  });
});
