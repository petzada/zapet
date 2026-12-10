// Tokens do design (`@zapet/ui/tokens.css`) com o valor resolvido, para os e-mails.
//
// Cliente de e-mail não entende `var(--…)` nem folha externa: o HTML leva o valor direto, em
// estilo inline. Para não virar "valor solto" (PLANO.md §1.2, regra 6), cada chave aqui tem o
// nome do token e o teste `tokens.test.ts` confere cada valor contra o `tokens.css` do pacote de
// UI. Mudou o token, o teste quebra até este arquivo acompanhar.

/** Tema claro (`:root`). */
export const light = {
  'color-text': '#121212',
  'color-text-muted': '#6b6b69',
  'color-bg': '#f1f1ef',
  'color-surface': '#ffffff',
  'color-fill-1': '#f4f4f2',
  'color-border': 'rgba(18, 18, 18, 0.10)',
  'color-divider': 'rgba(18, 18, 18, 0.06)',
  'color-primary': '#121212',
  'color-on-primary': '#ffffff',
  'color-warn': '#b8801a',
  'color-danger': '#dc2626',
  'color-danger-text': '#991b1b',
  shadow: '0 1px 2px rgba(18, 18, 18, 0.04), 0 4px 16px rgba(18, 18, 18, 0.04)',
} as const;

/** Tema escuro (`[data-theme="dark"]`), usado no `prefers-color-scheme: dark` dos clientes. */
export const dark = {
  'color-text': '#f2f2f0',
  'color-text-muted': '#a3a3a0',
  'color-bg': '#0d0d0c',
  'color-surface': '#1a1a19',
  'color-fill-1': '#242423',
  'color-border': 'rgba(242, 242, 240, 0.10)',
  'color-divider': 'rgba(242, 242, 240, 0.06)',
  'color-primary': '#f2f2f0',
  'color-on-primary': '#121212',
  'color-warn': '#eab308',
  'color-danger': '#f87171',
  'color-danger-text': '#fca5a5',
  shadow: '0 1px 2px rgba(0, 0, 0, 0.5), 0 4px 16px rgba(0, 0, 0, 0.25)',
} as const satisfies Record<keyof typeof light, string>;

/** Tokens que não mudam com o tema (tipografia, espaço, raio, controle). */
export const fixed = {
  'font-sans': '"Figtree", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  'font-mono': '"JetBrains Mono", ui-monospace, "SFMono-Regular", Consolas, monospace',
  'text-caption': '12px',
  'text-small': '13px',
  'leading-small': '18px',
  'text-body': '14px',
  'leading-body': '20px',
  'text-title': '24px',
  'leading-title': '30px',
  'weight-bold': '700',
  'weight-heavy': '800',
  'tracking-tight': '-0.025em',
  'space-1': '4px',
  'space-2': '8px',
  'space-3': '12px',
  'space-4': '16px',
  'space-5': '20px',
  'space-6': '24px',
  'space-8': '32px',
  'radius-md': '12px',
  'radius-lg': '18px',
  'radius-full': '999px',
  'control-lg': '48px',
} as const;

export type ColorToken = keyof typeof light;
export type FixedToken = keyof typeof fixed;
