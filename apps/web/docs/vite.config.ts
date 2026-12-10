import { reactRouter } from '@react-router/dev/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [reactRouter()],
  // O Fumadocs traz componentes de cliente e CSS: entra no bundle do prerender.
  ssr: { noExternal: ['fumadocs-ui', 'fumadocs-core'] },
});
