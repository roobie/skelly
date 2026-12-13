import type { Vec3 } from './coords.ts';
import type { Rect } from './site.ts';

interface Population {
  defaultOutfitMix?: string | undefined;
  areas: readonly { bounds: Rect; bottom: number; top: number; outfitMix: string }[];
}

type PlacedPopulationSource = Rect & { outfitMix?: string | undefined };

/** Resolves the one mix an actor keeps after it appears. */
export const populationOutfitMix = (
  position: Vec3,
  population: Population | undefined,
  placedSources: readonly PlacedPopulationSource[],
  explicit?: string | undefined,
): string | undefined => {
  if (explicit !== undefined) {
    return explicit;
  }
  const [x, y, z] = position;
  const placed = placedSources.find(
    (source) => source.outfitMix !== undefined && source.x0 <= x && x < source.x1 && source.z0 <= z && z < source.z1,
  );
  if (placed?.outfitMix !== undefined) {
    return placed.outfitMix;
  }
  const area = population?.areas.find(
    ({ bounds, bottom, top }) =>
      bounds.x0 <= x && x < bounds.x1 && bounds.z0 <= z && z < bounds.z1 && bottom <= y && y < top,
  );
  return area?.outfitMix ?? population?.defaultOutfitMix;
};
