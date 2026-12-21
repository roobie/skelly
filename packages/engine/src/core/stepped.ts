/** Work cut into short steps, each yield a place to stop until a later frame. */
export type Stepped<T> = Generator<void, T>;

/** Runs stepped work to its end at once. */
export const runStepped = <T>(work: Stepped<T>): T => {
  for (;;) {
    const { done, value } = work.next();
    if (done) {
      return value;
    }
  }
};

interface Held<K, V> {
  has: (key: K) => boolean;
  get: (key: K) => V | undefined;
  set: (key: K, value: V) => unknown;
}

/**
 * Makes a value once and keeps it in `held`. It stops before making anything, so a first step tells whether the value
 * is at hand without starting its work, and looks again afterwards, since other work may have made it meanwhile.
 */
export const steppedOnce = function* <K, V>(held: Held<K, V>, key: K, make: () => Stepped<V>): Stepped<V> {
  if (!held.has(key)) {
    yield;
    if (!held.has(key)) {
      held.set(key, yield* make());
    }
  }
  return held.get(key) as V;
};
