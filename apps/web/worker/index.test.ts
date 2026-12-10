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

  it('POST (formulário enviado antes da hidratação): 303 para a página, sem ler o corpo', async () => {
    const env = {
      ASSETS: {
        fetch: async () => {
          throw new Error('não devia chegar aos assets');
        },
      },
    };
    const response = await worker.fetch(
      new Request('https://zapet.dev/?x=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'email=pessoa%40exemplo.test&consent=on',
      }),
      env,
    );
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('https://zapet.dev/');
    expect(response.headers.get('Location')).not.toContain('exemplo');
  });
});
