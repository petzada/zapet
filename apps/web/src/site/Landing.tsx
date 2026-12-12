import { mascot } from '@zapet/ui';
import comemorando from '@zapet/ui/mascote/comemorando.webp';
import espiando from '@zapet/ui/mascote/espiando.webp';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  AGENT_TILE,
  API_PRICE,
  AUDIENCE_PAGE_LIST,
  AUDIENCE_PAGES,
  AUDIENCES,
  BILLING_FAQ,
  DEFAULT_AUDIENCE,
  FAQ,
  HERO_TEXT,
  PROMPT,
  PROMPT_TAB,
  type Question,
  STEPS,
} from './content.ts';
import { Icon } from './Icon.tsx';
import { LINKS, WAITLIST_ID } from './links.ts';
import { Pricing } from './Pricing.tsx';
import { WaitlistForm } from './WaitlistForm.tsx';
import { WaitlistLink } from './WaitlistLink.tsx';

/**
 * Landing do site (domínio em `config.ts`) na fase lista de espera (D-66), na ordem do quadro 01 de
 * site.html. As páginas por público (D-144) reaproveitam as peças daqui (`AudiencePage.tsx`).
 * O botão "Dúvidas? Pergunte" e o chat vendedor entram na F6-04.
 */
export function Landing() {
  return (
    <div className="site">
      <Nav />
      <main>
        <Hero />
        <Bento />
        <Audience />
        <FaqSection eyebrow="Perguntas frequentes" title="Antes de entrar na lista" items={FAQ} />
        <Pricing />
        <BillingFaq />
        <Closing />
      </main>
      <Footer />
    </div>
  );
}

/** Link quando o destino existe; texto quando a página ainda não foi feita. */
export function MaybeLink({ href, children }: { href: string | undefined; children: ReactNode }) {
  return href === undefined ? <span>{children}</span> : <a href={href}>{children}</a>;
}

/** Menu do topo. Fora da landing, "Como funciona" leva para a seção da página inicial. */
export function Nav({ home = true }: { home?: boolean }) {
  return (
    <header className="snav">
      <a className="wm" href="/" aria-label="Zapet, início">
        zapet
      </a>
      <nav className="lk" aria-label="Seções do site">
        <a href={home ? LINKS.how : `/${LINKS.how}`}>Como funciona</a>
        <a href={LINKS.pricing}>Preços</a>
        <MaybeLink href={LINKS.docs}>Documentação</MaybeLink>
      </nav>
      <div className="r">
        <WaitlistLink className="btn pri">
          <span>
            Entrar<span className="only-wide"> na lista</span>
          </span>
        </WaitlistLink>
      </div>
    </header>
  );
}

function Hero() {
  return (
    <section className="shero">
      <span className="eb2">
        <i />
        Beta fechado em breve
      </span>
      <h1>
        Seu app{' '}
        <span className="pill2">
          <img
            src={comemorando}
            alt=""
            width={mascot.comemorando.width}
            height={mascot.comemorando.height}
          />
          conversando
        </span>{' '}
        no WhatsApp em 5 minutos
      </h1>
      <div className="srow">
        <WaitlistForm id={WAITLIST_ID} />
        <p>{HERO_TEXT}</p>
      </div>
    </section>
  );
}

export function PromptCode() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(PROMPT);
    } catch {
      // Sem acesso à área de transferência: o texto continua na tela para copiar à mão.
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="code">
      <div className="bar">
        <span className="tab s">{PROMPT_TAB}</span>
        <button type="button" className={copied ? 'copy ok' : 'copy'} onClick={copy}>
          <Icon name={copied ? 'check' : 'copy'} />
          <span aria-live="polite">{copied ? 'Copiado' : 'Copiar'}</span>
        </button>
      </div>
      <pre>{PROMPT}</pre>
    </div>
  );
}

function Bento() {
  return (
    <section className="bento" id="como" aria-label="Como funciona">
      <div className="bk ink w2 h2">
        <div>
          <span className="eb3">Como funciona</span>
          <b className="bk-lead">
            Cole isto na sua IA.
            <br />
            Pronto.
          </b>
          <div className="steps">
            {STEPS.map((step, i) => (
              <span key={step}>
                <i>{i + 1}</i>
                {step}
              </span>
            ))}
          </div>
        </div>
        <PromptCode />
      </div>
      <div className="bk car w2">
        <b>Link de conexão</b>
        <p>
          Seu cliente conecta o número dele
          <br />
          pelo celular, sem você estar junto.
        </p>
        <img
          className="peek"
          src={espiando}
          alt=""
          loading="lazy"
          width={mascot.espiando.width}
          height={mascot.espiando.height}
        />
      </div>
      <div className="bk soft">
        <b>MCP</b>
        <p>"Manda um oi pro meu WhatsApp", direto do Claude ou do Cursor.</p>
      </div>
      <div className="bk">
        <b>Webhook</b>
        <p>Cada resposta chega no seu app. Se falhar, tentamos de novo.</p>
      </div>
      <div className="bk w2">
        <span className="big">
          {API_PRICE}
          <small> /mês por número</small>
        </span>
        <p>
          Toda a API, sem agente. 7 dias de teste com 1 número. Pix ou cartão, cancela em 1 clique.{' '}
          <a className="bk-more" href={LINKS.pricing}>
            Ver planos ↓
          </a>
        </p>
      </div>
      <div className="bk soft w2">
        <b>{AGENT_TILE.title}</b>
        <p>{AGENT_TILE.text}</p>
      </div>
    </section>
  );
}

function Audience() {
  const [selected, setSelected] = useState(DEFAULT_AUDIENCE);
  const current = AUDIENCES.find((audience) => audience.id === selected) ?? AUDIENCES[0];
  return (
    <section className="swho">
      <div>
        <span className="eb3">Para quem é</span>
        <h2>Feito para quem constrói com IA</h2>
        {/* biome-ignore lint/a11y/useSemanticElements: grupo de botões de alternância, não um formulário */}
        <div className="seg3" role="group" aria-label="Escolha o seu perfil">
          {AUDIENCES.map((audience) => (
            <button
              key={audience.id}
              type="button"
              className="segb"
              aria-pressed={audience.id === selected}
              onClick={() => setSelected(audience.id)}
            >
              <span className={audience.id === selected ? 's' : undefined}>{audience.label}</span>
            </button>
          ))}
        </div>
      </div>
      <p className="use" aria-live="polite">
        {current?.use}
        <small>
          {current?.plan}
          {current === undefined ? null : (
            <>
              {' · '}
              <a href={AUDIENCE_PAGES[current.page].path}>
                Ver a página {AUDIENCE_PAGES[current.page].short.toLowerCase()}
              </a>
            </>
          )}
        </small>
      </p>
    </section>
  );
}

export function FaqSection({
  eyebrow,
  title,
  items,
  flush = false,
}: {
  eyebrow: string;
  title: string;
  items: readonly Question[];
  /** Sem respiro em cima: continua a seção anterior (perguntas de cobrança, depois dos preços). */
  flush?: boolean;
}) {
  return (
    <section className={flush ? 'sfaq flush' : 'sfaq'}>
      <div>
        <span className="eb3">{eyebrow}</span>
        <h2>{title}</h2>
      </div>
      <div className="faq">
        {items.map((item, i) => (
          <details className="qa" key={item.q} open={i === 0}>
            <summary className="qh">
              {item.q}
              <Icon name="chev" />
            </summary>
            <p>{item.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

/** Perguntas de cobrança, logo depois dos preços. */
export function BillingFaq() {
  return (
    <FaqSection eyebrow="Cobrança" title="Perguntas sobre pagamento" items={BILLING_FAQ} flush />
  );
}

export function Closing() {
  return (
    <section className="sclose">
      <h2>Quer ser dos primeiros a usar?</h2>
      <p>
        Chamamos a lista em turmas. Depois, 7 dias de teste e a partir de {API_PRICE}/mês por
        número.
      </p>
      <WaitlistForm id={`${WAITLIST_ID}-fim`} />
      <img
        className="peek"
        src={espiando}
        alt=""
        loading="lazy"
        width={mascot.espiando.width}
        height={mascot.espiando.height}
      />
    </section>
  );
}

export function Footer() {
  return (
    <footer className="sfoot">
      <span className="wm">zapet</span>
      <span>© 2026 Zapet · Dados hospedados no Brasil</span>
      <div className="r">
        {AUDIENCE_PAGE_LIST.map((page) => (
          <a key={page.id} href={page.path}>
            {page.short}
          </a>
        ))}
        <MaybeLink href={LINKS.terms}>Termos de uso</MaybeLink>
        <MaybeLink href={LINKS.privacy}>Privacidade</MaybeLink>
        <MaybeLink href={LINKS.contact}>Contato</MaybeLink>
      </div>
    </footer>
  );
}
