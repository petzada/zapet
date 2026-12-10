import { llmsFull } from '../content/source.ts';

// Vira o arquivo `/llms-full.txt` no build (prerender).
export async function loader() {
  return new Response(await llmsFull(), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
