// Tiled is build-time only. This Site consumes validated layout JSON and existing ASCII templates.
import { blocks, buildingFootprint } from './authoredPlacement.ts';
import { LOT_APRON_M } from './authoredTerrain.mjs';
import { createAuthoredGround } from './authoredTerrainEvaluator.ts';
import { createBaselineCover } from './baselineCover.ts';
import { claimed, claimedId } from './capabilities.ts';
import { ColumnIndex, ownerColumn } from './columnIndex.ts';
import { turnedPlanRect } from './composeCompound.ts';
import type { SiteComposition } from './composeLayout.ts';
import type { Registry } from './content.ts';
import { type Vec3, yawFromBearing } from './coords.ts';
import { type LootContext, type LootPointSource, type LootSpawnPoint, lootPointsByColumn } from './loot.ts';
import { PlacementColumns } from './placementColumns.ts';
import { placementKeyLoot } from './placementLoot.ts';
import { populationOutfitMix } from './populationOutfits.ts';
import { type PublicCartographicFeature, publicTracks } from './publicCartography.ts';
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
  type Site,
} from './site.ts';
import { layoutGround, layoutPieces } from './siteGround.ts';
import { sitePalette } from './sitePalette.ts';
import { type Placement, placedSpawns } from './templates.ts';
import { type SiteTerrainPlan, terrainPlacements } from './terrainPlan.ts';
import { type TreePlacement, vegetationPlacements } from './vegetation.ts';

// Temporary #2369 look only. Metres in the unturned gate-south plan; the vehicle park keeps its own hard floor.
const previewHardstanding = (registry: Registry, composition: SiteComposition) => {
  const { rect, turn } = composition.compounds.find(({ ask }) => ask === 'military_complex')!;
  const surface = registry.blockIds.get(registry.roadProfiles.get('holdout_paved_road')!.surface)!;
  const plan = [
    [45, 66, 51, 94],
    [33, 48, 63, 66],
    [45, 44.5, 51, 48],
    [24, 54, 33, 58],
    [63, 53, 72, 57],
    [33, 33, 39, 48],
    [20.5, 28, 39, 33],
    [20.5, 6, 24, 28],
    [29, 2, 35, 6],
    [39, 14.5, 42, 28],
    [42, 19.5, 58, 25],
    [17, 33, 23, 41],
    [11, 37, 17, 41],
  ] as const;
  const rects = plan.map(([x0, z0, x1, z1]) => {
    const r = turnedPlanRect([96, 96], turn, { x0, z0, x1, z1 });
    return { x0: rect.x0 + r.x0, z0: rect.z0 + r.z0, x1: rect.x0 + r.x1, z1: rect.z0 + r.z1 };
  });
  return { rects, surface };
};

/** One starting actor and the placement whose spawn marker put it there; none for a layout's own actors. */
export interface PlacedActorSpawn {
  readonly spawn: ActorSpawn;
  readonly building: number | undefined;
}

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
  readonly showroom: ShowroomDef | undefined;
  readonly catalogue: ShowroomCatalogue | undefined;
  /** The showroom's authored props, oldest first. */
  readonly slots: readonly ShowroomProp[];

  readonly eventRules: readonly import('./schema/scenarios.ts').EventRuleDef[];
  /** How a composed site's seed placed its layout, so a review tool labels what the game built; none for an authored
   * layout. */
  readonly composition: SiteComposition | undefined;

  // biome-ignore lint/complexity/useMaxParams: Resolved event rules and the composition are runtime metadata, not authored layout fields.
  constructor(
    seed: number,
    registry: Registry,
    scale: Scale,
    layout: SiteLayoutDef,
    options: {
      eventRules?: readonly import('./schema/scenarios.ts').EventRuleDef[];
      composition?: SiteComposition;
      previewHardstanding?: boolean;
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
    this.vehicles = layout.vehicles ?? [];
    const pieces = layoutPieces(registry, seed, layout);
    const { catalogue } = pieces;
    this.placements = [...pieces.buildings, ...(pieces.slots ? [pieces.slots] : [])];
    const groundData = layoutGround(registry, seed, layout, pieces);
    const { protectedOutlines, spawnPoints } = groundData;
    this.publicCartography = publicTracks(layout.tracks);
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
    const candidates = vegetationPlacements({
      seed,
      registry,
      scale,
      area,
      density: baseline.densityAt,
      shapeMix: baseline.treeMixAt,
      ground: (x, z) => height(x, z, layout.ground / s),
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
    });
    const trees = candidates.filter((tree) => {
      const centreX = ((tree.bounds.x0 + tree.bounds.x1) / 2) * s;
      const centreZ = ((tree.bounds.z0 + tree.bounds.z1) / 2) * s;
      const radius = (Math.hypot(tree.bounds.x1 - tree.bounds.x0, tree.bounds.z1 - tree.bounds.z0) * s) / 2;
      // The trails a building declares keep the roads' tree clearance, so no tree stands on a way.
      return !ground.nearTrack(centreX, centreZ, radius);
    });
    this.terrainTrees = trees;
    const { leafLitter: litter, terrain } = sitePalette(registry);
    this.terrain = {
      kind: 'authored',
      ground: groundData,
      cover,
      data: {
        catalogue: catalogue?.terrain,
        trees,
        litter,
        sand: terrain.sand,
        ...(options.previewHardstanding && { preview: previewHardstanding(registry, options.composition!) }),
      },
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
    this.hordes = new ColumnIndex<HordeSpawn>(
      (layout.hordes ?? []).map(({ id, position, releaseTarget, members }) => {
        const pos = blocks(position);
        const outfitMix = this.outfitMixAt(pos);
        return {
          id: `${layout.id}_${id}`,
          type: claimedId(registry.actors, 'settlementHorde'),
          pos,
          ...(outfitMix === undefined ? {} : { outfitMix }),
          releaseTarget: releaseTarget && blocks(releaseTarget),
          members: Rng.stream(seed, `authored-horde:${layout.id}:${id}`).int(
            ...((members ?? HORDE_MEMBERS) as [number, number]),
          ),
        };
      }),
      ({ pos }) => ownerColumn(pos),
    );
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
