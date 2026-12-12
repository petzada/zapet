// "Guardar conversas por mais tempo?" (inbox.html S3 e conta.html S4, F8-00): o histórico da
// conta em 7 dias (incluído), 30 ou 90 dias (adicional, D-140), um prazo só para todos os
// números, texto e mídia. A cobrança (F4-05) ainda não existe: a escolha mostra o preço de
// `@zapet/pricing` e leva a "Conta e plano", sem cobrar nada aqui.
import {
  BASE_RETENTION_DAYS,
  formatBRL,
  RETENTION_ADDONS,
  type RetentionDays,
  retentionAddonCents,
} from '@zapet/pricing';
import { useId, useState } from 'react';
import { useNavigate } from 'react-router';
import { paths } from '../shell';
import { Dialog, Foot } from './dialogs';

const OPTIONS: readonly RetentionDays[] = [
  BASE_RETENTION_DAYS,
  ...RETENTION_ADDONS.map((addon) => addon.days),
];

const HINTS: Record<RetentionDays, string> = {
  7: 'Incluído no plano',
  30: 'Para o mês corrente',
  90: 'Para quem consulta o trimestre',
};

export interface RetencaoDialogProps {
  /** Prazo de hoje, de `subscriptions.retention_days` (F8-02). */
  readonly current: number;
  readonly onClose: () => void;
}

export function RetencaoDialog({ current, onClose }: RetencaoDialogProps) {
  const navigate = useNavigate();
  const name = useId();
  const [days, setDays] = useState<RetentionDays>(
    OPTIONS.find((d) => d > current) ??
      (OPTIONS.includes(current as RetentionDays)
        ? (current as RetentionDays)
        : BASE_RETENTION_DAYS),
  );
  const down = days < current;
  return (
    <Dialog
      title="Guardar conversas por mais tempo?"
      busy={false}
      onClose={onClose}
      onSubmit={() => navigate(paths.conta)}
    >
      <p>
        Vale para todos os números da conta, texto e mídia. A Inbox, a busca e a API passam a ver
        esse período.
      </p>
      <fieldset className="opts">
        <legend className="sr">Histórico das conversas</legend>
        {OPTIONS.map((option) => {
          const cents = retentionAddonCents(option);
          return (
            <label key={option} className={`opt${days === option ? ' s' : ''}`}>
              <input
                type="radio"
                name={name}
                checked={days === option}
                onChange={() => setDays(option)}
              />
              <div>
                <b>{`${option} dias`}</b>
                <span>{option === current ? 'Seu histórico atual' : HINTS[option]}</span>
              </div>
              <span className="price">
                {cents === 0 ? 'Incluído' : formatBRL(cents)}
                {cents > 0 && <small>por mês</small>}
              </span>
            </label>
          );
        })}
      </fieldset>
      <p className="rnote">
        {down
          ? `Voltar para ${days} dias vale no próximo ciclo; nesse dia, as conversas mais antigas são apagadas.`
          : 'Daqui em diante o histórico cresce; o que já passou do prazo atual não volta.'}
        {' A mudança e a cobrança são feitas em Conta e plano.'}
      </p>
      <Foot
        busy={false}
        onClose={onClose}
        confirm="Continuar em Conta e plano"
        disabled={days === current}
      />
    </Dialog>
  );
}
