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

/** Sweeps the range's seeds, reporting each record as it arrives and the end, whatever ends it. */
export const runSweep = (
  request: SweepRequest,
  { from, to }: SweepRange,
  report: (progress: SweepProgress) => void,
): SweepRun => {
  const total = to - from + 1;
  const records: SweepRecord[] = [];
  const workers: Worker[] = [];
  let next = from;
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
    if (next <= to) {
      worker.postMessage({ type: 'seed', seed: next } satisfies ToSweepWorker);
      next += 1;
    }
  };
  const count = Math.min(workerPoolSize(MOST_WORKERS), total);
  const startWorker = () => {
    if (workers.length >= count || next > to) {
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
      if (data.type === 'ready') {
        feed(worker);
        startWorker();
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
  startWorker();
  report({ state, total, records });
  return { stop: () => end('stopped') };
};
