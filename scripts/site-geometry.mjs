/** Измерения по независимому эталону, а не по декларациям проверяемого CSS. */
const dimensions = ['x', 'y', 'width', 'height'];
const numericStyles = new Set(['fontSize', 'lineHeight', 'letterSpacing', 'columnGap', 'rowGap',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderRadius']);
const textStyles = new Set(['fontFamily', 'fontWeight', 'fontStyle', 'textAlign', 'textTransform', 'color', 'backgroundColor',
  'display', 'position', 'objectFit', 'objectPosition', 'overflow', 'maxWidth']);
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim().length > 0;

export function validateGeometry(check, require) {
  const tolerance = (value) => Number.isFinite(value ?? 1) && (value ?? 1) >= 0 && (value ?? 1) <= 4;
  if ('box' in check) {
    const box = check.box;
    require(object(box) && Object.keys(box).every((key) => [...dimensions, 'relativeTo', 'tolerance'].includes(key)), 'неверная геометрия');
    require(dimensions.some((key) => key in box), 'нет ожидаемых размеров');
    for (const key of dimensions) if (key in box) require(Number.isFinite(box[key]) && (!['width', 'height'].includes(key) || box[key] >= 0), `неверный box.${key}`);
    require(tolerance(box.tolerance), 'допуск геометрии должен быть от 0 до 4 px');
    if ('relativeTo' in box) require(text(box.relativeTo), 'нет опорного элемента');
  }
  if ('distance' in check) {
    const value = check.distance;
    require(object(value) && Object.keys(value).every((key) => ['selector', 'axis', 'pixels', 'tolerance'].includes(key))
      && text(value.selector) && ['x', 'y'].includes(value.axis) && Number.isFinite(value.pixels) && tolerance(value.tolerance), 'неверный интервал');
  }
  if ('align' in check) {
    const value = check.align;
    require(object(value) && Object.keys(value).every((key) => ['selector', 'edge', 'offset', 'tolerance'].includes(key))
      && text(value.selector) && ['left', 'right', 'top', 'bottom', 'centerX', 'centerY'].includes(value.edge)
      && Number.isFinite(value.offset ?? 0) && tolerance(value.tolerance), 'неверное выравнивание');
  }
  if ('css' in check) {
    require(object(check.css) && Object.keys(check.css).length > 0, 'нет эталона CSS');
    for (const [key, value] of Object.entries(check.css)) {
      if (numericStyles.has(key)) require(object(value) && Object.keys(value).every((name) => ['value', 'tolerance'].includes(name))
        && Number.isFinite(value.value) && tolerance(value.tolerance), `нужны value/tolerance для css.${key}`);
      else require(textStyles.has(key) && text(value), `неизвестный/пустой css.${key}`);
    }
  }
  if ('pseudo' in check) require(['::before', '::after'].includes(check.pseudo) && 'css' in check
    && !['box', 'distance', 'align'].some((key) => key in check), 'pseudo поддерживается только для проверки CSS');
  if ('loadedImages' in check) require(check.loadedImages === true, 'loadedImages должен быть true');
}

async function uniqueBox(page, selector) {
  const locator = page.locator(selector);
  if (await locator.count() !== 1) throw new Error(`Опора не найдена/не уникальна: ${selector}`);
  return locator.boundingBox();
}

export async function inspectGeometry(page, locator, check) {
  const errors = [], measurements = [];
  const compare = (property, actual, expected, tolerance = 1) => {
    const passed = typeof expected === 'number'
      ? Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance : actual === expected;
    measurements.push({ property, actual, expected, tolerance: typeof expected === 'number' ? tolerance : null, passed });
    if (!passed) errors.push(`${property}: ${JSON.stringify(actual)}, эталон ${JSON.stringify(expected)}`);
  };
  if (check.box || check.distance || check.align) {
    const actual = await locator.boundingBox();
    if (!actual) errors.push('нет геометрии элемента');
    else {
      if (check.box) {
        // Без relativeTo координаты относятся к документу, не зависят от прокрутки после действия.
        const origin = check.box.relativeTo ? await uniqueBox(page, check.box.relativeTo)
          : await page.evaluate(() => ({ x: -scrollX, y: -scrollY }));
        if (!origin) errors.push('нет геометрии опоры');
        else for (const key of dimensions) if (key in check.box) compare(`box.${key}`,
          actual[key] - (['x', 'y'].includes(key) ? origin[key] : 0), check.box[key], check.box.tolerance ?? 1);
      }
      if (check.distance) {
        const next = await uniqueBox(page, check.distance.selector);
        const axis = check.distance.axis;
        compare(`distance.${axis}`, next ? next[axis] - actual[axis] - actual[axis === 'x' ? 'width' : 'height'] : null,
          check.distance.pixels, check.distance.tolerance ?? 1);
      }
      if (check.align) {
        const next = await uniqueBox(page, check.align.selector);
        const edge = (box) => ({ left: box.x, right: box.x + box.width, top: box.y, bottom: box.y + box.height,
          centerX: box.x + box.width / 2, centerY: box.y + box.height / 2 })[check.align.edge];
        compare(`align.${check.align.edge}`, next ? edge(actual) - edge(next) : null, check.align.offset ?? 0, check.align.tolerance ?? 1);
      }
    }
  }
  if (check.css) {
    const values = await locator.evaluate((element, { keys, pseudo }) => {
      const style = getComputedStyle(element, pseudo);
      return Object.fromEntries(keys.map((key) => [key, style[key]]));
    }, { keys: Object.keys(check.css), pseudo: check.pseudo ?? null });
    for (const [key, expected] of Object.entries(check.css)) {
      // normal/проценты не превращаются в произвольное число через parseFloat.
      const actual = numericStyles.has(key) ? (/^-?[\d.]+px$/.test(values[key]) || values[key] === '0' ? Number.parseFloat(values[key]) : null) : values[key];
      compare(`css.${key}`, actual, numericStyles.has(key) ? expected.value : expected, expected.tolerance ?? 1);
    }
  }
  if (check.loadedImages) {
    if (!await locator.count()) errors.push('изображения не найдены');
    for (const item of await locator.all()) {
      await item.scrollIntoViewIfNeeded();
      const loaded = await item.evaluate(async (element) => {
        if (!(element instanceof HTMLImageElement)) return false;
        try { await Promise.race([element.decode(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000))]); }
        catch { return false; }
        return element.complete && element.naturalWidth > 0 && element.naturalHeight > 0;
      });
      if (!loaded) errors.push('изображение не загружено');
    }
  }
  return { errors, measurements };
}
