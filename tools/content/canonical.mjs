// A TypeScript content module's output document as JSON text. Object keys are sorted by code point, as Jsonnet prints
// them, so an output's bytes do not depend on the order a module builds its objects in, and a migrated source writes
// the same output as the Jsonnet it replaces.

const SURROGATE = /[\uD800-\uDFFF]/;

/**
 * Orders strings by Unicode code point, as Jsonnet does. JavaScript's own comparison orders UTF-16 code units, which
 * puts a character past U+FFFF before one from U+E000 to U+FFFF.
 * @param {string} a @param {string} b
 */
export function byCodePoint(a, b) {
  if (SURROGATE.test(a) || SURROGATE.test(b)) {
    const left = Array.from(a, (character) => /** @type {number} */ (character.codePointAt(0)));
    const right = Array.from(b, (character) => /** @type {number} */ (character.codePointAt(0)));
    const differing = left.findIndex((point, index) => point !== right[index]);
    if (differing === -1) {
      return left.length === right.length ? 0 : -1;
    }
    const other = right[differing];
    return other === undefined || /** @type {number} */ (left[differing]) > other ? 1 : -1;
  }
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

/**
 * The value printed as JSON with object keys sorted. Throws on anything JSON cannot hold as written, rather than
 * letting `JSON.stringify` drop it or print it as null: an undefined field or array hole, a function, a non-finite
 * number, or an object that is not plain data. It prints each object itself, because a rebuilt object would enumerate
 * integer-like keys first and in numeric order, putting "2" before "10".
 * @param {unknown} value
 * @param {string} path where the value sits in the document, for the error
 * @param {string} indent the indent of the line the value starts on
 * @returns {string}
 */
function canonical(value, path, indent) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`${path} is ${value}, which JSON cannot hold`);
    }
    return JSON.stringify(value);
  }
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    const items = Array.from(value, (item, index) => `${inner}${canonical(item, `${path}[${index}]`, inner)}`);
    return items.length === 0 ? '[]' : `[\n${items.join(',\n')}\n${indent}]`;
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error(`${path} is not a plain object`);
    }
    const record = /** @type {Record<string, unknown>} */ (value);
    const fields = Object.keys(record)
      .sort(byCodePoint)
      .map((key) => `${inner}${JSON.stringify(key)}: ${canonical(record[key], `${path}.${key}`, inner)}`);
    return fields.length === 0 ? '{}' : `{\n${fields.join(',\n')}\n${indent}}`;
  }
  throw new Error(`${path} is ${typeof value}, which JSON cannot hold`);
}

/**
 * Printed expanded, as Jsonnet prints, because the formatter keeps an object on one line when its source had it on one.
 * @param {unknown} document
 */
export function documentText(document) {
  return canonical(document, 'output', '');
}
