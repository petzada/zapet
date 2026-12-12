// Servidor falso de "Time e marca", em memória: para os testes e para olhar a tela no `pnpm dev`
// sem API. Faz o papel das rotas `/dashboard/team` e `/dashboard/brand`, com as mesmas regras de
// papel e de plano (402 com o plano que libera). Nomes inventados, como nos quadros de design.
import {
  BRAND_COLOR_PATTERN,
  BRAND_LOGO_MAX_BYTES,
  type BrandBody,
  type BrandSubdomainCheckBody,
  CONNECT_SUBDOMAIN_RESERVED,
  connectSubdomainUrl,
  isValidConnectSubdomain,
  normalizeConnectSubdomain,
  type TeamBody,
  type TeamInvite,
  type TeamInviteRole,
  type TeamMember,
  type TeamRole,
} from '@zapet/contracts';
import type { TimeApi } from '../api';
import { TimeRequestError } from '../http';

export interface FakeTimeOptions {
  readonly role?: TeamRole;
  /** `team`: Agentes 10 ou Agência; `brand`: Agentes 3; `none`: abaixo. */
  readonly tier?: 'team' | 'brand' | 'none';
  readonly members?: readonly TeamMember[];
  readonly brand?: Partial<BrandBody>;
  /** Endereços que já são de outras contas (para a consulta de disponibilidade). */
  readonly takenSubdomains?: readonly string[];
}

const DAY = 86_400_000;

export function fakeMembers(now: Date = new Date()): TeamMember[] {
  const at = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
  return [
    {
      id: 'usr_fake',
      email: 'rafaela.albuquerque@clinicasorrisointegrada.com.br',
      name: 'Rafaela Cristina Albuquerque',
      role: 'owner',
      you: true,
      joined_at: at(200),
    },
    {
      id: 'usr_fake_bruno',
      email: 'bruno@pixel.ag',
      name: 'Bruno Tavares',
      role: 'admin',
      you: false,
      joined_at: at(40),
    },
    {
      id: 'usr_fake_lia',
      email: 'lia.campos@pixel.ag',
      name: null,
      role: 'member',
      you: false,
      joined_at: at(3),
    },
  ];
}

const problem = (status: number, code: string, detail: string, hint: string) =>
  new TimeRequestError(status, { code, detail, hint });

const UPGRADE_TEAM = problem(
  402,
  'plan_upgrade_required',
  'Membros de time são do Agentes 10 em diante.',
  'Mude para o Agentes 10 para convidar o time.',
);
const UPGRADE_BRAND = problem(
  402,
  'plan_upgrade_required',
  'A marca própria no link de conexão é do Agentes 3 em diante.',
  'Mude para o Agentes 3 para usar o seu nome, logo e cor no link.',
);
const DENIED = problem(
  403,
  'permission_denied',
  'Seu papel nesta conta só permite ver.',
  'Peça a quem é dono ou administrador da conta para fazer esta mudança.',
);

export interface FakeTime extends TimeApi {
  readonly state: { members: TeamMember[]; invites: TeamInvite[]; brand: BrandBody };
}

export function createFakeTime(options: FakeTimeOptions = {}): FakeTime {
  const role = options.role ?? 'owner';
  const tier = options.tier ?? 'team';
  const state = {
    members: [...(options.members ?? fakeMembers())].map((m) => (m.you ? { ...m, role } : m)),
    invites: [] as TeamInvite[],
    brand: {
      display_name: null,
      accent_color: null,
      accent_on: null,
      accent_usable: true,
      logo: null,
      subdomain: null,
      ...options.brand,
    } satisfies BrandBody as BrandBody,
  };
  let seq = 0;
  let logo: string | null = null;

  const canInvite = (): TeamInviteRole[] =>
    role === 'owner' ? ['admin', 'member'] : role === 'admin' ? ['member'] : [];
  const needTeam = () => {
    if (tier !== 'team') throw UPGRADE_TEAM;
  };
  const needBrand = () => {
    if (tier === 'none') throw UPGRADE_BRAND;
  };
  const needWrite = () => {
    if (role === 'member') throw DENIED;
  };
  const accent = (color: string) => {
    const lum = (hex: string) => {
      const c = (i: number) => {
        const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * c(1) + 0.7152 * c(3) + 0.0722 * c(5);
    };
    const l = lum(color);
    const white = 1.05 / (l + 0.05);
    const dark = (l + 0.05) / (lum('#121212') + 0.05);
    return { on: white >= dark ? '#ffffff' : '#121212', usable: Math.max(white, dark) >= 4.5 };
  };

  const taken = new Set(options.takenSubdomains ?? []);
  const checkSlug = (raw: string): BrandSubdomainCheckBody => {
    const slug = normalizeConnectSubdomain(raw);
    const reason = !isValidConnectSubdomain(slug)
      ? 'invalid'
      : CONNECT_SUBDOMAIN_RESERVED.has(slug)
        ? 'reserved'
        : taken.has(slug)
          ? 'taken'
          : null;
    return {
      slug,
      available: reason === null,
      current: state.brand.subdomain?.slug === slug,
      reason,
      url: reason === 'invalid' ? null : connectSubdomainUrl(slug),
    };
  };

  return {
    state,
    async team(): Promise<TeamBody> {
      needTeam();
      return { role, can_invite: canInvite(), members: state.members, invites: state.invites };
    },
    async invite(email, inviteRole) {
      needTeam();
      needWrite();
      if (!canInvite().includes(inviteRole)) throw DENIED;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw problem(
          422,
          'validation_failed',
          'O e-mail do convite não é válido.',
          'Confira o e-mail.',
        );
      }
      seq += 1;
      const invite: TeamInvite = {
        id: `tinv_fake_${seq}`,
        email: email.toLowerCase(),
        role: inviteRole,
        status: 'pending',
        expires_at: new Date(Date.now() + 2 * DAY).toISOString(),
        created_at: new Date().toISOString(),
      };
      state.invites = [invite, ...state.invites.filter((i) => i.email !== invite.email)];
      return {
        ...invite,
        url: `${window.location.origin}/entrar?convite=FakeConvite${seq}`,
        email_sent: true,
      };
    },
    async revokeInvite(id) {
      needWrite();
      const found = state.invites.find((i) => i.id === id);
      if (!found) throw problem(404, 'not_found', 'Convite não encontrado.', 'Atualize a página.');
      state.invites = state.invites.filter((i) => i.id !== id);
      return found;
    },
    async updateRole(id, newRole) {
      if (role !== 'owner') throw DENIED;
      const index = state.members.findIndex((m) => m.id === id);
      const member = state.members[index];
      if (!member) throw problem(404, 'not_found', 'Membro não encontrado.', 'Atualize a página.');
      const updated = { ...member, role: newRole };
      state.members = state.members.map((m) => (m.id === id ? updated : m));
      return updated;
    },
    async remove(id) {
      needWrite();
      const member = state.members.find((m) => m.id === id);
      if (!member || member.role === 'owner' || (role === 'admin' && member.role === 'admin')) {
        throw DENIED;
      }
      state.members = state.members.filter((m) => m.id !== id);
    },
    async brand() {
      needBrand();
      return state.brand;
    },
    async updateBrand(update) {
      needBrand();
      needWrite();
      const color = update.accent_color;
      if (typeof color === 'string' && !BRAND_COLOR_PATTERN.test(color)) {
        throw problem(
          422,
          'validation_failed',
          'A cor precisa ser um hex de 6 dígitos.',
          'Ex.: #0e7c66.',
        );
      }
      const next = { ...state.brand };
      if (update.display_name !== undefined) next.display_name = update.display_name || null;
      if (color !== undefined) {
        next.accent_color = color ? color.toLowerCase() : null;
        const a = color ? accent(color.toLowerCase()) : null;
        next.accent_on = a ? a.on : null;
        next.accent_usable = a ? a.usable : true;
      }
      state.brand = next;
      return next;
    },
    async uploadLogo(file, type) {
      needBrand();
      needWrite();
      if (file.size > BRAND_LOGO_MAX_BYTES) {
        throw problem(422, 'validation_failed', 'O logo passa de 256 KB.', 'Diminua a imagem.');
      }
      logo = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
      state.brand = {
        ...state.brand,
        logo: { type, size: file.size, updated_at: new Date().toISOString() },
      };
      return state.brand;
    },
    async removeLogo() {
      needWrite();
      logo = null;
      state.brand = { ...state.brand, logo: null };
      return state.brand;
    },
    logoUrl: (brand) => (brand.logo ? logo : null),
    async checkSubdomain(raw) {
      needBrand();
      return checkSlug(raw);
    },
    async setSubdomain(raw) {
      needBrand();
      needWrite();
      const check = checkSlug(raw);
      if (!check.available) {
        throw problem(
          422,
          'validation_failed',
          check.reason === 'taken'
            ? 'Este endereço já é de outra conta do Zapet.'
            : check.reason === 'reserved'
              ? 'Este endereço é reservado do Zapet.'
              : 'O endereço precisa ter de 3 a 30 letras minúsculas, números ou hífens.',
          'Tente uma variação, como o nome da agência com a cidade.',
        );
      }
      state.brand = {
        ...state.brand,
        subdomain: { slug: check.slug, url: connectSubdomainUrl(check.slug) },
      };
      return state.brand;
    },
    async removeSubdomain() {
      needBrand();
      needWrite();
      state.brand = { ...state.brand, subdomain: null };
      return state.brand;
    },
  };
}
