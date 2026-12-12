// O convite de time como a Entrada mostra (quadro 07 de entrada.html): quem convidou, a conta, o
// papel e até quando o link vale, já em texto de tela.
import { TEAM_ROLE_LABELS } from '@zapet/contracts';
import type { Invite } from '../auth/cards';
import type { TeamInvitePreviewBody } from './api';

export function inviteFromPreview(preview: TeamInvitePreviewBody): Invite {
  return {
    inviterName: preview.inviter_name,
    organizationName: preview.organization_name,
    roleLabel: TEAM_ROLE_LABELS[preview.role],
    expiresLabel: new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      timeZone: 'America/Sao_Paulo',
    }).format(new Date(preview.expires_at)),
  };
}
