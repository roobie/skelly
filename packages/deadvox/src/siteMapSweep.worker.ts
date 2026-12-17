// Composes a seed sweep's seeds off the main thread: one seed per message, each through the same content selection
// and site build the map page uses. Why: `docs/review-map.md`, "Summary across seeds".

import type { StartupContent } from '@skelly/engine/packs';
import { productModIntake } from './product/mods.ts';
import { siteMapContent, siteMapSite } from './siteMapModel.ts';
import { type SweepRecord, sweepSeed } from './siteMapSweep.ts';
import type { SiteMapState } from './siteMapUrl.ts';

/** What a sweep's seeds share: the map's content selection and the site, start and world shape it builds. */
export type SweepRequest = Pick<SiteMapState, 'site' | 'start' | 'mods' | 'startMod' | 'storeys' | 'density'>;

export type ToSweepWorker = { type: 'init'; request: SweepRequest } | { type: 'seed'; seed: number };
export type FromSweepWorker =
  | { type: 'loaded' }
  | { type: 'ready' }
  | { type: 'init-failed'; message: string }
  | { type: 'seed'; record: SweepRecord };

let selected: { content: StartupContent; request: SweepRequest } | undefined;

const reply = (message: FromSweepWorker) => postMessage(message);

globalThis.onmessage = ({ data: message }: { data: ToSweepWorker }) => {
  if (message.type === 'init') {
    try {
      selected = { content: siteMapContent(productModIntake, message.request), request: message.request };
    } catch (error) {
      // biome-ignore lint/suspicious/noConsole: the page receives only the message; the worker's console keeps the stack.
      console.error(error);
      reply({ type: 'init-failed', message: error instanceof Error ? error.message : String(error) });
      return;
    }
    reply({ type: 'ready' });
    return;
  }
  const { content, request } = selected!;
  const { seed } = message;
  reply({ type: 'seed', record: sweepSeed(seed, () => siteMapSite(content, { ...request, seed })) });
};

// The page loads the next worker once this one's imports are in; selecting content happens after, off the page's queue.
reply({ type: 'loaded' });
