// A TypeScript content module's output document as JSON text. Object keys are sorted by code point, as Jsonnet prints
// them, so an output's bytes do not depend on the order a module builds its objects in, and a migrated source writes
// the same output as the Jsonnet it replaces.

/** @param {string} a @param {string} b */
export function byCodePoint(a, b) {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

/**
 * The value with object keys sorted. Throws on anything JSON cannot hold as written, rather than letting
 * `JSON.stringify` drop it or print it as null: an undefined field, a function, a non-finite number, or an object that
 * is not plain data.
 * @param {unknown} value
 * @param {string} path where the value sits in the document, for the error
 * @returns {unknown}
 */
function canonical(value, path) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`${path} is ${value}, which JSON cannot hold`);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => canonical(item, `${path}[${index}]`));
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error(`${path} is not a plain object`);
    }
    const record = /** @type {Record<string, unknown>} */ (value);
    return Object.fromEntries(
      Object.keys(record)
        .sort(byCodePoint)
        .map((key) => [key, canonical(record[key], `${path}.${key}`)]),
    );
  }
  throw new Error(`${path} is ${typeof value}, which JSON cannot hold`);
}

/**
 * Printed expanded, as Jsonnet prints, because the formatter keeps an object on one line when its source had it on one.
 * @param {unknown} document
 */
export function documentText(document) {
  return JSON.stringify(canonical(document, 'output'), null, 2);
}
