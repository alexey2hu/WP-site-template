/**
 * @file Сборка ресурсов Vite и упаковка темы WordPress в ZIP по allowlist.
 */

import { createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'vite';
import yazl from 'yazl';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = join(root, 'dist');

// Allowlist. Новые корневые шаблоны и рабочие папки добавляются здесь.
const requiredFiles = ['style.css', 'functions.php', 'index.php'];
const optionalFiles = [
  'front-page.php', 'page.php', '404.php', 'header.php', 'footer.php',
  'privacy-policy.php', 'page-about.php', 'page-contacts.php',
  'screenshot.png', 'screenshot.jpg', 'LICENSE', 'LICENSE.txt', 'LICENSE.md',
];
const releaseDirectories = ['inc', 'template-parts', 'page-templates', 'languages'];

/**
 * Повышает patch-компонент версии темы в заголовке style.css.
 *
 * @param {string} source Содержимое style.css.
 * @returns {{ source: string, version: string }} Обновлённый файл и новая версия.
 */
function bumpThemeVersion(source) {
  const pattern = /^([ \t/*#@]*Version:[ \t]*)(\d+)\.(\d+)\.(\d+)([ \t]*(?:\*\/)?[ \t]*)(\r?\n|$)/im;
  const match = source.match(pattern);
  if (!match) {
    throw new Error('В начале style.css нужна версия в формате Version: X.Y.Z.');
  }

  const version = `${match[2]}.${match[3]}.${BigInt(match[4]) + 1n}`;
  return {
    source: source.replace(pattern, (_line, prefix, _major, _minor, _patch, suffix, newline) => (
      `${prefix}${version}${suffix}${newline}`
    )),
    version,
  };
}

function isPlaceholder(name) {
  return name.startsWith('.') || ['node_modules', '__MACOSX', 'Thumbs.db', 'AGENTS.md'].includes(name)
    || /(?:\.(?:log|tmp|swp|bak)|~)$/i.test(name);
}

async function inspect(path) {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink()) throw new Error(`Символическая ссылка не допускается в выпуске: ${path}`);
    return info;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function walk(directory, prefix = '', includeManifest = false) {
  const info = await inspect(directory);
  if (!info) return [];
  if (!info.isDirectory()) throw new Error(`Ожидалась папка: ${directory}`);

  const files = [];
  for (const name of (await readdir(directory)).sort()) {
    const path = join(directory, name);
    const relative = prefix ? `${prefix}/${name}` : name;
    // Из скрытых файлов сборки нужен только манифест Vite.
    if (includeManifest && !prefix && name === '.vite') {
      const manifestDirectory = await inspect(path);
      if (!manifestDirectory?.isDirectory()) throw new Error(`Ожидалась папка: ${path}`);
      const manifest = join(path, 'manifest.json');
      if (!(await inspect(manifest))?.isFile()) throw new Error('Нет .vite/manifest.json.');
      files.push({ source: manifest, path: '.vite/manifest.json' });
      continue;
    }
    if (isPlaceholder(name)) continue;
    const entry = await inspect(path);
    if (entry?.isDirectory()) files.push(...await walk(path, relative));
    else if (entry?.isFile()) files.push({ source: path, path: relative });
    else throw new Error(`Необычный тип файла: ${path}`);
  }
  return files;
}

/**
 * Проверяет, содержит ли PHP-файл только описание заготовки.
 *
 * @param {string} source Содержимое PHP-файла.
 * @returns {boolean} Отсутствует ли в файле код или разметка.
 */
function isPhpPlaceholder(source) {
  const withoutHeader = source.replace(/^\s*<\?php\s+\/\*\*[\s\S]*?\*\//, '');
  return /^\s*(?:\?>\s*)?$/.test(withoutHeader);
}

async function themeFiles(overrides = new Map()) {
  const files = [];
  for (const path of [...requiredFiles, ...optionalFiles]) {
    const source = overrides.get(path) ?? join(root, path);
    const info = await inspect(source);
    if (!info && !requiredFiles.includes(path)) continue;
    if (!info?.isFile()) throw new Error(`Нет обязательного файла или вместо файла папка: ${path}`);
    const empty = info.size === 0 || (path.endsWith('.php') && isPhpPlaceholder(await readFile(source, 'utf8')));
    if (empty && requiredFiles.includes(path)) throw new Error(`Заполните обязательный файл: ${path}`);
    if (!empty) files.push({ source, path });
  }

  const stylePath = overrides.get('style.css') ?? join(root, 'style.css');
  const style = (await readFile(stylePath)).subarray(0, 8192).toString('utf8').replace(/\r/g, '\n');
  const themeName = style.match(/^[ \t/*#@]*Theme Name:(.*)$/im)?.[1].replace(/\*\/.*/, '').trim();
  if (!themeName) {
    throw new Error('В начале style.css нужен комментарий с непустым полем Theme Name.');
  }

  for (const directory of releaseDirectories) {
    for (const file of await walk(join(root, directory))) {
      files.push({ source: file.source, path: `${directory}/${file.path}` });
    }
  }
  return files;
}

function safeRelativePath(path) {
  return typeof path === 'string' && path.length > 0 && !isAbsolute(path)
    && !/[\\:\x00]/.test(path) && path.split('/').every((part) => part && part !== '.' && part !== '..');
}

async function verifyBuild(directory, files) {
  const manifest = JSON.parse(await readFile(join(directory, '.vite/manifest.json'), 'utf8'));
  if (!manifest || Array.isArray(manifest) || typeof manifest !== 'object') {
    throw new Error('Некорректный манифест Vite.');
  }
  const packagedPaths = new Set(files.map((file) => file.path));
  for (const entry of ['src/js/main.js', 'src/styles/main.css']) {
    if (!manifest[entry]?.isEntry) throw new Error(`В манифесте нет точки входа: ${entry}`);
  }

  for (const [key, chunk] of Object.entries(manifest)) {
    if (!chunk || typeof chunk !== 'object') throw new Error(`Некорректная запись манифеста: ${key}`);
    for (const field of ['css', 'assets', 'imports', 'dynamicImports']) {
      if (chunk[field] !== undefined && !Array.isArray(chunk[field])) {
        throw new Error(`Некорректное поле ${field}: ${key}`);
      }
    }
    for (const path of [chunk.file, ...(chunk.css ?? []), ...(chunk.assets ?? [])]) {
      if (!safeRelativePath(path) || !packagedPaths.has(path)) {
        throw new Error(`В выпуске нет ресурса из манифеста: ${key} → ${path}`);
      }
    }
    for (const dependency of [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])]) {
      if (typeof dependency !== 'string' || !Object.hasOwn(manifest, dependency)) {
        throw new Error(`В манифесте нет зависимости: ${key} → ${dependency}`);
      }
    }
  }
}

async function writeZip(files, destination, slug) {
  const archive = new yazl.ZipFile();
  archive.on('error', (error) => archive.outputStream.destroy(error));
  // Все файлы передаются потоком; ZIP не хранится целиком в оперативной памяти.
  const completed = pipeline(archive.outputStream, createWriteStream(destination, { flags: 'wx' }));
  try {
    for (const file of files.sort((a, b) => a.path.localeCompare(b.path))) {
      if (!safeRelativePath(file.path)) throw new Error(`Недопустимый путь в ZIP: ${file.path}`);
      archive.addFile(file.source, `${slug}/${file.path}`, { mode: 0o100644 });
    }
    archive.end();
  } catch (error) {
    archive.outputStream.destroy(error);
  }
  await completed;
}

async function main() {
  const { values } = parseArgs({ options: { slug: { type: 'string' } }, allowPositionals: false });
  const slug = values.slug ?? basename(root);
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(slug)) {
    throw new Error('Имя папки темы должно содержать латиницу, цифры, дефисы или _. Можно передать --slug=my-theme.');
  }

  await mkdir(output, { recursive: true });
  if (!(await inspect(output))?.isDirectory()) throw new Error('dist должна быть обычной папкой.');

  const temporary = await mkdtemp(join(tmpdir(), 'wp-theme-package-'));
  let delivery;
  let styleDelivery;
  try {
    const stylePath = join(root, 'style.css');
    const bumped = bumpThemeVersion(await readFile(stylePath, 'utf8'));
    const versionedStyle = join(temporary, 'style.css');
    await writeFile(versionedStyle, bumped.source);

    const files = await themeFiles(new Map([['style.css', versionedStyle]]));
    // Проверка исходных статических ресурсов до того, как Vite их скопирует.
    await walk(join(root, 'src/assets'));

    const assetsDirectory = join(temporary, 'dist');
    await build({
      root,
      configFile: join(root, 'vite.config.js'),
      mode: 'production',
      build: { outDir: assetsDirectory, emptyOutDir: true, manifest: true, sourcemap: false, watch: null },
    });
    const assets = await walk(assetsDirectory, '', true);
    await verifyBuild(assetsDirectory, assets);
    files.push(...assets.map((file) => ({ source: file.source, path: `dist/${file.path}` })));

    const zip = join(temporary, `${slug}.zip`);
    await writeZip(files, zip, slug);

    // Подмена готового файла в пределах одного диска сохраняет прежний ZIP при ошибках сборки.
    delivery = await mkdtemp(join(output, '.package-'));
    const stagedZip = join(delivery, `${slug}.zip`);
    await copyFile(zip, stagedZip);

    // Исходная версия меняется только после успешных сборки, проверки и упаковки.
    styleDelivery = await mkdtemp(join(root, '.version-'));
    const stagedStyle = join(styleDelivery, 'style.css');
    await copyFile(versionedStyle, stagedStyle);
    await rename(stagedStyle, stylePath);
    await rename(stagedZip, join(output, `${slug}.zip`));

    // Убираем только пустую заготовку манифеста из исходной структуры.
    const manifestDirectory = join(output, '.vite');
    const directoryInfo = await lstat(manifestDirectory).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const placeholder = join(manifestDirectory, 'manifest.json');
    const placeholderInfo = directoryInfo?.isDirectory() ? await inspect(placeholder) : null;
    if (placeholderInfo?.isFile() && placeholderInfo.size === 0) {
      await rm(placeholder);
      if ((await readdir(manifestDirectory)).length === 0) await rm(manifestDirectory, { recursive: true });
    }
    console.log(`\nГотово: dist/${slug}.zip, версия ${bumped.version} (${files.length} файлов).`);
  } finally {
    if (styleDelivery) await rm(styleDelivery, { recursive: true, force: true });
    if (delivery) await rm(delivery, { recursive: true, force: true });
    await rm(temporary, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`\nУпаковка темы остановлена: ${error.message}`);
  process.exitCode = 1;
});
