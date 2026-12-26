import { defineConfig } from 'vite';

// Relative base so the build works at any path, such as a GitHub Pages project site
// (https://<user>.github.io/<repo>/).
export default defineConfig({
  base: './',
  build: { target: 'es2022', rollupOptions: { input: ['index.html', 'resilience.html', 'status.html', 'report.html'] } },
});
