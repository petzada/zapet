import { ERROR_CODES } from '@zapet/contracts';
import { describe, expect, it } from 'vitest';
import siteConfig from '../../site.config.json';
import { SITE, siteUrls } from '../config.ts';
import { loader as llmsLoader } from '../routes/llms.ts';
import { loader as llmsFullLoader } from '../routes/llms-full.ts';
import { loader as openapiLoader } from '../routes/openapi.ts';
import { errorPagePath, OPENAPI_PATH } from './paths.ts';
import { absoluteLinks, DOCS_TITLE, llmsFull, llmsIndex, source } from './source.ts';

describe('llms.txt', () => {
  it('é gerado no formato do llms.txt: título, resumo e links', () => {
    const text = llmsIndex();
    const lines = text.split('\n');
    expect(lines[0]).toBe(`# ${DOCS_TITLE}`);
    expect(lines.some((line) => line.startsWith('> '))).toBe(true);
    expect(text).toContain(`${SITE.docs}${OPENAPI_PATH}`);
    expect(text).toContain(SITE.api);
  });

  it('tem um link para cada página da fonte, com descrição', () => {
    const text = llmsIndex();
    const pages = source.getPages();
    expect(pages.length).toBeGreaterThan(ERROR_CODES.length);
    for (const page of pages) {
      expect(text).toContain(`[${page.data.title}](${SITE.docs}${page.url}): `);
    }
  });

  it('tem o link da página de cada code e a lista do catálogo', () => {
    const text = llmsIndex();
    for (const code of ERROR_CODES) {
      expect(text).toContain(`(${SITE.docs}${errorPagePath(code)})`);
      expect(text).toContain(`\`${code}\``);
    }
  });

  it('a rota /llms.txt responde o mesmo texto, como text/plain', async () => {
    const response = llmsLoader();
    expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(await response.text()).toBe(llmsIndex());
  });
});

describe('llms-full.txt', () => {
  it('traz todas as páginas inteiras, da mesma fonte das telas', async () => {
    const text = await llmsFull();
    for (const page of source.getPages()) {
      expect(text).toContain(`# ${page.data.title}`);
      expect(text).toContain(`URL: ${SITE.docs}${page.url}`);
      expect(text).toContain(absoluteLinks(page.data.markdown, SITE));
    }
  });

  it('não deixa link relativo: o texto é lido fora do site', async () => {
    expect(await llmsFull()).not.toMatch(/\]\(\//);
  });

  it('a rota /llms-full.txt responde o mesmo texto, como text/plain', async () => {
    const response = await llmsFullLoader();
    expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(await response.text()).toBe(await llmsFull());
  });
});

describe('openapi.yaml', () => {
  it('a rota /openapi.yaml serve o contrato de @zapet/contracts', async () => {
    const response = openapiLoader();
    expect(response.headers.get('Content-Type')).toContain('yaml');
    const text = await response.text();
    expect(text).toMatch(/^openapi: 3\.1\./m);
    for (const code of ERROR_CODES) expect(text).toContain(`- ${code}`);
  });
});

describe('domínio vindo da configuração', () => {
  const other = siteUrls('zapet.example');
  // O `type` do exemplo de erro vem pronto de `@zapet/contracts` (o que a API devolve
  // de verdade); o resto do texto tem de seguir o domínio configurado.
  const withoutProblemType = (text: string) =>
    text
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('"type":'))
      .join('\n');

  it('trocar o domínio troca todos os endereços do llms.txt', () => {
    const text = llmsIndex(other);
    expect(text).toContain('https://docs.zapet.example/errors/not_found');
    expect(text).toContain('https://api.zapet.example');
    expect(text).not.toContain(siteConfig.domain);
  });

  it('trocar o domínio troca todos os endereços do llms-full.txt', async () => {
    const text = withoutProblemType(await llmsFull(other));
    expect(text).toContain('https://api.zapet.example/v1/instances/');
    expect(text).toContain('https://docs.zapet.example/llms.txt');
    expect(text).not.toContain(siteConfig.domain);
  });
});
