// Tiled is build-time only. This Site consumes validated layout JSON and existing ASCII templates.
import { blocks, buildingFootprint } from './authoredPlacement.ts';
import { LOT_APRON_M } from './authoredTerrain.mjs';
import { createAuthoredGround } from './authoredTerrainEvaluator.ts';
import { createBaselineCover } from './baselineCover.ts';
import { claimed, claimedId } from './capabilities.ts';
import { ColumnIndex, ownerColumn } from './columnIndex.ts';
import type { SiteComposition } from './composeLayout.ts';
import { compoundIndex } from './composeLayout.ts';
import type { Registry } from './content.ts';
import { type Vec3, yawFromBearing } from './coords.ts';
import { createCoverMix } from './coverMix.ts';
import { type LootContext, type LootPointSource, type LootSpawnPoint, lootPointsByColumn } from './loot.ts';
import { PlacementColumns } from './placementColumns.ts';
import { placementKeyLoot } from './placementLoot.ts';
import { populationOutfitMix } from './populationOutfits.ts';
import { layoutCartography, type PublicCartographicFeature } from './publicCartography.ts';
import { Rng } from './random.ts';
import type { Scale } from './scale.ts';
import type { SiteLayoutDef } from './schema.ts';
import { HORDE_MEMBERS, TEMPLATE_BLOCK_SIZE } from './settlementSpawns.ts';
import {
  focusPose,
  propCentre,
  type ShowroomCatalogue,
  type ShowroomDef,
  type ShowroomProp,
  slotProps,
  yawToward,
} from './showroom.ts';
import {
  type ActorSpawn,
  grow,
  type HordeSpawn,
  lootSourcesOf,
  type PlaytestMarks,
  type Rect,
  rectsOverlap,
  type Site,
} from './site.ts';
import { layoutGround, layoutPieces } from './siteGround.ts';
import { siteGenerationOf, sitePalette } from './sitePalette.ts';
import { type Placement, placedSpawns, placedVehicles } from './templates.ts';
import { type SiteTerrainPlan, terrainPlacements } from './terrainPlan.ts';
import { knobPlacements, type Placed, type TreePlacement, vegetationPlacements } from './vegetation.ts';

/** One starting actor and the placement whose spawn marker put it there; none for a layout's own actors. */
export interface PlacedActorSpawn {
  readonly spawn: ActorSpawn;
  readonly building: number | undefined;
}

/**
 * The rock knobs of the classes that declare them, thinning from the class's depth like its mosaic and keeping clear of
 * what trees keep clear of. Knobs stand on the seed's own ground, which they only add to, so nothing placed reads them.
 */
const standKnobs = ({
  baseline,
  mixSurfaces,
  ...placed
}: Omit<Parameters<typeof knobPlacements>[0], 'chance' | 'shapeMix'> & {
  baseline: ReturnType<typeof createBaselineCover>;
  mixSurfaces: ReadonlyMap<string, number>;
}) => {
  const { vegetation } = siteGenerationOf(placed.registry);
  const mix = createCoverMix({
    seed: placed.seed,
    vegetation,
    classAt: baseline.classAt,
    blockOf: (surface) => mixSurfaces.get(surface)!,
  });
  const knobsAt = (x: number, z: number) => {
    const id = baseline.classAt(x, z);
    return id === undefined ? undefined : { id, ...vegetation.regionProfiles[id]?.knobs };
  };
  return knobPlacements({
    ...placed,
    chance: (x, z) => {
      const here = knobsAt(x, z);
      return here?.density !== undefined && baseline.clearAt(x, z) ? here.density * mix.depthAt(here.id, x, z) : 0;
    },
    shapeMix: (x, z) => knobsAt(x, z)?.shapes ?? [],
  });
};

/**
 * Whether a knob can stand where jitter put it. The scatter chose its cell from the cell's centre, so this reads the
 * final footprint: every column it occupies must lie in a class that declares knobs, be clear of what cover leaves
 * alone (shore sand, steps, ways), and be bare of trees, which stamp first. Where the ground slopes, the lowest block
 * of each column must reach down to it, so no knob hangs above a drop.
 */
export const knobStands = ({
  knob,
  scale,
  ground,
  heightAt,
  baseline,
  profiles,
  trees,
}: {
  knob: Placed<string>;
  scale: Scale;
  ground: {
    sandy: (x: number, z: number) => boolean;
    stepTop: (x: number, z: number) => number | undefined;
    trackAt: (x: number, z: number) => unknown;
  };
  heightAt: (x: number, z: number) => number;
  baseline: Pick<ReturnType<typeof createBaselineCover>, 'classAt' | 'clearAt'>;
  profiles: Readonly<Record<string, { readonly knobs?: unknown } | undefined>>;
  trees: readonly Placed<string>[];
}): boolean => {
  if (trees.some((tree) => rectsOverlap(tree.bounds, knob.bounds))) {
    return false;
  }
  const lowest = new Map<string, number>();
  for (const { min, max } of knob.boxes) {
    const [x0, bottom, z0] = min;
    const [x1, , z1] = max;
    for (let x = x0; x < x1; x++) {
      for (let z = z0; z < z1; z++) {
        const key = `${x},${z}`;
        lowest.set(key, Math.min(lowest.get(key) ?? bottom, bottom));
      }
    }
  }
  return [...lowest].every(([key, bottom]) => {
    const [x, z] = key.split(',').map(Number) as [number, number];
    const [xm, zm] = [(x + 0.5) * scale.blockSize, (z + 0.5) * scale.blockSize];
    const id = baseline.classAt(xm, zm);
    return (
      id !== undefined &&
      profiles[id]?.knobs !== undefined &&
      baseline.clearAt(xm, zm) &&
      !ground.sandy(x, z) &&
      ground.stepTop(x, z) === undefined &&
      !ground.trackAt(x, z) &&
      bottom <= heightAt(x, z) + 1
    );
  });
};

export class AuthoredSite implements Site {
  readonly spawn: Site['spawn'];
  readonly vehicles: NonNullable<Site['vehicles']>;
  readonly terrain: SiteTerrainPlan;
  readonly placements: readonly Placement[];
  readonly publicCartography: readonly PublicCartographicFeature[];
  readonly outfitMixAt: NonNullable<Site['outfitMixAt']>;
  get authoredPlacements(): readonly Placement[] {
    return this.placements;
  }
  get trees(): readonly TreePlacement[] {
    return this.terrainTrees;
  }
  /** Who stands on the site at the start, each with the building whose marker placed it, if one did. */
  private readonly spawns: readonly PlacedActorSpawn[];
  private readonly actors: ColumnIndex<ActorSpawn>;
  private readonly hordes: ColumnIndex<HordeSpawn>;
  /** Every horde the site starts with, as `hordesIn` hands them to the game. */
  readonly hordeSpawns: readonly HordeSpawn[];
  private readonly terrainTrees: readonly TreePlacement[];
  private readonly lootColumns: ReadonlyMap<string, readonly LootSpawnPoint[]>;
  private readonly columns: PlacementColumns;
  readonly playtestMarks: PlaytestMarks;
  readonly practiceExitMark?: string;
  readonly guidance?: import('./schema/guidance.ts').GuidanceDef | undefined;
  readonly seed: number;
  readonly registry: Registry;
  /** The authored or composed layout the site was built from, so a review tool draws what the game built. */
  readonly layout: SiteLayoutDef;
  readonly baselineCover: Pick<ReturnType<typeof createBaselineCover>, 'classAt' | 'inspectAt'>;
  readonly showroom: ShowroomDef | undefined;
  readonly catalogue: ShowroomCatalogue | undefined;
  /** The showroom's authored props, oldest first. */
  readonly slots: readonly ShowroomProp[];

  readonly eventRules: readonly import('./schema/scenarios.ts').EventRuleDef[];
  /** How a composed site's seed placed its layout, so a review tool labels what the game built; none for an authored
   * layout. */
  readonly composition: SiteComposition | undefined;
  readonly compoundChild = (ask: string, child: string): Placement | undefined =>
    this.composition ? this.placements[compoundIndex(this.composition.buildings, ask, child)] : undefined;

  // biome-ignore lint/complexity/useMaxParams: Resolved event rules and the composition are runtime metadata, not authored layout fields.
  constructor(
    seed: number,
    registry: Registry,
    scale: Scale,
    layout: SiteLayoutDef,
    options: {
      eventRules?: readonly import('./schema/scenarios.ts').EventRuleDef[];
      composition?: SiteComposition;
    } = {},
  ) {
    this.eventRules = options.eventRules ?? [];
    this.composition = options.composition;
    this.seed = seed;
    this.registry = registry;
    this.layout = layout;
    if (scale.blockSize !== TEMPLATE_BLOCK_SIZE) {
      throw new Error('Authored ASCII sites require 0.5 m blocks');
    }
    const s = scale.blockSize;
    const tuning = claimed(registry.siteGeneration, 'authoredSite');
    if (!tuning) {
      throw new Error('Missing authored site generation tuning');
    }
    const rectBlocks = (rect: Rect): Rect => ({ x0: rect.x0 / s, x1: rect.x1 / s, z0: rect.z0 / s, z1: rect.z1 / s });
    const area = rectBlocks(layout.bounds);
    const pieces = layoutPieces(registry, seed, layout);
    const { catalogue } = pieces;
    this.placements = [...pieces.buildings, ...(pieces.slots ? [pieces.slots] : [])];
    this.vehicles = [...(layout.vehicles ?? []), ...this.placements.flatMap(placedVehicles)];
    const groundData = layoutGround(registry, seed, layout, pieces);
    const { protectedOutlines, spawnPoints } = groundData;
    this.publicCartography = layoutCartography(layout);
    this.lootColumns = lootPointsByColumn(this.placements.flatMap((_, i) => this.buildingLoot(i)));
    this.columns = new PlacementColumns(this.placements, [...this.lootColumns.values()].flat());
    this.playtestMarks = {
      beats: (layout.beats ?? []).map((beat) => ({ id: beat.id, area: rectBlocks(beat.area) })),
      keyLoot: placementKeyLoot(
        this.placements.map((placement, index) => ({
          placement,
          fixedLoot: layout.buildings[index]?.fixedLoot,
        })),
      ),
    };
    this.guidance = layout.guidance;
    if (layout.practice) {
      this.practiceExitMark = layout.practice.exitMark;
    }
    const { showroom } = layout;
    this.showroom = showroom;
    this.catalogue = catalogue;
    this.slots = showroom ? slotProps(registry, showroom) : [];
    const newest = this.slots.at(-1);
    this.spawn = {
      pos: [...layout.player.position],
      yaw: newest ? yawToward(layout.player.position, propCentre(newest)) : yawFromBearing(layout.player.bearing),
    };
    const ground = createAuthoredGround(groundData);
    const { height } = ground;
    const player = blocks(layout.player.position);
    const reserved = [
      ...(catalogue ? [catalogue.rect] : []),
      ...groundData.lots.map((lot) => grow(rectBlocks(lot.rect), LOT_APRON_M / s)),
      ...(layout.yards ?? []).map(rectBlocks),
      { x0: player[0] - 3 / s, x1: player[0] + 3 / s, z0: player[2] - 3 / s, z1: player[2] + 3 / s },
    ];
    const cover = { regions: layout.woodlands, rules: layout.cover, vegetation: tuning.vegetation };
    const baseline = createBaselineCover({ ...cover, ground });
    this.baselineCover = { classAt: baseline.classAt, inspectAt: baseline.inspectAt };
    const placed = {
      seed,
      registry,
      scale,
      area,
      ground: (x: number, z: number) => height(x, z, layout.ground / s),
      reserved: [
        ...reserved,
        ...protectedOutlines.map((rect) => grow(rectBlocks(rect), tuning.vegetation.obstacleMarginMetres / s)),
        ...spawnPoints.map(([x, z]) => {
          const cellX = Math.floor(x! / s);
          const cellZ = Math.floor(z! / s);
          return grow(
            { x0: cellX, x1: cellX + 1, z0: cellZ, z1: cellZ + 1 },
            tuning.vegetation.obstacleMarginMetres / s,
          );
        }),
      ],
    };
    // Paving and the trails a building declares keep the roads' tree clearance, so no tree or knob stands on them.
    const offSurfaced = (item: { readonly bounds: Rect }): boolean => {
      const { bounds } = item;
      const centreX = ((bounds.x0 + bounds.x1) / 2) * s;
      const centreZ = ((bounds.z0 + bounds.z1) / 2) * s;
      const radius = (Math.hypot(bounds.x1 - bounds.x0, bounds.z1 - bounds.z0) * s) / 2;
      return !ground.nearSurfaced(centreX, centreZ, radius);
    };
    const trees = vegetationPlacements({
      ...placed,
      density: baseline.densityAt,
      shapeMix: baseline.treeMixAt,
    }).filter(offSurfaced);
    this.terrainTrees = trees;
    const profiles = tuning.vegetation.regionProfiles;
    const surfaceBlock = (surface: string): number => registry.blockIds.get(surface)!;
    const mixSurfaces = new Map(
      Object.values(profiles).flatMap(({ mix }) =>
        mix
          ? [...mix.layers.map(({ surface }) => surface), mix.fallback].map(
              (name) => [name, surfaceBlock(name)] as const,
            )
          : [],
      ),
    );
    const knobs = layout.knobs
      ? standKnobs({ ...placed, baseline, mixSurfaces })
          .filter(offSurfaced)
          .filter((knob) => knobStands({ knob, scale, ground, heightAt: placed.ground, baseline, profiles, trees }))
      : [];
    const { leafLitter: litter, terrain } = sitePalette(registry);
    this.terrain = {
      kind: 'authored',
      ground: groundData,
      cover: {
        ...cover,
        surfaces: new Map(
          Object.entries(profiles).flatMap(([id, { surface }]) =>
            surface === undefined ? [] : [[id, surfaceBlock(surface)] as const],
          ),
        ),
        mixSurfaces,
      },
      data: { catalogue: catalogue?.terrain, trees, knobs, litter, sand: terrain.sand },
      placements: terrainPlacements(this.placements),
    };
    const populationSources = layout.buildings.map((building) => ({
      ...rectBlocks(buildingFootprint(registry, building)),
      outfitMix: building.outfitMix,
    }));
    const population = layout.population && {
      ...layout.population,
      areas: layout.population.areas.map(({ bounds, bottom, top, ...sourceArea }) => ({
        ...sourceArea,
        bounds: rectBlocks(bounds),
        bottom: bottom / s,
        top: top / s,
      })),
    };
    this.outfitMixAt = (position, explicitMix) =>
      populationOutfitMix(position, population, populationSources, explicitMix);
    const markers = (
      layout.authoredMarkers === false
        ? []
        : this.placements.flatMap((placement, building) =>
            placedSpawns(placement).map((marker) => ({ marker, building })),
          )
    ).map(({ marker, building }) => ({
      type: marker.actor,
      ...(marker.outfitMix === undefined ? {} : { outfitMix: marker.outfitMix }),
      pos: marker.pos,
      chance: marker.chance,
      ...(marker.window ? { window: marker.window } : {}),
      building,
    }));
    const explicit = layout.actors.map((spawn) => ({
      ...spawn,
      pos: blocks(spawn.position),
      chance: spawn.chance ?? 1,
      ...(spawn.window ? { window: spawn.window } : {}),
    }));
    this.spawns = [...markers, ...explicit]
      .filter((spawn, i) => Rng.stream(seed, `layout:${layout.id}:spawn:${i}`).chance(spawn.chance))
      .map((spawn) => {
        const outfitMix = this.outfitMixAt(spawn.pos, spawn.outfitMix);
        return {
          spawn: {
            type: spawn.type,
            ...(outfitMix === undefined ? {} : { outfitMix }),
            pos: spawn.pos,
            ...(spawn.window ? { window: spawn.window } : {}),
          },
          building: 'building' in spawn ? spawn.building : undefined,
        };
      });
    this.actors = new ColumnIndex(
      this.spawns.map(({ spawn }) => spawn),
      ({ pos }) => ownerColumn(pos),
    );
    this.hordeSpawns = (layout.hordes ?? []).map(({ id, type, position, releaseTarget, members }) => {
      const pos = blocks(position);
      const outfitMix = this.outfitMixAt(pos);
      return {
        id: `${layout.id}_${id}`,
        type: type ?? claimedId(registry.actors, 'settlementHorde'),
        pos,
        ...(outfitMix === undefined ? {} : { outfitMix }),
        releaseTarget: releaseTarget && blocks(releaseTarget),
        members: Rng.stream(seed, `authored-horde:${layout.id}:${id}`).int(
          ...((members ?? HORDE_MEMBERS) as [number, number]),
        ),
      };
    });
    this.hordes = new ColumnIndex(this.hordeSpawns, ({ pos }) => ownerColumn(pos));
  }

  /** The actors the site starts with, after their chance rolls, as `actorsIn` hands them to the game. */
  get actorSpawns(): readonly PlacedActorSpawn[] {
    return this.spawns;
  }

  /**
   * The loot points of one placement, as the game stocks them; given a context, as they would stand had the placement
   * started from it, so a review tool can set what the site hands down beside what the template declares.
   */
  buildingLoot(index: number, context?: LootContext): LootPointSource[] {
    const { registry, layout } = this;
    const placement = this.placements[index]!;
    const sources = lootSourcesOf(
      registry,
      layout.id,
      context === undefined ? placement : { ...placement, lootContext: context },
      layout.buildings[index]?.fixedLoot,
    );
    return layout.demo ? sources.map((source) => ({ ...source, fixture: true as const })) : sources;
  }

  focus(furniture: string): Site['spawn'] | undefined {
    const pose =
      this.showroom &&
      (focusPose(this.slots, furniture, this.showroom.focusDistance) ??
        (this.catalogue && focusPose(this.catalogue.props, furniture, this.showroom.focusDistance)));
    return pose && { pos: [...pose.pos], yaw: pose.yaw };
  }

  supplySourcesIn(area: Rect) {
    return [...this.columns.supplySourcesIn(area), ...(this.catalogue?.supplySourcesIn(area) ?? [])];
  }

  lootPointsIn(cx: number, cz: number): readonly LootSpawnPoint[] {
    return this.lootColumns.get(`${cx},${cz}`) ?? [];
  }

  furnitureIn(cx: number, cz: number) {
    return [
      ...this.columns.furnitureIn(this, [cx, cz], this.lootPointsIn(cx, cz)),
      ...(this.catalogue?.furnitureIn(cx, cz) ?? []),
    ];
  }
  actorsIn(cx: number, cz: number): ActorSpawn[] {
    return [...this.actors.in(cx, cz)];
  }
  hordesIn(cx: number, cz: number): HordeSpawn[] {
    return this.hordes.in(cx, cz).map((horde) => ({ ...horde, pos: [...horde.pos] as Vec3 }));
  }
}
