import { index, type RouteConfig, route } from '@react-router/dev/routes';

export default [
  index('routes/home.tsx'),
  route('agencias', 'routes/agencias.tsx'),
  route('devs', 'routes/devs.tsx'),
  route('empresas', 'routes/empresas.tsx'),
  route('privacidade', 'legal/route.tsx'),
] satisfies RouteConfig;
