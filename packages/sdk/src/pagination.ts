// Auto-paginação (D-50, D-93.14). `await` devolve só a primeira página; `for await`
// percorre todos os itens, buscando as páginas seguintes sob demanda:
//
//   const page = await zapet.instances.list({ limit: 10 });   // { data, has_more }
//   for await (const instance of zapet.instances.list()) { ... } // todos, página a página

/** Uma página de lista (`ListEnvelope` da OpenAPI). */
export interface Page<T> {
  data: T[];
  /** `true` se existem mais itens depois desta página. */
  has_more: boolean;
}

/** Cursores de lista da OpenAPI. */
export interface CursorParams {
  starting_after?: string;
  ending_before?: string;
}

export class PagePromise<T extends { id: string }, P extends CursorParams>
  implements PromiseLike<Page<T>>, AsyncIterable<T>
{
  private first: Promise<Page<T>> | undefined;

  constructor(
    private readonly fetchPage: (params: P) => Promise<Page<T>>,
    private readonly params: P,
  ) {}

  private firstPage(): Promise<Page<T>> {
    this.first ??= this.fetchPage(this.params);
    return this.first;
  }

  // biome-ignore lint/suspicious/noThenProperty: PagePromise é awaitable de propósito.
  then<R1 = Page<T>, R2 = never>(
    onfulfilled?: ((value: Page<T>) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): Promise<R1 | R2> {
    return this.firstPage().then(onfulfilled, onrejected);
  }

  catch<R = never>(onrejected?: ((reason: unknown) => R | PromiseLike<R>) | null) {
    return this.firstPage().catch(onrejected);
  }

  /** Percorre as páginas. Com `ending_before`, anda para os itens mais novos. */
  async *pages(): AsyncGenerator<Page<T>, void, undefined> {
    const backwards = this.params.ending_before !== undefined;
    let page = await this.firstPage();
    for (;;) {
      yield page;
      if (!page.has_more || page.data.length === 0) return;
      const cursor: CursorParams = backwards
        ? { ending_before: (page.data[0] as T).id }
        : { starting_after: (page.data[page.data.length - 1] as T).id };
      const { starting_after: _a, ending_before: _b, ...rest } = this.params;
      page = await this.fetchPage({ ...rest, ...cursor } as P);
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T, void, undefined> {
    for await (const page of this.pages()) yield* page.data;
  }

  /** Junta todos os itens num array, até `max` (padrão 10.000, para não estourar memória). */
  async toArray({ max = 10_000 }: { max?: number } = {}): Promise<T[]> {
    const out: T[] = [];
    for await (const item of this) {
      out.push(item);
      if (out.length >= max) break;
    }
    return out;
  }
}
