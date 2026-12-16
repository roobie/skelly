// Runs a seed sweep on a small pool of workers, feeding each one seed at a time so a slow seed holds up no batch. Why
// a stop terminates the workers: `docs/review-map.md`, "Summary across seeds".

import { workerPoolSize } from '@skelly/presentation/workers';
import type { SweepRecord } from './siteMapSweep.ts';
import type { FromSweepWorker, SweepRequest, ToSweepWorker } from './siteMapSweep.worker.ts';
import type { SweepRange } from './siteMapUrl.ts';

/** Each worker holds its own copy of the selected content, so the pool stays small. */
const MOST_WORKERS = 4;

type SweepState = 'running' | 'done' | 'stopped' | 'failed';

export interface SweepProgress {
  state: SweepState;
  /** Seeds asked for. */
  total: number;
  /** In the order they finished. */
  records: readonly SweepRecord[];
  /** Why a failed sweep failed. */
  message?: string;
}

export interface SweepRun {
  /** Stops at once, keeping the records already in. */
  stop: () => void;
}

/**
 * Sweeps the range's seeds, reporting each record as it arrives and the end, whatever ends it. The `known` records are
 * seeds the page has already read, so no worker builds them again.
 */
export const runSweep = (
  request: SweepRequest,
  { from, to }: SweepRange,
  report: (progress: SweepProgress) => void,
  known: readonly SweepRecord[] = [],
): SweepRun => {
  const total = to - from + 1;
  const records: SweepRecord[] = [...known];
  const workers: Worker[] = [];
  const unbuilt: number[] = [];
  for (let seed = from; seed <= to; seed++) {
    if (!known.some((record) => record.seed === seed)) {
      unbuilt.push(seed);
    }
  }
  let state: SweepState = 'running';
  const end = (ended: Exclude<SweepState, 'running'>, message?: string) => {
    if (state !== 'running') {
      return;
    }
    state = ended;
    // A seed composes synchronously, so no message could interrupt one; terminating is immediate.
    for (const worker of workers) {
      worker.terminate();
    }
    report({ state, total, records, ...(message === undefined ? {} : { message }) });
  };
  const feed = (worker: Worker) => {
    const seed = unbuilt.shift();
    if (seed !== undefined) {
      worker.postMessage({ type: 'seed', seed } satisfies ToSweepWorker);
    }
  };
  const count = Math.min(workerPoolSize(MOST_WORKERS), unbuilt.length);
  const startWorker = () => {
    if (workers.length >= count) {
      return;
    }
    const worker = new Worker(new URL('./siteMapSweep.worker.ts', import.meta.url), { type: 'module' });
    workers.push(worker);
    worker.onmessage = ({ data }: MessageEvent<FromSweepWorker>) => {
      if (state !== 'running') {
        return;
      }
      if (data.type === 'init-failed') {
        end('failed', data.message);
        return;
      }
      if (data.type === 'loaded') {
        // Fetching the content graph in parallel exhausted the development server's connections, so each worker waits
        // for its predecessor's imports; selecting content, the longer part, then overlaps.
        startWorker();
        return;
      }
      if (data.type === 'ready') {
        feed(worker);
        return;
      }
      records.push(data.record);
      if (records.length === total) {
        end('done');
        return;
      }
      report({ state, total, records });
      feed(worker);
    };
    worker.onerror = (event) => end('failed', event.message || 'The seed sweep worker failed to load');
    worker.postMessage({ type: 'init', request } satisfies ToSweepWorker);
  };
  if (count === 0) {
    end('done');
  } else {
    startWorker();
    report({ state, total, records });
  }
  return { stop: () => end('stopped') };
};
