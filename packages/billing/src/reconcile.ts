// Conciliação pela listagem (D-127): acha cobranças do Zapet pela chave em `metadata`.
// Portado de `buscarCobrancasPorChave` (garimpo/shared/pagamento/abacatepay/cartao.ts).
//
// A conta é compartilhada (D-126), então a cobrança procurada pode estar depois das 100 primeiras.
// A listagem não filtra por `metadata`: pagina da mais nova para a mais antiga, desde o dia da
// tentativa mais antiga, e para quando acha ou prova a ausência de todas as chaves.
import type { BillingGateway, Charge } from './types.js';

/** Teto de páginas (100 cobranças cada) numa conciliação em segundo plano. */
export const MAX_PAGES = 20;
/** Teto menor quando alguém espera a resposta (novo clique no pagamento). */
export const MAX_PAGES_INTERACTIVE = 5;

/**
 * Folga entre o relógio do Zapet e o `createdAt` do gateway. A tentativa é gravada antes do envio,
 * então a cobrança nunca é mais antiga que ela (menos esta folga).
 */
const CLOCK_SKEW_MS = 60 * 60_000;

/** Primeiro dia aceito pelo filtro de data do AbacatePay. */
const FIRST_FILTER_DAY = '2024-01-01';

export interface WantedCharge {
  readonly key: string;
  /** Quando a tentativa foi gravada (antes do envio), em ms. */
  readonly createdAt: number;
}

export interface ChargeSearch {
  /** Chave do Zapet -> cobrança da listagem (sem `cardToken`: a listagem não traz). */
  readonly found: ReadonlyMap<string, Charge>;
  /** A busca leu tudo o que podia conter as chaves (ou resolveu todas). */
  readonly complete: boolean;
  /**
   * A ausência está provada: a listagem acabou ou já passou de cobranças mais antigas que a
   * tentativa. Fora disso (teto, erro no meio) a resposta é "não sei", e a cobrança não pode ser
   * tratada como não enviada.
   */
  notSent(key: string): boolean;
}

/**
 * Dia (`AAAA-MM-DD`) para o filtro `since`, com um dia de folga: o filtro é no horário de
 * Brasília e o dia UTC de `instante - 24 h` nunca passa do dia de Brasília de `instante`.
 */
export function filterDay(instant: number): string {
  const day = new Date(instant - 24 * 60 * 60_000).toISOString().slice(0, 10);
  return day < FIRST_FILTER_DAY ? FIRST_FILTER_DAY : day;
}

/**
 * Erro na primeira página sobe (nada foi lido). Erro depois dela (rede, 429) encerra a busca como
 * incompleta, com o que já foi achado.
 */
export async function findChargesByKey(
  gateway: Pick<BillingGateway, 'listCharges'>,
  wanted: readonly WantedCharge[],
  options: { maxPages?: number } = {},
): Promise<ChargeSearch> {
  const createdAt = new Map<string, number>();
  for (const w of wanted)
    createdAt.set(w.key, Math.min(w.createdAt, createdAt.get(w.key) ?? Infinity));
  const found = new Map<string, Charge>();
  /** `createdAt` do último item lido (de qualquer sistema). */
  let oldestRead = Infinity;
  /** A ordem da listagem saiu do esperado (ou veio data sem fuso): sem prova por data. */
  let noDateProof = false;
  let complete = false;
  const notSent = (key: string) => {
    const created = createdAt.get(key);
    if (created === undefined || found.has(key)) return false;
    return complete || (!noDateProof && oldestRead < created - CLOCK_SKEW_MS);
  };
  const resolved = (key: string) => found.has(key) || notSent(key);
  const result = (): ChargeSearch => ({ found, complete, notSent });

  if (createdAt.size === 0) {
    complete = true;
    return result();
  }
  const since = filterDay(Math.min(...createdAt.values()));
  const maxPages = options.maxPages ?? MAX_PAGES;
  const seenCursors = new Set<string>();
  let after: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    let read: Awaited<ReturnType<BillingGateway['listCharges']>>;
    try {
      read = await gateway.listCharges(after ? { since, after } : { since });
    } catch (error) {
      if (page === 0) throw error;
      return result();
    }
    for (const charge of read.charges) {
      if (charge.createdAt === null || charge.createdAt > oldestRead) {
        noDateProof = true;
      } else {
        oldestRead = charge.createdAt;
      }
      if (charge.key && createdAt.has(charge.key) && !found.has(charge.key)) {
        found.set(charge.key, charge);
      }
    }
    if (read.last || [...createdAt.keys()].every(resolved)) {
      complete = true;
      return result();
    }
    // Sem cursor (ou cursor repetido) e sem confirmação de fim: não dá para afirmar que acabou.
    if (!read.next || seenCursors.has(read.next)) return result();
    seenCursors.add(read.next);
    after = read.next;
  }
  return result();
}
