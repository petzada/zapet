// Peças da tela Inbox: o trecho buscado marcado, a bolha de cada tipo de mensagem, o "Ver na API"
// e os esqueletos. Conteúdo de mensagem é de terceiro: entra só como texto (React escapa), link
// nenhum vira clicável sozinho, e mídia só pela URL assinada curta da API.
import { Fragment, type ReactNode } from 'react';
import { Icon } from '../shell';
import type { PanelMessage } from './api';
import { clock, seconds, typeLabel } from './format';

/** O texto com cada ocorrência do trecho (sem diferenciar maiúsculas) dentro de `<mark>`. */
export function Highlight({ text, q }: { readonly text: string; readonly q: string | null }) {
  if (!q) return <>{text}</>;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  let at = lower.indexOf(needle, from);
  while (at !== -1 && needle.length > 0) {
    if (at > from) parts.push(text.slice(from, at));
    parts.push(<mark key={at}>{text.slice(at, at + needle.length)}</mark>);
    from = at + needle.length;
    at = lower.indexOf(needle, from);
  }
  if (from < text.length) parts.push(text.slice(from));
  return (
    <>
      {parts.map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a ordem dos pedaços não muda.
        <Fragment key={index}>{part}</Fragment>
      ))}
    </>
  );
}

const STATUS_TEXT: Record<string, string> = {
  queued: 'na fila',
  sent: 'enviada',
  delivered: 'entregue',
  read: 'lida',
  played: 'ouvida',
};

function Meta({ message }: { readonly message: PanelMessage }) {
  if (message.fromMe && message.status === 'failed') {
    return (
      <div className="meta">
        <Icon name="alert" />
        falhou
      </div>
    );
  }
  const status = message.fromMe && message.status ? STATUS_TEXT[message.status] : undefined;
  return (
    <div className="meta">
      {clock(message.createdAt)}
      {status && (
        <>
          {' '}
          <Icon
            name={message.status === 'sent' || message.status === 'queued' ? 'check' : 'dcheck'}
          />
          {status}
        </>
      )}
    </div>
  );
}

/** De onde veio a resposta (D-138): o agente, ou o dono pelo celular. */
function Who({ message }: { readonly message: PanelMessage }) {
  if (!message.fromMe) return null;
  if (message.agentName) {
    return (
      <span className="agt">
        <Icon name="bot" />
        {`Agente · ${message.agentName}`}
      </span>
    );
  }
  if (message.source === 'phone') {
    return (
      <span className="agt">
        <Icon name="phone" />
        Você, pelo celular
      </span>
    );
  }
  return null;
}

const str = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

/** O que não é texto nem mídia (localização, contato, reação...), em uma linha de texto. */
function otherText(message: PanelMessage): string {
  const raw = message.raw as unknown as Record<string, unknown>;
  const inner = raw[message.type];
  const data =
    typeof inner === 'object' && inner !== null ? (inner as Record<string, unknown>) : {};
  const label = typeLabel(message.type);
  switch (message.type) {
    case 'location':
      return [label, str(data.name), str(data.address)].filter(Boolean).join(' · ');
    case 'contact':
      return [label, str(data.name), str(data.phone)].filter(Boolean).join(' · ');
    case 'reaction':
      return [label, str(data.emoji)].filter(Boolean).join(' ');
    case 'list_reply':
    case 'button_reply':
      return [label, str(data.title)].filter(Boolean).join(' · ');
    default:
      return label;
  }
}

/** "Baixar": a rota da mídia manda como anexo (`?download=1`), nunca abre na aba. */
function downloadUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set('download', '1');
    return parsed.toString();
  } catch {
    return url;
  }
}

function Media({ message }: { readonly message: PanelMessage }) {
  const url = message.mediaUrl;
  const label = typeLabel(message.type);
  if (message.type === 'audio') {
    return url ? (
      // biome-ignore lint/a11y/useMediaCaption: áudio de terceiro, sem legenda disponível.
      <audio className="iaud" controls preload="none" src={url} aria-label={`${label} recebido`} />
    ) : (
      <div className="aud">
        <Icon name="play" />
        <i />
        <span>{message.seconds !== null ? seconds(message.seconds) : label}</span>
      </div>
    );
  }
  if (message.type === 'document') {
    const name = message.filename ?? label;
    return (
      <div className="doc">
        <Icon name="file" />
        <span className="dn">{name}</span>
        {url && (
          <a
            className="dl"
            href={downloadUrl(url)}
            target="_blank"
            rel="noopener noreferrer"
            download={message.filename ?? true}
          >
            Baixar
          </a>
        )}
      </div>
    );
  }
  if (!url) {
    return (
      <div className="exp">{`${label} indisponível: passou do prazo ou ainda está chegando`}</div>
    );
  }
  if (message.type === 'video') {
    // biome-ignore lint/a11y/useMediaCaption: vídeo de terceiro, sem legenda disponível.
    return <video className="ivid" controls preload="none" src={url} />;
  }
  return <img className="iimg" src={url} alt={label} loading="lazy" referrerPolicy="no-referrer" />;
}

const MEDIA = new Set(['image', 'video', 'audio', 'document', 'sticker']);

export interface BubbleProps {
  readonly message: PanelMessage;
  readonly q: string | null;
  /** Modo teste: a recebida é simulada. */
  readonly simulated: boolean;
}

export function Bubble({ message, q, simulated }: BubbleProps) {
  const side = message.fromMe ? 'out' : 'in';
  if (message.deletedAt !== null) {
    return (
      <div className={`bub ${side} del`}>
        <Icon name="x" />
        {message.fromMe ? ' Mensagem apagada' : ' Mensagem apagada pelo contato'}
        <div className="meta">{clock(message.createdAt)}</div>
      </div>
    );
  }
  const failed = message.fromMe && message.status === 'failed';
  const classes = ['bub', side, failed && 'failed', simulated && !message.fromMe && 'sim']
    .filter(Boolean)
    .join(' ');
  return (
    <div className={classes}>
      <Who message={message} />
      {MEDIA.has(message.type) && <Media message={message} />}
      {message.text !== null ? (
        <Highlight text={message.text} q={q} />
      ) : (
        !MEDIA.has(message.type) && message.type !== 'text' && otherText(message)
      )}
      {message.editedAt !== null && <span className="ed"> · editada</span>}
      <Meta message={message} />
    </div>
  );
}

/** "Ver na API" (quadro 02): a resposta que o app recebe, como texto. */
export function ApiView({
  instanceId,
  chatId,
  messages,
  hasMore,
}: {
  readonly instanceId: string;
  readonly chatId: string;
  readonly messages: readonly PanelMessage[];
  readonly hasMore: boolean;
}) {
  const body = JSON.stringify({ data: messages.map((m) => m.raw), has_more: hasMore }, null, 2);
  return (
    <div className="apiv">
      <p className="apin">É isto que seu app recebe ao listar as mensagens desta conversa.</p>
      <div className="resp">
        <div className="rh">
          <span className="http ok">200 OK</span>
          <span className="rp">{`GET /v1/instances/${instanceId}/messages?chat_id=${chatId}`}</span>
        </div>
        <pre>{body}</pre>
      </div>
    </div>
  );
}

const Sk = ({
  w,
  h,
  mb = 10,
}: {
  readonly w: string;
  readonly h: number;
  readonly mb?: number;
}) => <div className="sk" style={{ width: w, height: h, marginBottom: mb }} />;

/** Quadro 05: esqueletos nas três colunas. */
export function Skeleton() {
  return (
    <div className="ibx">
      <div className="col skc" aria-busy="true">
        <span className="sr">Carregando conversas</span>
        <Sk w="100%" h={36} mb={8} />
        <Sk w="100%" h={36} mb={16} />
        {Array.from({ length: 8 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: esqueletos sem identidade.
          <Sk key={i} w="100%" h={48} mb={8} />
        ))}
      </div>
      <div className="col skc end" aria-busy="true">
        <Sk w="55%" h={44} />
        <div className="skr" style={{ width: '60%' }}>
          <Sk w="100%" h={56} />
        </div>
        <Sk w="48%" h={44} />
        <div className="skr" style={{ width: '40%' }}>
          <Sk w="100%" h={44} mb={0} />
        </div>
      </div>
      <div className="col skc side" aria-busy="true">
        <Sk w="56px" h={56} mb={12} />
        <Sk w="80%" h={14} mb={20} />
        <Sk w="100%" h={120} mb={0} />
      </div>
    </div>
  );
}
