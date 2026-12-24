// The ground a site layout builds, from one place: the site builds it, and composition reads it before the site
// exists, so a composed anchor stands on the ground the player will meet.
import { buildingFootprint, layoutBuildingSite, parkedLots, placementOf } from './authoredPlacement.ts';
import { lotOf } from './authoredTerrain.mjs';
import type { AuthoredGroundData } from './authoredTerrainEvaluator.ts';
import { claimed } from './capabilities.ts';
import type { Registry } from './content.ts';
import { layoutApproaches } from './lotApproach.ts';
import type { SiteLayoutDef } from './schema.ts';
import { TEMPLATE_BLOCK_SIZE } from './settlementSpawns.ts';
import { loadedCatalogue, type ShowroomCatalogue, slotPlacement } from './showroom.ts';
import { type Placement, placedSpawns } from './templates.ts';
import { parkedOutline } from './vehicleProjection.ts';

/** What a layout places, compiled once for its ground and for whoever reads the placements beside it. */
export interface LayoutPieces {
  /** One per layout building, in its order. */
  readonly buildings: readonly Placement[];
  /** The showroom's slot props, when the layout has a showroom. */
  readonly slots: Placement | undefined;
  readonly catalogue: ShowroomCatalogue | undefined;
}

export const layoutPieces = (registry: Registry, seed: number, layout: SiteLayoutDef): LayoutPieces => ({
  buildings: layout.buildings.map((building, i) =>
    placementOf(registry, building, layout.lootContext, layoutBuildingSite(seed, layout, i)),
  ),
  slots: slotPlacement(registry, layout),
  catalogue: layout.showroom?.catalogue ? loadedCatalogue(registry, layout.showroom.catalogue) : undefined,
});

/**
 * The inputs of a layout's ground: its buildings' lots, its parked vehicles' lots, its tracks and the trails and steps
 * its buildings declare, and every spawn the ground flattens around (the player, explicit actors, hordes and placed
 * markers). A parked vehicle holds level ground that no noise moves, so it rests where it is parked, and the site
 * keeps trees off that lot's apron, so it can drive away.
 */
export const layoutGround = (
  registry: Registry,
  seed: number,
  layout: SiteLayoutDef,
  pieces: LayoutPieces,
): AuthoredGroundData => {
  const tuning = claimed(registry.siteGeneration, 'authoredSite');
  if (!tuning) {
    throw new Error('Missing authored site generation tuning');
  }
  const s = TEMPLATE_BLOCK_SIZE;
  const footprints = layout.buildings.map((building) => buildingFootprint(registry, building));
  const vehicles = layout.vehicles ?? [];
  const ways = layoutApproaches(registry, layout, pieces.buildings);
  const placements = [...pieces.buildings, ...(pieces.slots ? [pieces.slots] : [])];
  return {
    blockSize: s,
    seed,
    topography: tuning.topography,
    protectedOutlines: [...footprints, ...vehicles.map((vehicle) => parkedOutline(registry, vehicle))],
    layout: {
      bounds: layout.bounds,
      ground: layout.ground,
      terrain: layout.terrain,
      water: layout.water,
      yards: layout.yards,
    },
    spawnPoints: [
      [layout.player.position[0], layout.player.position[2]],
      ...layout.actors.map((spawn): [number, number] => [spawn.position[0], spawn.position[2]]),
      ...(layout.hordes ?? []).map((horde): [number, number] => [horde.position[0], horde.position[2]]),
      ...placements.flatMap(placedSpawns).map((marker): [number, number] => [marker.pos[0] * s, marker.pos[2] * s]),
    ],
    lots: [
      ...layout.buildings.map((building, i) => lotOf(building, footprints[i]!)),
      ...parkedLots(registry, vehicles, footprints),
    ],
    catalogue: pieces.catalogue?.terrain,
    // A declared trail is one more track, so the terrain path that draws roads draws it; a steps way shapes the
    // ground beside the lots. Both come from the buildings' own access, placed with the buildings.
    tracks: [...layout.tracks, ...ways.trails].map((track) => ({
      points: track.points,
      width: track.width,
      surface: registry.blockIds.get(track.surface),
    })),
    paving: (layout.paving ?? []).map(({ rect, surface }) => ({ rect, surface: registry.blockIds.get(surface) })),
    approaches: ways.steps.map(({ surface, ...step }) => ({ ...step, surface: registry.blockIds.get(surface) })),
  };
};
