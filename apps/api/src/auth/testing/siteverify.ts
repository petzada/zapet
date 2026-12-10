// Só para testes: siteverify falso do Turnstile, sem rede. Roda no Node e no workerd.
import {
  type FetchLike,
  TURNSTILE_SITEVERIFY_URL,
  TURNSTILE_TEST_SECRET_PASS,
  TURNSTILE_TEST_TOKEN,
} from '../turnstile.js';

/**
 * Siteverify falso: aprova só o token de teste com o secret de teste que sempre passa, como o
 * siteverify real faz com as chaves de teste. Guarda o que recebeu.
 */
export function fakeSiteverify(): FetchLike & { readonly calls: URLSearchParams[] } {
  const calls: URLSearchParams[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    if (url !== TURNSTILE_SITEVERIFY_URL) throw new Error(`fetch inesperado: ${url}`);
    const form = init?.body as FormData;
    const params = new URLSearchParams();
    for (const [key, value] of form.entries()) params.set(key, String(value));
    calls.push(params);
    const success =
      params.get('secret') === TURNSTILE_TEST_SECRET_PASS &&
      params.get('response') === TURNSTILE_TEST_TOKEN;
    return Response.json({ success, 'error-codes': success ? [] : ['invalid-input-response'] });
  };
  return Object.assign(fetchImpl, { calls });
}
