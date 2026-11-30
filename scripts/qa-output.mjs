/** Повторяемый рабочий прогон и отдельные неизменяемые доказательства принятого выпуска. */
import { copyFile, lstat, mkdir, open, readFile, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createReadStream, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { hostname, homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path';
import { digest } from './release-check.mjs';
import { prepareOutput, privatePath, visualHtml } from './visual-check.mjs';

const registryName = '.qa-files.json', lockName = '.qa-run.lock', archiveName = '.qa-archive.json';
const id = '[a-z0-9][a-z0-9_-]{0,79}';
const pngName = new RegExp(`^(?:${id}\\.${id}\\.${id}|${id}\\.(?:reference|actual|diff|overlay))\\.png$`);
const artifactName = (name) => ['acceptance.json', 'visual.html'].includes(name) || pngName.test(name);
const within = (parent, path) => {
  const part = relative(resolve(parent), resolve(path));
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep));
};
async function info(path) {
  try { return await lstat(path); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function filePath(directory, name) {
  if (typeof name !== 'string' || /[/\\:\x00-\x1f]/.test(name) || ['.', '..', ''].includes(name)) throw new Error('Недопустимое имя результата');
  await prepareOutput(directory);
  const path = await privatePath(directory, name), stat = await info(path);
  if (stat && !stat.isFile()) throw new Error(`Ожидается обычный файл: ${path}`);
  return path;
}
async function json(directory, name) {
  const path = await filePath(directory, name), stat = await info(path);
  if (!stat) return null;
  if (stat.size > 16 * 1024 ** 2) throw new Error(`Слишком большой служебный файл: ${name}`);
  return JSON.parse(await readFile(path, 'utf8'));
}
async function atomicWrite(directory, name, value) {
  const target = await filePath(directory, name);
  const temporary = await filePath(directory, `.qa-write-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, value, { flag: 'wx' });
    await filePath(directory, name);
    await rename(temporary, target);
  } finally { if (await info(temporary)) await unlink(await filePath(directory, temporary.slice(directory.length + 1))); }
}
const jsonText = (value) => JSON.stringify(value, null, 2) + '\n';
async function hashFile(directory, name) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(await filePath(directory, name))) hash.update(chunk);
  return hash.digest('hex');
}
async function assertWritable(directory) {
  await prepareOutput(directory);
  for (let path = directory; ; path = dirname(path)) {
    if (await info(join(path, '.keep'))) throw new Error(`Каталог защищён .keep: ${path}`);
    if (path === dirname(path)) break;
  }
}

export function documentsDirectory({ platform = process.platform, home = homedir(), run = execFileSync } = {}) {
  let directory;
  try {
    const options = { encoding: 'utf8', windowsHide: true, timeout: 10000, maxBuffer: 16384 };
    if (platform === 'win32') directory = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); [Environment]::GetFolderPath([Environment+SpecialFolder]::MyDocuments)'], options).trim();
    else if (platform === 'darwin') directory = run('/usr/bin/osascript', ['-e', 'POSIX path of (path to documents folder from user domain)'], options).trim();
    else directory = join(home, 'Documents');
  } catch { throw new Error('Не удалось определить папку Документы. Укажите абсолютный путь WP_QA_HOME или --qa-home.'); }
  if (!(platform === 'win32' ? win32 : posix).isAbsolute(directory ?? '') || /[\r\n\x00]/.test(directory)) throw new Error('Неизвестная папка Документы. Укажите WP_QA_HOME или --qa-home.');
  return directory;
}

// Разрешаем системные алиасы только у выбранной базы; внутри результатов ссылки запрещены.
function canonical(path) {
  path = resolve(path);
  try { return realpathSync(path); }
  catch (error) {
    if (error.code !== 'ENOENT' || dirname(path) === path) throw error;
    return join(canonical(dirname(path)), basename(path));
  }
}
function projectIdentity(root) {
  const path = canonical(root);
  return process.platform === 'win32' ? path.toLowerCase() : path;
}
export function storageLocation(root, { qaHome, env = process.env, documents = documentsDirectory } = {}) {
  const configured = qaHome ?? env.WP_QA_HOME;
  if (configured !== undefined && (typeof configured !== 'string' || !isAbsolute(configured) || /[\r\n\x00]/.test(configured))) throw new Error('WP_QA_HOME / --qa-home должен быть абсолютным путём');
  const base = configured === undefined ? join(canonical(documents()), 'Codex', 'QA') : canonical(configured);
  const identity = projectIdentity(root);
  const name = basename(identity).normalize('NFC').replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 60) || 'project';
  return join(base, `${name}-${digest(identity).slice(0, 12)}`);
}
export function outputLocation(root, { phase = 'release', route, viewport, out, storage, ...options } = {}) {
  return out ? resolve(out) : join(storage ?? storageLocation(root, options), phase === 'layout' ? (route || viewport ? 'layout-partial' : 'layout-current') : 'release-current');
}

// Имена из отчёта не могут обратиться к эталонам, подпапкам или произвольным файлам.
export function reportArtifacts(report) {
  if (report?.schemaVersion !== 2 || !Array.isArray(report.results) || !Array.isArray(report.visuals)) return null;
  const names = new Set(['acceptance.json', 'visual.html']);
  for (const result of report.results) {
    if (![result?.route, result?.viewport, result?.state].every((value) => typeof value === 'string' && new RegExp(`^${id}$`).test(value))) return null;
    const expected = `${result.route}.${result.viewport}.${result.state}.png`;
    if (result.screenshot !== null && result.screenshot !== expected) return null;
    if (result.screenshot) names.add(expected);
  }
  for (const visual of report.visuals) {
    if (typeof visual?.id !== 'string' || !new RegExp(`^${id}$`).test(visual.id)) return null;
    if (visual.artifacts === undefined) continue;
    if (!visual.artifacts || typeof visual.artifacts !== 'object' || Array.isArray(visual.artifacts)) return null;
    for (const [kind, name] of Object.entries(visual.artifacts)) {
      if (!['reference', 'actual', 'diff', 'overlay'].includes(kind) || name !== `${visual.id}.${kind}.png`) return null;
      names.add(name);
    }
  }
  return [...names].sort();
}

async function archiveAccepted(root, storage, directory, report, owned) {
  const archives = join(storage, 'releases');
  await assertWritable(archives);
  const unlock = await acquireLock(archives);
  try { return await saveAccepted(root, archives, directory, report, owned); }
  finally { await unlock(); }
}
async function saveAccepted(root, archives, directory, report, owned) {
  const names = reportArtifacts(report);
  if (!names || report.phase !== 'release' || report.passed !== true || report.ready !== true || report.partial
    || report.technicalPassed !== true || report.visualPassed !== true || !report.results.length || !report.visuals.length
    || !/^[a-f0-9]{64}$/.test(report.releaseSha256 ?? '') || !/^[a-f0-9]{64}$/.test(report.planSha256 ?? '')
    || !Number.isFinite(Date.parse(report.checkedAt)) || !names.every((name) => owned.has(name))) throw new Error('Не удалось сохранить доказательства принятого выпуска: неполный отчёт');
  if (!['http:', 'https:'].includes(new URL(report.url).protocol)) throw new Error('Неизвестный адрес принятого выпуска');
  const hashes = {};
  for (const name of names.filter((name) => name !== 'acceptance.json')) hashes[name] = await hashFile(directory, name);
  // Дата повторного запуска не размножает одинаковые доказательства.
  const { checkedAt, acceptedArchive, ...stableReport } = report;
  const key = digest(JSON.stringify({ report: stableReport, files: hashes }));
  const suffix = `_${report.releaseSha256.slice(0, 12)}_${key.slice(0, 12)}`;
  // Ищем по содержимому независимо от даты: повтор завтра не создаст второй архив.
  const existing = (await readdir(archives)).sort().find((name) => name === key || /^\d{4}-\d{2}-\d{2}_/.test(name) && name.endsWith(suffix));
  const destination = join(archives, existing ?? `${new Date(report.checkedAt).toISOString().slice(0, 10)}${suffix}`);
  const verifyExisting = async () => {
    const saved = await json(destination, archiveName);
    if (saved?.schemaVersion !== 1 || saved.key !== key || !saved.files || Array.isArray(saved.files)
      || JSON.stringify(Object.keys(saved.files).sort()) !== JSON.stringify(names)) throw new Error('Архив принятого выпуска повреждён');
    for (const name of names) {
      if (name !== 'acceptance.json' && saved.files[name] !== hashes[name]) throw new Error('Архив принятого выпуска изменён');
      if (await hashFile(destination, name) !== saved.files[name]) throw new Error('Архив принятого выпуска изменён');
    }
    if (!(await info(await filePath(destination, '.keep')))) throw new Error('В архиве отсутствует .keep');
  };
  if (await info(destination)) { await verifyExisting(); return destination; }
  const pending = join(archives, `.pending-${randomUUID()}`), created = [];
  await mkdir(pending);
  try {
    await writeFile(join(pending, '.keep'), ''); created.push('.keep');
    for (const name of names) {
      created.push(name);
      if (name === 'acceptance.json') {
        await writeFile(join(pending, name), jsonText({ ...report, acceptedArchive: relative(root, destination) }));
      } else {
        await copyFile(await filePath(directory, name), await filePath(pending, name));
        if (await hashFile(pending, name) !== hashes[name]) throw new Error('Результаты изменились во время сохранения архива');
      }
    }
    hashes['acceptance.json'] = await hashFile(pending, 'acceptance.json');
    created.push(archiveName);
    await writeFile(join(pending, archiveName), jsonText({ schemaVersion: 1, key, files: hashes }));
    await prepareOutput(archives);
    try { await rename(pending, destination); }
    catch (error) { if (!await info(destination)) throw error; await verifyExisting(); }
    return destination;
  } finally {
    // Только известные файлы нашей временной папки; рекурсивного удаления нет.
    if (await info(pending)) {
      for (const name of created) if (await info(join(pending, name))) await unlink(await filePath(pending, name));
      await rmdir(pending);
    }
  }
}

async function acquireLock(directory) {
  const path = await filePath(directory, lockName);
  let handle;
  try { handle = await open(path, 'wx'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const previous = await json(directory, lockName);
    if (previous?.host !== hostname() || !Number.isInteger(previous.pid) || previous.pid <= 0) throw new Error('Неизвестная блокировка каталога результатов');
    try { process.kill(previous.pid, 0); throw new Error('В этом каталоге уже выполняется проверка'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
    await unlink(await filePath(directory, lockName));
    handle = await open(path, 'wx');
  }
  await handle.writeFile(jsonText({ pid: process.pid, host: hostname() }));
  await handle.close();
  return async () => { await unlink(await filePath(directory, lockName)); };
}

export async function beginOutput({ root, out, phase, storage = storageLocation(root) }) {
  root = resolve(root); out = resolve(out);
  storage = resolve(storage);
  if (within(storage, root) || within(join(root, 'qa'), storage)) throw new Error('Хранилище не должно заменять проект или эталоны');
  if (within(out, root) || within(out, storage) || within(join(root, 'qa'), out) || within(join(root, '.qa', 'releases'), out)
    || within(join(storage, 'releases'), out)) throw new Error('Рабочий каталог не должен заменять проект, эталоны или архивы');
  await assertWritable(storage);
  const marker = await json(storage, '.qa-project.json');
  const projectRoot = projectIdentity(root);
  if (marker && (marker.schemaVersion !== 1 || marker.projectRoot !== projectRoot)) throw new Error('Хранилище принадлежит другому проекту');
  if (!marker) await atomicWrite(storage, '.qa-project.json', jsonText({ schemaVersion: 1, projectRoot }));
  await assertWritable(out);
  const unlock = await acquireLock(out);
  try {
    const previous = await json(out, 'acceptance.json');
    const registry = await json(out, registryName);
    if (registry && (registry.schemaVersion !== 1 || !Array.isArray(registry.files) || !registry.files.every((name) => typeof name === 'string' && artifactName(name)))) throw new Error('Повреждён список файлов рабочего прогона');
    const owned = new Set(registry?.files ?? reportArtifacts(previous) ?? []);
    // Эти два имени зарезервированы существующим CLI даже для ошибочных запусков.
    for (const name of ['acceptance.json', 'visual.html']) if (await info(await filePath(out, name))) owned.add(name);
    if (previous?.ready === true) await archiveAccepted(root, storage, out, previous, owned);
    const saveRegistry = () => atomicWrite(out, registryName, jsonText({ schemaVersion: 1, files: [...owned].sort() }));
    const write = async (name, bytes) => {
      if (!artifactName(name)) throw new Error('Неизвестный файл проверки');
      await assertWritable(out);
      if (await info(await filePath(out, name)) && !owned.has(name)) throw new Error(`Файл не принадлежит проверке: ${name}`);
      owned.add(name); await saveRegistry();
      await atomicWrite(out, name, bytes);
    };
    await write('acceptance.json', jsonText({ schemaVersion: 2, phase, checkedAt: new Date().toISOString(), passed: false, ready: false, status: 'started' }));
    await write('visual.html', visualHtml([]));
    for (const name of [...owned].filter((name) => pngName.test(name))) {
      await assertWritable(out);
      const path = await filePath(out, name);
      if (await info(path)) await unlink(path);
      owned.delete(name);
    }
    await saveRegistry();
    return { write, close: unlock, async finish(report) {
      let archive;
      if (report.ready) {
        await write('acceptance.json', jsonText({ ...report, ready: false, status: 'archive-pending' }));
        archive = await archiveAccepted(root, storage, out, report, owned);
        report.acceptedArchive = relative(root, archive);
      }
      await write('acceptance.json', jsonText(report));
      return archive;
    } };
  } catch (error) { await unlock(); throw error; }
}
