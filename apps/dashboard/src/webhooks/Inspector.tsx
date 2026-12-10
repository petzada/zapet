// Inspetor ao vivo (design/telas/webhooks.html, quadro 03; D-27): sem servidor, os eventos do
// projeto chegam na tela em tempo real. Eles vivem só no estado desta página.
import espiando from '@zapet/ui/mascote/espiando.webp';
import { Icon } from '../shell';
import type { LiveEvent } from './api';
import { PayloadBlock } from './DeliveryDetail';
import { EventRow } from './DeliveryList';
import { clock, payloadSummary, prettyJson } from './format';
import { copyLabel, useCopy } from './parts';

export interface InspectorProps {
  readonly events: readonly LiveEvent[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  /** "cole aqui": volta para o campo da URL. */
  readonly onPasteUrl: () => void;
}

export function Inspector({ events, selectedId, onSelect, onPasteUrl }: InspectorProps) {
  const { state, copy } = useCopy();
  const selected = events.find((event) => event.id === selectedId) ?? events[0] ?? null;
  const count = events.length === 1 ? '1 nesta sessão' : `${events.length} nesta sessão`;

  return (
    <>
      <div className="card">
        <div className="ep">
          <div className="ep-main">
            <span className="status s-ok">
              <span className="dot" />
              Ouvindo
            </span>
            <span className="ep-note">
              Sem servidor. Quando tiver uma URL,{' '}
              <button type="button" className="wh-link" onClick={onPasteUrl}>
                cole aqui
              </button>{' '}
              ou rode <code>npx zapet listen</code>.
            </span>
          </div>
        </div>
      </div>
      <div className="wh">
        <section className="card listcard" aria-label="Eventos">
          <div className="card-h">
            <h3>Eventos</h3>
            <small aria-live="polite">{count}</small>
          </div>
          <div className="wh-scroll">
            {events.length === 0 ? (
              <div className="empty wh-empty">
                <img className="sm" src={espiando} alt="" />
                <h3>Esperando o primeiro evento</h3>
                <p>
                  Mande uma mensagem para a instância, ou simule uma recebida, e ela aparece aqui.
                </p>
              </div>
            ) : (
              <ul className="wh-rows">
                {events.map((event) => (
                  <EventRow
                    key={event.id}
                    time={clock(event.createdAt)}
                    type={event.type}
                    text={payloadSummary(event.payload) ?? event.id}
                    code={null}
                    selected={event.id === selected?.id}
                    onSelect={() => onSelect(event.id)}
                  />
                ))}
              </ul>
            )}
            <div className="more">
              <span>O inspetor guarda os eventos só enquanto esta aba estiver aberta.</span>
            </div>
          </div>
        </section>
        {selected ? (
          <section className="card wh-detail" aria-label="Detalhe do evento">
            <div className="dt-h">
              <div>
                <h3>{selected.type}</h3>
                <p>
                  {selected.id} · {clock(selected.createdAt)}
                </p>
              </div>
              <button
                type="button"
                className="btn sec sm"
                onClick={() => void copy(prettyJson(selected.payload))}
              >
                <Icon name="copy" />
                <span aria-live="polite">{copyLabel(state, 'Copiar JSON')}</span>
              </button>
            </div>
            <PayloadBlock payload={selected.payload} />
          </section>
        ) : (
          <section className="card wh-detail" aria-label="Detalhe do evento">
            <p className="wh-quiet">O JSON do evento selecionado aparece aqui.</p>
          </section>
        )}
      </div>
    </>
  );
}
