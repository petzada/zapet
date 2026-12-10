// 1º acesso, passo 1: as duas perguntas da D-32 e o aceite ativo dos termos (D-93.16).
// Quadro 04 de entrada.html e a folha S2 ("Outro" escolhido, Continuar desligado).
import { type FormEvent, useId, useState } from 'react';
import { Icon } from '../shell';
import {
  BUILDING_OPTIONS,
  type BuildingId,
  type OnboardingAnswers,
  OTHER_MAX_LENGTH,
  TOOL_OPTIONS,
  type ToolId,
} from './onboarding';
import { CardBanner, Crumb, Ext, legalLinks } from './parts';

export interface QuestionsCardProps {
  /** Primeiro nome de quem entrou; vazio quando a conta ainda não tem nome. */
  readonly firstName: string;
  /** `false` para quem já tem conta e só precisa aceitar a versão nova dos termos. */
  readonly withQuestions: boolean;
  readonly totalSteps: number;
  readonly initial?: OnboardingAnswers | null;
  /** Grava o aceite (e as respostas, quando há perguntas). Rejeita se não deu para salvar. */
  readonly onSubmit: (answers: OnboardingAnswers | null) => Promise<void>;
}

export function QuestionsCard({
  firstName,
  withQuestions,
  totalSteps,
  initial,
  onSubmit,
}: QuestionsCardProps) {
  const [building, setBuilding] = useState<BuildingId | null>(initial?.building ?? null);
  const [other, setOther] = useState(initial?.buildingOther ?? '');
  const [tool, setTool] = useState<ToolId | null>(initial?.tool ?? null);
  // Clickwrap: a caixa nunca começa marcada.
  const [accepted, setAccepted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const id = useId();

  const otherMissing = building === 'other' && !other.trim();
  const missing = !withQuestions
    ? accepted
      ? null
      : 'Falta aceitar os termos.'
    : !building && !tool
      ? 'Falta responder as duas perguntas.'
      : !building
        ? 'Falta dizer o que você está construindo.'
        : otherMissing
          ? 'Falta contar em uma linha o que você está construindo.'
          : !tool
            ? 'Falta escolher a ferramenta.'
            : accepted
              ? null
              : 'Falta aceitar os termos.';

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (missing || saving) return;
    setFailed(false);
    setSaving(true);
    try {
      await onSubmit(
        withQuestions && building && tool
          ? { building, tool, ...(building === 'other' && { buildingOther: other.trim() }) }
          : null,
      );
    } catch {
      setFailed(true);
      setSaving(false);
    }
  }

  return (
    <form className="acard w" noValidate onSubmit={(event) => void submit(event)}>
      {withQuestions && <Crumb step={1} total={totalSteps} />}
      {failed && (
        <CardBanner>
          <b>Não conseguimos salvar agora.</b> Suas respostas continuam aqui. Tente de novo.
        </CardBanner>
      )}
      {withQuestions ? (
        <div>
          <h1>
            {firstName ? `Oi, ${firstName}. Duas perguntas rápidas.` : 'Duas perguntas rápidas.'}
          </h1>
          <p className="lead">Com isso o Início já abre com o passo a passo certo para você.</p>
        </div>
      ) : (
        <div>
          <h1>Atualizamos os termos de uso</h1>
          <p className="lead">Para continuar no painel, leia e aceite a versão nova.</p>
        </div>
      )}
      {withQuestions && (
        <>
          <div>
            <div className="qlabel" id={`${id}-building`}>
              O que você está construindo?
            </div>
            <div className="opts g2" role="radiogroup" aria-labelledby={`${id}-building`}>
              {BUILDING_OPTIONS.map((option) => (
                <label key={option.id} className={building === option.id ? 'opt s' : 'opt'}>
                  <input
                    className="sr"
                    type="radio"
                    name={`${id}-building`}
                    checked={building === option.id}
                    onChange={() => setBuilding(option.id)}
                  />
                  <div>
                    <b>{option.title}</b>
                    <span>{option.hint}</span>
                  </div>
                </label>
              ))}
            </div>
            {building === 'other' && (
              <div className="field other">
                <input
                  className="inp"
                  type="text"
                  aria-label="Conte em uma linha o que você está construindo"
                  placeholder="Conte em uma linha"
                  maxLength={OTHER_MAX_LENGTH}
                  // biome-ignore lint/a11y/noAutofocus: o campo abre porque a pessoa acabou de escolher "Outro".
                  autoFocus
                  value={other}
                  onChange={(event) => setOther(event.target.value)}
                />
                <div className={other.length >= OTHER_MAX_LENGTH ? 'count max' : 'count'}>
                  {`${other.length}/${OTHER_MAX_LENGTH}`}
                </div>
              </div>
            )}
          </div>
          <div>
            <div className="qlabel" id={`${id}-tool`}>
              Com qual ferramenta? <span>· muda os exemplos e o prompt que a gente te dá</span>
            </div>
            <div className="opts g3" role="radiogroup" aria-labelledby={`${id}-tool`}>
              {TOOL_OPTIONS.map((option) => (
                <label key={option.id} className={tool === option.id ? 'opt s' : 'opt'}>
                  <input
                    className="sr"
                    type="radio"
                    name={`${id}-tool`}
                    checked={tool === option.id}
                    onChange={() => setTool(option.id)}
                  />
                  <div>
                    <b>{option.title}</b>
                  </div>
                </label>
              ))}
            </div>
          </div>
        </>
      )}
      <label className="terms">
        <input
          className="sr"
          type="checkbox"
          checked={accepted}
          onChange={(event) => setAccepted(event.target.checked)}
        />
        <span className={accepted ? 'cbx on' : 'cbx'} aria-hidden="true">
          <Icon name="check" />
        </span>
        <span>
          Li e aceito os{' '}
          <Ext href={legalLinks.terms} strong>
            termos de uso
          </Ext>{' '}
          e a{' '}
          <Ext href={legalLinks.privacy} strong>
            política de privacidade
          </Ext>
          . Sei que a conexão é pelo WhatsApp Web (não oficial) e que o WhatsApp pode desconectar um
          número.
        </span>
      </label>
      <div className="foot">
        <span className={missing ? 'grow missing' : 'grow'} aria-live="polite">
          {missing ?? (withQuestions ? 'Dá para mudar depois em Conta.' : '')}
        </span>
        <button
          type="submit"
          className={saving ? 'btn pri l' : 'btn pri'}
          aria-busy={saving || undefined}
          disabled={Boolean(missing)}
        >
          Continuar
          {saving && <span className="sp" />}
        </button>
      </div>
    </form>
  );
}
