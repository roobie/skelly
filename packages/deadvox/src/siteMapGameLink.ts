import type { StartDef } from '@skelly/engine/content';
import { writeHash } from './hashState.ts';
import { linkStartMod } from './product/page.ts';

export interface DebugGameSite {
  /** The start the map shows the site from. */
  start: StartDef;
  seed: number;
}

/**
 * The debug game the map's "Open a fresh debug game here" link opens at a map point. The game sits beside the map page,
 * so the link resolves against the page rather than the origin. It keeps the map's own content selection, `mods` and a
 * named `start-mod`, so the game builds the world the map drew; without a start mod it carries the shown start as one.
 * The seed, debug switch and start point go in the hash, as the game reads them.
 */
export const debugGameHref = (pageHref: string, game: DebugGameSite, at: { x: number; z: number }): string => {
  const page = new URL(pageHref);
  const url = new URL('./', page);
  const mods = page.searchParams.get('mods');
  if (mods !== null) {
    url.searchParams.set('mods', mods);
  }
  url.searchParams.set(
    'start-mod',
    page.searchParams.get('start-mod') ?? linkStartMod('link.site-map', { ...game.start, id: 'site_map_start' }),
  );
  url.hash = writeHash({ debug: true, seed: game.seed, at: [at.x, at.z] });
  return url.href;
};
