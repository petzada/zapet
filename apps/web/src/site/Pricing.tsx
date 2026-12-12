import { AGENCY_FROM, MIN_NUMBERS, recommendPlan } from '@zapet/pricing';
import { useState } from 'react';
import {
  ALL_IN,
  API_BAND,
  type Cell,
  COMPARE_HEAD,
  COMPARE_ROWS,
  type Feature,
  MOBILE_PLANS,
  PLANS,
  type Plan,
  PRICING_LEDE,
  PRICING_TITLE,
} from './content.ts';
import { Icon } from './Icon.tsx';
import { WaitlistLink } from './WaitlistLink.tsx';

/** Quadro 01 abre com 3 números e "Com agente" ligado: Agentes 3 em destaque. */
const START_NUMBERS = 3;

/** O contador fica entre 1 e "16+" (`AGENCY_FROM`); a conta em si é do @zapet/pricing. */
export function clampNumbers(n: number): number {
  if (!Number.isFinite(n)) return MIN_NUMBERS;
  return Math.min(AGENCY_FROM, Math.max(MIN_NUMBERS, Math.trunc(n)));
}

/** Selo do plano em destaque nos cards. */
export function recommendedBadge(extras: number): string {
  if (extras <= 0) return 'Recomendado para você';
  return `Recomendado + ${extras} extra${extras > 1 ? 's' : ''}`;
}

/** Valor do contador: "16+" só com agente, onde 16 é o Agência; sem agente, a conta é por número. */
export function stepperValue(numbers: number, agent: boolean): string {
  return agent && numbers >= AGENCY_FROM ? `${AGENCY_FROM}+` : `${numbers}`;
}

/**
 * Seção de preços (quadros 06, 07 e S4 de site.html): recomendador com "Com agente", a faixa
 * "Só a API", os cards da linha Agentes e do Agência, e o comparativo. O destaque e o selo
 * mudam com a conta; nada pula de lugar. No celular a tabela vira uma lista por plano.
 */
export function Pricing({
  startNumbers = START_NUMBERS,
  startAgent = true,
}: {
  startNumbers?: number;
  startAgent?: boolean;
}) {
  const [numbers, setNumbers] = useState(() => clampNumbers(startNumbers));
  const [agent, setAgent] = useState(startAgent);
  const pick = recommendPlan(numbers, agent ? 'agents' : 'api');
  const extras = pick.kind === 'self_serve' ? pick.extras : 0;
  const atMin = numbers <= MIN_NUMBERS;
  const atMax = numbers >= AGENCY_FROM;

  return (
    <section className="sprice" id="precos">
      <span className="eb3">Preços</span>
      <h2>{PRICING_TITLE}</h2>
      <p className="lede2">
        {PRICING_LEDE.short} <span className="only-wide">{PRICING_LEDE.wide} </span>
        {PRICING_LEDE.end}
      </p>

      <div className="reco">
        <span className="lb" id="reco-label">
          Quantos números você vai conectar?
        </span>
        {/* biome-ignore lint/a11y/useSemanticElements: contador com dois botões, não um formulário */}
        <span className="stepper" role="group" aria-labelledby="reco-label">
          <button
            type="button"
            className={atMin ? 'btn gho sm icon d' : 'btn gho sm icon'}
            aria-label="Um número a menos"
            disabled={atMin}
            onClick={() => setNumbers((n) => clampNumbers(n - 1))}
          >
            −
          </button>
          <span className="v">{stepperValue(numbers, agent)}</span>
          <button
            type="button"
            className={atMax ? 'btn gho sm icon d' : 'btn gho sm icon'}
            aria-label="Um número a mais"
            disabled={atMax}
            onClick={() => setNumbers((n) => clampNumbers(n + 1))}
          >
            <Icon name="plus" />
          </button>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={agent}
          className={agent ? 'sw on' : 'sw'}
          onClick={() => setAgent((on) => !on)}
        >
          Com agente
          <i aria-hidden="true" />
        </button>
        <span className="out" role="status">
          {pick.segments.map((s, i) =>
            // biome-ignore lint/suspicious/noArrayIndexKey: trechos fixos de uma frase, sem reordenar
            s.strong ? <b key={i}>{s.text}</b> : <span key={i}>{s.text}</span>,
          )}
        </span>
        {pick.kind === 'agency' ? (
          <WaitlistLink className="btn pri lg">{pick.cta}</WaitlistLink>
        ) : null}
      </div>

      <div className={pick.plan === 'api' ? 'plan apiband rec' : 'plan apiband'}>
        {pick.plan === 'api' ? <span className="badge2">{recommendedBadge(0)}</span> : null}
        <div className="txt">
          <h3>{API_BAND.title}</h3>
          <div className="per">{API_BAND.text}</div>
        </div>
        <div className="pr">
          {API_BAND.price}
          <small> {API_BAND.unit}</small>
        </div>
        <WaitlistLink className={pick.plan === 'api' ? 'btn pri lg' : 'btn sec lg'}>
          Entrar na lista
        </WaitlistLink>
      </div>

      <div className="plans">
        {PLANS.map((plan) => (
          <PlanCard key={plan.id} plan={plan} isPick={plan.id === pick.plan} extras={extras} />
        ))}
      </div>

      <div className="allin">
        <Icon name="plus" />
        <span>
          <b>{ALL_IN.lead}</b> {ALL_IN.text}
        </span>
      </div>

      <h3 className="cmph">Compare os planos</h3>
      <table className="cmp">
        <thead>
          <tr>
            <td />
            {COMPARE_HEAD.map((name) => (
              <th key={name} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {COMPARE_ROWS.map((row) => (
            <tr key={row.label}>
              <th scope="row">{row.label}</th>
              {row.cells.map((cell, i) => (
                <td key={COMPARE_HEAD[i]}>
                  <CompareCell cell={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <div className="plist">
        {MOBILE_PLANS.map((plan) => (
          <details className="pl" key={plan.id} open={plan.id === 'agents_3'}>
            <summary>
              <span className="qh">
                {plan.head}
                <Icon name="chev" />
              </span>
              <span className="fr">{plan.fr}</span>
            </summary>
            <ul>
              {plan.items.map((feature) => (
                <FeatureLine key={feature.text} feature={feature} />
              ))}
            </ul>
          </details>
        ))}
      </div>
    </section>
  );
}

function PlanCard({ plan, isPick, extras }: { plan: Plan; isPick: boolean; extras: number }) {
  return (
    <div className={isPick ? 'plan rec' : 'plan'}>
      {isPick ? <span className="badge2">{recommendedBadge(extras)}</span> : null}
      <h3>{plan.name}</h3>
      <div className="fr">{plan.included}</div>
      <div className="pr">
        {plan.price}
        {plan.unit === '' ? null : <small> {plan.unit}</small>}
      </div>
      <div className="per">{plan.per}</div>
      <ul>
        {plan.features.map((feature) => (
          <FeatureLine key={feature.text} feature={feature} />
        ))}
      </ul>
      {plan.id === 'agency' ? (
        <WaitlistLink className="btn sec lg">Falar com a gente</WaitlistLink>
      ) : (
        <WaitlistLink className={isPick ? 'btn pri lg' : 'btn sec lg'}>
          Entrar na lista
        </WaitlistLink>
      )}
    </div>
  );
}

function FeatureLine({ feature }: { feature: Feature }) {
  if (feature.soon) {
    return (
      <li className="soon">
        <Icon name="clock" />
        <span>
          {feature.text}
          <em>em breve</em>
        </span>
      </li>
    );
  }
  return (
    <li>
      <Icon name="check" />
      <span>{feature.text}</span>
    </li>
  );
}

function CompareCell({ cell }: { cell: Cell }) {
  if (cell === 'yes') {
    return (
      <span className="ok" role="img" aria-label="Incluído">
        <Icon name="check" />
      </span>
    );
  }
  if (cell === 'no') {
    return (
      <span className="no" role="img" aria-label="Não incluído">
        —
      </span>
    );
  }
  if (cell === 'soon') return <span className="sn">em breve</span>;
  return cell;
}
