// Build de l'espace client (SPA séparée) : sources dans client/, servie sous /client/ (ou à la racine du domaine client).
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import tailwindBase from './tailwind.config.js';

// Même thème Tailwind que le panel, mais seules les sources du client sont scannées (CSS plus léger)
const tailwindConfig = { ...tailwindBase, content: [fileURLToPath(new URL('./client/**/*.{js,jsx,html}', import.meta.url))] };

export default defineConfig({
  root: 'client',
  base: '/client/',
  plugins: [react()],
  css: { postcss: { plugins: [tailwindcss({ config: tailwindConfig }), autoprefixer()] } },
  server: { port: 5174, proxy: { '/client/api': { target: 'http://127.0.0.1:3000' } } },
  build: { outDir: '../dist-client', emptyOutDir: true, sourcemap: false, rollupOptions: { output: { manualChunks: { react: ['react', 'react-dom', 'react-router-dom'] } } } },
});
