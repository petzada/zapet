import { AGENCY_FROM, MIN_NUMBERS, type PlanId, recommendPlan } from '@zapet/pricing';
import { useState } from 'react';
import {
  API_PRICE,
  type Cell,
  COMPARE_HEAD,
  COMPARE_ROWS,
  type Feature,
  PLANS,
  type Plan,
} from './content.ts';
import { Icon } from './Icon.tsx';
import { WaitlistLink } from './WaitlistLink.tsx';

/** Quadro 01 abre com 3 números: Agentes 3 em destaque. */
const START_NUMBERS = 3;

/** O contador fica entre 1 e "16+" (`AGENCY_FROM`); a conta em si é do @zapet/pricing (F1-02). */
export function clampNumbers(n: number): number {
  if (!Number.isFinite(n)) return MIN_NUMBERS;
  return Math.min(AGENCY_FROM, Math.max(MIN_NUMBERS, Math.trunc(n)));
}

/** Selo do plano em destaque nos cards. */
export function recommendedBadge(extras: number): string {
  if (extras <= 0) return 'Recomendado para você';
  return `Recomendado + ${extras} extra${extras > 1 ? 's' : ''}`;
}

/**
 * Seção de preços da landing (quadros 06 e 07): recomendador, planos e comparativo.
 * O destaque e o selo mudam com a conta; nada pula de lugar (D-10). No celular a tabela
 * vira uma lista por plano.
 */
export function Pricing() {
  const [numbers, setNumbers] = useState(START_NUMBERS);
  // Os cards são da linha Agentes (escada da D-133); o API aparece na faixa abaixo.
  const pick = recommendPlan(numbers, 'agents');
  const extras = pick.kind === 'self_serve' ? pick.extras : 0;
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
          {pick.segments.map((s, i) =>
            // biome-ignore lint/suspicious/noArrayIndexKey: trechos fixos de uma frase, sem reordenar
            s.strong ? <b key={i}>{s.text}</b> : <span key={i}>{s.text}</span>,
          )}
        </span>
        {pick.kind === 'agency' ? (
          <WaitlistLink className="btn pri lg">{pick.cta}</WaitlistLink>
        ) : null}
      </div>

      <div className="plans">
        {PLANS.map((plan) => (
          <PlanCard key={plan.id} plan={plan} recommended={pick.plan} extras={extras} />
        ))}
      </div>

      <div className="allin">
        <Icon name="plus" />
        <span>
          <b>Passou do plano?</b> Cada número extra custa o mesmo que um número do plano,
          proporcional aos dias. <b>Só a API, sem agente?</b> {API_PRICE} por número, quantos
          quiser. Sem fidelidade e sem plano anual por enquanto.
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
          <details className="pl" key={plan.id} open={plan.id === 'agents_3'}>
            <summary>
              <span className="qh">
                {plan.name} · {plan.id === 'agency' ? plan.price.toLowerCase() : plan.price}
                <Icon name="chev" />
              </span>
              <span className="fr">
                {plan.id === 'agency' ? plan.perNumber : `${plan.included} · ${plan.perNumber}`}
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
