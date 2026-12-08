import { bundledModIdsFromUrl, type StartModRequest, startModFromUrl } from '@skelly/engine/packs';
import type { SiteMapView } from '@skelly/presentation/siteMap';
import { mapWorldShape } from './siteMapWorld.ts';

const DEFAULT_SEED = 73;
const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;
const WHOLE_NUMBER = /^[-+]?\d+$/;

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
  change: Partial<Pick<SiteMapState, 'seed' | 'view'>> & { site?: string | undefined },
): string => {
  const url = new URL(href);
  if (change.seed !== undefined) {
    url.searchParams.set('seed', String(change.seed));
  }
  if (change.view !== undefined) {
    url.searchParams.set('view', change.view);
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
