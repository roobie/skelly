import type { PlacedActorSpawn } from './authoredSite.ts';
import type { CityPlan } from './cityPlan.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { type LootContext, type LootPointSource, type LootSpawnPoint, lootPointsByColumn } from './loot.ts';
import { cityLotWays } from './lotApproach.ts';
import { PlacementColumns } from './placementColumns.ts';
import type { PublicCartographicFeature } from './publicCartography.ts';
import type { Scale } from './scale.ts';
import { TEMPLATE_BLOCK_SIZE } from './settlementSpawns.ts';
import { type ActorSpawn, type FurnitureSpawn, type HordeSpawn, lootSourcesOf, type Rect, type Site } from './site.ts';
import { siteGenerationOf, sitePalette } from './sitePalette.ts';
import { type Placement, placedVehicles } from './templates.ts';
import { type SiteTerrainPlan, terrainPlacements } from './terrainPlan.ts';

export class CitySite implements Site {
  readonly terrain: SiteTerrainPlan;
  readonly seed: number;
  readonly registry: Registry;
  readonly plan: CityPlan;
  readonly spawn: Site['spawn'];
  readonly vehicles: NonNullable<Site['vehicles']>;
  readonly publicCartography: readonly PublicCartographicFeature[];
  /** A scenario site supplies population source resolution for event-created hordes. */
  readonly outfitMixAt?: Site['outfitMixAt'];
  private readonly paving: number;
  private readonly lootColumns: ReadonlyMap<string, readonly LootSpawnPoint[]>;
  private readonly columns: PlacementColumns;

  constructor(seed: number, registry: Registry, scale: Scale, plan: CityPlan) {
    if (scale.blockSize !== TEMPLATE_BLOCK_SIZE) {
      throw new Error(`the city's templates need ${TEMPLATE_BLOCK_SIZE} m blocks`);
    }
    this.seed = seed;
    this.registry = registry;
    this.plan = plan;
    this.paving = sitePalette(registry).paving;
    this.vehicles = plan.placements.flatMap(placedVehicles);
    this.terrain = {
      kind: 'city',
      data: {
        grid: {
          street: plan.grid.street,
          blockX: plan.grid.blockX,
          blockZ: plan.grid.blockZ,
          pad: plan.grid.pad,
          rows: plan.grid.rows,
          blend: plan.grid.blend,
          ...(plan.grid.paving !== undefined && { paving: plan.grid.paving }),
          ...(plan.grid.flatSurroundings !== undefined && { flatSurroundings: plan.grid.flatSurroundings }),
        },
        bounds: plan.bounds,
        core: plan.core,
        floor: plan.floor,
        // The city's flat lots meet its streets on one floor, so only its trails draw; see `cityLotWays`.
        ways: cityLotWays(registry, plan),
      },
      paving: this.paving,
      structures: plan.structures,
      placements: terrainPlacements(plan.placements),
    };
    this.lootColumns = lootPointsByColumn(plan.placements.flatMap((_, index) => this.buildingLoot(index)));
    this.columns = new PlacementColumns(plan.placements, [...this.lootColumns.values()].flat());
    this.spawn = { pos: plan.spawn.map((value) => value * scale.blockSize) as Vec3, yaw: -Math.PI / 2 };
    const paved = plan.grid.paving ?? [
      ...Array.from({ length: plan.grid.blocksX * 2 + 1 }, (_, i) => ({
        x0: (i - plan.grid.blocksX) * (plan.grid.street + plan.grid.blockX),
        x1: (i - plan.grid.blocksX) * (plan.grid.street + plan.grid.blockX) + plan.grid.street,
        z0: plan.core.z0,
        z1: plan.core.z1,
      })),
      ...Array.from({ length: plan.grid.blocksZ * 2 + 1 }, (_, i) => ({
        x0: plan.core.x0,
        x1: plan.core.x1,
        z0: (i - plan.grid.blocksZ) * (plan.grid.street + plan.grid.blockZ),
        z1: (i - plan.grid.blocksZ) * (plan.grid.street + plan.grid.blockZ) + plan.grid.street,
      })),
    ];
    const { paving } = siteGenerationOf(registry).palette;
    this.publicCartography = paved.map(({ x0, x1, z0, z1 }) => ({
      kind: 'road',
      surface: paving,
      bounds: {
        x0: x0 * scale.blockSize,
        x1: x1 * scale.blockSize,
        z0: z0 * scale.blockSize,
        z1: z1 * scale.blockSize,
      },
    }));
  }

  get authoredPlacements(): readonly Placement[] {
    return this.plan.composition ? this.placements : [];
  }

  get placements() {
    return this.plan.placements;
  }

  /** The loot points of one placement, as `AuthoredSite`'s `buildingLoot` gives them. */
  buildingLoot(index: number, context?: LootContext): LootPointSource[] {
    const placement = this.plan.placements[index]!;
    return lootSourcesOf(
      this.registry,
      'city',
      context === undefined ? placement : { ...placement, lootContext: context },
      this.plan.composition?.lootSources.find((source) => source.placement === placement)?.fixedLoot,
    );
  }
  get bounds() {
    return this.plan.bounds;
  }
  get floor() {
    return this.plan.floor;
  }

  supplySourcesIn(area: Rect) {
    return this.columns.supplySourcesIn(area);
  }

  lootPointsIn(cx: number, cz: number): readonly LootSpawnPoint[] {
    return this.lootColumns.get(`${cx},${cz}`) ?? [];
  }

  furnitureIn(cx: number, cz: number): FurnitureSpawn[] {
    return this.columns.furnitureIn(this, [cx, cz], this.lootPointsIn(cx, cz));
  }

  /**
   * Every actor the site starts with, as `actorsIn` hands them to the game, with the placement whose marker stood it.
   * A city with no population starts with none.
   */
  get actorSpawns(): readonly PlacedActorSpawn[] {
    return [];
  }

  /** Every horde the site starts with, as `hordesIn` hands them to the game. */
  get hordeSpawns(): readonly HordeSpawn[] {
    return [];
  }

  actorsIn(_cx: number, _cz: number): ActorSpawn[] {
    return [];
  }
}
