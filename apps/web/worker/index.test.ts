import { describe, expect, it } from 'vitest';
import worker, { wwwRedirect } from './index.ts';

describe('Worker do site', () => {
  it('www vai para o domínio sem www, com caminho e query', () => {
    expect(wwwRedirect('https://www.zapet.dev/privacidade?a=1')).toBe(
      'https://zapet.dev/privacidade?a=1',
    );
    expect(wwwRedirect('http://www.zapet.dev/')).toBe('https://zapet.dev/');
    expect(wwwRedirect('https://zapet.dev/')).toBeNull();
  });

  it('responde 301 no www e repassa o resto aos assets', async () => {
    const seen: string[] = [];
    const env = {
      ASSETS: {
        fetch: async (request: Request) => {
          seen.push(request.url);
          return new Response('ok');
        },
      },
    };
    const redirect = await worker.fetch(new Request('https://www.zapet.dev/x'), env);
    expect(redirect.status).toBe(301);
    expect(redirect.headers.get('Location')).toBe('https://zapet.dev/x');
    const page = await worker.fetch(new Request('https://zapet.dev/'), env);
    expect(await page.text()).toBe('ok');
    expect(seen).toEqual(['https://zapet.dev/']);
  });
});
