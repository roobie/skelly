import type { RealSeconds } from '@skelly/engine/sim';

/** Real milliseconds from an arbitrary origin, as `performance.now` reads them. */
export type RealClock = () => number;

/**
 * Opens one frame's allowance of atomic loading work. The first item is always admitted, so a slow frame still
 * moves loading on; later items are admitted only while the frame's real time is unspent. A driver call cannot be
 * interrupted, so the item that crosses the budget finishes and the next waits for the next frame.
 */
export const frameAllowance = (budget: RealSeconds, now: RealClock): (() => boolean) => {
  const start = now();
  let admitted = false;
  return () => {
    const fits = !admitted || now() - start < budget * 1000;
    admitted = true;
    return fits;
  };
};
