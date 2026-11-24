/**
 * @file Сборка ресурсов Vite и упаковка темы WordPress в ZIP по allowlist.
 */

import { createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'vite';
import yazl from 'yazl';
import { fileHashes, hashFile, internalArtifactPath } from './release-check.mjs';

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
// Корневые PHP-файлы, намеренно оставленные вне ZIP. Указывайте точные имена.
const excludedRootPhpFiles = [];
// Отдельный плагин устанавливается через раздел «Плагины», а не вместе с темой.
const leadPluginFiles = [
  'company-site-core.php', 'includes/settings.php', 'includes/leads.php',
  'includes/telegram.php', 'includes/consent.php', 'readme.txt',
];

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
  return name.startsWith('.') || ['node_modules', '__MACOSX', 'Thumbs.db'].includes(name)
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
    if (internalArtifactPath(relative)) throw new Error(`Внутренний файл запрещён в клиентском выпуске: ${path}. Перенесите его за пределы публикуемых каталогов.`);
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

/**
 * Требует явного решения для каждого корневого PHP-файла до начала сборки.
 */
async function verifyRootPhpFiles() {
  const allowed = new Set([...requiredFiles, ...optionalFiles]);
  const excluded = new Set(excludedRootPhpFiles);
  for (const name of excluded) {
    if (!safeRelativePath(name) || name.includes('/') || !/\.php$/i.test(name)) {
      throw new Error(`В excludedRootPhpFiles нужно точное имя корневого PHP-файла: ${name}`);
    }
    if (allowed.has(name)) {
      throw new Error(`Файл одновременно разрешён и исключён из ZIP: ${name}. Оставьте одно решение.`);
    }
  }

  const unknown = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => !entry.isDirectory() && /\.php$/i.test(entry.name))
    .map((entry) => entry.name)
    .filter((name) => !allowed.has(name) && !excluded.has(name))
    .sort();
  if (unknown.length) {
    throw new Error(
      `Корневые PHP-файлы не учтены в составе ZIP: ${unknown.join(', ')}. `
      + 'Добавьте их в requiredFiles/optionalFiles или явно исключите через excludedRootPhpFiles '
      + 'в scripts/package-theme.mjs.',
    );
  }
}

async function themeFiles(overrides = new Map()) {
  await verifyRootPhpFiles();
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

async function formFiles(config) {
  if (typeof config.modules?.forms !== 'boolean') throw new Error('В site.config.json нужен modules.forms: true или false.');
  const directory = join(root, 'plugins/company-site-core');
  const info = await inspect(directory);
  if (!config.modules.forms) {
    if (info) throw new Error('company-site-core присутствует, но modules.forms выключен. Согласуйте состав проекта.');
    return [];
  }
  if (!info?.isDirectory()) throw new Error('Для forms отсутствует plugins/company-site-core.');
  const files = await walk(directory);
  const expected = new Set(leadPluginFiles);
  const unknown = files.filter((file) => !expected.has(file.path));
  if (unknown.length) throw new Error(`Неучтённые файлы плагина: ${unknown.map((file) => file.path).join(', ')}. Обновите leadPluginFiles.`);
  for (const name of expected) {
    const file = files.find((item) => item.path === name);
    if (!file || !(await inspect(file.source))?.size) throw new Error(`Нет обязательного файла плагина: ${name}`);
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
      if (internalArtifactPath(file.path)) throw new Error(`Внутренний файл запрещён в клиентском выпуске: ${file.path}`);
      archive.addFile(file.source, `${slug}/${file.path}`, { mode: 0o100644 });
    }
    archive.end();
  } catch (error) {
    archive.outputStream.destroy(error);
  }
  await completed;
}

async function snapshotFiles(files, directory) {
  const snapshot = [];
  for (const file of files) {
    if (!safeRelativePath(file.path)) throw new Error(`Недопустимый путь выпуска: ${file.path}`);
    const source = join(directory, file.path);
    await mkdir(dirname(source), { recursive: true });
    await copyFile(file.source, source);
    snapshot.push({ source, path: file.path });
  }
  return snapshot;
}

async function main() {
  const { values } = parseArgs({ options: { slug: { type: 'string' } }, allowPositionals: false });
  const config = JSON.parse(await readFile(join(root, 'site.config.json'), 'utf8'));
  if (typeof config?.slug !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/i.test(config.slug)) {
    throw new Error('В site.config.json нужен slug: имя папки темы из латиницы, цифр, дефисов или _.');
  }
  const slug = values.slug ?? config.slug;
  if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/i.test(slug)) {
    throw new Error('Параметр --slug должен содержать латиницу, цифры, дефисы или _.');
  }

  const pluginFiles = await formFiles(config);
  if (pluginFiles.length && slug === 'company-site-core') throw new Error('Имя ZIP темы совпадает с именем плагина заявок.');
  // Проверка исходных статических ресурсов до того, как Vite их скопирует.
  await walk(join(root, 'src/assets'));
  const previousOutput = await inspect(output);
  if (previousOutput && !previousOutput.isDirectory()) throw new Error('dist должна быть обычной папкой.');

  // Соседняя папка гарантирует один диск для замены dist и возврата при ошибке.
  const temporary = await mkdtemp(join(root, '.package-'));
  if (dirname(temporary) !== resolve(root)) throw new Error('Временная папка должна находиться в корне темы.');
  const backup = join(temporary, 'previous-dist');
  let keepTemporary = false;
  try {
    const stylePath = join(root, 'style.css');
    if (!(await inspect(stylePath))?.isFile()) throw new Error('Нет обязательного файла или вместо файла папка: style.css');
    const bumped = bumpThemeVersion(await readFile(stylePath, 'utf8'));
    const versionedStyle = join(temporary, 'style.css');
    await writeFile(versionedStyle, bumped.source);

    const files = await themeFiles(new Map([['style.css', versionedStyle]]));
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

    const zip = join(assetsDirectory, `${slug}.zip`);
    if (await inspect(zip)) throw new Error(`Ресурс сборки занимает имя ZIP: ${slug}.zip.`);
    // Один снимок для ZIP и его хешей: параллельная правка исходника не подменит паспорт.
    const releaseThemeFiles = await snapshotFiles(files, join(temporary, 'theme-snapshot'));
    const releasePluginFiles = await snapshotFiles(pluginFiles, join(temporary, 'plugin-snapshot'));
    await writeZip(releaseThemeFiles, zip, slug);
    if (pluginFiles.length) {
      const pluginZip = join(assetsDirectory, 'company-site-core.zip');
      if (await inspect(pluginZip)) throw new Error('Ресурс сборки занимает имя company-site-core.zip.');
      await writeZip(releasePluginFiles, pluginZip, 'company-site-core');
    }

    // Паспорт хранится рядом с ZIP, но никогда не публикуется внутри темы.
    const release = {
      schemaVersion: 1,
      theme: { slug, version: bumped.version, files: await fileHashes(releaseThemeFiles) },
      archives: { [`${slug}.zip`]: await hashFile(zip) },
    };
    if (pluginFiles.length) {
      release.plugin = { slug: 'company-site-core', files: await fileHashes(releasePluginFiles) };
      release.archives['company-site-core.zip'] = await hashFile(join(assetsDirectory, 'company-site-core.zip'));
    }
    const releasePath = join(assetsDirectory, `${slug}.release.json`);
    if (await inspect(releasePath)) throw new Error(`Ресурс сборки занимает имя паспорта: ${slug}.release.json.`);
    await writeFile(releasePath, JSON.stringify(release, null, 2) + '\n');

    if (previousOutput) {
      // Другие выпуски, например --slug=project-review, остаются рядом с ресурсами.
      for (const name of await readdir(output)) {
        if (!/\.zip$/i.test(name) || name === `${slug}.zip` || name === 'company-site-core.zip') continue;
        const source = join(output, name);
        if (!(await inspect(source))?.isFile()) continue;
        const destination = join(assetsDirectory, name);
        if (await inspect(destination)) throw new Error(`Ресурс сборки занимает имя сохранённого ZIP: ${name}.`);
        await copyFile(source, destination);
      }
      await rename(output, backup);
    }
    try {
      await rename(assetsDirectory, output);
    } catch (error) {
      if (previousOutput) {
        try {
          await rename(backup, output);
        } catch (restoreError) {
          keepTemporary = true;
          throw new Error(`Не удалось заменить dist (${error.message}) и вернуть её (${restoreError.message}). Предыдущая сборка сохранена: ${backup}`);
        }
      }
      throw error;
    }

    // Исходная версия меняется только после успешных сборки, проверки и упаковки.
    // При ошибке замены style.css возвращаем предыдущий dist и исходную версию.
    const styleBackup = join(temporary, 'previous-style.css');
    let styleNeedsRestore = false;
    try {
      await rename(stylePath, styleBackup);
      styleNeedsRestore = true;
      await rename(versionedStyle, stylePath);
      styleNeedsRestore = false;
    } catch (error) {
      let styleRestoreError;
      let outputRestoreError;
      if (styleNeedsRestore) {
        try {
          await rename(styleBackup, stylePath);
        } catch (restoreError) {
          styleRestoreError = restoreError;
        }
      }
      try {
        await rm(output, { recursive: true, force: true });
        if (previousOutput) await rename(backup, output);
      } catch (restoreError) {
        outputRestoreError = restoreError;
      }
      if (styleRestoreError || outputRestoreError) {
        keepTemporary = true;
        const problems = [
          styleRestoreError ? `вернуть style.css (${styleRestoreError.message})` : '',
          outputRestoreError ? `вернуть прежний dist (${outputRestoreError.message})` : '',
        ].filter(Boolean).join(' и ');
        throw new Error(`Не удалось обновить style.css (${error.message}) и ${problems}. Предыдущие файлы сохранены: ${temporary}`);
      }
      throw error;
    }

    console.log(`\nГотово: ресурсы в dist/ и dist/${slug}.zip, версия ${bumped.version} (${files.length} файлов в архиве).`);
    if (pluginFiles.length) console.log('Плагин заявок: dist/company-site-core.zip — установить отдельно.');
  } finally {
    if (!keepTemporary) {
      await rm(temporary, { recursive: true, force: true }).catch((error) => {
        console.warn(`Не удалось удалить временную папку ${temporary}: ${error.message}`);
      });
    }
  }
}

main().catch((error) => {
  console.error(`\nУпаковка темы остановлена: ${error.message}`);
  process.exitCode = 1;
});
