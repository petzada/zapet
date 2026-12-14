interface ImportMetaEnv {
  /** Origem da API, sem barra no fim. Obrigatória fora do modo com dados falsos. */
  readonly VITE_API_URL?: string;
  /** Documentação pública (abre em outra aba). */
  readonly VITE_DOCS_URL?: string;
  /** Página de status do serviço (abre em outra aba). */
  readonly VITE_STATUS_URL?: string;
  /** Termos de uso e política de privacidade, no site (abrem em outra aba). */
  readonly VITE_TERMS_URL?: string;
  readonly VITE_PRIVACY_URL?: string;
  /** Sitekey pública do Cloudflare Turnstile (D-101). Obrigatória fora do modo com dados falsos. */
  readonly VITE_TURNSTILE_SITE_KEY?: string;
  /** Só em desenvolvimento: `sandbox` ou `live` abre a casca com dados falsos; `entrada`, a Entrada; `primeiro-acesso`, as duas perguntas; `membro-removido`, o aceite recusado no beta fechado. */
  readonly VITE_FAKE_SESSION?: string;
  /** Só com `VITE_FAKE_SESSION`: `producao` abre o Início no passo 5 (número real já conectado). */
  readonly VITE_FAKE_INICIO?: string;
  /** Só com `VITE_FAKE_SESSION`: cenário da tela Agentes (`80`, `folga`, `parado`, `api`, `guardados`, `vazio`). */
  readonly VITE_FAKE_AGENTES?: string;
  /** Só com `VITE_FAKE_SESSION`: cenário da Inbox (`7`, histórico de 7 dias; `vazio`). */
  readonly VITE_FAKE_INBOX?: string;
  /** Só no dev: cenário de Time e marca (`member`, `brand` ou `none`). */
  readonly VITE_FAKE_TIME?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
