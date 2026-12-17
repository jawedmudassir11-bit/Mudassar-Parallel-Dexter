import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.resolve(__dirname, 'src'),
  plugins: [react()],
  base: './',
  build: {
    outDir: path.resolve(__dirname, 'dist-ui'),
    emptyOutDir: true
  },
  server: {
    port: 5173,
    strictPort: true
  }
});
