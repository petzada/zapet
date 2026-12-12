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
// - `GET    /dashboard/brand/subdomain/check?slug=` → `BrandSubdomainCheckBody` (só consulta)
// - `PUT    /dashboard/brand/subdomain`         → `BrandSubdomainRequest` → `BrandBody`
// - `DELETE /dashboard/brand/subdomain`         → `BrandBody` (o endereço fica em quarentena)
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
  /** Endereço da agência em `<slug>.zapet.dev`, ou `null` (o link sai em `conectar.zapet.dev`). */
  readonly subdomain: BrandSubdomain | null;
}

export interface BrandUpdateRequest {
  readonly display_name?: string | null;
  readonly accent_color?: string | null;
}

export interface BrandSubdomain {
  /** Ex.: `pixel`. */
  readonly slug: string;
  /** Ex.: `https://pixel.zapet.dev`: a base dos links de conexão novos. */
  readonly url: string;
}

export interface BrandSubdomainRequest {
  readonly slug: string;
}

/**
 * Por que o endereço não serve: formato inválido, nome reservado do Zapet, ou já é (ou foi há
 * menos de `CONNECT_SUBDOMAIN_QUARANTINE_DAYS` dias) de outra conta.
 */
export type BrandSubdomainUnavailable = 'invalid' | 'reserved' | 'taken';

export interface BrandSubdomainCheckBody {
  /** O que foi consultado, já em minúsculas e sem espaços. */
  readonly slug: string;
  readonly available: boolean;
  /** `true` quando é o endereço atual da própria conta. */
  readonly current: boolean;
  readonly reason: BrandSubdomainUnavailable | null;
  /** Prévia do endereço (`https://<slug>.zapet.dev`), ou `null` se o formato não vale. */
  readonly url: string | null;
}

// ---- Subdomínio da agência (`<slug>.zapet.dev`) ----

/** Zona dos subdomínios das agências. Um nível só: o Universal SSL cobre `*.zapet.dev`. */
export const CONNECT_SUBDOMAIN_ZONE = 'zapet.dev';
export const CONNECT_SUBDOMAIN_MIN_LENGTH = 3;
export const CONNECT_SUBDOMAIN_MAX_LENGTH = 30;
/**
 * Depois de trocado ou tirado, o endereço fica preso à conta por este tempo antes de outra conta
 * poder usar: um link antigo não vira a página de outra agência (sequestro de link).
 */
export const CONNECT_SUBDOMAIN_QUARANTINE_DAYS = 30;

/** 3 a 30 de `[a-z0-9-]`, sem hífen no começo, no fim nem dois seguidos (evita `xn--`). */
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,28})[a-z0-9]$/;

/**
 * Nomes que não viram endereço de agência: os subdomínios que o Zapet usa ou pode usar (Workers,
 * e-mail, autenticação) e nomes que confundem com o próprio Zapet.
 */
export const CONNECT_SUBDOMAIN_RESERVED: ReadonlySet<string> = new Set([
  // Em uso pelos Workers e serviços do repositório.
  'api',
  'app',
  'docs',
  'conectar',
  'connect',
  'www',
  'media',
  'mcp',
  'pagar',
  'send',
  'millionsend',
  'clientes',
  'alerts',
  'ingress',
  // Infra, e-mail e autenticação.
  'mail',
  'email',
  'smtp',
  'imap',
  'pop',
  'mx',
  'dmarc',
  'domainkey',
  'dkim',
  'spf',
  'bounce',
  'bounces',
  'status',
  'admin',
  'auth',
  'login',
  'sso',
  'oauth',
  'id',
  'account',
  'accounts',
  'conta',
  'contas',
  'painel',
  'dashboard',
  'billing',
  'pagamento',
  'pagamentos',
  'checkout',
  'cdn',
  'static',
  'assets',
  'img',
  'files',
  'webhook',
  'webhooks',
  'ws',
  'dev',
  'staging',
  'preview',
  'test',
  'teste',
  'sandbox',
  'blog',
  'help',
  'ajuda',
  'suporte',
  'support',
  'security',
  'seguranca',
  'abuse',
  'postmaster',
  'noreply',
  'no-reply',
  'zapet',
  'zap',
  'whatsapp',
  'oficial',
]);

/** Normaliza o que a pessoa digitou (`Pixel ` → `pixel`). Não valida. */
export function normalizeConnectSubdomain(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Formato válido: tamanho, caracteres, hífens. Não olha a lista de reservados. */
export function isValidConnectSubdomain(slug: string): boolean {
  return SLUG_PATTERN.test(slug) && !slug.includes('--');
}

export function isReservedConnectSubdomain(slug: string): boolean {
  return CONNECT_SUBDOMAIN_RESERVED.has(slug);
}

/** `https://<slug>.zapet.dev`. */
export function connectSubdomainUrl(slug: string): string {
  return `https://${slug}.${CONNECT_SUBDOMAIN_ZONE}`;
}

/**
 * O slug de um hostname `<slug>.zapet.dev` (um nível só, formato válido, fora dos reservados), ou
 * `null`. É o que a página e a API usam para saber de que agência é o endereço.
 */
export function connectSubdomainFromHost(hostname: string): string | null {
  const host = hostname.toLowerCase();
  const suffix = `.${CONNECT_SUBDOMAIN_ZONE}`;
  if (!host.endsWith(suffix)) return null;
  const slug = host.slice(0, -suffix.length);
  if (!isValidConnectSubdomain(slug) || isReservedConnectSubdomain(slug)) return null;
  return slug;
}

/**
 * O slug de uma origem `https://<slug>.zapet.dev` (sem porta, sem caminho), ou `null`. Regex
 * ancorada, um nível só: `https://a.b.zapet.dev`, `http://...` e `https://x.zapet.dev.evil` não
 * passam.
 */
export function connectSubdomainFromOrigin(origin: string): string | null {
  const match = /^https:\/\/([a-z0-9-]{3,30})\.zapet\.dev$/.exec(origin);
  return match?.[1] ? connectSubdomainFromHost(`${match[1]}.${CONNECT_SUBDOMAIN_ZONE}`) : null;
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
