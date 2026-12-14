// Modelo comum dos documentos legais do site (/termos, /privacidade, /dpa, /reembolso). O texto de
// cada um mora no seu arquivo (`terms.ts`, `privacy.ts`, `dpa.ts`, `refund.ts`); a versão, o
// caminho e o título moram em `@zapet/contracts` (`LEGAL_DOCUMENTS`), o ponto único que o
// clickwrap também lê.
//
// Onde falta um dado que só o fundador tem, o texto leva um marcador visível: `[PREENCHER: ...]`
// (política de privacidade, F1-06) ou `[REVISAR: ...]` (termos, DPA e reembolso, F4-09). A página
// destaca o marcador e os testes listam todos, para nenhum ir ao ar esquecido.

import { LEGAL_DOCUMENTS, type LegalDocumentId } from '@zapet/contracts';

/** Trecho de texto ou link. */
export type Inline = string | { readonly text: string; readonly href: string };

/** Parágrafo (texto ou trechos com link), lista, tabela ou subtítulo. */
export type Block =
  | string
  | readonly Inline[]
  | { readonly list: readonly (string | readonly Inline[])[] }
  | {
      readonly table: {
        readonly head: readonly string[];
        readonly rows: readonly (readonly string[])[];
      };
    }
  | { readonly h3: string };

export interface Section {
  /** Âncora do título (`#id`). */
  readonly id: string;
  readonly title: string;
  readonly blocks: readonly Block[];
}

export interface LegalDocument {
  readonly id: LegalDocumentId;
  /** Texto curto para a `<meta name="description">`. */
  readonly description: string;
  readonly intro: readonly Block[];
  readonly sections: readonly Section[];
}

/** Marcador de dado que só o fundador pode dar. */
export const PLACEHOLDER = /\[(?:PREENCHER|REVISAR): [^\]]+\]/g;

/** Link para outro documento legal do site, com o nome dele. */
export function docLink(id: LegalDocumentId, text?: string): Inline {
  const info = LEGAL_DOCUMENTS[id];
  return { text: text ?? info.title.toLowerCase(), href: info.path };
}

const MONTHS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

/** `2026-12-12` → `12 de dezembro de 2026`. */
export function versionLabel(version: string): string {
  const [year, month, day] = version.split('-').map(Number);
  const name = MONTHS[(month ?? 0) - 1];
  if (year === undefined || day === undefined || name === undefined) {
    throw new RangeError(`versão inválida: ${version}`);
  }
  return `${day} de ${name} de ${year}`;
}

/** Todos os textos do documento, na ordem, para busca e testes. */
export function documentText(doc: Pick<LegalDocument, 'intro' | 'sections'>): string {
  const parts: string[] = [];
  const inline = (item: Inline) => (typeof item === 'string' ? item : item.text);
  const paragraph = (value: string | readonly Inline[]) =>
    typeof value === 'string' ? value : value.map(inline).join('');
  const block = (value: Block) => {
    if (typeof value === 'string' || Array.isArray(value)) {
      parts.push(paragraph(value as string | readonly Inline[]));
    } else if ('list' in value) {
      for (const item of value.list) parts.push(paragraph(item));
    } else if ('table' in value) {
      parts.push(value.table.head.join(' '));
      for (const row of value.table.rows) parts.push(row.join(' '));
    } else if ('h3' in value) {
      parts.push(value.h3);
    }
  };
  for (const item of doc.intro) block(item);
  for (const section of doc.sections) {
    parts.push(section.title);
    for (const item of section.blocks) block(item);
  }
  return parts.join('\n');
}

/** Marcadores ainda no texto, sem repetição, na ordem em que aparecem. */
export function documentPendingFields(doc: Pick<LegalDocument, 'intro' | 'sections'>): string[] {
  return [...new Set(documentText(doc).match(PLACEHOLDER) ?? [])];
}
