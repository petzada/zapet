// Seletor segmentado (`.seg` em components.css): modo Teste/Produção e tema.
// O CSS do kit estiliza `.seg span`, então cada opção é um span com papel de rádio:
// Tab entra na opção marcada; setas, Home e End trocam a escolha.
import type { KeyboardEvent } from 'react';

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
  /** Classe de tom da opção marcada: `test` e `live` ganham o ponto colorido. */
  readonly tone?: string;
}

export interface SegmentedProps<T extends string> {
  readonly label: string;
  readonly value: T;
  readonly options: readonly SegmentedOption<T>[];
  readonly onChange: (value: T) => void;
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: SegmentedProps<T>) {
  function onKeyDown(event: KeyboardEvent<HTMLSpanElement>, index: number): void {
    const last = options.length - 1;
    let next: number;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown')
      next = index === last ? 0 : index + 1;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
      next = index === 0 ? last : index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    else if (event.key === ' ' || event.key === 'Enter') next = index;
    else return;
    event.preventDefault();
    event.stopPropagation();
    const option = options[next];
    if (!option) return;
    onChange(option.value);
    const group = event.currentTarget.parentElement;
    (group?.children[next] as HTMLElement | undefined)?.focus();
  }

  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          // biome-ignore lint/a11y/useSemanticElements: o kit estiliza `.seg span`; o span leva papel, foco e teclado de rádio.
          <span
            key={option.value}
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            className={selected ? ['s', option.tone].filter(Boolean).join(' ') : undefined}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {option.label}
          </span>
        );
      })}
    </div>
  );
}
