import postgres from 'postgres';

export interface Migration {
  /** Nome do arquivo sem `.sql`, por exemplo `0001_base`. A ordem é a do nome. */
  id: string;
  sql: string;
}

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

const MIGRATION_ID = /^\d{4}_[a-z0-9_]+$/;
// Chave fixa do advisory lock: duas execuções do CI ao mesmo tempo não aplicam em dobro.
const LOCK_KEY = 7_281_604_001;

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Afasta o texto dos comentários de linha inteira (`--`) do começo do comando.
 *
 * O Postgres da PlanetScale corta os 7 primeiros bytes de cada comando e falha com XX000 ("end
 * byte index 7 is not a char boundary") se o corte cair no meio de uma letra acentuada, como em
 * `-- A mídia`. Com os espaços, os primeiros bytes são sempre ASCII. Só muda o texto enviado: o
 * checksum continua sendo o do arquivo, então nenhuma migration publicada precisa ser editada.
 */
export function padLineComments(sql: string): string {
  return sql.replace(/^([ \t]*--)(?=[^\r\n])/gm, '$1        ');
}

/**
 * Aplica, em ordem, as migrations que ainda não rodaram. Cada uma roda na sua transação,
 * com advisory lock. Uma migration já aplicada cujo conteúdo mudou interrompe tudo: migration
 * publicada não se edita, se escreve outra.
 *
 * `connectionString` precisa ser da role dona das tabelas (a de migration), nunca a da aplicação.
 */
export async function runMigrations(
  connectionString: string,
  migrations: readonly Migration[],
  log: (line: string) => void = () => {},
): Promise<MigrationResult> {
  const ordered = [...migrations].sort((a, b) => a.id.localeCompare(b.id));
  for (const m of ordered) {
    if (!MIGRATION_ID.test(m.id)) throw new Error(`migrate: nome inválido: ${m.id}`);
  }

  const sql = postgres(connectionString, { max: 1, onnotice: false, fetch_types: false });
  const result: MigrationResult = { applied: [], skipped: [] };
  try {
    await sql.begin(async (tx) => {
      await tx.unsafe('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
      await tx.unsafe(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
        id text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    });

    for (const m of ordered) {
      const checksum = await sha256(m.sql);
      const applied = await sql.begin(async (tx) => {
        await tx.unsafe('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
        const [existing] = await tx.unsafe(
          'SELECT checksum FROM public.schema_migrations WHERE id = $1',
          [m.id],
        );
        if (existing) {
          if (existing.checksum !== checksum) {
            throw new Error(`migrate: ${m.id} já aplicada e com conteúdo alterado`);
          }
          return false;
        }
        // Protocolo simples (sem parâmetros): aceita vários comandos e blocos DO.
        await tx.unsafe(padLineComments(m.sql));
        await tx.unsafe('INSERT INTO public.schema_migrations (id, checksum) VALUES ($1, $2)', [
          m.id,
          checksum,
        ]);
        return true;
      });
      (applied ? result.applied : result.skipped).push(m.id);
      log(`${applied ? 'aplicada' : 'já aplicada'}: ${m.id}`);
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
  return result;
}
