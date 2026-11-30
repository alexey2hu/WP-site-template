/** Сравнение независимых PNG-эталонов, полнота карты и привязка визуального разбора к снимку. */
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve, relative, sep } from 'node:path';
import { digest } from './release-check.mjs';

const idPattern = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const shaPattern = /^[a-f0-9]{64}$/;
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const localPath = (value) => text(value) && !isAbsolute(value) && !/[\\:%?#\x00-\x1f]/.test(value)
  && value.split('/').every((part) => part && part !== '.' && part !== '..');
const sourceValid = (source) => source && ['figma', 'approved'].includes(source.kind) && text(source.ref);
export const visualKey = (route, viewport, state, section) => [route, viewport, state, section].join('/');

export function validateVisualPlan(plan, require) {
  if (plan.schemaVersion === 1) return;
  const unique = (items, label) => require(new Set(items.map((item) => item.id)).size === items.length, `повтор ${label}`);
  const expected = new Set();
  for (const route of plan.routes) {
    require(Array.isArray(route.sections) && route.sections.length > 0, `нет секций ${route.id}`);
    unique(route.sections, `секции ${route.id}`);
    for (const section of route.sections) require(object(section)
      && Object.keys(section).every((key) => ['id', 'selector', 'source'].includes(key))
      && idPattern.test(section.id ?? '') && text(section.selector) && sourceValid(section.source), `неверная секция ${route.id}`);
    if (route.sectionOrder !== undefined) {
      require(object(route.sectionOrder), 'неверная карта порядка секций');
      for (const [viewport, order] of Object.entries(route.sectionOrder)) require(plan.viewports.some((item) => item.id === viewport)
        && Array.isArray(order) && order.length === route.sections.length && new Set(order).size === order.length
        && order.every((id) => route.sections.some((section) => section.id === id)), `неверный порядок секций ${route.id}/${viewport}`);
    }
    const states = [{ id: 'initial', sections: route.sections.map((section) => section.id) }, ...route.states];
    for (const state of states) {
      require(Array.isArray(state.sections) && state.sections.length > 0
        && new Set(state.sections).size === state.sections.length
        && state.sections.every((id) => route.sections.some((section) => section.id === id)), `нет затронутых секций состояния ${route.id}/${state.id}`);
      for (const viewport of plan.viewports.filter((item) => !route.viewports || route.viewports.includes(item.id))) {
        for (const section of state.sections) expected.add(visualKey(route.id, viewport.id, state.id, section));
      }
    }
  }
  const visual = plan.visual;
  require(object(visual) && Object.keys(visual).every((key) => ['reviewFile', 'cases'].includes(key))
    && localPath(visual.reviewFile) && visual.reviewFile.startsWith('qa/') && visual.reviewFile.endsWith('.json')
    && Array.isArray(visual.cases) && visual.cases.length > 0, 'нет карты визуальных сравнений');
  unique(visual.cases, 'визуального id');
  const actual = new Set();
  for (const item of visual.cases) {
    require(object(item) && Object.keys(item).every((key) => ['id', 'route', 'viewport', 'state', 'section', 'reference', 'comparison'].includes(key))
      && idPattern.test(item.id ?? ''), 'неверное визуальное сравнение');
    const key = visualKey(item.route, item.viewport, item.state, item.section);
    require(expected.has(key) && !actual.has(key), `лишнее/повторное визуальное сравнение ${key}`);
    actual.add(key);
    require(object(item.reference) && Object.keys(item.reference).every((name) => ['path', 'sha256'].includes(name))
      && localPath(item.reference.path) && item.reference.path.startsWith('qa/references/')
      && item.reference.path.endsWith('.png') && shaPattern.test(item.reference.sha256 ?? ''), `нет PNG/SHA-256 эталона ${item.id}`);
    const comparison = item.comparison;
    require(object(comparison) && Object.keys(comparison).every((name) => ['channelThreshold', 'maxDiffRatio', 'reason'].includes(name))
      && Number.isInteger(comparison.channelThreshold) && comparison.channelThreshold >= 0 && comparison.channelThreshold <= 64
      && Number.isFinite(comparison.maxDiffRatio) && comparison.maxDiffRatio >= 0 && comparison.maxDiffRatio <= 0.05
      && text(comparison.reason), `нет обоснованного допуска сравнения ${item.id}`);
  }
  for (const key of expected) require(actual.has(key), `нет визуального эталона ${key}`);
}

// Не читаем эталоны через ссылки за пределами проекта и не пишем отчёты через подставленный symlink.
export async function privatePath(root, path) {
  if (!localPath(path)) throw new Error('Недопустимый локальный путь');
  let current = resolve(root);
  for (const part of path.split('/')) {
    current = join(current, part);
    try { if ((await lstat(current)).isSymbolicLink()) throw new Error('Ссылки в путях проверки запрещены'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return current;
}
export async function prepareOutput(root) {
  const absolute = resolve(root);
  let current = absolute;
  while (true) {
    try { if ((await lstat(current)).isSymbolicLink()) throw new Error('Каталог отчёта проходит через ссылку'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const parent = resolve(current, '..');
    if (parent === current) break;
    current = parent;
  }
  await mkdir(absolute, { recursive: true });
  return absolute;
}
export async function writeArtifact(root, path, value) {
  const target = await privatePath(root, path);
  await writeFile(target, value);
}

export function pngSize(buffer) {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    || buffer.toString('ascii', 12, 16) !== 'IHDR') throw new Error('Ожидается PNG');
  const width = buffer.readUInt32BE(16), height = buffer.readUInt32BE(20);
  if (!width || !height || width > 32768 || height > 32768 || width * height > 40_000_000 || buffer.length > 32 * 1024 * 1024) {
    throw new Error('PNG слишком большой; разделите страницу на секции');
  }
  return { width, height };
}

export async function loadVisualReviews(root, plan) {
  if (plan.schemaVersion !== 2) return [];
  const path = await privatePath(root, plan.visual.reviewFile);
  let data;
  try { data = JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw new Error('Не удалось прочитать визуальный разбор: ' + error.message); }
  if (!object(data) || data.schemaVersion !== 1 || !Array.isArray(data.reviews)
    || new Set(data.reviews.map((item) => item.caseId)).size !== data.reviews.length
    || data.reviews.some((item) => !idPattern.test(item.caseId ?? '') || !shaPattern.test(item.evidenceSha256 ?? '')
      || !['accepted', 'changes-required'].includes(item.decision) || !text(item.notes) || !Number.isFinite(Date.parse(item.reviewedAt)))) {
    throw new Error('Некорректный визуальный разбор');
  }
  return data.reviews;
}

export function reviewResult(result, reviews) {
  if (!result.comparisonPassed) return { passed: false, method: 'difference', error: 'Визуальные расхождения превышают эталон' };
  const review = reviews.find((item) => item.caseId === result.id && item.evidenceSha256 === result.evidenceSha256);
  if (review?.decision === 'changes-required') return { passed: false, method: 'changes-required', error: review.notes };
  if (result.metrics.exactDiffPixels === 0) return { passed: true, method: 'identical-pixels' };
  if (!review) return { passed: false, method: 'pending', error: 'Нужна визуальная сверка текущих снимков' };
  if (review.decision !== 'accepted') return { passed: false, method: 'changes-required', error: review.notes };
  return { passed: true, method: 'reviewed', notes: review.notes, reviewedAt: review.reviewedAt };
}

export async function inspectSectionOrder(page, route, viewport) {
  const order = route.sectionOrder?.[viewport] ?? route.sections.map((section) => section.id);
  const errors = [], positions = [];
  for (const id of order) {
    const section = route.sections.find((item) => item.id === id);
    const locator = page.locator(section.selector);
    const box = await locator.count() === 1 ? await locator.boundingBox() : null;
    if (!box) { errors.push(`Секция ${id} отсутствует/не уникальна/скрыта`); continue; }
    const previous = positions.at(-1);
    if (previous && box.y < previous.y - 1) errors.push(`Порядок секций: ${id} расположен выше ${previous.id}`);
    positions.push({ id, x: box.x, y: box.y, width: box.width, height: box.height });
  }
  return { errors, positions };
}

/** Canvas из поставляемого Playwright: без дополнительных npm-зависимостей и без масштабирования снимков. */
export async function comparePng(page, reference, actual, comparison) {
  const refSize = pngSize(reference), actualSize = pngSize(actual);
  if (Math.max(refSize.width, actualSize.width) * Math.max(refSize.height, actualSize.height) > 40_000_000) throw new Error('Слишком большая область сравнения');
  return page.evaluate(async ({ reference, actual, comparison }) => {
    const decode = async (base64) => {
      const image = new Image(); image.src = 'data:image/png;base64,' + base64; await image.decode(); return image;
    };
    const [ref, shot] = await Promise.all([decode(reference), decode(actual)]);
    const width = Math.max(ref.width, shot.width), height = Math.max(ref.height, shot.height);
    const canvas = () => { const value = document.createElement('canvas'); value.width = width; value.height = height; return value; };
    const a = canvas(), b = canvas(), difference = canvas(), overlay = canvas();
    const aContext = a.getContext('2d', { willReadFrequently: true }), bContext = b.getContext('2d', { willReadFrequently: true });
    for (const context of [aContext, bContext]) { context.fillStyle = '#fff'; context.fillRect(0, 0, width, height); }
    aContext.drawImage(ref, 0, 0); bContext.drawImage(shot, 0, 0);
    const first = aContext.getImageData(0, 0, width, height), second = bContext.getImageData(0, 0, width, height);
    const diffContext = difference.getContext('2d'), diff = diffContext.createImageData(width, height);
    let diffPixels = 0, exactDiffPixels = 0;
    for (let i = 0; i < first.data.length; i += 4) {
      const x = (i / 4) % width, y = Math.floor(i / 4 / width);
      const outside = x >= ref.width || x >= shot.width || y >= ref.height || y >= shot.height;
      const delta = Math.max(Math.abs(first.data[i] - second.data[i]), Math.abs(first.data[i + 1] - second.data[i + 1]), Math.abs(first.data[i + 2] - second.data[i + 2]));
      if (outside || delta > 0) exactDiffPixels++;
      const changed = outside || delta > comparison.channelThreshold;
      if (changed) diffPixels++;
      diff.data[i] = changed ? 225 : Math.round(first.data[i] * 0.25 + 190);
      diff.data[i + 1] = changed ? 0 : Math.round(first.data[i + 1] * 0.25 + 190);
      diff.data[i + 2] = changed ? 90 : Math.round(first.data[i + 2] * 0.25 + 190);
      diff.data[i + 3] = 255;
    }
    diffContext.putImageData(diff, 0, 0);
    const overlayContext = overlay.getContext('2d');
    overlayContext.drawImage(a, 0, 0); overlayContext.globalAlpha = 0.5; overlayContext.drawImage(b, 0, 0);
    const dimensionsMatch = ref.width === shot.width && ref.height === shot.height;
    const diffRatio = diffPixels / (width * height);
    return { metrics: { reference: { width: ref.width, height: ref.height }, actual: { width: shot.width, height: shot.height },
      dimensionsMatch, diffPixels, exactDiffPixels, diffRatio },
    comparisonPassed: dimensionsMatch && diffRatio <= comparison.maxDiffRatio,
    diff: difference.toDataURL('image/png').split(',')[1], overlay: overlay.toDataURL('image/png').split(',')[1] };
  }, { reference: reference.toString('base64'), actual: actual.toString('base64'), comparison });
}

export async function inspectVisual({ page, comparePage, item, section, root, outDir, binding, reviews,
  artifactWriter = (name, value) => writeArtifact(outDir, name, value) }) {
  const result = { id: item.id, route: item.route, viewport: item.viewport, state: item.state, section: item.section,
    source: section.source, reference: item.reference, comparison: item.comparison, passed: false, errors: [] };
  try {
    if (!outDir) throw new Error('Нужен каталог доказательств визуальной проверки');
    const target = page.locator(section.selector);
    if (await target.count() !== 1 || !await target.isVisible()) throw new Error('Секция отсутствует/не уникальна/скрыта');
    const bounds = await target.boundingBox();
    if (!bounds || bounds.width > 32768 || bounds.height > 32768 || bounds.width * bounds.height > 40_000_000) throw new Error('Секция слишком большая; разделите область сравнения');
    // Lazy-ресурсы должны загрузиться до снимка. Чтение decode не подменяет изображение.
    const position = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
    for (const image of await target.locator('img').all()) {
      if (!await image.isVisible()) continue;
      await image.scrollIntoViewIfNeeded();
      await image.evaluate(async (element) => Promise.race([element.decode(), new Promise((_, reject) => setTimeout(() => reject(new Error('Изображение не загружено')), 5000))]));
    }
    await page.evaluate(({ x, y }) => scrollTo(x, y), position);
    await page.evaluate(() => document.fonts.ready);
    const actual = await target.screenshot({ animations: 'disabled', caret: 'hide', scale: 'css' });
    const referencePath = await privatePath(root, item.reference.path);
    // Предотвращает самозамену эталона при ошибочном --out qa/references.
    const outputRelative = relative(resolve(outDir), referencePath);
    if (outputRelative === '' || (!outputRelative.startsWith('..' + sep) && outputRelative !== '..' && !isAbsolute(outputRelative))) throw new Error('Эталоны не должны лежать в каталоге отчёта');
    const referenceInfo = await lstat(referencePath);
    if (!referenceInfo.isFile() || referenceInfo.size > 32 * 1024 * 1024) throw new Error('Эталон должен быть PNG-файлом до 32 MiB');
    const reference = await readFile(referencePath);
    if (digest(reference) !== item.reference.sha256) throw new Error('SHA-256 эталона изменился; проверьте источник макета');
    const compared = await comparePng(comparePage, reference, actual, item.comparison);
    result.metrics = compared.metrics; result.comparisonPassed = compared.comparisonPassed;
    result.actualSha256 = digest(actual);
    result.evidenceSha256 = digest(JSON.stringify({ ...binding, id: item.id, actualSha256: result.actualSha256, referenceSha256: digest(reference) }));
    result.artifacts = Object.fromEntries(['reference', 'actual', 'diff', 'overlay'].map((kind) => [kind, `${item.id}.${kind}.png`]));
    for (const [kind, bytes] of Object.entries({ reference, actual, diff: Buffer.from(compared.diff, 'base64'), overlay: Buffer.from(compared.overlay, 'base64') })) {
      await artifactWriter(result.artifacts[kind], bytes);
    }
    result.review = reviewResult(result, reviews);
    result.passed = result.review.passed;
    if (!result.passed) result.errors.push(result.review.error);
  } catch (error) { result.errors.push(error.message.split('\n')[0]); }
  return result;
}

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
export function visualHtml(results) {
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Сверка вёрстки</title>
  <style>body{font:16px/1.5 system-ui;margin:24px;background:#f4f4f4;color:#202020}section{background:white;padding:20px;margin:20px 0}header{overflow-wrap:anywhere}figure{margin:0;min-width:0}img{max-width:100%;height:auto;border:1px solid #ccc}.images{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}pre{white-space:pre-wrap;overflow-wrap:anywhere}.fail{color:#a01929}.pass{color:#176a3b}</style>
  <h1>Сверка вёрстки с эталонами</h1><p>Слева — источник, справа — сайт. Ниже — различия и наложение. Размеры изображений не подгоняются при сравнении.</p>
  ${results.map((item) => `<section><header><h2 class="${item.passed ? 'pass' : 'fail'}">${escape(item.id)} — ${item.passed ? 'проверено' : 'требует проверки/исправления'}</h2>
  <p>${escape(item.source?.ref)}</p><pre>${escape(JSON.stringify({ errors: item.errors, metrics: item.metrics, evidenceSha256: item.evidenceSha256 }, null, 2))}</pre></header>
  ${item.artifacts ? `<div class="images">${Object.entries(item.artifacts).map(([kind, path]) => `<figure><figcaption>${escape(kind)}</figcaption><a href="${escape(path)}"><img loading="lazy" src="${escape(path)}" alt="${escape(kind)}"></a></figure>`).join('')}</div>` : ''}</section>`).join('')}</html>`;
}
