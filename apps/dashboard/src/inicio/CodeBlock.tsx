// Bloco de código do passo aberto (`.code` do kit): abas por formato e o botão de copiar.
import { useEffect, useId, useState } from 'react';
import { Icon } from '../shell';
import type { Snippet } from './content';

/** Quanto tempo o botão fica em "Copiado" antes de voltar. */
const COPIED_MS = 2000;

type CopyState = 'idle' | 'ok' | 'fail';

export interface CodeBlockProps {
  /** Nome do grupo de abas para leitor de tela, por exemplo "Como enviar a 1ª mensagem". */
  readonly label: string;
  readonly snippets: readonly Snippet[];
}

export function CodeBlock({ label, snippets }: CodeBlockProps) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [copy, setCopy] = useState<CopyState>('idle');
  const panelId = useId();
  const active = snippets.find((snippet) => snippet.id === chosen) ?? snippets[0];

  useEffect(() => {
    if (copy === 'idle') return;
    const timer = setTimeout(() => setCopy('idle'), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copy]);

  if (!active) return null;

  async function copyText(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setCopy('ok');
    } catch {
      setCopy('fail');
    }
  }

  return (
    <div className="code">
      <div className="bar">
        <div className="tabs-row" role="tablist" aria-label={label}>
          {snippets.map((snippet) => (
            <button
              key={snippet.id}
              type="button"
              role="tab"
              aria-selected={snippet.id === active.id}
              aria-controls={panelId}
              className={snippet.id === active.id ? 'tab s' : 'tab'}
              onClick={() => {
                setChosen(snippet.id);
                setCopy('idle');
              }}
            >
              {snippet.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={copy === 'ok' ? 'copy ok' : 'copy'}
          onClick={() => void copyText(active.text)}
        >
          <Icon name={copy === 'ok' ? 'check' : 'copy'} />
          <span aria-live="polite">
            {copy === 'ok'
              ? 'Copiado'
              : copy === 'fail'
                ? 'Não deu para copiar. Selecione o texto.'
                : active.copyLabel}
          </span>
        </button>
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: o trecho rola de lado e precisa de foco pelo teclado. */}
      <pre id={panelId} role="tabpanel" tabIndex={0} className={active.wrap ? 'prompt' : undefined}>
        {active.text}
      </pre>
    </div>
  );
}
