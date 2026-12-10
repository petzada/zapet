import type { AnyApiReferenceConfiguration } from '@scalar/api-reference-react';
import openapi from '@zapet/contracts/openapi.yaml?raw';
import { type ComponentType, useEffect, useState } from 'react';
import type { MetaFunction } from 'react-router';
import '@scalar/api-reference-react/style.css';
import { SITE } from '../config.ts';
import { OPENAPI_PATH, REFERENCE_PATH } from '../content/paths.ts';
import { DOCS_TITLE } from '../content/source.ts';

const TITLE = `Referência da API · ${DOCS_TITLE}`;
const DESCRIPTION =
  'Todas as rotas da API do Zapet, geradas da OpenAPI: campos, exemplos e respostas de cada chamada.';

export const meta: MetaFunction = () => [
  { title: TITLE },
  { name: 'description', content: DESCRIPTION },
  { tagName: 'link', rel: 'canonical', href: `${SITE.docs}${REFERENCE_PATH}` },
];

interface ScalarProps {
  configuration: AnyApiReferenceConfiguration;
}

// O Scalar com a cara do Zapet: só tokens de `@zapet/ui`, que já trocam no tema escuro.
const SCALAR_CSS = `
.scalar-app, .light-mode, .dark-mode {
  --scalar-font: var(--font-sans);
  --scalar-font-code: var(--font-mono);
  --scalar-color-1: var(--color-text);
  --scalar-color-2: var(--color-text-muted);
  --scalar-color-3: var(--color-text-placeholder);
  --scalar-color-accent: var(--color-accent-strong);
  --scalar-background-1: var(--site-bg);
  --scalar-background-2: var(--color-fill-1);
  --scalar-background-3: var(--color-fill-2);
  --scalar-background-accent: var(--color-accent-bg);
  --scalar-border-color: var(--color-border);
}`;

/** Opções do Scalar: a OpenAPI do contrato, com o servidor do domínio configurado. */
export function scalarConfiguration(): AnyApiReferenceConfiguration {
  return {
    content: openapi,
    servers: [{ url: SITE.api, description: 'Produção' }],
    // Nada sai da página para o Scalar: sem telemetria e sem o chat de IA deles.
    telemetry: false,
    agent: { disabled: true },
    withDefaultFonts: false,
    hideClientButton: true,
    showDeveloperTools: 'never',
    // O tema segue o da doc, sem um segundo botão de tema.
    hideDarkModeToggle: true,
    forceDarkModeState: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
    customCss: SCALAR_CSS,
  };
}

export default function Reference() {
  // O Scalar só roda no navegador: no HTML do build fica o resumo com o link da OpenAPI.
  const [Scalar, setScalar] = useState<ComponentType<ScalarProps> | null>(null);
  useEffect(() => {
    let active = true;
    void import('@scalar/api-reference-react').then((module) => {
      if (active) setScalar(() => module.ApiReferenceReact);
    });
    return () => {
      active = false;
    };
  }, []);

  if (Scalar) return <Scalar configuration={scalarConfiguration()} />;

  return (
    <main className="docs-fallback">
      <h1>Referência da API</h1>
      <p>{DESCRIPTION}</p>
      <p>
        Carregando a referência. O contrato completo está em <a href={OPENAPI_PATH}>openapi.yaml</a>
        .
      </p>
      <a href="/">Voltar para a documentação</a>
    </main>
  );
}
