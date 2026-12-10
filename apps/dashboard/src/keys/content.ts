// Textos fixos da tela e os atalhos "Usar numa ferramenta" da key de teste (keys.html, quadro
// 02; D-52). Os prompts são em inglês, como os do Início; a interface em volta é pt-BR.
// O prompt nunca leva a key: ele pede o secret, e a pessoa cola a key no campo da ferramenta.
import type { KeyMode } from './api';

export const HEAD_DEFAULT =
  'Cada key dá acesso a um projeto. Fica no servidor do seu app, nunca no navegador.';
export const HEAD_FIRST_TEST =
  'Use esta key para testar à vontade. Ela não envia mensagens de verdade.';

/** Nome da key criada pelo botão "Criar key de teste". */
export const FIRST_TEST_KEY_NAME = 'Key de teste';
/** O que a linha mostra quando a key não tem nome. */
export const UNNAMED_KEY = 'Sem nome';

export const MODE_LABEL: Record<KeyMode, string> = { test: 'teste', live: 'produção' };

export interface KeyTool {
  readonly id: string;
  /** Texto do botão. */
  readonly label: string;
  readonly toolName: string;
  readonly prompt: string;
}

const lines = (...parts: string[]): string => parts.join('\n');

const RULES = [
  '- Never put the key in client-side code or in the repository: Zapet answers 403 browser_requests_blocked to browser calls',
  '- Do not ask me to paste the key in this chat; I will paste it in the secret field myself',
];

export const KEY_TOOLS: readonly KeyTool[] = [
  {
    id: 'lovable',
    label: 'Colar no Lovable',
    toolName: 'Lovable',
    prompt: lines(
      'Prepare this app to use Zapet (WhatsApp API):',
      '- Ask me for a Supabase secret named ZAPET_API_KEY and open the secret form',
      '- Read it only inside Supabase Edge Functions, as the header "Authorization: Bearer <ZAPET_API_KEY>"',
      ...RULES,
    ),
  },
  {
    id: 'cursor',
    label: 'Usar no Cursor',
    toolName: 'Cursor',
    prompt: lines(
      'Prepare this project to use Zapet (WhatsApp API):',
      '- Add ZAPET_API_KEY to .env.example with an empty value and make sure .env is in .gitignore',
      '- Read it only in server-side code, as the header "Authorization: Bearer <ZAPET_API_KEY>"',
      ...RULES,
    ),
  },
  {
    id: 'claude_code',
    label: 'Claude Code',
    toolName: 'Claude Code',
    prompt: lines(
      'Prepare this project to use Zapet (WhatsApp API):',
      '- Add ZAPET_API_KEY to .env.example with an empty value and make sure .env is in .gitignore',
      '- Read it only in server-side code, as the header "Authorization: Bearer <ZAPET_API_KEY>"',
      ...RULES,
    ),
  },
];

/** O nome serve para a pessoa saber onde a key mora. `null` quando está bom. */
export function keyNameProblem(name: string, max: number): string | null {
  const trimmed = name.trim();
  if (trimmed === '') return 'Dê um nome para saber onde esta key está sendo usada.';
  if (trimmed.length > max) return `O nome pode ter até ${max} caracteres.`;
  return null;
}
