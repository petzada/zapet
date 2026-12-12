// Peças da tela Agentes (agentes.html): medidor da franquia, situação do agente, interruptor,
// faixas de 80%, folga e parado (folha S3), toast e o detector de celular.
import type { IconName } from '@zapet/ui';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Icon, paths } from '../shell';
import { useMenu } from '../shell/useMenu';
import type { AgentsUsage, PanelAgent } from './api';
import { day, formatCount, meterGeometry, periodText } from './format';

/** Medidor da franquia de clientes atendidos (D-136): o trilho vai até a folga de 20%. */
export function Meter({ usage }: { readonly usage: AgentsUsage }) {
  const { fill, mark } = meterGeometry(usage);
  const tone =
    usage.state === 'stopped'
      ? ' over'
      : usage.state === 'warning' || usage.state === 'tolerance'
        ? ' warn'
        : '';
  const labelId = useId();
  return (
    <div className={`meter${tone}`}>
      <div className="mt">
        <span id={labelId}>Clientes atendidos</span>
        <span>
          <b>{formatCount(usage.served)}</b>
          {` de ${formatCount(usage.included)}`}
        </span>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: `<meter>` não aceita o desenho do kit (trilho até a folga e traço nos 100%). */}
      <div
        className="bar"
        role="meter"
        aria-labelledby={labelId}
        aria-valuemin={0}
        aria-valuemax={usage.hardLimit}
        aria-valuenow={Math.min(usage.served, usage.hardLimit)}
        aria-valuetext={`${formatCount(usage.served)} de ${formatCount(usage.included)} clientes`}
      >
        <b style={{ width: `${fill}%` }} />
        <i style={{ left: `${mark}%` }} />
      </div>
      <div className="ms">
        {periodText(usage)}
        {usage.served > usage.included && ` · na folga de 20%, até ${formatCount(usage.hardLimit)}`}
      </div>
    </div>
  );
}

export type AgentState = 'on' | 'off' | 'draft' | 'stop' | 'kept' | 'wait';

/** A situação que a linha e o detalhe mostram (quadros 01 e 08, folha S1). */
export function agentState(agent: PanelAgent, usage: AgentsUsage | null): AgentState {
  if (agent.status === 'kept') return 'kept';
  if (agent.status === 'draft') return 'draft';
  if (agent.status === 'disabled') return 'off';
  if (usage?.state === 'stopped') return 'stop';
  if (agent.mode === 'live' && agent.number && agent.number.status !== 'connected') return 'wait';
  return 'on';
}

const STATES: Readonly<Record<AgentState, { cls: string; text: string }>> = {
  on: { cls: 's-ok', text: 'Ligado' },
  off: { cls: 's-idle', text: 'Desligado' },
  draft: { cls: 's-idle', text: 'Rascunho' },
  stop: { cls: 's-off', text: 'Parado' },
  kept: { cls: 's-idle', text: 'Guardado' },
  wait: { cls: 's-wait', text: 'Número caiu' },
};

export function StatusPill({ state }: { readonly state: AgentState }) {
  const { cls, text } = STATES[state];
  return (
    <span className={`status ${cls}`}>
      <span className="dot" />
      {text}
    </span>
  );
}

export interface SwitchProps {
  readonly on: boolean;
  /** Nome acessível ("Ligar o agente Recepção"). */
  readonly label: string;
  /** Texto ao lado do trilho; sem ele, só o trilho (linhas do celular e de ferramentas). */
  readonly text?: string | undefined;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly onToggle: () => void;
}

export function Switch({ on, label, text, disabled, busy, onToggle }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-busy={busy || undefined}
      disabled={disabled}
      className={`sw${on ? ' on' : ''}${busy ? ' busy' : ''}${disabled ? ' d' : ''}`}
      onClick={onToggle}
    >
      {busy ? 'Salvando…' : text}
      <i />
    </button>
  );
}

/** Dia de hoje (AAAA-MM-DD), para a faixa de 80% voltar no dia seguinte. */
const today = (): string => new Date().toISOString().slice(0, 10);
export const BANNER_80_KEY = 'zapet.agentes.faixa80';

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(BANNER_80_KEY);
  } catch {
    return null;
  }
}

/**
 * Faixa da franquia (quadros 07 e 08, folha S3): 80% amarela e fechável (volta no dia seguinte);
 * passou da franquia, amarela e fixa; parado, vermelha e fixa. Sem compra avulsa: só mudar de plano.
 */
export function UsageBanner({ usage }: { readonly usage: AgentsUsage }) {
  const [dismissed, setDismissed] = useState(() => readDismissed() === today());
  const back = day(usage.resetsAt);
  if (usage.state === 'stopped') {
    return (
      <div className="banner err" role="alert">
        <span className="bi">
          <Icon name="alert" />
        </span>
        <span className="bt">
          <b>{`Os agentes pararam: ${formatCount(usage.served)} clientes atendidos neste mês`}</b>
          {` (franquia de ${formatCount(usage.included)} + folga de 20%). Os números, a API e o MCP seguem funcionando. Os agentes voltam em ${back}, ou agora, se você mudar de plano.`}
        </span>
        <span className="ba">
          <Link className="btn dan sm" to={paths.conta}>
            Mudar de plano
          </Link>
        </span>
      </div>
    );
  }
  if (usage.state === 'tolerance') {
    return (
      <div className="banner warn" role="status">
        <span className="bi">
          <Icon name="alert" />
        </span>
        <span className="bt">
          <b>Franquia deste mês esgotada.</b>
          {` Os agentes seguem na folga de 20%: ${formatCount(usage.served)} de ${formatCount(usage.hardLimit)}. Passando disso, param até ${back}.`}
        </span>
        <span className="ba">
          <Link className="btn sec sm" to={paths.conta}>
            Mudar de plano
          </Link>
        </span>
      </div>
    );
  }
  if (usage.state !== 'warning' || dismissed) return null;
  return (
    <div className="banner warn" role="status">
      <span className="bi">
        <Icon name="alert" />
      </span>
      <span className="bt">
        <b>Seus agentes já atenderam 80% da franquia deste mês</b>
        {` (${formatCount(usage.served)} de ${formatCount(usage.included)} clientes). Depois de ${formatCount(usage.included)} há uma folga de 20%; passando dela, os agentes param até ${back}. Os números e a API seguem.`}
      </span>
      <span className="ba">
        <Link className="btn sec sm" to={paths.conta}>
          Mudar de plano
        </Link>
        <button
          type="button"
          className="x"
          aria-label="Fechar aviso"
          onClick={() => {
            try {
              window.localStorage.setItem(BANNER_80_KEY, today());
            } catch {
              // Sem armazenamento: fecha só nesta visita.
            }
            setDismissed(true);
          }}
        >
          <Icon name="x" />
        </button>
      </span>
    </div>
  );
}

export interface ToastState {
  readonly title: string;
  readonly text: string;
  /** "Desfazer" (desligou sem modal, S2). */
  readonly undo?: () => void;
}

export function Toast({
  toast,
  onClose,
}: {
  readonly toast: ToastState;
  readonly onClose: () => void;
}) {
  return (
    <div className="toasts">
      <div className="toast" role="status">
        <span className="tic ok">
          <Icon name="check" />
        </span>
        <div className="tb">
          <b>{toast.title}</b>
          <span>{toast.text}</span>
        </div>
        <div className="ta">
          {toast.undo ? (
            <button type="button" className="btn sec sm" onClick={toast.undo}>
              Desfazer
            </button>
          ) : (
            <button
              type="button"
              className="btn gho sm icon"
              aria-label="Fechar aviso"
              onClick={onClose}
            >
              <Icon name="x" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Largura do celular nos quadros (390 px) cabe aqui; acima disso, a tela de computador. */
export const MOBILE_QUERY = '(max-width: 760px)';

const mobileQuery = (): MediaQueryList | null =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(MOBILE_QUERY)
    : null;

/** `true` no celular. Sem `matchMedia` (testes), computador. */
export function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() => mobileQuery()?.matches ?? false);
  useEffect(() => {
    const list = mobileQuery();
    if (!list) return;
    const onChange = () => setMobile(list.matches);
    onChange();
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, []);
  return mobile;
}

export interface MoreItem {
  readonly label: string;
  readonly icon: IconName;
  readonly danger?: boolean;
  readonly onSelect: () => void;
}

/** Botão "Mais ações" com o menu da casca (setas, Esc, clicar fora fecha). */
export function MoreMenu({ items }: { readonly items: readonly MoreItem[] }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  const menu = useMenu(open, close, anchor);
  const menuId = useId();
  return (
    <div className="morebox">
      <button
        ref={anchor}
        type="button"
        className="btn gho sm icon"
        aria-label="Mais ações"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="more" />
      </button>
      {open && (
        <div
          ref={menu.menuRef}
          id={menuId}
          className="menu"
          role="menu"
          aria-label="Mais ações"
          onKeyDown={menu.onKeyDown}
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className={`mi${item.danger ? ' del' : ''}`}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              <Icon name={item.icon} />
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
