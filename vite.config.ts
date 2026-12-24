import { defineConfig, type Plugin } from 'vite';
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Версия расширения обновляется сама при каждой сборке.
 *
 * Мажорная и минорная части берутся из package.json (их поднимают руками, когда
 * выходит что-то крупное), а последняя — число коммитов в git: каждый коммит даёт
 * новую версию без ручной правки. В version_name — короткий хэш коммита, и на
 * странице chrome://extensions видно, какая именно сборка загружена; «+» значит,
 * что в сборке есть ещё не закоммиченные правки.
 */
function manifestVersion(): Plugin {
  const git = (command: string): string => {
    try {
      return execSync(`git ${command}`, { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch {
      return '';
    }
  };
  return {
    name: 'tsumugi-manifest-version',
    writeBundle() {
      const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { version: string };
      const [major = '0', minor = '0', patch = '0'] = pkg.version.split('.');
      const build = git('rev-list --count HEAD') || patch;
      const hash = git('rev-parse --short HEAD');
      const dirty = git('status --porcelain --untracked-files=no') ? '+' : '';
      const file = resolve(__dirname, 'dist/manifest.json');
      const manifest = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      manifest['version'] = `${Number(major)}.${Number(minor)}.${Number(build)}`;
      manifest['version_name'] = hash ? `${manifest['version']} (${hash}${dirty})` : String(manifest['version']);
      writeFileSync(file, `${JSON.stringify(manifest, null, 2)}
`);
    },
  };
}

/**
 * Основная сборка расширения:
 *  - options.html          -> dist/options.html + dist/assets/options.[js|css]
 *  - popup.html            -> окошко по щелчку на значок (быстрые настройки)
 *  - sidepanel.html        -> боковая панель Chrome с разбором
 *  - background/service-worker.ts -> dist/background.js (ES-module service worker)
 *
 * Content script собирается отдельным конфигом (config/vite.content.config.ts),
 * потому что content scripts не могут быть ES-модулями и должны быть одним IIFE-файлом.
 */
export default defineConfig(({ mode }) => ({
  // Страницы лежат в pages/, а в сборке — прямо в dist/, как их ждёт manifest.json.
  root: resolve(__dirname, 'pages'),
  envDir: __dirname,
  css: { postcss: resolve(__dirname, 'config') },
  publicDir: resolve(__dirname, 'public'),
  plugins: [manifestVersion()],
  build: {
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: false, // чистим через `npm run clean`, чтобы watch-сборки не удаляли content.js
    target: 'chrome120',
    minify: mode !== 'development',
    sourcemap: mode === 'development' ? 'inline' : false,
    modulePreload: false,
    rollupOptions: {
      input: {
        options: resolve(__dirname, 'pages/options.html'),
        popup: resolve(__dirname, 'pages/popup.html'),
        sidepanel: resolve(__dirname, 'pages/sidepanel.html'),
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
