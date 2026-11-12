import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: { '@': path.join(here, 'src'), '@shared': path.join(here, '../shared') } },
  server: {
    host: '0.0.0.0',
    port: 5173,
    fs: { allow: [path.join(here, '..')] },
    proxy: { '/api': 'http://localhost:3000', '/photos': 'http://localhost:3000' },
  },
  build: { chunkSizeWarningLimit: 900 },
});
