// Zapinho, o mascote (DESIGN.md, D-111): sempre imagem, nunca desenhado em CSS.
// Os WebP em `mascote/` saem dos PNG aprovados em `design/mascote/`, no tamanho original:
//   ffmpeg -i design/mascote/<pose>.png -c:v libwebp -quality 90 packages/ui/mascote/<pose>.webp
// Uso num app com bundler: `import espiando from '@zapet/ui/mascote/espiando.webp'`.

export interface MascotPoseInfo {
  /** Tamanho real do arquivo, para reservar o espaço e a imagem não empurrar a página. */
  readonly width: number;
  readonly height: number;
  /** Quando a pose aparece. */
  readonly when: string;
}

export const mascot = {
  comemorando: { width: 579, height: 579, when: 'sucesso, 1ª mensagem' },
  curioso: { width: 546, height: 575, when: 'dúvida, suporte' },
  dormindo: { width: 611, height: 386, when: 'desconectada, vazio' },
  esperando: { width: 613, height: 354, when: 'carregando' },
  espiando: { width: 583, height: 310, when: 'bordas de cards e modais' },
  preocupado: { width: 487, height: 552, when: 'erro, cobrança' },
} as const satisfies Record<string, MascotPoseInfo>;

export type MascotPose = keyof typeof mascot;

export const mascotPoses = Object.keys(mascot) as MascotPose[];

export function isMascotPose(name: string): name is MascotPose {
  return Object.hasOwn(mascot, name);
}

/** Nome do arquivo da pose dentro de `@zapet/ui/mascote/`. */
export function mascotFile(pose: MascotPose): string {
  return `${pose}.webp`;
}
