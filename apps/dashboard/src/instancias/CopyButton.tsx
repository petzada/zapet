// Botão de copiar o ID da instância: diz "Copiado" por um instante, ou que não deu.
import { useEffect, useState } from 'react';
import { Icon } from '../shell';

/** Quanto tempo o botão fica em "Copiado" antes de voltar. */
const COPIED_MS = 2000;

type CopyState = 'idle' | 'ok' | 'fail';

export interface CopyButtonProps {
  readonly text: string;
  /** Só o ícone, com o texto para leitor de tela (linha das Configurações). */
  readonly compact?: boolean;
}

export function CopyButton({ text, compact }: CopyButtonProps) {
  const [copy, setCopy] = useState<CopyState>('idle');

  useEffect(() => {
    if (copy === 'idle') return;
    const timer = setTimeout(() => setCopy('idle'), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copy]);

  async function copyText(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setCopy('ok');
    } catch {
      setCopy('fail');
    }
  }

  const label =
    copy === 'ok' ? 'Copiado' : copy === 'fail' ? 'Não deu para copiar. Selecione o ID.' : 'Copiar';

  return (
    <button
      type="button"
      className={compact ? 'btn gho sm icon copy' : 'btn gho sm copy'}
      aria-label={compact ? (copy === 'idle' ? 'Copiar o ID' : label) : undefined}
      onClick={() => void copyText()}
    >
      <Icon name={copy === 'ok' ? 'check' : 'copy'} />
      {!compact && <span aria-live="polite">{label}</span>}
    </button>
  );
}
