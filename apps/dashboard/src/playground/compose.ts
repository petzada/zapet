// O formulário do Playground vira o corpo do envio (D-22) e o corpo vira código: JavaScript
// (SDK `zapet`), Python, curl e o prompt para a IA. Quando a última resposta foi erro, o prompt
// vira o "prompt de erro": a chamada, a resposta e o pedido de correção, para colar na
// ferramenta de IA. Tudo aqui é puro: nada de rede, nada guardado.
//
// A key nunca entra no código: os trechos leem `ZAPET_API_KEY` do ambiente (D-110, repo e
// telas sem segredo). Os prompts são em inglês, como os do Início (DESIGN.md).
import type { SendBody } from './api';

/** Limite do texto na API (`MAX_TEXT_LENGTH`, D-22). */
export const MAX_TEXT_LENGTH = 4_096;
export const MAX_CAPTION_LENGTH = 1_024;

export type ComposerType =
  | 'text'
  | 'image'
  | 'document'
  | 'audio'
  | 'buttons'
  | 'video'
  | 'sticker'
  | 'location'
  | 'contact'
  | 'list'
  | 'poll'
  | 'reaction';

export interface TypeOption {
  readonly id: ComposerType;
  readonly label: string;
  readonly icon:
    | 'text'
    | 'image'
    | 'file'
    | 'mic'
    | 'btns'
    | 'video'
    | 'sticker'
    | 'pin'
    | 'user'
    | 'list'
    | 'poll'
    | 'smile';
}

/** Os 5 tipos visíveis como chips (quadro 01). */
export const MAIN_TYPES: readonly TypeOption[] = [
  { id: 'text', label: 'Texto', icon: 'text' },
  { id: 'image', label: 'Imagem', icon: 'image' },
  { id: 'document', label: 'Documento', icon: 'file' },
  { id: 'audio', label: 'Áudio', icon: 'mic' },
  { id: 'buttons', label: 'Botões', icon: 'btns' },
];

/** Os outros 7 tipos da D-22, no menu "Mais tipos" (folha S1). */
export const MORE_TYPES: readonly TypeOption[] = [
  { id: 'video', label: 'Vídeo', icon: 'video' },
  { id: 'sticker', label: 'Figurinha', icon: 'sticker' },
  { id: 'location', label: 'Localização', icon: 'pin' },
  { id: 'contact', label: 'Contato', icon: 'user' },
  { id: 'list', label: 'Lista de opções', icon: 'list' },
  { id: 'poll', label: 'Enquete', icon: 'poll' },
  { id: 'reaction', label: 'Reação', icon: 'smile' },
];

/** Tipos da D-22 que só abrem depois da confirmação no WhatsApp real (D-120). */
export const LOCKED_TYPES: readonly ComposerType[] = ['buttons', 'list', 'poll'];

export const typeLabel = (type: ComposerType): string =>
  [...MAIN_TYPES, ...MORE_TYPES].find((option) => option.id === type)?.label ?? type;

export interface Draft {
  readonly type: ComposerType;
  readonly to: string;
  readonly text: string;
  readonly url: string;
  readonly caption: string;
  readonly filename: string;
  readonly voice: boolean;
  readonly latitude: string;
  readonly longitude: string;
  readonly placeName: string;
  readonly address: string;
  readonly contactName: string;
  readonly contactPhone: string;
  readonly messageId: string;
  readonly emoji: string;
}

export const emptyDraft = (to = '', text = ''): Draft => ({
  type: 'text',
  to,
  text,
  url: '',
  caption: '',
  filename: '',
  voice: false,
  latitude: '',
  longitude: '',
  placeName: '',
  address: '',
  contactName: '',
  contactPhone: '',
  messageId: '',
  emoji: '👍',
});

/** Texto sugerido na 1ª vez (quadro 02). */
export const FIRST_MESSAGE_TEXT = 'Oi! Esta é minha primeira mensagem pelo Zapet 🎉';
/** Texto sugerido depois da 1ª mensagem. */
export const DEFAULT_TEXT = 'Oi! Teste do Zapet funcionando? 🚀';

export interface Composed {
  /** O corpo do envio; `null` nos tipos ainda fechados (D-120). */
  readonly body: SendBody | null;
  /** O que falta para enviar, em pt-BR; `null` quando o corpo está pronto. */
  readonly missing: string | null;
}

const filled = (value: string): boolean => value.trim() !== '';
const optional = <K extends string>(key: K, value: string): Partial<Record<K, string>> =>
  filled(value) ? ({ [key]: value.trim() } as Record<K, string>) : {};

function coordinate(raw: string, limit: number): number | null {
  const value = Number(raw.trim().replace(',', '.'));
  return filled(raw) && Number.isFinite(value) && Math.abs(value) <= limit ? value : null;
}

/** O rascunho vira o corpo da API. O corpo sai mesmo incompleto, para o código acompanhar. */
export function compose(draft: Draft): Composed {
  const to = draft.to.trim();
  const needTo = filled(to) ? null : 'Falta o número em "Para".';
  const done = (body: SendBody, missing: string | null): Composed => ({
    body,
    missing: needTo ?? missing,
  });
  const url = draft.url.trim();
  const needUrl = filled(url) ? null : 'Falta o link do arquivo.';
  switch (draft.type) {
    case 'text':
      return done({ to, text: draft.text }, filled(draft.text) ? null : 'Escreva a mensagem.');
    case 'image':
    case 'video':
      return done({ to, [draft.type]: { url, ...optional('caption', draft.caption) } }, needUrl);
    case 'audio':
      return done({ to, audio: { url, ...(draft.voice && { voice: true }) } }, needUrl);
    case 'sticker':
      return done({ to, sticker: { url } }, needUrl);
    case 'document':
      return done(
        {
          to,
          document: {
            url,
            filename: draft.filename.trim(),
            ...optional('caption', draft.caption),
          },
        },
        needUrl ?? (filled(draft.filename) ? null : 'Falta o nome do arquivo.'),
      );
    case 'location': {
      const latitude = coordinate(draft.latitude, 90);
      const longitude = coordinate(draft.longitude, 180);
      return done(
        {
          to,
          location: {
            latitude: latitude ?? 0,
            longitude: longitude ?? 0,
            ...optional('name', draft.placeName),
            ...optional('address', draft.address),
          },
        },
        latitude === null || longitude === null
          ? 'Latitude vai de -90 a 90 e longitude de -180 a 180.'
          : null,
      );
    }
    case 'contact':
      return done(
        { to, contact: { name: draft.contactName.trim(), phone: draft.contactPhone.trim() } },
        filled(draft.contactName) && filled(draft.contactPhone)
          ? null
          : 'Falta o nome ou o telefone do contato.',
      );
    case 'reaction':
      return done(
        { to, reaction: { message_id: draft.messageId, emoji: draft.emoji } },
        filled(draft.messageId) ? null : 'Escolha a mensagem que recebe a reação.',
      );
    case 'buttons':
    case 'list':
    case 'poll':
      return {
        body: null,
        missing: `${typeLabel(draft.type)} ainda não está liberado na API.`,
      };
  }
}

// ── Código ───────────────────────────────────────────────────────────────────

export interface CodeSnippet {
  readonly id: 'js' | 'python' | 'curl' | 'prompt';
  readonly label: string;
  readonly copyLabel: string;
  readonly text: string;
  readonly wrap: boolean;
}

export interface CodeContext {
  /** Origem da API, sem barra no fim. */
  readonly apiOrigin: string;
  /** Documentação pública (para o `llms.txt` do prompt). */
  readonly docsUrl: string;
  readonly instanceId: string;
}

/** A resposta de erro mais recente, que transforma o prompt em "prompt de erro". */
export interface ErrorContext {
  readonly body: SendBody;
  readonly status: number;
  readonly response: unknown;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** Valor JSON → literal de JavaScript ou Python, com indentação de 2 (Python: 4). */
function literal(value: unknown, lang: 'js' | 'python', depth: number): string {
  const pad = (level: number): string => ' '.repeat(level * (lang === 'js' ? 2 : 4));
  if (value === null) return lang === 'js' ? 'null' : 'None';
  if (typeof value === 'boolean') {
    return lang === 'js' ? String(value) : value ? 'True' : 'False';
  }
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => literal(item, lang, depth)).join(', ')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return '{}';
    const lines = entries.map(([key, item]) => {
      const name = lang === 'js' && IDENTIFIER.test(key) ? key : JSON.stringify(key);
      return `${pad(depth + 1)}${name}: ${literal(item, lang, depth + 1)},`;
    });
    return `{\n${lines.join('\n')}\n${pad(depth)}}`;
  }
  return 'null';
}

const messagesPath = (instanceId: string): string =>
  `/v1/instances/${encodeURIComponent(instanceId)}/messages`;

/** `'` dentro de aspas simples do shell. */
const shellQuote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;

function lockedNote(lang: 'js' | 'python' | 'curl'): string {
  const mark = lang === 'js' ? '//' : '#';
  return `${mark} Este tipo ainda não está liberado na API (D-120).\n${mark} Use texto, mídia, localização, contato ou reação.`;
}

function jsCode(body: SendBody | null, instanceId: string): string {
  if (!body) return lockedNote('js');
  return [
    `import { Zapet } from 'zapet';`,
    '',
    'const zapet = new Zapet(); // lê ZAPET_API_KEY do ambiente',
    '',
    `await zapet.messages.send(${JSON.stringify(instanceId)}, ${literal(body, 'js', 0)});`,
  ].join('\n');
}

function pythonCode(body: SendBody | null, url: string): string {
  if (!body) return lockedNote('python');
  return [
    'import os',
    'import requests',
    '',
    'resposta = requests.post(',
    `    ${JSON.stringify(url)},`,
    `    headers={"Authorization": f"Bearer {os.environ['ZAPET_API_KEY']}"},`,
    `    json=${literal(body, 'python', 1)},`,
    ')',
    'print(resposta.status_code, resposta.json())',
  ].join('\n');
}

function curlCode(body: SendBody | null, url: string): string {
  if (!body) return lockedNote('curl');
  return [
    `curl ${url} \\`,
    `  -H "Authorization: Bearer $ZAPET_API_KEY" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d ${shellQuote(JSON.stringify(body))}`,
  ].join('\n');
}

const pretty = (value: unknown): string => JSON.stringify(value, null, 2) ?? 'null';

function promptText(body: SendBody | null, url: string, docsUrl: string): string {
  const example = body ? pretty(body) : '{ "to": "+5511999999999", "text": "Hello!" }';
  return [
    'Add WhatsApp messaging to my app with the Zapet API.',
    '',
    `- Send a message with POST ${url}`,
    '- Header: Authorization: Bearer <key>. Read the key from the ZAPET_API_KEY environment variable on the server. Never call the API from the browser.',
    '- JSON body (exactly one message type key besides "to"):',
    example,
    '- 201 means sent. 202 means queued: the final status arrives by webhook (message.sent or message.failed).',
    '- Errors are application/problem+json with "code" and "hint". Log the "request_id" and show the "hint".',
    `- Full docs for AI tools: ${docsUrl}/llms.txt`,
  ].join('\n');
}

function errorPromptText(error: ErrorContext, url: string, docsUrl: string): string {
  const retry =
    error.status === 429 || error.status === 503
      ? 'This error is temporary: wait for "retry_after" seconds and repeat with the same Idempotency-Key header, so the message is not sent twice.'
      : 'Use the "detail" and "hint" above to fix the request.';
  return [
    'My call to the Zapet API failed. Fix the code that makes this call.',
    '',
    `Request: POST ${url}`,
    pretty(error.body),
    '',
    `Response: HTTP ${error.status}`,
    pretty(error.response),
    '',
    retry,
    'Keep the key in the ZAPET_API_KEY environment variable on the server.',
    `Docs for AI tools: ${docsUrl}/llms.txt`,
  ].join('\n');
}

/** As quatro abas de "O mesmo, em código". Com erro, a última vira o prompt de erro. */
export function codeSnippets(
  body: SendBody | null,
  context: CodeContext,
  error: ErrorContext | null = null,
): readonly CodeSnippet[] {
  const url = `${context.apiOrigin.replace(/\/+$/, '')}${messagesPath(context.instanceId)}`;
  const docs = context.docsUrl.replace(/\/+$/, '');
  return [
    {
      id: 'js',
      label: 'JavaScript',
      copyLabel: 'Copiar',
      text: jsCode(body, context.instanceId),
      wrap: false,
    },
    {
      id: 'python',
      label: 'Python',
      copyLabel: 'Copiar',
      text: pythonCode(body, url),
      wrap: false,
    },
    { id: 'curl', label: 'curl', copyLabel: 'Copiar', text: curlCode(body, url), wrap: false },
    error
      ? {
          id: 'prompt',
          label: 'Prompt do erro',
          copyLabel: 'Copiar prompt',
          text: errorPromptText(error, url, docs),
          wrap: true,
        }
      : {
          id: 'prompt',
          label: 'Prompt p/ IA',
          copyLabel: 'Copiar prompt',
          text: promptText(body, url, docs),
          wrap: true,
        },
  ];
}

/**
 * O que a bolha de uma enviada mostra, a partir do corpo que a tela mandou. O sandbox não guarda
 * o conteúdo da enviada (o `message.sent` só traz o tipo), então a tela usa o que ela enviou.
 */
export function sentBubbleText(body: SendBody): string | null {
  if (body.text !== undefined) return body.text;
  const media = body.image ?? body.video ?? body.document;
  if (media?.caption) return media.caption;
  if (body.document?.filename) return body.document.filename;
  if (body.location?.name) return body.location.name;
  if (body.contact) return body.contact.name;
  if (body.reaction?.emoji) return body.reaction.emoji;
  return null;
}

export { messagesPath };
