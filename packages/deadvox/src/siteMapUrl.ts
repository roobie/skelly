import { bundledModIdsFromUrl, type StartModRequest, startModFromUrl } from '@skelly/engine/packs';
import type { SiteMapView } from '@skelly/presentation/siteMap';
import { type Need, parseNeed } from './siteMapSearch.ts';
import { mapWorldShape } from './siteMapWorld.ts';

const DEFAULT_SEED = 73;
const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;
const WHOLE_NUMBER = /^[-+]?\d+$/;

/** The layers a review can switch on over the footprints, in the order the URL and the panel list them. */
export const MAP_LAYERS = ['grid', 'rings', 'anchors', 'roaming', 'occupants', 'cover'] as const;
export type MapLayer = (typeof MAP_LAYERS)[number];

/** The known layers a `layers` value names, in their own order; unknown names are dropped. */
const readLayers = (value: string | null): MapLayer[] => {
  const named = new Set(value?.split(',') ?? []);
  return MAP_LAYERS.filter((layer) => named.has(layer));
};

/**
 * The most seeds one sweep composes, so a typo such as `1..1000000` is refused rather than quietly keeping the machine
 * busy for an hour.
 * @internal Exported for tests.
 */
export const SWEEP_MOST_SEEDS = 1000;

/** A seed sweep's range, both ends included. */
export interface SweepRange {
  from: number;
  to: number;
}

const SWEEP_RANGE = /^(.+)\.\.(.+)$/;

/** A `FROM..TO` range of whole seeds, or why it is refused: unreadable, reversed or longer than the cap. */
export const parseSweep = (text: string): SweepRange | { refused: string } => {
  const ends = SWEEP_RANGE.exec(text.trim());
  const from = ends && parseSeed(ends[1]!);
  const to = ends && parseSeed(ends[2]!);
  if (from === undefined || from === null || to === undefined || to === null) {
    return { refused: `"${text}" is not a range of whole seeds, FROM..TO` };
  }
  if (to < from) {
    return { refused: `The range ${from}..${to} runs backwards` };
  }
  if (to - from + 1 > SWEEP_MOST_SEEDS) {
    return { refused: `The range ${from}..${to} holds more than ${SWEEP_MOST_SEEDS} seeds` };
  }
  return { from, to };
};

/** Where the debug game's overlay map centres and marks the player; absent on the standalone page. */
interface SiteMapOverlay {
  center: { x: number; z: number };
  player: { x: number; z: number; yaw: number };
}

/** Everything the map shows, read from its own query so a link reproduces the view. */
export interface SiteMapState {
  seed: number;
  /** Absent: the site the run's start stands on. */
  site: string | undefined;
  /** The run's start, which the overlay names; absent: the start the content selects. */
  start: string | undefined;
  view: SiteMapView;
  /** The layers switched on; absent from the URL, none. */
  layers: MapLayer[];
  /** The seed sweep the link runs, or why its range is refused; absent from the URL, none. */
  sweep: SweepRange | { refused: string } | undefined;
  /** The requirements the link authors, each as its repeated `need` value reads, or why it is refused. */
  needs: (Need | { refused: string })[];
  mods: string[];
  startMod: StartModRequest | undefined;
  /** Overrides the start's; absent keeps it. */
  storeys: number | undefined;
  /** Overrides the start's; absent keeps it. */
  density: number | undefined;
  overlay: SiteMapOverlay | undefined;
}

/** A typed seed is a whole 32-bit number, the range a run's seed takes; anything else is refused. */
export const parseSeed = (text: string): number | undefined => {
  const trimmed = text.trim();
  if (!WHOLE_NUMBER.test(trimmed)) {
    return undefined;
  }
  const value = Number(trimmed);
  return value >= INT32_MIN && value <= INT32_MAX ? value : undefined;
};

export const readSiteMapUrl = (params: URLSearchParams): SiteMapState => {
  const rawSeed = Number(params.get('seed') ?? DEFAULT_SEED);
  const overlay = params.get('overlay') === '1';
  return {
    seed: Number.isFinite(rawSeed) ? rawSeed | 0 : DEFAULT_SEED,
    site: params.get('site') ?? undefined,
    start: params.get('start') ?? undefined,
    view: params.get('view') === 'satellite' ? 'satellite' : 'topographic',
    layers: readLayers(params.get('layers')),
    sweep: params.has('sweep') ? parseSweep(params.get('sweep')!) : undefined,
    needs: params.getAll('need').map(parseNeed),
    mods: bundledModIdsFromUrl(params),
    startMod: startModFromUrl(params),
    ...mapWorldShape(params),
    overlay: overlay
      ? {
          center: { x: Number(params.get('centerX')), z: Number(params.get('centerZ')) },
          player: {
            x: Number(params.get('playerX')),
            z: Number(params.get('playerZ')),
            yaw: Number(params.get('playerYaw')),
          },
        }
      : undefined,
  };
};

/** The map's link with only what changed rewritten, so the content selection and world shape stay as linked. */
export const siteMapHref = (
  href: string,
  change: Partial<Pick<SiteMapState, 'seed' | 'view' | 'layers'>> & {
    site?: string | undefined;
    sweep?: SweepRange | undefined;
  },
): string => {
  const url = new URL(href);
  if (change.seed !== undefined) {
    url.searchParams.set('seed', String(change.seed));
  }
  if (change.view !== undefined) {
    url.searchParams.set('view', change.view);
  }
  if (change.layers !== undefined) {
    const layers = MAP_LAYERS.filter((layer) => change.layers!.includes(layer));
    if (layers.length === 0) {
      url.searchParams.delete('layers');
    } else {
      url.searchParams.set('layers', layers.join(','));
    }
  }
  if ('sweep' in change) {
    if (change.sweep === undefined) {
      url.searchParams.delete('sweep');
    } else {
      url.searchParams.set('sweep', `${change.sweep.from}..${change.sweep.to}`);
    }
  }
  if ('site' in change) {
    if (change.site === undefined) {
      url.searchParams.delete('site');
    } else {
      url.searchParams.set('site', change.site);
    }
  }
  return url.href;
};
