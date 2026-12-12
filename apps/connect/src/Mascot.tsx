// Zapinho: sempre imagem, com o tamanho real reservado para não empurrar a página (DESIGN.md).
import { type MascotPose, mascot } from '@zapet/ui';
import comemorando from '@zapet/ui/mascote/comemorando.webp';
import esperando from '@zapet/ui/mascote/esperando.webp';
import espiando from '@zapet/ui/mascote/espiando.webp';
import preocupado from '@zapet/ui/mascote/preocupado.webp';

type Pose = Extract<MascotPose, 'comemorando' | 'esperando' | 'espiando' | 'preocupado'>;

const files: Record<Pose, string> = { comemorando, esperando, espiando, preocupado };

export function Mascot({ pose, className }: { readonly pose: Pose; readonly className: string }) {
  const { width, height } = mascot[pose];
  // Decorativo: o título ao lado já diz o que aconteceu.
  return <img className={className} src={files[pose]} alt="" width={width} height={height} />;
}
