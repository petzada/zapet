import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mascot, mascotFile, mascotPoses } from './mascot.ts';

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

const design = {
  tokens: read('../../../design/tokens.css'),
  components: read('../../../design/components.css'),
  shell: read('../../../design/telas/shell.css'),
};
const ui = {
  tokens: read('../css/tokens.css'),
  components: read('../css/components.css'),
  shell: read('../css/shell.css'),
};

// Regras que só servem às pranchas de design (fundo da prancha, capa e rótulo dos quadros).
// Ficam fora do pacote: têm cor solta e pintariam o <body> dos apps.
const BOARD_ONLY = /^ {2}(body|\.boards|\.cover|\.blabel)\b.*\n/gm;

function declared(css: string): Set<string> {
  return new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1] ?? ''));
}

function block(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `bloco ${selector}`).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf('\n}', start));
}

describe('CSS do pacote × desenho', () => {
  it('tokens.css é o do design, sem nenhum valor mudado', () => {
    expect(ui.tokens).toBe(design.tokens);
  });

  it('components.css é o do design', () => {
    expect(ui.components).toBe(design.components);
  });

  it('shell.css é o do design, menos as regras das pranchas', () => {
    expect(ui.shell).toBe(design.shell.replace(BOARD_ONLY, ''));
    expect(ui.shell).not.toMatch(/^ {2}body\b/m);
  });
});

describe('tokens', () => {
  const light = declared(block(ui.tokens, ':root'));
  const dark = declared(block(ui.tokens, '[data-theme="dark"]'));

  it('o escuro só redefine papéis que existem no claro', () => {
    expect([...dark].filter((name) => !light.has(name))).toEqual([]);
  });

  it('o escuro redefine os papéis de texto, fundo e primário', () => {
    for (const name of ['--color-text', '--color-bg', '--color-surface', '--color-primary']) {
      expect(dark.has(name), name).toBe(true);
    }
  });

  it('as peças só usam variáveis que existem', () => {
    const known = new Set([...light, ...declared(ui.components), ...declared(ui.shell)]);
    const used = [...`${ui.components}\n${ui.shell}`.matchAll(/var\((--[a-z0-9-]+)/g)].map(
      (m) => m[1] ?? '',
    );
    expect([...new Set(used)].filter((name) => !known.has(name))).toEqual([]);
  });
});

describe('mascote', () => {
  it('tem as 6 poses do design, em WebP com transparência', () => {
    expect(mascotPoses).toHaveLength(6);
    for (const pose of mascotPoses) {
      const file = new URL(`../mascote/${mascotFile(pose)}`, import.meta.url);
      expect(existsSync(file), pose).toBe(true);
      const bytes = readFileSync(file);
      expect(bytes.subarray(0, 4).toString('latin1')).toBe('RIFF');
      expect(bytes.subarray(8, 12).toString('latin1')).toBe('WEBP');
      // WebP estendido (VP8X): largura e altura - 1 em 24 bits, e o bit de alfa nas flags.
      expect(bytes.subarray(12, 16).toString('latin1')).toBe('VP8X');
      expect((bytes[20] ?? 0) & 0x10, `${pose} com alfa`).toBe(0x10);
      expect(bytes.readUIntLE(24, 3) + 1).toBe(mascot[pose].width);
      expect(bytes.readUIntLE(27, 3) + 1).toBe(mascot[pose].height);
    }
  });
});
