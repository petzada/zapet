interface ImportMetaEnv {
  /** Origem da API, sem barra no fim (ex.: `https://api.zapet.dev`). */
  readonly VITE_API_URL?: string;
  /** Só em desenvolvimento: abre a página com respostas falsas (`testing/dev.ts`). */
  readonly VITE_FAKE_CONNECT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
