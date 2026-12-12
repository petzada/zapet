import { type AudiencePage as Page, STEPS } from './content.ts';
import { BillingFaq, Closing, FaqSection, Footer, Nav, PromptCode } from './Landing.tsx';
import { WAITLIST_ID } from './links.ts';
import { Pricing } from './Pricing.tsx';
import { WaitlistForm } from './WaitlistForm.tsx';

/**
 * Página por público (D-144): agências, devs e vibecoders, empresas que atendem pelo WhatsApp.
 * Não tem quadro próprio na F8-00: é a landing do quadro 01 com o topo e o bento do público, e a
 * seção de preços já aberta na quantidade e na linha que mais servem a ele.
 */
export function AudiencePage({ page }: { page: Page }) {
  const [first, second, third, fourth] = page.tiles;
  return (
    <div className="site">
      <Nav home={false} />
      <main>
        <section className="shero aud">
          <span className="eb2">
            <i />
            {page.eyebrow}
          </span>
          <h1>{page.title}</h1>
          <div className="srow">
            <WaitlistForm id={WAITLIST_ID} />
            <p>{page.lede}</p>
          </div>
        </section>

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
            <b>{first.title}</b>
            <p>{first.text}</p>
          </div>
          <div className="bk soft">
            <b>{second.title}</b>
            <p>{second.text}</p>
          </div>
          <div className="bk">
            <b>{third.title}</b>
            <p>{third.text}</p>
          </div>
          <div className="bk soft w4">
            <b>{fourth.title}</b>
            <p>{fourth.text}</p>
          </div>
        </section>

        <FaqSection eyebrow={page.eyebrow} title="Perguntas de quem é como você" items={page.faq} />
        <Pricing startNumbers={page.pricing.numbers} startAgent={page.pricing.agent} />
        <BillingFaq />
        <Closing />
      </main>
      <Footer />
    </div>
  );
}
