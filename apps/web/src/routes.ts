import { index, type RouteConfig, route } from '@react-router/dev/routes';

export default [
  index('routes/home.tsx'),
  route('privacidade', 'legal/route.tsx'),
  route('termos', 'legal/termos.route.tsx'),
  route('dpa', 'legal/dpa.route.tsx'),
  route('reembolso', 'legal/reembolso.route.tsx'),
] satisfies RouteConfig;
