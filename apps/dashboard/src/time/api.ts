// O que a tela "Time e marca" (F7-02) precisa do servidor. Quem fala com a API é `http.ts`
// (rotas `/dashboard/team`, `/dashboard/team-invites` e `/dashboard/brand`); o servidor em
// memória dos testes e do `pnpm dev` é `testing/fakes.ts`.
//
// Os corpos são os do contrato (`@zapet/contracts`, `dashboard-team.ts`). O papel de cada um e o
// plano são conferidos no servidor: a tela só esconde o que a pessoa não pode fazer.
import type {
  BrandBody,
  BrandLogoType,
  BrandSubdomainCheckBody,
  TeamBody,
  TeamInvite,
  TeamInviteCreatedBody,
  TeamInvitePreviewBody,
  TeamInviteRole,
  TeamMember,
} from '@zapet/contracts';

export type {
  BrandBody,
  BrandLogoType,
  BrandSubdomainCheckBody,
  TeamBody,
  TeamInvite,
  TeamInviteCreatedBody,
  TeamInvitePreviewBody,
  TeamInviteRole,
  TeamMember,
};

export interface BrandUpdate {
  readonly display_name?: string | null;
  readonly accent_color?: string | null;
}

export interface TimeApi {
  team(): Promise<TeamBody>;
  invite(email: string, role: TeamInviteRole): Promise<TeamInviteCreatedBody>;
  revokeInvite(id: string): Promise<TeamInvite>;
  updateRole(id: string, role: TeamInviteRole): Promise<TeamMember>;
  remove(id: string): Promise<void>;
  brand(): Promise<BrandBody>;
  updateBrand(update: BrandUpdate): Promise<BrandBody>;
  uploadLogo(file: Blob, type: BrandLogoType): Promise<BrandBody>;
  removeLogo(): Promise<BrandBody>;
  /** Endereço da prévia do logo (com o cookie da sessão). `null` sem logo. */
  logoUrl(brand: BrandBody): string | null;
  /** O endereço `<slug>.zapet.dev` serve? Só consulta. */
  checkSubdomain(slug: string): Promise<BrandSubdomainCheckBody>;
  setSubdomain(slug: string): Promise<BrandBody>;
  removeSubdomain(): Promise<BrandBody>;
}

/** Link do convite, antes da conta existir (Entrada, quadro 07). */
export interface TeamInviteLinkApi {
  preview(token: string): Promise<TeamInvitePreviewBody | null>;
  accept(token: string, termsVersion: string): Promise<void>;
}
