// Detalhe da entrega selecionada (design/telas/webhooks.html, quadros 01 e 04 e folha S1):
// o porquê da falha, os números da tentativa e as abas Payload, Resposta do seu app e
// Tentativas.
import { WEBHOOK_SIGNATURE_HEADER } from '@zapet/contracts';
import { useId } from 'react';
import { Icon } from '../shell';
import type { DeliveryDetail } from './api';
import {
  attemptCode,
  attemptGap,
  clock,
  explainFailure,
  httpLabel,
  inTime,
  isFailure,
  latency,
  payloadContact,
  prettyJson,
} from './format';
import { copyLabel, useCopy, withCode } from './parts';

export type DetailTab = 'payload' | 'resp' | 'tries';

/** O envelope como o app recebe, com o botão de copiar o JSON inteiro. */
export function PayloadBlock({ payload }: { readonly payload: unknown }) {
  const { state, copy } = useCopy();
  const json = prettyJson(payload);
  return (
    <div className="resp">
      <div className="rh">
        <span>POST · com o cabeçalho {WEBHOOK_SIGNATURE_HEADER}</span>
        <button type="button" className="copy" onClick={() => void copy(json)}>
          <span aria-live="polite">{copyLabel(state)}</span>
        </button>
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: o trecho rola e precisa de foco pelo teclado. */}
      <pre tabIndex={0}>{json}</pre>
    </div>
  );
}

function ResponseBlock({ detail }: { readonly detail: DeliveryDetail }) {
  const { state, copy } = useCopy();
  const answered = detail.lastStatusCode !== null;
  const ok = detail.status === 'succeeded';
  const body = detail.responseBody?.trim() ? detail.responseBody : null;
  if (detail.attempts === 0) {
    return <p className="wh-quiet">Ainda não tentamos entregar este evento.</p>;
  }
  return (
    <div className="resp">
      <div className="rh">
        {answered ? (
          <span className={ok ? 'http ok' : 'http err'}>
            {httpLabel(detail.lastStatusCode ?? 0)}
          </span>
        ) : (
          <span className="http warn">Sem resposta</span>
        )}
        <span>do seu app · {latency(detail.lastLatencyMs)}</span>
        {body && (
          <button type="button" className="copy" onClick={() => void copy(body)}>
            <span aria-live="polite">{copyLabel(state)}</span>
          </button>
        )}
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: o trecho rola e precisa de foco pelo teclado. */}
      <pre className="raw" tabIndex={0}>
        {body ?? (answered ? '(sem corpo)' : '(seu app não respondeu)')}
      </pre>
    </div>
  );
}

function Tries({ detail, now }: { readonly detail: DeliveryDetail; readonly now: Date }) {
  if (detail.attemptLog.length === 0 && !detail.nextAttemptAt) {
    return <p className="wh-quiet">Ainda não tentamos entregar este evento.</p>;
  }
  return (
    <ol className="tries">
      {detail.attemptLog.map((attempt, index) => {
        const code = attemptCode(attempt);
        return (
          <li key={attempt.attempt} className={code.tone === 'ok' ? 'ok' : undefined}>
            <div>
              {clock(attempt.at)}
              <span>{attemptGap(attempt, detail.attemptLog[index - 1])}</span>
            </div>
            <span className={`r ${code.tone}`}>{code.text}</span>
          </li>
        );
      })}
      {detail.nextAttemptAt && (
        <li className="next">
          <div>
            {clock(detail.nextAttemptAt)}
            <span>
              próxima, {inTime(detail.nextAttemptAt, now)} · até {detail.maxAttempts} tentativas em
              24 h
            </span>
          </div>
          <span className="r wait">agendada</span>
        </li>
      )}
    </ol>
  );
}

export interface DeliveryDetailCardProps {
  readonly detail: DeliveryDetail;
  /** O endpoint está pausado: não existe próxima tentativa, e o botão vira "Testar a URL". */
  readonly paused: boolean;
  readonly now: Date;
  readonly tab: DetailTab;
  readonly onTab: (tab: DetailTab) => void;
  /** Um reenvio (ou teste) saiu deste card e ainda não voltou. */
  readonly busy: boolean;
  readonly onRedeliver: () => void;
  readonly onTestUrl: () => void;
}

const KIND_LABEL = { event: null, test: 'evento de teste', redelivery: 'reenvio' } as const;

export function DeliveryDetailCard({
  detail,
  paused,
  now,
  tab,
  onTab,
  busy,
  onRedeliver,
  onTestUrl,
}: DeliveryDetailCardProps) {
  const panelId = useId();
  const failure = isFailure(detail);
  const why = failure
    ? explainFailure({ statusCode: detail.lastStatusCode, error: detail.lastError }, paused)
    : null;
  const who =
    payloadContact(detail.payload) ??
    KIND_LABEL[detail.kind] ??
    (detail.status === 'paused' ? 'não entregue' : null);
  const next = detail.nextAttemptAt
    ? inTime(detail.nextAttemptAt, now)
    : paused && detail.status !== 'succeeded'
      ? 'pausado'
      : '—';
  const tabs: { readonly id: DetailTab; readonly label: string }[] = [
    { id: 'payload', label: 'Payload' },
    { id: 'resp', label: 'Resposta do seu app' },
    { id: 'tries', label: 'Tentativas' },
  ];

  return (
    <section className="card wh-detail" aria-label="Detalhe da entrega">
      <div className="dt-h">
        <div>
          <h3>{detail.eventType}</h3>
          <p>
            {detail.id} · {clock(detail.createdAt)}
            {who && ` · ${who}`}
          </p>
        </div>
        {paused ? (
          <button
            type="button"
            className={busy ? 'btn sec sm l' : 'btn sec sm'}
            aria-busy={busy}
            disabled={busy}
            onClick={onTestUrl}
          >
            {busy && <span className="sp" aria-hidden="true" />}
            Testar a URL
          </button>
        ) : (
          <button
            type="button"
            className={`btn ${failure ? 'pri' : 'sec'} sm${busy ? ' l' : ''}`}
            aria-busy={busy}
            disabled={busy}
            onClick={onRedeliver}
          >
            {busy && <span className="sp" aria-hidden="true" />}
            <Icon name="refresh" />
            Reenviar agora
          </button>
        )}
      </div>
      {why && (
        <div className="why">
          <Icon name="alert" />
          <span>
            <b>{why.lead}</b> {withCode(why.rest)}
          </span>
        </div>
      )}
      <dl className="facts">
        <div>
          <dt>Tentativa</dt>
          <dd>
            {detail.attempts} de {detail.maxAttempts}
          </dd>
        </div>
        <div>
          <dt>Próxima</dt>
          <dd>{next}</dd>
        </div>
        <div>
          <dt>Tempo de resposta</dt>
          <dd>{latency(detail.lastLatencyMs)}</dd>
        </div>
      </dl>
      <div className="tabs" role="tablist" aria-label="Detalhe da entrega">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            aria-controls={panelId}
            className={tab === item.id ? 's' : undefined}
            onClick={() => onTab(item.id)}
          >
            {item.label}
            {item.id === 'tries' && <span className="n">{detail.attemptLog.length}</span>}
          </button>
        ))}
      </div>
      <div id={panelId} role="tabpanel">
        {tab === 'payload' && <PayloadBlock payload={detail.payload} />}
        {tab === 'resp' && <ResponseBlock detail={detail} />}
        {tab === 'tries' && <Tries detail={detail} now={now} />}
      </div>
    </section>
  );
}
