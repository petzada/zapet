import { ERROR_CODES } from '@zapet/contracts';
import { describe, expect, it } from 'vitest';
import { siteUrls } from '../config.ts';
import routes from '../routes.ts';
import { fillPlaceholders, guidePages, parseGuide } from './pages.ts';
import {
  errorsIndexPath,
  LLMS_FULL_PATH,
  LLMS_PATH,
  OPENAPI_PATH,
  prerenderPaths,
  REFERENCE_PATH,
} from './paths.ts';
import { findPage, source } from './source.ts';

describe('o que o build publica', () => {
  it('toda página da fonte vira arquivo no prerender', () => {
    const paths = prerenderPaths();
    for (const page of source.getPages()) {
      expect(paths, `falta ${page.url} no prerender`).toContain(page.url);
    }
  });

  it('o prerender não aponta para página que não existe', () => {
    const files = [REFERENCE_PATH, LLMS_PATH, LLMS_FULL_PATH, OPENAPI_PATH];
    const pages = prerenderPaths().filter((path) => !files.includes(path));
    expect(pages).toHaveLength(source.getPages().length);
    for (const path of pages) expect(findPage(path), path).toBeDefined();
  });

  it('llms.txt, llms-full.txt, openapi.yaml e a referência estão no prerender e têm rota', () => {
    const routePaths = routes.map((entry) => `/${entry.path ?? ''}`);
    for (const path of [REFERENCE_PATH, LLMS_PATH, LLMS_FULL_PATH, OPENAPI_PATH]) {
      expect(prerenderPaths()).toContain(path);
      expect(routePaths).toContain(path);
    }
  });

  it('uma página por code, mais o índice', () => {
    expect(errorsIndexPath()).toBe('/errors');
    const errorPaths = prerenderPaths().filter((path) => path.startsWith('/errors/'));
    expect(errorPaths).toHaveLength(ERROR_CODES.length);
  });

  it('acha a página com ou sem barra no fim', () => {
    expect(findPage('/errors/not_found/')?.url).toBe('/errors/not_found');
    expect(findPage('/')?.url).toBe('/');
    expect(findPage('/nao-existe')).toBeUndefined();
  });
});

describe('guias em Markdown', () => {
  it('todo guia tem título, descrição e nenhum marcador sobrando', () => {
    const guides = guidePages();
    expect(guides.map((guide) => guide.file)).toContain('index.md');
    for (const guide of guides) {
      expect(guide.title.length).toBeGreaterThan(0);
      expect(guide.description.length).toBeGreaterThan(0);
      // `}}` sozinho é JSON aninhado nos exemplos; marcador é `{{nome}}`.
      expect(guide.markdown).not.toMatch(/\{\{\s*\w+\s*\}\}/);
    }
  });

  it('os marcadores recebem os endereços da configuração', () => {
    const site = siteUrls('zapet.example');
    expect(fillPlaceholders('{{api}}/v1 {{docs}} {{site}} {{app}} {{errors}}', site)).toBe(
      'https://api.zapet.example/v1 https://docs.zapet.example https://zapet.example https://app.zapet.example /errors',
    );
  });

  it('marcador desconhecido quebra o build em vez de sair na página', () => {
    expect(() => fillPlaceholders('{{dominio}}')).toThrow(/Marcador desconhecido/);
  });

  it('guia sem frontmatter completo é recusado', () => {
    expect(() => parseGuide('x.md', '---\ntitle: Só título\n---\nTexto')).toThrow(/x\.md/);
  });
});
