// Jobs that last only while their hand's use is held, such as a plug or a pour into a generator.

import type { HandlingQueue, JobParams } from '../core/handling.ts';
import type { HandSide } from '../core/inventory.ts';

export const handParam = (params: JobParams): HandSide => {
  if (params.hand !== 'left' && params.hand !== 'right') {
    throw new Error('Invalid held job hand');
  }
  return params.hand;
};

/** Cancels, with nothing changed, each held job of `types` that `kept` no longer allows. */
export const releaseHeldJobs = (
  queue: HandlingQueue,
  types: readonly string[],
  kept: (hand: HandSide, params: JobParams) => boolean,
): void => {
  for (const job of [...queue.jobs]) {
    if (
      job.kind === 'action' &&
      types.includes(job.jobType) &&
      job.params.held === true &&
      !kept(handParam(job.params), job.params)
    ) {
      queue.cancelJob(job);
    }
  }
};
