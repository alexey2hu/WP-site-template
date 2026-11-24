/** Проверка точного состава выпуска. Ничего не устанавливает и не меняет на сервере. */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const digest = (value) => createHash('sha256').update(value).digest('hex');
export async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
export function safePath(path) {
  return typeof path === 'string' && path.length > 0 && !isAbsolute(path)
    && !/[\\:\x00-\x1f%?#]/.test(path)
    && path.split('/').every((part) => part && part !== '.' && part !== '..');
}

// Имена инструкций и настроек внутренних инструментов, запрещённых в клиентском выпуске.
const internalNames = new Set(['agents.md', 'agents.override.md', 'skill.md', 'claude.md', 'claude.local.md',
  'gemini.md', 'codex.md', 'copilot-instructions.md', '.agents', '.codex', '.claude', '.cursor', '.windsurf',
  '.mcp.json', '.cursorrules', '.windsurfrules']);

export function internalArtifactPath(path) {
  return typeof path === 'string' && path.split('/').some((part) => {
    const name = part.toLowerCase(); // Windows и архивы с другим регистром подчиняются тому же запрету.
    return internalNames.has(name) || name.endsWith('.instructions.md');
  });
}
export async function fileHashes(files) {
  const result = Object.create(null);
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    if (!safePath(file.path) || Object.hasOwn(result, file.path)) throw new Error(`Недопустимый/повторный путь: ${file.path}`);
    result[file.path] = await hashFile(file.source);
  }
  return result;
}
export function validateRelease(release) {
  if (release?.schemaVersion !== 1 || !/^\d+\.\d+\.\d+$/.test(release.theme?.version ?? '')) throw new Error('Неверная версия паспорта выпуска.');
  for (const group of ['theme', ...(release.plugin ? ['plugin'] : [])]) {
    const item = release[group];
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(item?.slug ?? '') || !item.files || Array.isArray(item.files)
      || !Object.keys(item.files).length) throw new Error(`Пустой состав ${group}.`);
    for (const [path, hash] of Object.entries(item.files)) {
      if (!safePath(path) || !/^[a-f0-9]{64}$/.test(hash)) throw new Error(`Некорректная запись ${group}: ${path}`);
      if (internalArtifactPath(path)) throw new Error(`Внутренний файл запрещён в клиентском выпуске: ${group}/${path}`);
    }
  }
  if (!release.theme.files['style.css'] || !release.theme.files['dist/.vite/manifest.json']) throw new Error('Нет версии темы или Vite manifest в составе.');
  return release;
}
export function compareInventory(release, inventory) {
  validateRelease(release);
  if (inventory?.schemaVersion !== 1) throw new Error('Неизвестный формат серверной описи.');
  const errors = [];
  const age = Date.now() - Date.parse(inventory.generatedAt);
  if (!Number.isFinite(age) || age < -60_000 || age > 30 * 60_000 || !inventory.host) errors.push('Нужна свежая серверная опись (не старше 30 минут) с именем хоста.');
  for (const group of ['theme', ...(release.plugin ? ['plugin'] : [])]) {
    const expected = release[group];
    const actual = inventory[group];
    if (!actual || expected.slug !== actual.slug) { errors.push(`${group}: не та папка или отсутствует опись`); continue; }
    for (const [path, hash] of Object.entries(expected.files)) {
      if (actual.files?.[path] !== hash) errors.push(`${group}/${path}: ${actual.files?.[path] ? 'другой SHA-256' : 'отсутствует'}`);
    }
    for (const path of Object.keys(actual.files ?? {})) {
      if (!Object.hasOwn(expected.files, path)) errors.push(`${group}/${path}: лишний файл`);
    }
  }
  return errors;
}
export function publicBase(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Нужен HTTP(S) URL без учётных данных, query и hash.');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}
export async function verifyPublicAssets(release, themeUrl) {
  validateRelease(release);
  const base = publicBase(themeUrl);
  const errors = [];
  const files = Object.entries(release.theme.files).filter(([path]) => path === 'style.css'
    || (path.startsWith('dist/') && !path.includes('/.') && /\.(?:css|m?js|png|jpe?g|webp|avif|gif|svg|ico|woff2?|ttf|otf|mp4|webm)$/i.test(path)));
  if (!files.some(([path]) => /\.css$/.test(path) && path.startsWith('dist/'))
    || !files.some(([path]) => /\.m?js$/.test(path))) throw new Error('Нет CSS/JS для проверки опубликованной сборки.');
  // Последовательные потоки не загружают все изображения выпуска в память.
  for (const [path, expected] of files) {
    try {
      const url = new URL(path.split('/').map(encodeURIComponent).join('/'), base);
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { 'Cache-Control': 'no-cache' } });
      if (response.status !== 200 || !response.body) throw new Error(`HTTP ${response.status}`);
      const hash = createHash('sha256');
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 256 * 1024 * 1024) throw new Error('ресурс больше 256 MiB');
        hash.update(chunk);
      }
      if (hash.digest('hex') !== expected) throw new Error('другой SHA-256 (в том числе кэш/CDN)');
    } catch (error) { errors.push(`${path}: ${error.message}`); }
  }
  return { checked: files.length, errors };
}

async function main() {
  const { values } = parseArgs({ options: {
    release: { type: 'string' }, inventory: { type: 'string' }, 'theme-url': { type: 'string' }, report: { type: 'string' },
  } });
  if (!values.release || !values.inventory || !values['theme-url']) throw new Error('Нужны --release, --inventory и --theme-url. Одной HTTP-проверки недостаточно для PHP-файлов.');
  const source = await readFile(values.release);
  const release = validateRelease(JSON.parse(source));
  const errors = compareInventory(release, JSON.parse(await readFile(values.inventory, 'utf8')));
  const assets = await verifyPublicAssets(release, values['theme-url']);
  errors.push(...assets.errors);
  const report = { schemaVersion: 1, releaseSha256: digest(source), checkedAt: new Date().toISOString(), themeUrl: values['theme-url'], publicAssets: assets.checked, passed: errors.length === 0, errors };
  if (values.report) await writeFile(values.report, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  if (errors.length) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
