import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/**
 * Основная сборка расширения:
 *  - options.html          -> dist/options.html + dist/assets/options.[js|css]
 *  - background/service-worker.ts -> dist/background.js (ES-module service worker)
 *
 * Content script собирается отдельным конфигом (vite.content.config.ts),
 * потому что content scripts не могут быть ES-модулями и должны быть одним IIFE-файлом.
 */
export default defineConfig(({ mode }) => ({
  root: __dirname,
  publicDir: resolve(__dirname, 'public'),
  build: {
    outDir: 'dist',
    emptyOutDir: false, // чистим через `npm run clean`, чтобы watch-сборки не удаляли content.js
    target: 'chrome120',
    minify: mode !== 'development',
    sourcemap: mode === 'development' ? 'inline' : false,
    modulePreload: false,
    rollupOptions: {
      input: {
        options: resolve(__dirname, 'options.html'),
        background: resolve(__dirname, 'src/background/service-worker.ts'),
      },
      output: {
        // service worker должен лежать по стабильному пути, указанному в manifest.json
        entryFileNames: (chunk) => (chunk.name === 'background' ? 'background.js' : 'assets/[name].js'),
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
}));
