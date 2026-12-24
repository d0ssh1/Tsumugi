import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/**
 * Сборка content script.
 *
 * Требования Chrome:
 *  - content script не может быть ES-модулем -> формат IIFE, один файл, без внешних импортов;
 *  - CSS не подключается через <link> (иначе он утечёт в стили страницы) — Tailwind-бандл
 *    импортируется как строка (`?inline`) и вставляется <style>-тегом внутрь Shadow Root.
 */
const ROOT = resolve(__dirname, '..');

export default defineConfig(({ mode }) => ({
  root: ROOT,
  css: { postcss: resolve(__dirname) },
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'chrome120',
    minify: mode !== 'development',
    sourcemap: mode === 'development' ? 'inline' : false,
    cssCodeSplit: false,
    lib: {
      entry: resolve(ROOT, 'src/content/content-script.ts'),
      name: 'JpMnemonicContent',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
    rollupOptions: {
      output: {
        extend: true,
        assetFileNames: 'assets/content-[name][extname]',
      },
    },
  },
}));
