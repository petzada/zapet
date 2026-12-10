// Zapinho nas telas de erro: sempre imagem, com o tamanho real reservado (DESIGN.md).
import { type MascotPose, mascot } from '@zapet/ui';
import curioso from '@zapet/ui/mascote/curioso.webp';
import dormindo from '@zapet/ui/mascote/dormindo.webp';
import espiando from '@zapet/ui/mascote/espiando.webp';
import preocupado from '@zapet/ui/mascote/preocupado.webp';

export type ErrorPose = Extract<MascotPose, 'curioso' | 'dormindo' | 'espiando' | 'preocupado'>;

const files: Record<ErrorPose, string> = { curioso, dormindo, espiando, preocupado };

export function Mascot({
  pose,
  className,
}: {
  readonly pose: ErrorPose;
  readonly className?: string;
}) {
  const { width, height } = mascot[pose];
  // Decorativo: o título ao lado já diz o que aconteceu.
  return <img className={className} src={files[pose]} alt="" width={width} height={height} />;
}
