import { defineConfig } from 'vite';
import { photo3dLauncher } from './vite-photo3d.js';

export default defineConfig({
  base: './',
  plugins: [photo3dLauncher()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
});
