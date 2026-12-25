import type { EventRuleDef, StartDef } from '@skelly/engine/content';
import { type ModIntake, type StartupContent, selectBundledMods } from '@skelly/engine/packs';
import {
  defaultViewRadiusM,
  type GameConfig,
  isReviewSite,
  makeConfig,
  requireStart,
  runStartId,
  siteDefaultStart,
} from '@skelly/engine/session';
import {
  AuthoredSite,
  BLOCK_SIZE,
  type BuildingOrigin,
  buildingFootprint,
  buildRunSite,
  type CityOrigin,
  CitySite,
  ComposedSiteRefusal,
  createTerrainEvaluator,
  footprint,
  type LootContext,
  type LootPointSource,
  layoutCartography,
  type PlacedActorSpawn,
  type PublicCartographicFeature,
  placementLootContext,
  type SiteComposition,
  sitePalette,
  TEMPLATE_BLOCK_SIZE,
  type TerrainEvaluator,
  terrainShapeOf,
  withCorpseStock,
} from '@skelly/engine/world';
import { type MapCover, mapCover } from './siteMapCover.ts';
import { projectedStock, type SiteMapStock, unavailableStock } from './siteMapStock.ts';
import type { SiteMapState } from './siteMapUrl.ts';

/** Ground beyond a drawn layout's bounds, so the site's blend into the seeded world shows. */
const OUTSIDE_MARGIN_METRES = 24;
/** Half the square drawn around a point when there is no layout to frame. */
const UNFRAMED_HALF_METRES = 128;

type BuiltLayout = AuthoredSite['layout'];
type Rect = ReturnType<typeof buildingFootprint>;

/** What placed a building, from the record of whoever placed it: the composer's or the city planner's. */
export type MapOrigin = BuildingOrigin | CityOrigin;

/** A building the map draws: what stands there and the ground it covers, in metres. */
interface SiteMapBuilding {
  /** The template or assembly id; a stress city's stacked building has its compiled `id×N`. */
  template: string;
  style?: string | undefined;
  /** Undefined for a layout nothing composed. */
  origin?: MapOrigin | undefined;
  rect: Rect;
}

/** A roaming group at its start, in metres: the range a layout draws its size from, or the size a city drew. */
interface SiteMapHorde {
  id: string;
  position: readonly [number, number, number];
  members?: number | readonly [number, number] | undefined;
}

/**
 * What the map draws of a built site: its bounds, its buildings, the roads and tracks it publishes, and the player's
 * start and roaming groups where it has them. A refused composed site has what was placed before the refusal and no
 * start to measure from.
 */
interface SiteMapLayout {
  bounds: Rect;
  /** In the order the site holds them, so an index names the same building to its composition and inspection. */
  buildings: readonly SiteMapBuilding[];
  cartography: readonly PublicCartographicFeature[];
  hordes?: readonly SiteMapHorde[] | undefined;
  player?: Pick<BuiltLayout['player'], 'position'>;
}

/** A composed site the game refuses: why, the refused ask, the rectangle it owns if any, and its last candidate. */
type SiteMapRefusal = ComposedSiteRefusal['refused'] & { message: string };

export interface SiteMapBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** What the map can ask the built site about its buildings, through the accessors the game itself uses. */
interface SiteMapInspection {
  cover?: MapCover | undefined;
  /** One layout building's loot context and points, as the game stocks them. */
  loot: (index: number) => { context: LootContext; points: readonly LootPointSource[] };
  actorSpawns: readonly PlacedActorSpawn[];
  /** The site's releases with their anchors resolved, authored and directed alike, as the session runs them. */
  eventRules: readonly EventRuleDef[];
}

export interface SiteMapModel {
  content: StartupContent;
  config: GameConfig;
  /** What the map draws of the site the game builds for this seed; undefined for a site with nothing to draw. */
  layout: SiteMapLayout | undefined;
  /** How the seed composed that layout; undefined for a site that is not composed. */
  composition: SiteComposition | undefined;
  /** Undefined for a site with no layout, or one the game refuses. */
  inspection: SiteMapInspection | undefined;
  /** What each building holds, read lazily; unavailable, with why, for a site the map cannot furnish. */
  stock: SiteMapStock;
  /** Set when the game refuses the composed site; the map then draws what was composed before the refusal. */
  refusal: SiteMapRefusal | undefined;
  /** The start the game link opens; undefined for a site no start stands on. */
  start: StartDef | undefined;
  terrain: TerrainEvaluator;
  /** Metre bounds, on whole blocks. */
  bounds: SiteMapBounds;
  /** Block-grid bounds, upper edges exclusive. */
  blocks: SiteMapBounds;
  width: number;
  height: number;
}

/** The model's raster grid: one cell per block, from the bounds' north-west corner. */
export const siteMapGrid = (model: Pick<SiteMapModel, 'bounds'>) => ({
  originX: model.bounds.minX,
  originZ: model.bounds.minZ,
  cellSize: BLOCK_SIZE,
});

/** The content the map's link selects, kept apart from the model so a new seed reuses it. */
export const siteMapContent = (intake: ModIntake, state: Pick<SiteMapState, 'mods' | 'startMod'>): StartupContent => {
  const selection = selectBundledMods(intake, state.mods, [], { startMod: state.startMod, debug: true });
  if (selection.issues.length > 0) {
    throw new Error(selection.issues.map(({ message }) => message).join('\n'));
  }
  return selection.content;
};

/**
 * The start the map shows: the run's start when it stands on the shown site, else the site's own default. The run's
 * start is the one the overlay names, else the start mod's, else the content's; a named start or a start mod fixes
 * the site, so naming another is refused rather than drawing a world the linked run never builds.
 */
const startOfSite = (
  content: StartupContent,
  state: Pick<SiteMapState, 'site' | 'start'>,
): { site: string; start: StartDef | undefined } => {
  const runStart = requireStart(content, state.start ?? runStartId(content), true);
  const site = state.site ?? runStart.site;
  if (!isReviewSite(site, content.registry, true)) {
    throw new Error(`The loaded content defines no site "${site}"`);
  }
  if (runStart.site !== site) {
    if (content.startModStart !== undefined) {
      throw new Error(`The start mod starts on site "${runStart.site}", not "${site}"`);
    }
    if (state.start !== undefined) {
      throw new Error(`The start "${runStart.id}" stands on site "${runStart.site}", not "${site}"`);
    }
  }
  return { site, start: runStart.site === site ? runStart : siteDefaultStart(content, site, true) };
};

const framedBounds = (layout: SiteMapLayout | undefined, state: SiteMapState): SiteMapBounds => {
  if (layout && !state.overlay) {
    return {
      minX: layout.bounds.x0 - OUTSIDE_MARGIN_METRES,
      maxX: layout.bounds.x1 + OUTSIDE_MARGIN_METRES,
      minZ: layout.bounds.z0 - OUTSIDE_MARGIN_METRES,
      maxZ: layout.bounds.z1 + OUTSIDE_MARGIN_METRES,
    };
  }
  const center = state.overlay?.center ?? { x: 0, z: 0 };
  return {
    minX: center.x - UNFRAMED_HALF_METRES,
    maxX: center.x + UNFRAMED_HALF_METRES,
    minZ: center.z - UNFRAMED_HALF_METRES,
    maxZ: center.z + UNFRAMED_HALF_METRES,
  };
};

/** A layout's buildings as the map draws them; every one a built layout holds names a template or assembly. */
const layoutBuildings = (
  registry: StartupContent['registry'],
  buildings: BuiltLayout['buildings'],
  origins: SiteComposition['buildings'] | undefined,
): SiteMapBuilding[] =>
  buildings.map((building, index) => ({
    template: building.template,
    style: building.style,
    origin: origins?.[index],
    rect: buildingFootprint(registry, building),
  }));

/**
 * The plan indexes of the placements the map draws, in the order it draws them: all but those below ground, which lie
 * beneath the others and show in the map's height slice. A drawn building's index names its plan placement only through
 * this list, since the plan's loot accessor counts the placements it filters out.
 */
const shownPlacements = (city: CitySite): number[] => {
  const underground = new Set(city.plan.underground.map(({ placement }) => placement));
  return city.placements.flatMap((placement, index) => (underground.has(placement) ? [] : [index]));
};

/** A city's footprints are those placements, its tracks the streets it publishes. */
const cityLayout = (city: CitySite, shown: readonly number[]): SiteMapLayout => {
  const metres = ({ x0, z0, x1, z1 }: Rect): Rect => ({
    x0: x0 * TEMPLATE_BLOCK_SIZE,
    z0: z0 * TEMPLATE_BLOCK_SIZE,
    x1: x1 * TEMPLATE_BLOCK_SIZE,
    z1: z1 * TEMPLATE_BLOCK_SIZE,
  });
  return {
    bounds: metres(city.bounds),
    buildings: shown.map((index) => {
      const placement = city.placements[index]!;
      const origin = city.plan.origins[index]!;
      const [width, depth] = footprint(placement);
      const [x, , z] = placement.origin;
      return {
        template: placement.template.id,
        style: 'style' in origin ? origin.style : undefined,
        origin,
        rect: metres({ x0: x, z0: z, x1: x + width, z1: z + depth }),
      };
    }),
    cartography: city.publicCartography,
    hordes: city.hordeSpawns.map(({ id, pos: [x, y, z], members }) => ({
      id,
      position: [x * TEMPLATE_BLOCK_SIZE, y * TEMPLATE_BLOCK_SIZE, z * TEMPLATE_BLOCK_SIZE],
      members,
    })),
    player: { position: city.spawn.pos },
  };
};

/** The city's accessors, addressed by the index of a drawn building. */
const cityInspection = (city: CitySite, shown: readonly number[]): SiteMapInspection => {
  const drawnAt = new Map(shown.map((placement, index) => [placement, index]));
  return {
    loot: (index) => ({
      context: placementLootContext(city.placements[shown[index]!]!),
      points: city.buildingLoot(shown[index]!),
    }),
    // A marker under an undrawn placement gets -1: still a marker spawn, on no drawn building's card.
    actorSpawns: city.actorSpawns.map(({ spawn, building }) => ({
      spawn,
      building: building === undefined ? undefined : (drawnAt.get(building) ?? -1),
    })),
    eventRules: [],
  };
};

/**
 * What the map draws of the built site. Each kind of site that has something to draw is read here alone, so another
 * kind adds its branch in one place.
 * @internal Exported for tests.
 */
export const drawnSite = (
  built: ReturnType<typeof buildRunSite> | ComposedSiteRefusal,
  registry: StartupContent['registry'],
): Pick<SiteMapModel, 'layout' | 'composition' | 'inspection' | 'refusal' | 'stock'> => {
  if (built instanceof ComposedSiteRefusal) {
    const { bounds, buildings, composition } = built.partial;
    return {
      layout: {
        bounds,
        buildings: layoutBuildings(registry, buildings, composition.buildings),
        cartography: layoutCartography(built.partial),
      },
      composition,
      inspection: undefined,
      refusal: { ...built.refused, message: built.message },
      stock: unavailableStock('The game refuses this site, so it furnishes nothing.'),
    };
  }
  if (built instanceof CitySite) {
    const shown = shownPlacements(built);
    return {
      layout: cityLayout(built, shown),
      composition: undefined,
      inspection: cityInspection(built, shown),
      refusal: undefined,
      stock: projectedStock(built, (index) =>
        withCorpseStock(registry, 'city', built.placements[shown[index]!]!, built.buildingLoot(shown[index]!)),
      ),
    };
  }
  if (built instanceof AuthoredSite) {
    const { bounds, buildings, hordes, player } = built.layout;
    return {
      layout: {
        bounds,
        buildings: layoutBuildings(registry, buildings, built.composition?.buildings),
        cartography: built.publicCartography,
        hordes,
        player: { position: player.position },
      },
      composition: built.composition,
      inspection: {
        loot: (index) => ({
          context: placementLootContext(built.placements[index]!),
          points: built.buildingLoot(index),
        }),
        cover: mapCover(built.layout, built.baselineCover),
        actorSpawns: built.actorSpawns,
        eventRules: built.eventRules,
      },
      refusal: undefined,
      stock: projectedStock(built, (index) =>
        withCorpseStock(registry, built.layout.id, built.placements[index]!, built.buildingLoot(index)),
      ),
    };
  }
  return {
    layout: undefined,
    composition: undefined,
    inspection: undefined,
    refusal: undefined,
    stock: unavailableStock('This kind of site has no placements to furnish.'),
  };
};

/**
 * The site the game builds, or the refusal of a composed site the game would refuse, so the map draws how far the
 * composer got; any other failure still stops the map. Why the game refuses while the map draws:
 * `docs/decisions/0010-composed-sites.md`, "Refused asks".
 */
const buildOrRefusal = (config: GameConfig, registry: StartupContent['registry']) => {
  try {
    return buildRunSite(config, registry);
  } catch (error) {
    if (error instanceof ComposedSiteRefusal) {
      return error;
    }
    throw error;
  }
};

/** What the map reads of the built site, without the ground and raster a drawing needs. */
export type SiteMapSite = Pick<
  SiteMapModel,
  'content' | 'config' | 'layout' | 'composition' | 'inspection' | 'refusal' | 'stock' | 'start'
>;

/** What building one seed's site reads of the map's state. */
export type SiteMapSiteRequest = Pick<SiteMapState, 'seed' | 'site' | 'start' | 'storeys' | 'density'>;

const builtSite = (content: StartupContent, state: SiteMapSiteRequest) => {
  const { registry } = content;
  const { site, start } = startOfSite(content, state);
  const config = makeConfig(state.seed, defaultViewRadiusM(content), content);
  Object.assign(config, {
    site,
    // As the game reads them from the start, unless the map's link overrides them.
    storeys: state.storeys ?? start?.storeys ?? 1,
    density: state.density ?? start?.density ?? null,
    debug: true,
    ...(start ? { startId: start.id } : {}),
  });
  const built = buildOrRefusal(config, registry);
  return { built, site: { content, config, start, ...drawnSite(built, registry) } satisfies SiteMapSite };
};

/**
 * Builds the site through the game's own path, as the map does, for a reader that draws nothing: the seed sweep. See
 * `docs/review-map.md`, "Summary across seeds".
 */
export const siteMapSite = (content: StartupContent, state: SiteMapSiteRequest): SiteMapSite =>
  builtSite(content, state).site;

/** Builds the site through the game's own path, so the map draws the layout the game builds for this seed. */
export const siteMapModel = (content: StartupContent, state: SiteMapState): SiteMapModel => {
  const { registry } = content;
  const { built, site } = builtSite(content, state);
  const { config, layout } = site;
  const terrain = createTerrainEvaluator({
    seed: config.seed,
    scale: config.scale,
    blocks: sitePalette(registry).terrain,
    shape: terrainShapeOf(registry),
    // A refused site has no terrain plan of its own, so its partial layout stands on the natural ground.
    site: (built instanceof ComposedSiteRefusal ? undefined : built?.terrain) ?? { kind: 'natural' },
    structures: [],
  });
  const requested = framedBounds(layout, state);
  const blocks = {
    minX: Math.floor(requested.minX / BLOCK_SIZE),
    maxX: Math.round(requested.maxX / BLOCK_SIZE),
    minZ: Math.floor(requested.minZ / BLOCK_SIZE),
    maxZ: Math.round(requested.maxZ / BLOCK_SIZE),
  };
  return {
    ...site,
    terrain,
    bounds: {
      minX: blocks.minX * BLOCK_SIZE,
      maxX: blocks.maxX * BLOCK_SIZE,
      minZ: blocks.minZ * BLOCK_SIZE,
      maxZ: blocks.maxZ * BLOCK_SIZE,
    },
    blocks,
    width: blocks.maxX - blocks.minX,
    height: blocks.maxZ - blocks.minZ,
  };
};
