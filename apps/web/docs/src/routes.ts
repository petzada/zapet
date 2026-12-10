import { index, layout, type RouteConfig, route } from '@react-router/dev/routes';

// Caminhos fixos (sem a barra inicial): são os mesmos de `content/paths.ts`, e o teste
// de `paths.test.ts` garante que cada arquivo do prerender tem rota.
export default [
  layout('routes/docs-layout.tsx', [
    index('routes/page.tsx', { id: 'home' }),
    // Todas as páginas da fonte (guias e erros). Caminho desconhecido cai no "não existe".
    route('*', 'routes/page.tsx', { id: 'page' }),
  ]),
  route('reference', 'routes/reference.tsx'),
  route('llms.txt', 'routes/llms.ts'),
  route('llms-full.txt', 'routes/llms-full.ts'),
  route('openapi.yaml', 'routes/openapi.ts'),
] satisfies RouteConfig;
