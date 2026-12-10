import type { Config } from '@react-router/dev/config';
import { prerenderPaths } from './src/content/paths.ts';

// Doc estática (D-58): sem servidor em runtime. Cada página, o `llms.txt`, o
// `llms-full.txt` e a OpenAPI viram arquivo em dist/client no build.
export default {
  appDirectory: 'src',
  buildDirectory: 'dist',
  ssr: false,
  prerender: prerenderPaths(),
} satisfies Config;
