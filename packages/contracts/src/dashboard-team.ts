// Extras de agência (F7-02, D-135, D-14, D-68): membros de time e marca própria no link de conexão.
// Contrato interno entre a API (`apps/api/src/team`) e o painel (`apps/dashboard/src/time`). Como
// as outras rotas `/dashboard/*`, não é API pública e não está na OpenAPI: quem chama é o painel,
// com o cookie de sessão (nunca uma API key).
//
// Time (Agentes 10 e Agência; abaixo, `402 plan_upgrade_required` com o plano que libera):
// - `GET    /dashboard/team`                    → `TeamBody`
// - `POST   /dashboard/team/invites`            → `TeamInviteCreateRequest` → 201
//                                                `TeamInviteCreatedBody` (link só aqui)
// - `POST   /dashboard/team/invites/{id}/revoke` → `TeamInvite`
// - `PATCH  /dashboard/team/members/{id}`       → `TeamMemberUpdateRequest` → `TeamMember`
// - `DELETE /dashboard/team/members/{id}`       → `204`; as sessões da pessoa caem na hora.
//
// Convite (o token do link é a credencial; a pessoa ainda não tem conta):
// - `GET  /dashboard/team-invites/{token}`      → `TeamInvitePreviewBody` (sem sessão)
// - `POST /dashboard/team-invites/accept`       → `TeamInviteAcceptRequest` → `TeamInviteAcceptedBody`
//                                                (sessão do login, ainda sem conta)
//
// Marca do link de conexão (Agentes 3+; abaixo, `402 plan_upgrade_required`):
// - `GET    /dashboard/brand`                   → `BrandBody`
// - `PATCH  /dashboard/brand`                   → `BrandUpdateRequest` → `BrandBody`
// - `PUT    /dashboard/brand/logo`              → corpo binário PNG, JPEG ou WebP (`Content-Type`
//                                                igual ao arquivo), até `BRAND_LOGO_MAX_BYTES`
// - `GET    /dashboard/brand/logo`              → a imagem
// - `DELETE /dashboard/brand/logo`              → `BrandBody`
// - `PUT    /dashboard/brand/domain`            → `BrandDomainRequest` → `BrandBody` (atrás da flag
//                                                `connect.custom_domain`)
// - `POST   /dashboard/brand/domain/check`      → `BrandBody`
// - `DELETE /dashboard/brand/domain`            → `BrandBody`
//
// Papéis (D-57): o dono faz tudo; o administrador opera a conta e convida membros; o membro só
// consulta. Ação fora do papel: `403 permission_denied`. Campos em inglês e snake_case (D-17).

export const DASHBOARD_TEAM_PATH = '/dashboard/team';
export const DASHBOARD_TEAM_INVITES_PATH = '/dashboard/team-invites';
export const DASHBOARD_BRAND_PATH = '/dashboard/brand';

/** Validade do convite de time: curta, e o link vale uma vez. */
export const TEAM_INVITE_TTL_SECONDS = 48 * 60 * 60;

export type TeamRole = 'owner' | 'admin' | 'member';
/** Papéis que se convida: dono só existe um, o que criou a conta. */
export type TeamInviteRole = Exclude<TeamRole, 'owner'>;

export const TEAM_ROLES: readonly TeamRole[] = ['owner', 'admin', 'member'];
export const TEAM_INVITE_ROLES: readonly TeamInviteRole[] = ['admin', 'member'];

export interface TeamMember {
  /** `usr_...`. */
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  readonly role: TeamRole;
  /** É quem está na sessão. */
  readonly you: boolean;
  readonly joined_at: string;
}

export type TeamInviteStatus = 'pending' | 'expired';

export interface TeamInvite {
  /** `tinv_...`. */
  readonly id: string;
  readonly email: string;
  readonly role: TeamInviteRole;
  readonly status: TeamInviteStatus;
  readonly expires_at: string;
  readonly created_at: string;
}

export interface TeamBody {
  /** Papel de quem está na sessão. */
  readonly role: TeamRole;
  /** Papéis que quem está na sessão pode convidar (vazio: não convida). */
  readonly can_invite: readonly TeamInviteRole[];
  readonly members: readonly TeamMember[];
  /** Convites ainda não aceitos nem cancelados, mais novo antes. */
  readonly invites: readonly TeamInvite[];
}

export interface TeamInviteCreateRequest {
  readonly email: string;
  readonly role: TeamInviteRole;
}

/** O link aparece só aqui (o banco guarda o hash), para quem convidou poder mandar por outro meio. */
export interface TeamInviteCreatedBody extends TeamInvite {
  readonly url: string;
  /** `false`: o e-mail não saiu agora; o link continua valendo. */
  readonly email_sent: boolean;
}

export interface TeamMemberUpdateRequest {
  readonly role: TeamInviteRole;
}

export interface TeamInvitePreviewBody {
  readonly organization_name: string;
  readonly inviter_name: string;
  readonly role: TeamInviteRole;
  readonly expires_at: string;
}

export interface TeamInviteAcceptRequest {
  readonly token: string;
  readonly terms_accepted: true;
  readonly terms_version: string;
}

export interface TeamInviteAcceptedBody {
  readonly status: 'accepted';
  readonly role: TeamInviteRole;
  readonly organization_name: string;
}

/** Rótulo do papel nas telas e no e-mail. */
export const TEAM_ROLE_LABELS: Readonly<Record<TeamRole, string>> = {
  owner: 'dono',
  admin: 'administrador',
  member: 'membro',
};

// ---- Marca do link de conexão ----

/** Tamanho máximo do logo. */
export const BRAND_LOGO_MAX_BYTES = 256 * 1024;
/** Formatos aceitos. SVG não entra: pode carregar script. */
export const BRAND_LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type BrandLogoType = (typeof BRAND_LOGO_TYPES)[number];
/** Nome que a página mostra, de 1 a 60 caracteres. */
export const BRAND_NAME_MAX_LENGTH = 60;
/** Cor só em hex de 6 dígitos, minúsculo na resposta. Nada de CSS livre. */
export const BRAND_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

export type BrandDomainStatus = 'pending' | 'active' | 'failed';

export interface BrandDomain {
  /** Ex.: `conectar.agenciapixel.com.br`. */
  readonly hostname: string;
  readonly status: BrandDomainStatus;
  /** Para onde o CNAME do domínio tem que apontar. */
  readonly cname_target: string;
}

export interface BrandLogo {
  readonly type: BrandLogoType;
  readonly size: number;
  readonly updated_at: string;
}

export interface BrandBody {
  readonly display_name: string | null;
  /** `#rrggbb`, ou `null` (cor padrão do Zapet). */
  readonly accent_color: string | null;
  /** Cor do texto sobre a de destaque (preto ou branco, a de mais contraste), ou `null`. */
  readonly accent_on: string | null;
  /** `false`: a cor não tem contraste com preto nem com branco; a página usa a padrão. */
  readonly accent_usable: boolean;
  readonly logo: BrandLogo | null;
  readonly domain: BrandDomain | null;
  /** O domínio próprio ainda não foi liberado para a conta (flag `connect.custom_domain`). */
  readonly domain_available: boolean;
}

export interface BrandUpdateRequest {
  readonly display_name?: string | null;
  readonly accent_color?: string | null;
}

export interface BrandDomainRequest {
  readonly hostname: string;
}

/** Marca que a página pública mostra no lugar da do Zapet. `null` no `ConnectPageBody`: sem marca. */
export interface ConnectBrand {
  readonly name: string | null;
  /** Endereço do logo (servido pela API, pelo token do link), ou `null`. */
  readonly logo_url: string | null;
  /** `#rrggbb` com contraste garantido, ou `null`. */
  readonly accent_color: string | null;
  readonly accent_on: string | null;
}
