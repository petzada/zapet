import type { Config } from '@react-router/dev/config';

// Site estático (D-58): sem servidor em runtime, HTML completo gerado no build
// para SEO e crawlers de IA. O resultado fica em dist/client.
export default {
  appDirectory: 'src',
  buildDirectory: 'dist',
  ssr: false,
  prerender: ['/', '/agencias', '/devs', '/empresas', '/privacidade'],
} satisfies Config;
