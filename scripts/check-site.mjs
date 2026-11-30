/** Исполняемая приёмка страниц и состояний по отдельному эталону проекта. */
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { compareInventory, digest, publicBase, validateRelease, verifyPublicAssets } from './release-check.mjs';
import { validateGeometry, inspectGeometry } from './site-geometry.mjs';
import { validateVisualPlan, loadVisualReviews, inspectVisual, inspectSectionOrder, visualHtml, prepareOutput, writeArtifact } from './visual-check.mjs';
import { beginOutput, outputLocation, storageLocation } from './qa-output.mjs';

const idPattern = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const normalize = (text) => text.replace(/\s+/g, ' ').trim();

function sourceValid(source) {
  return source && ['figma', 'wordpress', 'approved', 'missing'].includes(source.kind) && nonempty(source.ref);
}
export function validatePlan(plan) {
  const require = (condition, message) => { if (!condition) throw new Error(`Карта приёмки: ${message}`); };
  const keys = (value, allowed, label) => require(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every((key) => allowed.includes(key)), `неизвестное поле ${label}`);
  keys(plan, ['schemaVersion', 'viewports', 'routes', 'unresolved', 'visual'], 'карты');
  require([1, 2].includes(plan?.schemaVersion), 'нужен schemaVersion: 1 или 2');
  require(plan.schemaVersion === 2 || !('visual' in plan), 'визуальная карта требует schemaVersion: 2');
  require(Array.isArray(plan.viewports) && plan.viewports.length > 0, 'нет размеров из макета');
  require(Array.isArray(plan.routes) && plan.routes.length > 0, 'нет страниц');
  require(Array.isArray(plan.unresolved), 'нужен явный список unresolved (может быть пустым)');
  const unique = (items, label) => {
    require(items.every((item) => idPattern.test(item?.id ?? '')), `неверный id: ${label}`);
    require(new Set(items.map((item) => item.id)).size === items.length, `повтор id: ${label}`);
  };
  unique(plan.viewports, 'viewports'); unique(plan.routes, 'routes');
  for (const viewport of plan.viewports) {
    keys(viewport, ['id', 'width', 'height', 'deviceScaleFactor', 'isMobile', 'hasTouch'], 'размера');
    require([viewport.width, viewport.height].every((n) => Number.isInteger(n) && n >= 240 && n <= 4096), `размер ${viewport.id}`);
    if ('deviceScaleFactor' in viewport) require(Number.isFinite(viewport.deviceScaleFactor) && viewport.deviceScaleFactor >= 1 && viewport.deviceScaleFactor <= 4, 'неверный DPR');
    for (const key of ['isMobile', 'hasTouch']) if (key in viewport) require(typeof viewport[key] === 'boolean', `неверный ${key}`);
  }
  function checkList(checks, label) {
    require(Array.isArray(checks) && checks.length > 0, `нет проверок ${label}`);
    unique(checks, label);
    for (const check of checks) {
      require(nonempty(check.selector) && sourceValid(check.source), `нет selector/источника ${label}/${check.id}`);
      const allowed = ['id', 'selector', 'source', 'count', 'minCount', 'text', 'texts', 'visible', 'containedBy', 'gapAfter', 'attribute', 'unchecked', 'box', 'distance', 'align', 'css', 'pseudo', 'loadedImages', 'viewports'];
      require(Object.keys(check).every((key) => allowed.includes(key)), `неизвестное условие ${label}/${check.id}`);
      require(allowed.slice(3).filter((key) => !['pseudo', 'viewports'].includes(key)).some((key) => key in check), `нет утверждения ${label}/${check.id}`);
      if ('viewports' in check) require(Array.isArray(check.viewports) && check.viewports.length > 0
        && check.viewports.every((id) => plan.viewports.some((viewport) => viewport.id === id)), `неизвестный размер условия ${label}/${check.id}`);
      validateGeometry(check, require);
      for (const key of ['count', 'minCount']) if (key in check) require(Number.isInteger(check[key]) && check[key] >= 0, `неверный ${key}`);
      for (const key of ['visible', 'unchecked']) if (key in check) require(typeof check[key] === 'boolean', `неверный ${key}`);
      if ('text' in check) require(nonempty(check.text), 'пустой эталон текста');
      if ('texts' in check) require(Array.isArray(check.texts) && check.texts.length > 0 && check.texts.every(nonempty), 'пустой эталон списка текстов');
      if ('containedBy' in check) require(nonempty(check.containedBy), 'нет контейнера');
      if ('attribute' in check) require(nonempty(check.attribute?.name) && typeof check.attribute.value === 'string', 'нет эталона атрибута');
      if ('gapAfter' in check) require(nonempty(check.gapAfter?.selector) && Number.isFinite(check.gapAfter.pixels)
        && Number.isFinite(check.gapAfter.tolerance ?? 1) && (check.gapAfter.tolerance ?? 1) >= 0, 'нет эталона отступа');
    }
  }
  for (const route of plan.routes) {
    keys(route, ['id', 'path', 'status', 'source', 'checks', 'states', 'viewports', 'sections', 'sectionOrder'], 'страницы');
    require(nonempty(route.path) && route.path.startsWith('/') && !route.path.startsWith('//') && !/[\\\x00-\x20]/.test(route.path), `неверный адрес ${route.id}`);
    require(sourceValid(route.source), `нет источника страницы ${route.id}`);
    require(Number.isInteger(route.status) && route.status >= 200 && route.status <= 599, `нет HTTP-статуса ${route.id}`);
    require(Array.isArray(route.states), `нет явного списка состояний ${route.id}`);
    if (route.viewports) require(Array.isArray(route.viewports) && route.viewports.length > 0
      && route.viewports.every((id) => plan.viewports.some((v) => v.id === id)), `неизвестный размер ${route.id}`);
    checkList(route.checks, route.id);
    unique(route.states, `${route.id}/states`);
    require(!route.states.some((state) => state.id === 'initial'), 'initial зарезервирован');
    for (const state of route.states) {
      keys(state, ['id', 'steps', 'checks', 'path', 'scrollYDeltaMax', 'sections'], 'состояния');
      if (state.path !== undefined) require(nonempty(state.path) && state.path.startsWith('/'), 'неверный ожидаемый адрес');
      require(Array.isArray(state.steps) && state.steps.length > 0, `нет действий ${state.id}`);
      for (const step of state.steps) {
        keys(step, ['action', 'selector', 'key'], 'действия');
        require(['click', 'hover', 'scrollIntoView', 'press'].includes(step.action)
          && nonempty(step.selector) && (step.action !== 'press' || ['Tab', 'Enter', 'Space', 'Escape', 'ArrowLeft', 'ArrowRight'].includes(step.key)), `неверное действие ${state.id}`);
      }
      if (state.scrollYDeltaMax !== undefined) require(Number.isFinite(state.scrollYDeltaMax) && state.scrollYDeltaMax >= 0, 'неверный предел прокрутки');
      checkList(state.checks, `${route.id}/${state.id}`);
    }
  }
  for (const item of plan.unresolved) require(nonempty(item.id) && nonempty(item.reason), 'у незакрытого пункта нужны id и reason');
  validateVisualPlan(plan, require);
  return plan;
}

async function inspectCheck(page, check, measurements) {
  if (check.source.kind === 'missing') return ['нет исходных данных: ' + check.source.ref];
  const locator = page.locator(check.selector);
  const count = await locator.count();
  const errors = [];
  if (check.count !== undefined && count !== check.count) errors.push(`количество ${count}, нужно ${check.count}`);
  if (check.minCount !== undefined && count < check.minCount) errors.push(`количество ${count}, минимум ${check.minCount}`);
  if (check.texts) {
    const actual = (await locator.allTextContents()).map(normalize);
    if (JSON.stringify(actual) !== JSON.stringify(check.texts.map(normalize))) errors.push('состав/порядок текстов отличается от эталона');
  }
  const single = ['text', 'visible', 'containedBy', 'gapAfter', 'attribute', 'unchecked', 'box', 'distance', 'align', 'css'].some((key) => key in check);
  if (check.loadedImages) errors.push(...(await inspectGeometry(page, locator, { loadedImages: true })).errors);
  if (!single) return errors;
  if (count !== 1) return [...errors, `для этого условия нужен один элемент, найдено ${count}`];
  const geometry = await inspectGeometry(page, locator, { ...check, loadedImages: false });
  errors.push(...geometry.errors);
  measurements.push(...geometry.measurements.map((item) => ({ check: check.id, source: check.source, ...item })));
  if (check.text !== undefined && normalize(await locator.innerText()) !== normalize(check.text)) errors.push('текст отличается от эталона');
  if (check.visible !== undefined && await locator.isVisible() !== check.visible) errors.push(`видимость должна быть ${check.visible}`);
  if (check.attribute && await locator.getAttribute(check.attribute.name) !== check.attribute.value) errors.push(`атрибут ${check.attribute.name} отличается`);
  if (check.unchecked !== undefined && await locator.isChecked() === check.unchecked) errors.push('неверное состояние флажка');
  if (check.containedBy) {
    const container = page.locator(check.containedBy);
    if (await container.count() !== 1) errors.push('контейнер не найден/не уникален');
    else {
      const element = await locator.boundingBox();
      const bounds = await container.boundingBox();
      // Проверяет и правый край активной вкладки на узком экране.
      if (!element || !bounds || element.x < Math.max(0, bounds.x) - 1
        || element.x + element.width > Math.min(page.viewportSize().width, bounds.x + bounds.width) + 1
        || element.y < bounds.y - 1 || element.y + element.height > bounds.y + bounds.height + 1) errors.push('элемент обрезан контейнером/экраном');
    }
  }
  if (check.gapAfter) {
    const next = page.locator(check.gapAfter.selector);
    const firstBox = await locator.boundingBox();
    const nextBox = await next.count() === 1 ? await next.boundingBox() : null;
    const gap = firstBox && nextBox ? nextBox.y - firstBox.y - firstBox.height : null;
    if (gap === null || Math.abs(gap - check.gapAfter.pixels) > (check.gapAfter.tolerance ?? 1)) errors.push(`отступ ${gap}, эталон ${check.gapAfter.pixels} px`);
  }
  return errors;
}

export async function runSiteChecks({ plan, baseUrl, browser, outDir, release, themeUrl, root = process.cwd(),
  planSha256 = digest(JSON.stringify(plan)), releaseSha256 = null, selectedRoute, selectedViewport, allowDevServer = false, devUrl,
  artifactWriter = (name, value) => writeArtifact(outDir, name, value) }) {
  validatePlan(plan);
  const base = publicBase(baseUrl);
  const assetsBase = themeUrl ? publicBase(themeUrl) : null;
  const devBase = devUrl ? publicBase(devUrl) : null;
  if (devBase && (!allowDevServer || !['localhost', '127.0.0.1', '[::1]'].includes(devBase.hostname) || devBase.pathname !== '/')) {
    throw new Error('--dev-url допускается только для локального Vite в check:layout');
  }
  if (outDir) await prepareOutput(outDir);
  if (selectedRoute && !plan.routes.some((route) => route.id === selectedRoute)) throw new Error('Неизвестный --route');
  if (selectedViewport && !plan.viewports.some((viewport) => viewport.id === selectedViewport)) throw new Error('Неизвестный --viewport');
  const results = [], visuals = [];
  const reviewErrors = [];
  let reviews = [];
  try { reviews = await loadVisualReviews(root, plan); } catch (error) { reviewErrors.push(error.message); }
  const compareContext = plan.schemaVersion === 2 ? await browser.newContext({ serviceWorkers: 'block' }) : null;
  const comparePage = compareContext ? await compareContext.newPage() : null;
  try {
    for (const route of plan.routes.filter((item) => !selectedRoute || item.id === selectedRoute)) {
      for (const viewport of plan.viewports.filter((v) => (!route.viewports || route.viewports.includes(v.id)) && (!selectedViewport || v.id === selectedViewport))) {
        for (const state of [{ id: 'initial', steps: [], checks: route.checks }, ...route.states]) {
          const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height },
            deviceScaleFactor: viewport.deviceScaleFactor ?? 1, isMobile: viewport.isMobile ?? false, hasTouch: viewport.hasTouch ?? false,
            serviceWorkers: 'block', reducedMotion: 'reduce' });
          const forbidden = [];
          await context.route('**/*', async (requestRoute) => {
            const request = requestRoute.request();
            const url = new URL(request.url());
            // Приёмка не отправляет заявки, не обращается в админку и не включает сторонние счётчики.
            const unsafe = !['GET', 'HEAD'].includes(request.method()) || /\/wp-admin\//.test(url.pathname) || url.searchParams.has('action');
            if (unsafe) { forbidden.push('заблокирован запрос с возможной записью'); return requestRoute.abort(); }
            if (url.origin !== base.origin && url.origin !== devBase?.origin) return requestRoute.abort();
            return requestRoute.continue();
          });
          await context.routeWebSocket('**/*', (socket) => socket.close());
          const page = await context.newPage();
          page.setDefaultTimeout(5000);
          const runtimeErrors = [];
          page.on('pageerror', (error) => runtimeErrors.push(error.name));
          try {
            const errors = [], measurements = [];
            let sectionPositions = [];
            if (route.source.kind === 'missing') errors.push('нет источника страницы: ' + route.source.ref);
            forbidden.length = 0; runtimeErrors.length = 0;
            try {
              // Каждое состояние воспроизводится с чистой навигации, без зависимости от предыдущего.
              const response = await page.goto(new URL(route.path, base).href, { waitUntil: 'networkidle', timeout: 20_000 });
              if (response?.status() !== route.status) errors.push(`HTTP ${response?.status()}, нужен ${route.status}`);
              await page.evaluate(() => document.fonts.ready);
              if (plan.schemaVersion === 2 && state.id === 'initial') {
                const order = await inspectSectionOrder(page, route, viewport.id);
                errors.push(...order.errors); sectionPositions = order.positions;
              }
              const scrollBefore = await page.evaluate(() => window.scrollY);
              for (const step of state.steps) {
                const locator = page.locator(step.selector);
                if (await locator.count() !== 1) throw new Error(`Действие ${step.action}: selector не уникален/не найден`);
                if (step.action === 'scrollIntoView') await locator.scrollIntoViewIfNeeded();
                else if (step.action === 'press') await locator.press(step.key);
                else await locator[step.action]();
                await page.waitForLoadState('networkidle', { timeout: 10_000 });
              }
              // Два кадра нужны для layout после обработчиков; animation/reduced-motion проверяются отдельно.
              await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
              if (state.scrollYDeltaMax !== undefined && Math.abs(await page.evaluate(() => window.scrollY) - scrollBefore) > state.scrollYDeltaMax) errors.push('действие сдвинуло страницу по вертикали');
              // Общие условия проверяются и после действия; явное условие с тем же id заменяет начальное.
              const checks = [...new Map([...route.checks, ...state.checks]
                .filter((item) => !item.viewports || item.viewports.includes(viewport.id)).map((check) => [check.id, check])).values()];
              for (const check of checks) {
                try { errors.push(...(await inspectCheck(page, check, measurements)).map((error) => `${check.id}: ${error}`)); }
                catch (error) { errors.push(`${check.id}: ${error.message.split('\n')[0]}`); }
              }
              if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) errors.push('горизонтальный overflow страницы');
              if (state.path && new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash !== state.path) errors.push('переход привёл на другой адрес');
              const resources = await page.locator('script[src],link[rel="stylesheet"][href]').evaluateAll((nodes) => nodes.map((node) => node.src || node.href));
              if (!allowDevServer && resources.some((url) => /\/@vite\/client|localhost:517\d|127\.0\.0\.1:517\d/.test(url))) errors.push('страница использует dev-сервер');
              if (release && assetsBase) {
                const own = resources.filter((url) => url.startsWith(assetsBase.href));
                if (!own.some((url) => /\.css(?:\?|$)/.test(url)) || !own.some((url) => /\.m?js(?:\?|$)/.test(url))) errors.push('не подключены CSS/JS проверяемой темы');
                for (const resource of own) {
                  const path = decodeURIComponent(new URL(resource).pathname.slice(assetsBase.pathname.length));
                  if (!Object.hasOwn(release.theme.files, path)) errors.push('подключён ресурс другого выпуска: ' + path);
                }
              }
            } catch (error) { errors.push(error.message.split('\n')[0]); }
            if (plan.schemaVersion === 2) {
              for (const item of plan.visual.cases.filter((item) => item.route === route.id && item.viewport === viewport.id && item.state === state.id)) {
                visuals.push(await inspectVisual({ page, comparePage, item, section: route.sections.find((section) => section.id === item.section),
                  root, outDir, reviews, artifactWriter, binding: { planSha256, releaseSha256, url: base.href, viewport, state: state.id } }));
              }
            }
            errors.push(...forbidden, ...runtimeErrors.map((name) => `ошибка JavaScript: ${name}`));
            const screenshot = `${route.id}.${viewport.id}.${state.id}.png`;
            if (outDir) await page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide', scale: 'css' })
              .then((bytes) => artifactWriter(screenshot, bytes)).catch(() => errors.push('не удалось сохранить снимок'));
            results.push({ route: route.id, viewport: viewport.id, state: state.id, screenshot: outDir ? screenshot : null,
              viewportSettings: viewport, passed: errors.length === 0, errors, measurements, sectionPositions });
          } finally { await context.close(); }
        }
      }
    }
  } finally { await compareContext?.close(); }
  if (outDir) await artifactWriter('visual.html', visualHtml(visuals));
  const technicalPassed = results.length > 0 && results.every((result) => result.passed);
  const visualPassed = plan.schemaVersion === 2 && reviewErrors.length === 0 && visuals.length > 0 && visuals.every((result) => result.passed);
  if (plan.schemaVersion !== 2) reviewErrors.push('Карта v1 проверяет только технические условия. Для сдачи нужны секции и визуальные эталоны v2.');
  return { passed: plan.unresolved.length === 0 && technicalPassed && visualPassed, technicalPassed, visualPassed,
    partial: Boolean(selectedRoute || selectedViewport), unresolved: plan.unresolved, reviewErrors, results, visuals };
}

async function main() {
  const { values } = parseArgs({ options: {
    config: { type: 'string', default: 'qa.config.json' }, url: { type: 'string' }, release: { type: 'string' },
    inventory: { type: 'string' }, 'theme-url': { type: 'string' }, out: { type: 'string' }, channel: { type: 'string' },
    phase: { type: 'string', default: 'release' }, route: { type: 'string' }, viewport: { type: 'string' }, 'dev-url': { type: 'string' },
    'qa-home': { type: 'string' }, 'show-qa-path': { type: 'boolean' },
  } });
  if (!['release', 'layout'].includes(values.phase)) throw new Error('phase: release или layout');
  const root = dirname(resolve(values.config)), storage = storageLocation(root, { qaHome: values['qa-home'] });
  const out = outputLocation(root, { ...values, storage });
  if (values['show-qa-path']) { console.log(storage); return; }
  const output = await beginOutput({ root, out, phase: values.phase, storage });
  try {
    const layout = values.phase === 'layout';
    if (!values.url || (!layout && (!values.release || !values.inventory || !values['theme-url']))) throw new Error('Нужны --url, а для сдачи --release, --inventory, --theme-url. Формат: docs/acceptance.md ядра.');
    if (!layout && (values.route || values.viewport)) throw new Error('Выборочная проверка разрешена только в check:layout; сдача проверяет всю карту');
    if (!layout && values['dev-url']) throw new Error('--dev-url запрещён при сдаче выпуска');
    const planSource = await readFile(values.config);
    const releaseSource = layout ? null : await readFile(values.release);
    const plan = validatePlan(JSON.parse(planSource));
    const release = layout ? null : validateRelease(JSON.parse(releaseSource));
    const releaseErrors = layout ? [] : compareInventory(release, JSON.parse(await readFile(values.inventory, 'utf8')));
    if (!layout) releaseErrors.push(...(await verifyPublicAssets(release, values['theme-url'])).errors);
    const report = { schemaVersion: 2, checkedAt: new Date().toISOString(), phase: values.phase, url: values.url,
      releaseSha256: releaseSource ? digest(releaseSource) : null, planSha256: digest(planSource), releaseErrors, passed: false, ready: false };
    if (releaseErrors.length === 0) {
      const { chromium } = await import('playwright');
      const browser = await chromium.launch({ headless: true, ...(values.channel ? { channel: values.channel } : {}) });
      try { Object.assign(report, await runSiteChecks({ plan, baseUrl: values.url, browser, outDir: out, release, themeUrl: values['theme-url'],
        root, planSha256: report.planSha256, releaseSha256: report.releaseSha256, artifactWriter: output.write,
        selectedRoute: values.route, selectedViewport: values.viewport, allowDevServer: layout, devUrl: values['dev-url'] })); }
      finally { await browser.close(); }
    }
    report.ready = !layout && report.passed;
    const archive = await output.finish(report);
    console.log(`${layout ? 'Проверка вёрстки (не сдача)' : 'Приёмка выпуска'}: ${report.passed ? 'пройдена' : 'не пройдена'} — ${join(out, 'acceptance.json')}`);
    if (archive) console.log(`Сохранён принятый выпуск: ${archive}`);
    if (!report.passed) process.exitCode = 1;
  } finally { await output.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
