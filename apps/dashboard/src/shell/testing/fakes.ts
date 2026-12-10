// Dados falsos da casca, para os testes e para olhar a tela no `pnpm dev` sem API.
// Os nomes são os dos quadros de design (pessoas e empresas inventadas).
import type { Me, SessionApi } from '../session';
import type { Workspace } from '../workspace';

export const fakeMe: Me = {
  user: {
    id: 'usr_fake',
    email: 'rafaela.albuquerque@clinicasorrisointegrada.com.br',
    name: 'Rafaela Cristina Albuquerque',
    email_verified: true,
  },
  account: {
    tenant_id: 'ten_fake',
    user_id: 'usr_fake',
    role: 'owner',
    tenant_status: 'active',
    default_project_id: 'proj_fake_padrao',
  },
  terms: {
    current_version: '2026-12-10',
    accepted_version: '2026-12-10',
    accepted_at: '2026-12-10T12:00:00.000Z',
    needs_acceptance: false,
  },
};

/** Quadro 01 de inicio.html: sandbox, um projeto. */
export const fakeSandboxWorkspace: Workspace = {
  orgName: 'Clínica Sorriso Odontologia Integrada',
  planLabel: 'Sandbox · sem plano ainda',
  projects: [{ id: 'proj_fake_padrao', name: 'Meu projeto' }],
  instanceAlerts: 0,
  invoiceOpen: false,
};

/** Quadro 09 de conta.html: produção, vários projetos, instâncias com problema e fatura em aberto. */
export const fakeLiveWorkspace: Workspace = {
  orgName: 'Clínica Sorriso Odontologia Integrada',
  planLabel: 'Constructor · 12 instâncias',
  projects: [
    { id: 'proj_fake_padrao', name: 'Meu projeto' },
    { id: 'proj_fake_agenda', name: 'Agendamentos' },
    { id: 'proj_fake_pos', name: 'Pós-consulta' },
  ],
  instanceAlerts: 2,
  invoiceOpen: true,
};

export interface FakeSession extends SessionApi {
  /** Quantas vezes cada chamada aconteceu. */
  readonly calls: { me: number; signOut: number };
}

export interface FakeSessionOptions {
  /** `null` simula quem não está logado; uma função permite mudar a resposta a cada chamada. */
  readonly me?: Me | null | (() => Me | null);
  readonly signOutFails?: boolean;
}

export function createFakeSession(options: FakeSessionOptions = {}): FakeSession {
  const calls = { me: 0, signOut: 0 };
  const source = options.me === undefined ? fakeMe : options.me;
  return {
    calls,
    async me() {
      calls.me += 1;
      return typeof source === 'function' ? source() : source;
    },
    async signOut() {
      calls.signOut += 1;
      if (options.signOutFails) throw new Error('falha simulada ao sair');
    },
  };
}
