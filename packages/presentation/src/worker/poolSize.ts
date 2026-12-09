/**
 * How many module workers a pool runs, at most `most`: one per physical core but one, which the main thread keeps.
 * hardwareConcurrency counts hyperthreads, so it is halved.
 */
export const workerPoolSize = (most: number): number =>
  Math.max(1, Math.min(most, Math.floor((navigator.hardwareConcurrency || 2) / 2) - 1));
