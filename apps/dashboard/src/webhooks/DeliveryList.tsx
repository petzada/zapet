// Lista de entregas (design/telas/webhooks.html, quadro 01 e folha S2): uma linha por entrega,
// o filtro "Só falhas", o aviso de entregas novas quando a lista está rolada e os vazios.
import type { ReactNode, RefObject } from 'react';
import { Icon } from '../shell';
import type { Delivery } from './api';
import { clock, type RowCode, rowCode, rowSub } from './format';

/** Uma linha da lista (`.ev` do kit), clicável. Serve às entregas e aos eventos do inspetor. */
export function EventRow({
  time,
  type,
  text,
  sub,
  code,
  selected,
  onSelect,
}: {
  readonly time: string;
  readonly type: string;
  readonly text: string;
  readonly sub?: string | null;
  readonly code: RowCode | null;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        className={selected ? 'ev s' : 'ev'}
        aria-current={selected ? 'true' : undefined}
        onClick={onSelect}
      >
        <span className="t">{time}</span>
        <span className="n">
          <code>{type}</code>
          {text}
          {sub && <span className="sub">{sub}</span>}
        </span>
        {code && (
          <span className={`r ${code.tone}`}>
            {code.text ?? <span className="sp" role="img" aria-label="enviando" />}
          </span>
        )}
      </button>
    </li>
  );
}

export interface DeliveryListProps {
  readonly rows: readonly Delivery[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly now: Date;
  readonly failuresOnly: boolean;
  readonly onToggleFailures: () => void;
  /** Trocando o filtro ou buscando mais antigas. */
  readonly busy: boolean;
  /** A entrega que está sendo reenviada agora. */
  readonly redeliveringId: string | null;
  /** Entregas novas que chegaram com a lista rolada: ficam atrás do aviso. */
  readonly heldCount: number;
  readonly onShowHeld: () => void;
  readonly hasMore: boolean;
  readonly onMore: () => void;
  readonly onSendTest: () => void;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
}

export function DeliveryList({
  rows,
  selectedId,
  onSelect,
  now,
  failuresOnly,
  onToggleFailures,
  busy,
  redeliveringId,
  heldCount,
  onShowHeld,
  hasMore,
  onMore,
  onSendTest,
  scrollRef,
}: DeliveryListProps) {
  let body: ReactNode;
  if (rows.length === 0 && failuresOnly) {
    body = (
      <div className="empty wh-empty">
        <h3>Nenhuma falha nos últimos 30 dias</h3>
        <p>Todas as entregas chegaram no seu app.</p>
        <div className="acts">
          <button type="button" className="btn sec sm" onClick={onToggleFailures}>
            Mostrar todas
          </button>
        </div>
      </div>
    );
  } else if (rows.length === 0) {
    body = (
      <div className="empty wh-empty">
        <h3>Nenhuma entrega ainda</h3>
        <p>Mande um evento de teste para ver se seu app recebe.</p>
        <div className="acts">
          <button type="button" className="btn pri sm" onClick={onSendTest}>
            <Icon name="send" />
            Enviar evento de teste
          </button>
        </div>
      </div>
    );
  } else {
    body = (
      <>
        <ul className="wh-rows">
          {rows.map((row) => {
            const redelivering = row.id === redeliveringId;
            return (
              <EventRow
                key={row.id}
                time={clock(row.createdAt)}
                type={row.eventType}
                text={row.summary ?? row.eventId}
                sub={redelivering ? 'reenviando…' : rowSub(row, now)}
                code={redelivering ? { text: null, tone: 'run' } : rowCode(row)}
                selected={row.id === selectedId}
                onSelect={() => onSelect(row.id)}
              />
            );
          })}
        </ul>
        <div className="more">
          {hasMore ? (
            <button type="button" className="btn gho sm" disabled={busy} onClick={onMore}>
              Ver entregas mais antigas
            </button>
          ) : (
            <span>Fim do log · guardamos as entregas por 30 dias</span>
          )}
        </div>
      </>
    );
  }

  return (
    <section className="card listcard" aria-label="Entregas" aria-busy={busy}>
      <div className="card-h">
        <h3>Entregas</h3>
        <button
          type="button"
          role="switch"
          aria-checked={failuresOnly}
          className={failuresOnly ? 'sw on' : 'sw'}
          disabled={busy}
          onClick={onToggleFailures}
        >
          Só falhas
          <i />
        </button>
      </div>
      <div className="wh-scroll" ref={scrollRef}>
        {heldCount > 0 && (
          <button type="button" className="btn sec sm newpill" onClick={onShowHeld}>
            ↑ {heldCount === 1 ? '1 nova entrega' : `${heldCount} novas entregas`}
          </button>
        )}
        {body}
      </div>
    </section>
  );
}
