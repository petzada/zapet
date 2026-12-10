// Peças pequenas que a tela de Webhooks repete: copiar, texto de erro da API e o bloco do
// segredo mostrado uma vez.
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Icon } from '../shell';
import { WebhooksRequestError } from './http';

/** Quanto tempo o botão fica em "Copiado" antes de voltar. */
export const COPIED_MS = 2000;

export type CopyState = 'idle' | 'ok' | 'fail';

/** Copia um texto e guarda por um instante se deu certo. Nada além da área de transferência. */
export function useCopy(): { state: CopyState; copy: (text: string) => Promise<void> } {
  const [state, setState] = useState<CopyState>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = setTimeout(() => setState('idle'), COPIED_MS);
    return () => clearTimeout(timer);
  }, [state]);
  async function copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setState('ok');
    } catch {
      setState('fail');
    }
  }
  return { state, copy };
}

export function copyLabel(state: CopyState, idle = 'Copiar'): string {
  if (state === 'ok') return 'Copiado';
  return state === 'fail' ? 'Não deu para copiar. Selecione o texto.' : idle;
}

/**
 * O que dizer quando uma chamada falha: o próximo passo que a API mandou (`hint` do
 * problem+json), ou o que aconteceu (`detail`). Sem resposta da API, o texto da tela.
 */
export function problemText(error: unknown, fallback: string): string {
  if (error instanceof WebhooksRequestError) return error.hint ?? error.detail ?? fallback;
  return fallback;
}

/** Os textos marcam código com crases: na tela viram `<code>`. */
export function withCode(text: string): ReactNode {
  let offset = 0;
  return text.split('`').map((part, index) => {
    const start = offset;
    offset += part.length + 1;
    return index % 2 === 1 ? <code key={start}>{part}</code> : part;
  });
}

export interface SecretRevealProps {
  /** O segredo em claro. Vive só no estado da tela, até "Já copiei". */
  readonly secret: string;
  /** Veio de "Gerar novo segredo": o antigo ainda vale por 24 h. */
  readonly rotated: boolean;
  readonly onDone: () => void;
}

/** O segredo do webhook, mostrado uma vez (criar e trocar). Nunca vai para storage nem log. */
export function SecretReveal({ secret, rotated, onDone }: SecretRevealProps) {
  const { state, copy } = useCopy();
  const box = useRef<HTMLElement | null>(null);

  // Quem usa teclado ou leitor de tela chega direto no segredo.
  useEffect(() => {
    box.current?.focus();
  }, []);

  return (
    <section ref={box} className="card wh-reveal" aria-label="Segredo do webhook" tabIndex={-1}>
      <div>
        <b className="reveal-t">{rotated ? 'Seu novo segredo do webhook' : 'Segredo do webhook'}</b>
        <p>
          Copie agora: ele não aparece de novo. Seu app usa este segredo para conferir que cada
          evento veio mesmo do Zapet.
          {rotated && ' O segredo antigo continua valendo por 24 horas.'}
        </p>
      </div>
      <div className="keybox">
        <code>{secret}</code>
        <button
          type="button"
          className={state === 'ok' ? 'copy ok' : 'copy'}
          onClick={() => void copy(secret)}
        >
          <Icon name={state === 'ok' ? 'check' : 'copy'} />
          <span aria-live="polite">{copyLabel(state)}</span>
        </button>
      </div>
      <div className="note-warn">
        <Icon name="lock" />
        <span>
          Guarde como secret no servidor, nunca no código do navegador. Se perder, gere outro no
          menu do webhook.
        </span>
      </div>
      <div className="reveal-foot">
        <button type="button" className="btn pri sm" onClick={onDone}>
          Já copiei
        </button>
      </div>
    </section>
  );
}
