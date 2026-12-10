import { llmsIndex } from '../content/source.ts';

// Vira o arquivo `/llms.txt` no build (prerender).
export function loader() {
  return new Response(llmsIndex(), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
