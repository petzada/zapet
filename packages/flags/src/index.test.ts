import { describe, expect, it } from 'vitest';
import { createFlags, FLAGS, type FlagDefinitions, parseTenantIds } from './index.js';

const INTERNO = 'tnt_interno';
const CLIENTE = 'tnt_cliente';
const CONVIDADO = 'tnt_convidado';

const catalogo = {
  desligada: { description: 'teste', rollout: { mode: 'off' } },
  interna: { description: 'teste', rollout: { mode: 'internal' } },
  convite: { description: 'teste', rollout: { mode: 'tenants', tenantIds: [CONVIDADO] } },
  geral: { description: 'teste', rollout: { mode: 'on' } },
} as const satisfies FlagDefinitions;

describe('createFlags', () => {
  const flags = createFlags({ internalTenantIds: [INTERNO], definitions: catalogo });

  it('flag internal liga só para o tenant interno', () => {
    expect(flags.isEnabled('interna', INTERNO)).toBe(true);
    expect(flags.isEnabled('interna', CLIENTE)).toBe(false);
  });

  it('flag off fica desligada até para o tenant interno', () => {
    expect(flags.isEnabled('desligada', INTERNO)).toBe(false);
  });

  it('flag tenants liga para o interno e para os convidados', () => {
    expect(flags.isEnabled('convite', INTERNO)).toBe(true);
    expect(flags.isEnabled('convite', CONVIDADO)).toBe(true);
    expect(flags.isEnabled('convite', CLIENTE)).toBe(false);
  });

  it('flag on liga para todos', () => {
    expect(flags.isEnabled('geral', CLIENTE)).toBe(true);
  });

  it('enabledFor lista as flags ligadas em ordem', () => {
    expect(flags.enabledFor(INTERNO)).toEqual(['convite', 'geral', 'interna']);
    expect(flags.enabledFor(CLIENTE)).toEqual(['geral']);
  });

  it('na dúvida, desliga: tenant vazio ou flag desconhecida', () => {
    expect(flags.isEnabled('geral', '')).toBe(false);
    expect(flags.isEnabled('geral', '   ')).toBe(false);
    // Simula um nome vindo de fora do tipo (ex.: header ou banco).
    expect(flags.isEnabled('nao_existe' as 'geral', INTERNO)).toBe(false);
    expect(flags.isEnabled('toString' as 'geral', INTERNO)).toBe(false);
  });

  it('sem tenant interno configurado, flag internal fica desligada para todos', () => {
    const semInterno = createFlags({ internalTenantIds: [], definitions: catalogo });
    expect(semInterno.isEnabled('interna', INTERNO)).toBe(false);
    expect(semInterno.isEnabled('interna', '')).toBe(false);
  });
});

describe('modo pilot', () => {
  const PILOTO = 'tnt_piloto';
  const definitions = {
    ...catalogo,
    piloto: { description: 'teste', rollout: { mode: 'pilot' } },
  } as const satisfies FlagDefinitions;
  const flags = createFlags({
    internalTenantIds: [INTERNO],
    pilotTenantIds: [` ${PILOTO} `, ''],
    definitions,
  });

  it('liga para o interno e para a conta do piloto, não para as outras', () => {
    expect(flags.isEnabled('piloto', INTERNO)).toBe(true);
    expect(flags.isEnabled('piloto', PILOTO)).toBe(true);
    expect(flags.isEnabled('piloto', CLIENTE)).toBe(false);
    expect(flags.isEnabled('piloto', '')).toBe(false);
  });

  it('a conta do piloto não abre as flags internas', () => {
    expect(flags.isEnabled('interna', PILOTO)).toBe(false);
    expect(flags.enabledFor(PILOTO)).toEqual(['geral', 'piloto']);
  });

  it('sem contas de piloto, vale como internal', () => {
    const semPiloto = createFlags({ internalTenantIds: [INTERNO], definitions });
    expect(semPiloto.isEnabled('piloto', INTERNO)).toBe(true);
    expect(semPiloto.isEnabled('piloto', PILOTO)).toBe(false);
  });
});

describe('catálogo FLAGS', () => {
  it('a flag de prova liga só para o tenant interno', () => {
    const flags = createFlags({ internalTenantIds: parseTenantIds(` ${INTERNO} `) });
    expect(flags.isEnabled('internal.smoke', INTERNO)).toBe(true);
    expect(flags.isEnabled('internal.smoke', CLIENTE)).toBe(false);
  });

  it('toda flag tem descrição', () => {
    for (const definition of Object.values(FLAGS)) {
      expect(definition.description.length).toBeGreaterThan(0);
    }
  });
});

describe('parseTenantIds', () => {
  it('separa por vírgula, apara e remove vazios e repetidos', () => {
    expect(parseTenantIds(' a, b ,,a, c ')).toEqual(['a', 'b', 'c']);
  });

  it('ausente ou vazio vira lista vazia', () => {
    expect(parseTenantIds(undefined)).toEqual([]);
    expect(parseTenantIds(null)).toEqual([]);
    expect(parseTenantIds('')).toEqual([]);
  });
});
