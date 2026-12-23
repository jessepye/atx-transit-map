import { defineConfig } from 'vite';
// Relative base so the site works at /<repo>/ on GitHub Pages and at a custom domain.
export default defineConfig({ base: './', worker: { format: 'es' }, build: { chunkSizeWarningLimit: 1500 } });
