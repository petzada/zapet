import openapi from '@zapet/contracts/openapi.yaml?raw';

// Vira o arquivo `/openapi.yaml` no build (prerender): o contrato de `@zapet/contracts`,
// sem cópia no repositório.
export function loader() {
  return new Response(openapi, {
    headers: { 'Content-Type': 'application/yaml; charset=utf-8' },
  });
}
