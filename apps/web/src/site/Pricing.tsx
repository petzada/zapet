import { useState } from 'react';
import {
  type Cell,
  COMPARE_HEAD,
  COMPARE_ROWS,
  type Feature,
  PLANS,
  type Plan,
} from './content.ts';
import { Icon } from './Icon.tsx';
import {
  AGENCY_FROM,
  clampNumbers,
  MIN_NUMBERS,
  type PlanId,
  recommend,
  recommendedBadge,
} from './recommend.ts';
import { WaitlistLink } from './WaitlistLink.tsx';

/** Quadro 01 abre com 3 números: Builder em destaque. */
const START_NUMBERS = 3;

/**
 * Seção de preços da landing (quadros 06 e 07): recomendador, planos e comparativo.
 * O destaque e o selo mudam com a conta; nada pula de lugar (D-10). No celular a tabela
 * vira uma lista por plano.
 */
export function Pricing() {
  const [numbers, setNumbers] = useState(START_NUMBERS);
  const pick = recommend(numbers);
  const atMin = numbers <= MIN_NUMBERS;
  const atMax = numbers >= AGENCY_FROM;

  return (
    <section className="sprice" id="precos">
      <span className="eb3">Preços</span>
      <h2>Preço por número, sem surpresa</h2>
      <p className="lede2">
        Toda a API em todos os planos.{' '}
        <span className="only-wide">O que muda é quantos números de WhatsApp você conecta. </span>
        Teste 7 dias com 1 número.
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
          <span className="v">{atMax ? `${AGENCY_FROM}+` : numbers}</span>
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
        <span className="out" role="status">
          <b>{pick.headline}</b>
          {pick.detail}
        </span>
        {pick.plan === 'agencia' ? (
          <WaitlistLink className="btn pri lg">Falar com a gente</WaitlistLink>
        ) : null}
      </div>

      <div className="plans">
        {PLANS.map((plan) => (
          <PlanCard key={plan.id} plan={plan} recommended={pick.plan} extras={pick.extras} />
        ))}
      </div>

      <div className="allin">
        <Icon name="plus" />
        <span>
          <b>Passou do plano?</b> Cada número extra custa R$ 39,90/mês, proporcional aos dias. Sem
          fidelidade e sem plano anual por enquanto.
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
        {PLANS.map((plan) => (
          <details className="pl" key={plan.id} open={plan.id === 'builder'}>
            <summary>
              <span className="qh">
                {plan.name} · {plan.id === 'agencia' ? plan.price.toLowerCase() : plan.price}
                <Icon name="chev" />
              </span>
              <span className="fr">
                {plan.id === 'agencia' ? plan.perNumber : `${plan.included} · ${plan.perNumber}`}
              </span>
            </summary>
            <ul>
              {plan.summary.map((line) => (
                <FeatureLine key={line} feature={{ text: line }} />
              ))}
              {plan.features.map((feature) => (
                <FeatureLine key={feature.text} feature={feature} />
              ))}
            </ul>
          </details>
        ))}
      </div>
    </section>
  );
}

function PlanCard({
  plan,
  recommended,
  extras,
}: {
  plan: Plan;
  recommended: PlanId;
  extras: number;
}) {
  const isPick = plan.id === recommended;
  return (
    <div className={isPick ? 'plan rec' : 'plan'}>
      {isPick ? <span className="badge2">{recommendedBadge(extras)}</span> : null}
      <h3>{plan.name}</h3>
      <div className="fr">{plan.included}</div>
      <div className="pr">
        {plan.price}
        {plan.unit === '' ? null : <small> {plan.unit}</small>}
      </div>
      <div className="per">{plan.perNumber}</div>
      <ul>
        {plan.features.map((feature) => (
          <FeatureLine key={feature.text} feature={feature} />
        ))}
      </ul>
      {plan.id === 'agencia' ? (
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
