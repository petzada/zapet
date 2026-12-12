// Base de conhecimento do agente (F8-05, D-135): texto colado ou arquivo de texto, cortado em
// trechos na gravação e buscado por texto em português (`tsvector`, migration 0025). Busca
// simples e barata, sem serviço pago nem embedding: o agente pede com as palavras da dúvida e
// recebe os trechos que mais casam.
//
// Isolamento: toda consulta filtra por `tenant_id` E `agent_id` (a RLS é a segunda barreira):
// a base de um agente nunca aparece para outro agente da mesma conta, nem para outra conta.
// Limites (tamanho por documento, total por agente, quantidade) são constantes daqui.
// Nada do texto vai para log.
import type { AgentKnowledgeDocument } from '@zapet/contracts';
import { type Db, isUuid, lockPlan, type TenantTx } from '@zapet/db';
import { ApiError } from '../../errors.js';
import { fromPublicId, toPublicId } from '../../ids.js';
import type { ApiKeyAuth } from '../../keys/middleware.js';
import { requireAgents } from '../policy.js';
import { findAgentForKey } from '../store.js';

/** Caracteres por documento. */
export const KB_MAX_DOCUMENT_CHARS = 100_000;
/** Caracteres somados de todos os documentos de um agente. */
export const KB_MAX_AGENT_CHARS = 500_000;
/** Documentos por agente. */
export const KB_MAX_DOCUMENTS = 50;
/** Tamanho alvo de cada trecho guardado (e devolvido ao modelo). */
export const KB_CHUNK_CHARS = 1_200;
/** Trechos devolvidos por busca. */
export const KB_SEARCH_RESULTS = 3;
/** Palavras usadas da pergunta. */
export const KB_QUERY_TERMS = 12;

const FILE_RE = /\.(txt|md|csv)$/i;
/** Config de texto do Postgres usada na gravação e na busca (stemming em português). */
const TS_CONFIG = 'portuguese';

export interface KnowledgeInput {
  readonly title: string;
  readonly text: string;
  readonly filename: string | null;
}

type DocumentRow = {
  id: string;
  agent_id: string;
  title: string;
  source: 'text' | 'file';
  filename: string | null;
  characters: number;
  created_at: Date | string;
};

/** Corpo do `POST /v1/agents/{id}/knowledge`, conferido. */
export function parseKnowledge(body: Record<string, unknown>): KnowledgeInput {
  for (const key of Object.keys(body)) {
    if (!['title', 'text', 'file'].includes(key)) {
      invalid(`O campo \`${key.slice(0, 40)}\` não existe.`, 'Mande `title` e `text` ou `file`.');
    }
  }
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (title.length < 1 || title.length > 200) {
    invalid('`title` precisa ter de 1 a 200 caracteres.');
  }
  const hasText = body.text !== undefined;
  const hasFile = body.file !== undefined;
  if (hasText === hasFile) {
    invalid(
      'Mande exatamente um de `text` ou `file`.',
      'Texto colado vai em `text`; arquivo `.txt`, `.md` ou `.csv` vai em `file` (base64).',
    );
  }
  let text: string;
  let filename: string | null = null;
  if (hasText) {
    if (typeof body.text !== 'string') invalid('`text` precisa ser texto.');
    text = body.text;
  } else {
    const file = body.file;
    if (typeof file !== 'object' || file === null || Array.isArray(file)) {
      invalid('`file` precisa ser um objeto com `filename` e `content_base64`.');
    }
    const { filename: name, content_base64: data, ...rest } = file as Record<string, unknown>;
    if (Object.keys(rest).length > 0) invalid('`file` aceita só `filename` e `content_base64`.');
    if (typeof name !== 'string' || name.length < 1 || name.length > 200 || !FILE_RE.test(name)) {
      invalid(
        '`file.filename` precisa terminar em `.txt`, `.md` ou `.csv`.',
        'Para PDF ou planilha, copie o texto e mande em `text`.',
      );
    }
    if (typeof data !== 'string' || data.length === 0 || data.length > 600_000) {
      invalid('`file.content_base64` precisa ser o arquivo em base64 (até ~440 KB).');
    }
    text = decodeText(data);
    filename = name;
  }
  text = clean(text);
  if (text.length === 0) invalid('O documento está vazio.');
  if (text.length > KB_MAX_DOCUMENT_CHARS) {
    invalid(
      `O documento tem ${text.length} caracteres; o limite é ${KB_MAX_DOCUMENT_CHARS}.`,
      'Divida em documentos menores, por assunto.',
    );
  }
  return { title, text, filename };
}

export async function listKnowledge(
  db: Db,
  auth: ApiKeyAuth,
  agentId: string,
): Promise<AgentKnowledgeDocument[]> {
  return db.withTenant(auth.tenantId, async (tx) => {
    const agent = await findAgentForKey(tx, auth, agentId);
    const rows = await tx.query<DocumentRow>(
      `SELECT id, agent_id, title, source, filename, characters, created_at
         FROM agent_knowledge_documents
        WHERE tenant_id = $1 AND agent_id = $2
        ORDER BY created_at DESC, id DESC`,
      [auth.tenantId, agent.id],
    );
    return rows.map(documentBody);
  });
}

export async function createKnowledge(
  db: Db,
  auth: ApiKeyAuth,
  agentId: string,
  input: KnowledgeInput,
): Promise<AgentKnowledgeDocument> {
  return db.withTenant(auth.tenantId, async (tx) => {
    const plan = (await lockPlan(tx, auth.tenantId))?.state.plan ?? null;
    // Agente travado: duas gravações ao mesmo tempo não passam do limite do agente.
    const agent = await findAgentForKey(tx, auth, agentId, true);
    requireAgents(plan);
    const [totals] = await tx.query<{ documents: number; characters: number }>(
      `SELECT count(*)::int AS documents, COALESCE(sum(characters), 0)::int AS characters
         FROM agent_knowledge_documents WHERE tenant_id = $1 AND agent_id = $2`,
      [auth.tenantId, agent.id],
    );
    if ((totals?.documents ?? 0) >= KB_MAX_DOCUMENTS) {
      invalid(
        `A base deste agente já tem ${KB_MAX_DOCUMENTS} documentos.`,
        'Remova documentos antigos ou junte assuntos parecidos num documento só.',
      );
    }
    if ((totals?.characters ?? 0) + input.text.length > KB_MAX_AGENT_CHARS) {
      invalid(
        `A base deste agente passaria de ${KB_MAX_AGENT_CHARS} caracteres.`,
        'Remova documentos que o agente não usa, ou deixe só o essencial.',
      );
    }
    const [row] = await tx.query<DocumentRow>(
      `INSERT INTO agent_knowledge_documents (tenant_id, agent_id, title, source, filename, characters)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, agent_id, title, source, filename, characters, created_at`,
      [
        auth.tenantId,
        agent.id,
        input.title,
        input.filename === null ? 'text' : 'file',
        input.filename,
        input.text.length,
      ],
    );
    if (!row) throw new Error('agents: INSERT da base sem linha');
    const chunks = chunkText(input.text);
    for (const [position, content] of chunks.entries()) {
      await tx.query(
        `INSERT INTO agent_knowledge_chunks (tenant_id, agent_id, document_id, position, content, search)
         VALUES ($1, $2, $3, $4, $5,
                 setweight(to_tsvector('${TS_CONFIG}', $6), 'A') || to_tsvector('${TS_CONFIG}', $5))`,
        [auth.tenantId, agent.id, row.id, position, content, input.title],
      );
    }
    return documentBody(row);
  });
}

export async function deleteKnowledge(
  db: Db,
  auth: ApiKeyAuth,
  agentId: string,
  documentId: string,
): Promise<void> {
  await db.withTenant(auth.tenantId, async (tx) => {
    const agent = await findAgentForKey(tx, auth, agentId);
    const uuid = fromPublicId('kdoc', documentId);
    const deleted =
      uuid && isUuid(uuid)
        ? await tx.query(
            `DELETE FROM agent_knowledge_documents
              WHERE tenant_id = $1 AND agent_id = $2 AND id = $3 RETURNING id`,
            [auth.tenantId, agent.id, uuid],
          )
        : [];
    if (deleted.length === 0) {
      throw new ApiError('not_found', {
        detail: `O documento ${documentId.slice(0, 64)} não existe na base deste agente.`,
        hint: 'Confira o id em GET /v1/agents/{agent_id}/knowledge.',
      });
    }
  });
}

/** O agente tem algum documento? (A ferramenta só aparece com base.) */
export async function hasKnowledge(
  tx: TenantTx,
  tenantId: string,
  agentId: string,
): Promise<boolean> {
  const [row] = await tx.query(
    'SELECT 1 FROM agent_knowledge_documents WHERE tenant_id = $1 AND agent_id = $2 LIMIT 1',
    [tenantId, agentId],
  );
  return row !== undefined;
}

export type KnowledgeHit = {
  readonly title: string;
  readonly content: string;
};

/** Os trechos da base do agente que mais casam com a pergunta. */
export async function searchKnowledge(
  tx: TenantTx,
  tenantId: string,
  agentId: string,
  query: string,
): Promise<KnowledgeHit[]> {
  const terms = queryTerms(query);
  if (terms.length === 0) return [];
  return tx.query<KnowledgeHit>(
    `SELECT d.title, c.content
       FROM agent_knowledge_chunks c
       JOIN agent_knowledge_documents d ON d.id = c.document_id AND d.tenant_id = c.tenant_id
      WHERE c.tenant_id = $1 AND c.agent_id = $2 AND d.agent_id = $2
        AND c.search @@ to_tsquery('${TS_CONFIG}', $3)
      ORDER BY ts_rank_cd(c.search, to_tsquery('${TS_CONFIG}', $3)) DESC, c.id
      LIMIT $4`,
    [tenantId, agentId, terms.join(' | '), KB_SEARCH_RESULTS],
  );
}

/** Palavras da pergunta, seguras para `to_tsquery` (só letras e dígitos), unidas por OU. */
export function queryTerms(query: string): string[] {
  const words =
    query
      .normalize('NFC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((w) => w.length >= 2))].slice(0, KB_QUERY_TERMS);
}

/** Corta o texto em trechos de ~`KB_CHUNK_CHARS`, respeitando parágrafos e frases. */
export function chunkText(text: string): string[] {
  const pieces: string[] = [];
  for (const paragraph of text.split(/\n\s*\n/)) {
    const p = paragraph.trim();
    if (p === '') continue;
    if (p.length <= KB_CHUNK_CHARS) {
      pieces.push(p);
      continue;
    }
    // Parágrafo longo: por frase; frase longa demais, no corte duro.
    for (const sentence of p.split(/(?<=[.!?])\s+/)) {
      for (let i = 0; i < sentence.length; i += KB_CHUNK_CHARS) {
        pieces.push(sentence.slice(i, i + KB_CHUNK_CHARS));
      }
    }
  }
  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    if (current !== '' && current.length + piece.length + 2 > KB_CHUNK_CHARS) {
      chunks.push(current);
      current = '';
    }
    current = current === '' ? piece : `${current}\n\n${piece}`;
  }
  if (current !== '') chunks.push(current);
  return chunks;
}

function documentBody(row: DocumentRow): AgentKnowledgeDocument {
  return {
    id: toPublicId('kdoc', String(row.id)),
    agent_id: toPublicId('agt', String(row.agent_id)),
    title: row.title,
    source: row.source,
    filename: row.filename,
    characters: Number(row.characters),
    created_at: new Date(row.created_at).toISOString(),
  };
}

/** Base64 → texto UTF-8. Bytes que não são UTF-8 válido viram 422. */
function decodeText(data: string): string {
  let bytes: Uint8Array;
  try {
    const binary = atob(data.replace(/\s+/g, ''));
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  } catch {
    invalid('`file.content_base64` não é base64 válido.');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    invalid(
      'O arquivo não é texto UTF-8.',
      'Salve como texto UTF-8 (.txt, .md ou .csv). Para PDF, copie o texto e mande em `text`.',
    );
  }
}

/** Quebras de linha uniformes e sem caracteres de controle (o Postgres recusa `\0`). */
function clean(text: string): string {
  let out = '';
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    const code = ch.charCodeAt(0);
    // Mantém tab e quebra de linha; tira os outros de controle (inclusive \0) e o DEL.
    if ((code < 32 && code !== 9 && code !== 10) || code === 127) continue;
    out += ch;
  }
  return out.trim();
}

function invalid(detail: string, hint?: string): never {
  throw new ApiError('validation_failed', { detail, ...(hint !== undefined && { hint }) });
}
