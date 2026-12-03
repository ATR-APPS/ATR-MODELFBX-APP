import { defineConfig } from 'vite';
import { photo3dLauncher } from './vite-photo3d.js';
import { partsBuilder } from './vite-parts.js';

export default defineConfig({
  base: './',
  plugins: [photo3dLauncher(), partsBuilder()],
  // The Python server folder holds thousands of files that made the dev server start slowly
  server: { watch: { ignored: ['**/server/**'] } },
  optimizeDeps: { entries: ['index.html'] },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
});
