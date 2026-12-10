interface ImportMetaEnv {
  /** Origem da API, sem barra no fim. Obrigatória fora do modo com dados falsos. */
  readonly VITE_API_URL?: string;
  /** Documentação pública (abre em outra aba). */
  readonly VITE_DOCS_URL?: string;
  /** Página de status do serviço (abre em outra aba). */
  readonly VITE_STATUS_URL?: string;
  /** Só em desenvolvimento: `sandbox` ou `live` abre a casca com dados falsos. */
  readonly VITE_FAKE_SESSION?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
