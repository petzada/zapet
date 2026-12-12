import { describe, expect, it } from 'vitest';
import { CURRENT_TERMS_VERSION, LEGAL_DOCUMENTS } from './legal.js';

describe('documentos legais (F4-09)', () => {
  it('cada versão é uma data AAAA-MM-DD válida', () => {
    for (const doc of Object.values(LEGAL_DOCUMENTS)) {
      expect(doc.version, doc.path).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${doc.version}T00:00:00Z`).toISOString().slice(0, 10), doc.path).toBe(
        doc.version,
      );
    }
  });

  it('o clickwrap grava a versão dos termos', () => {
    expect(CURRENT_TERMS_VERSION).toBe(LEGAL_DOCUMENTS.terms.version);
  });

  it('a versão dos termos é a mais recente: os termos incorporam os outros documentos', () => {
    for (const doc of Object.values(LEGAL_DOCUMENTS)) {
      expect(CURRENT_TERMS_VERSION >= doc.version, doc.path).toBe(true);
    }
  });

  it('os caminhos não se repetem', () => {
    const paths = Object.values(LEGAL_DOCUMENTS).map((doc) => doc.path);
    expect(new Set(paths).size).toBe(paths.length);
  });
});
