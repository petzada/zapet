// Peças pequenas da Entrada, comuns aos cards (entrada.html).
import { type IconName, type MascotPose, mascot } from '@zapet/ui';
import curioso from '@zapet/ui/mascote/curioso.webp';
import esperando from '@zapet/ui/mascote/esperando.webp';
import preocupado from '@zapet/ui/mascote/preocupado.webp';
import { type ReactNode, useEffect, useState } from 'react';
import { externalLinks, Icon } from '../shell';
import { clock } from './onboarding';

/**
 * Termos e privacidade moram no site, fora do painel: o endereço vem da configuração do
 * build (`VITE_TERMS_URL`, `VITE_PRIVACY_URL`). Sem valor, o item aparece como texto.
 */
export const legalLinks: { readonly terms?: string; readonly privacy?: string } = {
  ...(import.meta.env.VITE_TERMS_URL && { terms: import.meta.env.VITE_TERMS_URL }),
  ...(import.meta.env.VITE_PRIVACY_URL && { privacy: import.meta.env.VITE_PRIVACY_URL }),
};

/** Link que abre em outra aba; sem endereço configurado, só o texto. */
export function Ext({
  href,
  className,
  strong = false,
  children,
}: {
  readonly href: string | undefined;
  readonly className?: string;
  /** No meio de uma frase: sem link, o termo continua em destaque. */
  readonly strong?: boolean;
  readonly children: ReactNode;
}) {
  return href ? (
    <a className={className} href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  ) : (
    <span className={strong ? 'nolink' : className}>{children}</span>
  );
}

const mascotFiles = { curioso, esperando, preocupado } as const;

export function Mascot({ pose }: { readonly pose: keyof typeof mascotFiles & MascotPose }) {
  const { width, height } = mascot[pose];
  return <img className="mascot" src={mascotFiles[pose]} alt="" width={width} height={height} />;
}

/** Marca do Google: ativo de terceiro, com as cores exigidas pela marca (não são tokens). */
export function GoogleMark() {
  return (
    <svg className="g" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}

export function InlineError({
  id,
  icon = 'alert',
  children,
}: {
  readonly id?: string;
  readonly icon?: IconName;
  readonly children: ReactNode;
}) {
  return (
    <div className="inline-err" id={id} role="alert">
      <Icon name={icon} />
      <span>{children}</span>
    </div>
  );
}

export function Note({
  kind,
  icon,
  children,
}: {
  readonly kind: 'warn' | 'info';
  readonly icon: IconName;
  readonly children: ReactNode;
}) {
  return (
    <div className={`note-${kind}`} role={kind === 'warn' ? 'alert' : 'status'}>
      <Icon name={icon} />
      <span>{children}</span>
    </div>
  );
}

/** Aviso no topo do card (entrada.html, S1 "Google cancelado ou falhou"). */
export function CardBanner({ children }: { readonly children: ReactNode }) {
  return (
    <div className="banner err" role="alert">
      <span className="bi">
        <Icon name="alert" />
      </span>
      <span className="bt">{children}</span>
    </div>
  );
}

export function Crumb({ step, total }: { readonly step: number; readonly total: number }) {
  if (total < 2) return null;
  return (
    <div className="crumb">
      <span>{`Passo ${step} de ${total} · leva 1 minuto`}</span>
      <div className="progress" aria-hidden="true">
        {Array.from({ length: total }, (_, index) => index + 1).map((n) => (
          <i key={n} className={n <= step ? 'on' : undefined} />
        ))}
      </div>
    </div>
  );
}

export function Timer({ label, seconds }: { readonly label: string; readonly seconds: number }) {
  return <span className="timer">{`${label} ${clock(seconds)}`}</span>;
}

/** Rodapé da Entrada: termos, privacidade e status. */
export function LegalFooter() {
  return (
    <div className="bot">
      <Ext href={legalLinks.terms}>Termos de uso</Ext>
      <Ext href={legalLinks.privacy}>Privacidade</Ext>
      <Ext href={externalLinks.status}>Status do serviço</Ext>
    </div>
  );
}

/**
 * Contagem regressiva em segundos. `start(n)` (re)começa; chega em 0 e para.
 * Conta pelo relógio, então a aba em segundo plano não atrasa a liberação.
 */
export function useCountdown(initialSeconds = 0): {
  readonly seconds: number;
  readonly start: (seconds: number) => void;
} {
  const [endsAt, setEndsAt] = useState(() => Date.now() + initialSeconds * 1000);
  const [seconds, setSeconds] = useState(initialSeconds);

  useEffect(() => {
    const tick = () => setSeconds(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
    tick();
    if (endsAt <= Date.now()) return;
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [endsAt]);

  return { seconds, start: (next) => setEndsAt(Date.now() + next * 1000) };
}
