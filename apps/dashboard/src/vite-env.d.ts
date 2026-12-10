interface ImportMetaEnv {
  /** Origem da API (padrão: produção). */
  readonly VITE_API_URL?: string;
  /** Só em desenvolvimento: `sandbox` ou `live` abre a casca com dados falsos. */
  readonly VITE_FAKE_SESSION?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
