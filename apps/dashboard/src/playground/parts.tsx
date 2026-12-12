// Peças da coluna da direita: a conversa (bolhas com status), a resposta da API e o evento
// do webhook da mensagem simulada.

import { mascot } from '@zapet/ui';
import esperando from '@zapet/ui/mascote/esperando.webp';
import { type ReactNode, useEffect, useState } from 'react';
import { Icon } from '../shell';
import type { ApiExchange, ChatMessage, SimulatedInbound } from './api';
import { clock, duration, httpText, STATUS_LABEL, STATUS_TEXT } from './format';

const COPIED_MS = 2000;

/** JSON com as cores do bloco `.resp` (`.k` chave, `.s` texto) e o `hint` em destaque. */
export function JsonView({ value }: { readonly value: unknown }) {
  const text = JSON.stringify(value, null, 2) ?? 'null';
  const lines = text.split('\n');
  return (
    <>
      {lines.map((line, index) => {
        const match = /^(\s*)"((?:[^"\\]|\\.)*)": (.*)$/.exec(line);
        const end = index < lines.length - 1 ? '\n' : '';
        if (!match) {
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: as linhas não mudam de ordem.
            <span key={index}>
              {line}
              {end}
            </span>
          );
        }
        const [, indent = '', key = '', rest = ''] = match;
        const comma = rest.endsWith(',') ? ',' : '';
        const value = comma ? rest.slice(0, -1) : rest;
        const content: ReactNode = (
          <>
            <span className="k">"{key}"</span>:{' '}
            {value.startsWith('"') ? <span className="s">{value}</span> : value}
            {comma}
          </>
        );
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: as linhas não mudam de ordem.
          <span key={index}>
            {indent}
            {key === 'hint' ? <span className="hl">{content}</span> : content}
            {end}
          </span>
        );
      })}
    </>
  );
}

function CopyJson({ value }: { readonly value: unknown }) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), COPIED_MS);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className="copy"
      onClick={() => {
        navigator.clipboard.writeText(JSON.stringify(value, null, 2) ?? '').then(
          () => setState('ok'),
          () => setState('fail'),
        );
      }}
    >
      <span aria-live="polite">
        {state === 'ok' ? 'Copiado' : state === 'fail' ? 'Selecione o texto' : 'Copiar'}
      </span>
    </button>
  );
}

const badgeClass = (exchange: ApiExchange): string => {
  if (exchange.status === 429 || exchange.duplicateOf) return 'http warn';
  return exchange.status < 400 ? 'http ok' : 'http err';
};

/** "Resposta da API": o que o app receberia nesta chamada (quadros 01, 03 e folha S2). */
export function ResponseCard({ exchange }: { readonly exchange: ApiExchange | null }) {
  return (
    <section className="card" aria-label="Resposta da API">
      <div className="card-h">
        <h3>Resposta da API</h3>
        {exchange && <small className="pg-path">POST {exchange.path}</small>}
      </div>
      {exchange ? (
        <div className="resp">
          <div className="rh">
            <span className={badgeClass(exchange)}>{httpText(exchange.status)}</span>
            {duration(exchange.durationMs)}
            {exchange.retryAfter !== null && ` · Retry-After: ${exchange.retryAfter}`}
            <CopyJson value={exchange.body} />
          </div>
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a resposta rola de lado e precisa de foco pelo teclado. */}
          <pre tabIndex={0}>
            <JsonView value={exchange.body} />
          </pre>
        </div>
      ) : (
        <div className="resp-empty">
          Depois do envio, a resposta da API aparece aqui, com o <code>id</code> da mensagem.
        </div>
      )}
    </section>
  );
}

/** O `message.received` da mensagem simulada, como o webhook do app recebe (folha S3). */
export function WebhookCard({ inbound }: { readonly inbound: SimulatedInbound }) {
  const status = inbound.deliveryStatus;
  const ok = status !== null && status >= 200 && status < 300;
  return (
    <section className="resp" aria-label="Evento do webhook">
      <div className="rh">
        <span className={ok ? 'http ok' : status === null ? 'http warn' : 'http err'}>webhook</span>
        {status === null
          ? 'message.received · nenhum webhook configurado neste modo'
          : ok
            ? `message.received · entregue ao seu app (${status})`
            : `message.received · seu app respondeu ${status}`}
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: o evento rola de lado e precisa de foco pelo teclado. */}
      <pre tabIndex={0}>
        <JsonView value={inbound.event} />
      </pre>
    </section>
  );
}

function StatusMark({ message }: { readonly message: ChatMessage }) {
  const status = message.status;
  if (!status || status === 'failed') return null;
  const icon = status === 'queued' ? 'clock' : status === 'sent' ? 'check' : 'dcheck';
  const text =
    status === 'queued' ? 'na fila · o resultado chega por message.sent' : STATUS_TEXT[status];
  return (
    <>
      <Icon name={icon} label={STATUS_LABEL[status]} />
      {text && <span aria-hidden="true">{text}</span>}
    </>
  );
}

const dayLabel = (iso: string, now: Date): string => {
  const at = new Date(iso);
  if (at.toDateString() === now.toDateString()) return 'Hoje';
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${two(at.getDate())}/${two(at.getMonth() + 1)}`;
};

export interface ChatProps {
  readonly messages: readonly ChatMessage[];
  readonly now: Date;
  /** "Tentar de novo" da bolha que falhou; só quando o corpo do envio está guardado. */
  readonly onRetry?: (id: string) => void;
  readonly canRetry: (id: string) => boolean;
}

export function Chat({ messages, now, onRetry, canRetry }: ChatProps) {
  if (messages.length === 0) {
    return (
      <div className="ce">
        <img
          src={esperando}
          alt=""
          width={mascot.esperando.width}
          height={mascot.esperando.height}
        />
        <b>Nenhuma mensagem ainda</b>
        Clique em Enviar e a conversa aparece aqui, igual ao WhatsApp.
      </div>
    );
  }
  let lastDay = '';
  return (
    <>
      {messages.map((message) => {
        const day = dayLabel(message.at, now);
        const showDay = day !== lastDay;
        lastDay = day;
        const classes = [
          'bub',
          message.direction,
          message.simulated ? 'sim' : '',
          message.status === 'queued' ? 'sending' : '',
          message.status === 'failed' ? 'failed' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return (
          <div key={message.id} className="pg-msg">
            {showDay && <span className="day">{day}</span>}
            <div className={classes}>
              {message.text}
              <div className="meta">
                {message.status === 'failed' ? (
                  <>
                    <Icon name="alert" />
                    Não enviada · {message.failure ?? 'o envio falhou'}
                    {onRetry && canRetry(message.id) && (
                      <>
                        {' · '}
                        <button
                          type="button"
                          className="pg-retry"
                          onClick={() => onRetry(message.id)}
                        >
                          Tentar de novo
                        </button>
                      </>
                    )}
                  </>
                ) : (
                  <>
                    {clock(message.at)} <StatusMark message={message} />
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}
