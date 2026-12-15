// Jsonnet orders strings by code point, and JavaScript's default sort by UTF-16 code unit; the two differ past the
// Basic Multilingual Plane, so a library that sorts as Jsonnet does sorts with these.

const byCodePoint = (a: string, b: string): number => {
  const left = [...a];
  const right = [...b];
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const difference = (left[index]?.codePointAt(0) ?? 0) - (right[index]?.codePointAt(0) ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return left.length - right.length;
};

/** Jsonnet's `std.sort` of strings. */
export const sorted = (values: readonly string[]): string[] => values.toSorted(byCodePoint);

/** Jsonnet's `std.set` of strings, and `std.uniq(std.sort(...))`: sorted, each value once. */
export const sortedSet = (values: readonly string[]): string[] => [...new Set(values)].sort(byCodePoint);
