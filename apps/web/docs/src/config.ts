// O domínio do Zapet vem de configuração, nunca de texto solto no código: o projeto vai
// trocar de domínio e a doc inteira (links, canonical, `llms.txt`, exemplos) acompanha.
//
// - Padrão: `domain` em `site.config.json`.
// - Para trocar num build sem editar o arquivo: variável `VITE_ZAPET_DOMAIN`.
import siteConfig from '../site.config.json';

export interface SiteUrls {
  /** Domínio raiz, sem protocolo. */
  readonly domain: string;
  /** Site institucional. */
  readonly site: string;
  /** Esta documentação. */
  readonly docs: string;
  /** Base da API. */
  readonly api: string;
  /** Painel. */
  readonly app: string;
}

const DOMAIN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

/** Aceita `zapet.example`, `https://zapet.example/` ou ` Zapet.Example `; devolve só o domínio. */
export function normalizeDomain(value: string): string {
  const domain = value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  if (!DOMAIN_PATTERN.test(domain)) {
    throw new Error(`Domínio inválido na configuração da doc: "${value}"`);
  }
  return domain;
}

export function siteUrls(domain: string): SiteUrls {
  const root = normalizeDomain(domain);
  return {
    domain: root,
    site: `https://${root}`,
    docs: `https://docs.${root}`,
    api: `https://api.${root}`,
    app: `https://app.${root}`,
  };
}

/** Domínio efetivo: a variável de ambiente, se preenchida, ganha do arquivo. */
export function resolveDomain(fromEnv: string | undefined, fromFile: string): string {
  return normalizeDomain(fromEnv?.trim() ? fromEnv : fromFile);
}

const envDomain: unknown = import.meta.env.VITE_ZAPET_DOMAIN;

export const SITE: SiteUrls = siteUrls(
  resolveDomain(typeof envDomain === 'string' ? envDomain : undefined, siteConfig.domain),
);
