// Jsonnet prints object fields sorted by code point, so a TypeScript twin's output is compared, and printed, the same
// way: the twins build objects in authoring order, and only the sorted form is comparable byte for byte.

/** @param {string} a @param {string} b */
export function byCodePoint(a, b) {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

/** @param {unknown} value @returns {unknown} */
export function sortKeys(value) {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort(byCodePoint)
      .map((key) => [key, sortKeys(/** @type {Record<string, unknown>} */ (value)[key])]),
  );
}
