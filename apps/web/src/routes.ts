import { index, type RouteConfig, route } from '@react-router/dev/routes';

export default [
  index('routes/home.tsx'),
  route('privacidade', 'legal/route.tsx'),
] satisfies RouteConfig;
