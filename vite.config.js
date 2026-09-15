/**
 * @file Настройка Vite: точки входа, статические ресурсы и параметры сборки.
 */

import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const root = import.meta.dirname;

/**
 * Находит точки входа страниц без ручного перечисления в конфигурации.
 *
 * @param {string} directory Каталог относительно корня темы.
 * @param {string} extension Расширение файлов.
 * @returns {string[]} Пути точек входа.
 */
function pageEntries(directory, extension) {
  const path = resolve(root, directory);
  if (!existsSync(path)) return [];
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(extension))
    .map((entry) => resolve(entry.parentPath, entry.name))
    .filter((entry) => !entry.slice(path.length + 1).split(/[\\/]/).some((part) => part.startsWith('.')))
    .sort();
}

export default defineConfig({
  root,
  base: './',
  // Копируется целиком: PHP может ссылаться на dist/images/, icons/, fonts/.
  publicDir: 'src/assets',
  input: [
    'src/js/main.js',
    'src/styles/main.css',
    ...pageEntries('src/js/pages', '.js'),
    ...pageEntries('src/styles/pages', '.css'),
  ],
  build: {
    outDir: 'dist',
    manifest: true,
    modulePreload: { polyfill: false },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    origin: 'http://127.0.0.1:5173',
    cors: {
      // Local: основной домен, подсайты мультисайта и loopback-адреса.
      origin: /^https?:\/\/(?:(?:[a-z0-9-]+\.)+local|(?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i,
    },
  },
});
