import { reactRouter } from '@react-router/dev/vite';
import { defineConfig } from 'vite';
import { responsiveShellPlugin } from './tools/responsive-shell.ts';

export default defineConfig({
  plugins: [responsiveShellPlugin(), reactRouter()],
});
