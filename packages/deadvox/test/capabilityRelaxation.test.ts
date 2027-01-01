// Gate D (Plan v7): runtime-to-abstract inclusion proofs across all 37 required cases.
// Every fixture builds a schema- and reference-validated registry via `buildRegistry` + `requiredContentIssues`,
// runs real runtime actions in one character's lifetime, and checks inclusion directly on `ClosureResult`.

import {
  authoringReuse,
  buildRegistry,
  type ContentSource,
  parsedFiles,
  type Registry,
  requiredContentIssues,
} from '@skelly/engine/content';
import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import { bookReadingHooks } from '@skelly/engine/internal/core/bookReading.ts';
import { CanonicalTerrain, installColumn } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { composeLayout } from '@skelly/engine/internal/core/composeLayout.ts';
import { batteryEnergy, CONSUMABLE_SLOT, consumableCharge } from '@skelly/engine/internal/core/consumable.ts';
import { swapConsumable } from '@skelly/engine/internal/core/consumableSlot.ts';
import { toChunk } from '@skelly/engine/internal/core/coords.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { craftActionHooks } from '@skelly/engine/internal/core/craftWork.ts';
import { ONE_RAT } from '@skelly/engine/internal/core/exactLinear.ts';
import { Fire } from '@skelly/engine/internal/core/fire.ts';
import { LIGHT_MOUNT_SLOT } from '@skelly/engine/internal/core/firearmFitting.ts';
import { housingPartHosts } from '@skelly/engine/internal/core/housingPartJob.ts';
import { repairCeiling } from '@skelly/engine/internal/core/items.ts';
import { registerLayoutVehicles, resolveSiteVehicles } from '@skelly/engine/internal/core/layoutVehicles.ts';
import { drainLight, toggleLight } from '@skelly/engine/internal/core/lights.ts';
import { ATTRIBUTE_AVERAGE } from '@skelly/engine/internal/core/modifiers.ts';
import { partHostsBySite } from '@skelly/engine/internal/core/partService.ts';
import { createWorldBounds, mergeWorldBounds } from '@skelly/engine/internal/core/reachability/bounds.ts';
import { type ClosureResult, computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { itemStock } from '@skelly/engine/internal/core/reachability/contract.ts';
import { addStartKitBounds } from '@skelly/engine/internal/core/reachability/lootBounds.ts';
import {
  buildWorldClosureInput,
  foldSiteBounds,
  resolveStartBlockAtCell,
} from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { type RubbleClearing, standingRubble, worldRubbleClearing } from '@skelly/engine/internal/core/rubble.ts';
import { ScenarioCitySite } from '@skelly/engine/internal/core/scenarioCity.ts';
import type { StartDef } from '@skelly/engine/internal/core/schema/starts.ts';
import type { Site } from '@skelly/engine/internal/core/site.ts';
import { placementPower, type SitePower } from '@skelly/engine/internal/core/sitePower.ts';
import { applyStartKit, applyStartState, startSkills } from '@skelly/engine/internal/core/startState.ts';
import { footprint, type Placement } from '@skelly/engine/internal/core/templates.ts';
import { gamePerHour, gameSeconds, realSeconds, simSeconds, simTimestamp } from '@skelly/engine/internal/core/time.ts';
import { batteriesOf, energyHeld } from '@skelly/engine/internal/core/vehicleBattery.ts';
import { fillerBounds, vehicleFillers } from '@skelly/engine/internal/core/vehicleFillers.ts';
import { fuelHeld, tanksFor } from '@skelly/engine/internal/core/vehicleFuel.ts';
import type {
  MotionStepRequest,
  MovingBuild,
  VehicleMotionPort,
  Velocity,
} from '@skelly/engine/internal/core/vehicleMotionPort.ts';
import { vehicleOpeningPlan } from '@skelly/engine/internal/core/vehicleOpening.ts';
import { vehiclePartHosts } from '@skelly/engine/internal/core/vehiclePartJob.ts';
import { VehicleParts } from '@skelly/engine/internal/core/vehicleParts.ts';
import type { BodyPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { playerWearHooks } from '@skelly/engine/internal/core/wear.ts';
import type { DriveKeys } from '@skelly/engine/internal/game/driverControls.ts';
import { FirearmAttachmentHandling } from '@skelly/engine/internal/game/firearmAttachmentHandling.ts';
import { planRealFrame } from '@skelly/engine/internal/game/frameDriver.js';
import { unarmedMeleeWeapon } from '@skelly/engine/internal/game/melee.ts';
import { createPourJobs } from '@skelly/engine/internal/game/pourJobs.ts';
import { selectPrimaryAction } from '@skelly/engine/internal/game/primaryAction.ts';
import { CraftCommands, HandlingQueue, Inventory, type Item } from '@skelly/engine/inventory';
import { admitPacks, selectFolderClosure } from '@skelly/engine/packs';
import { createSession, IDLE } from '@skelly/engine/session';
import { Body, bindReach, Character } from '@skelly/engine/sim';
import { BlockEntities, CHUNK, Chunk, makeScale, type Vec3, World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { PRODUCT_ENTRY_PACK } from '../src/product/packSelection.ts';
import { readAvailablePacks } from '../tools/readBundledPacks.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { noTerrain } from './fixtures/noTerrain.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { fixtureTerrain, terrainFor } from './fixtures/terrain.ts';
import { ownDoorway } from './seatDoorwaySupport.ts';
import { BODY_TUNING_FIXTURE, Simulation } from './simulationFixture.ts';

const POUR = { incrementMicrolitres: 500, microlitresPerSimSecond: 5000 } as const;

const baseAdmitted = admitPacks(selectFolderClosure([PRODUCT_ENTRY_PACK], readAvailablePacks('.'), []));
if (baseAdmitted.issues.length > 0) {
  throw new Error(`Failed to admit base product packs: ${JSON.stringify(baseAdmitted.issues)}`);
}
const baseSources: readonly ContentSource[] = baseAdmitted.sources;
// Each fixture supplies its own site and start, so the shipped layouts, scenarios and starts are left out: they would
// be validated again for every fixture that adds an item. Scenario fixtures still clone raw entries from
// `baseSources`.
const fixtureBaseSources: readonly ContentSource[] = baseSources.map(({ source, data }) => {
  const { layouts, scenarios, starts, ...rows } = data as Record<string, unknown>;
  return { source, data: rows };
});
const sharedParsed = parsedFiles();
const sharedReuse = authoringReuse();
const baseBuild = buildRegistry(fixtureBaseSources, { parsed: sharedParsed, reuse: sharedReuse });
if (baseBuild.issues.length > 0) {
  throw new Error(`Failed to build base registry: ${JSON.stringify(baseBuild.issues)}`);
}
const sampleBaseRegistry = baseBuild.registry;
const sampleFurniture = sampleBaseRegistry.furniture.values().next().value!;
const sampleLiquid = sampleBaseRegistry.liquids.values().next().value!;
const sampleRecipeCategory = sampleBaseRegistry.recipeCategories.keys().next().value!;
const topConditionBandWord = claimed(sampleBaseRegistry.inventory, 'player')!.conditionBands.at(-1)!.word;
const craftingSkillId = claimed(sampleBaseRegistry.skills, 'crafting')!.id;
const meleeSkillId = claimed(sampleBaseRegistry.skills, 'meleeCombat')!.id;
const defaultAttributes = Object.fromEntries(
  [...sampleBaseRegistry.attributes.keys()].map((id) => [id, ATTRIBUTE_AVERAGE]),
);

const findRawEntry = <T extends Record<string, unknown>>(section: string, pred: (entry: T) => boolean): T => {
  for (const src of baseSources) {
    const entries = (src.data as Record<string, unknown>)[section];
    if (!Array.isArray(entries)) {
      continue;
    }
    const found = entries.find((entry) => entry && typeof entry === 'object' && pred(entry as T));
    if (found) {
      return structuredClone(found as T);
    }
  }
  throw new Error(`Missing raw base entry in section "${section}"`);
};

const rawProgression = findRawEntry<Record<string, unknown>>('skillProgression', (e) => e.capability === 'progression');
const rawCraftingSkill = findRawEntry<Record<string, unknown>>('skills', (e) => e.id === craftingSkillId);
const rawMeleeSkill = findRawEntry<Record<string, unknown>>('skills', (e) => e.id === meleeSkillId);
const rawHatchback = findRawEntry<Record<string, unknown>>('vehicleBlueprints', (e) => e.id === 'hatchback');
const rawHatchbackShell = findRawEntry<Record<string, unknown>>('items', (e) => e.id === 'hatchback_shell');
const rawHatchbackTank = findRawEntry<Record<string, unknown>>('items', (e) => e.id === 'hatchback_fuel_tank');
const rawHatchbackEngine = findRawEntry<Record<string, unknown>>('items', (e) => e.id === 'hatchback_engine');
const rawCarBattery = findRawEntry<Record<string, unknown>>('items', (e) => e.id === 'car_battery');
const rawBlockMat = findRawEntry<Record<string, unknown>>('blockMaterials', () => true);
const rawSolidBlock = findRawEntry<Record<string, unknown>>(
  'blocks',
  (e) => e.drops !== undefined && e.footsteps !== undefined && e.loadPath === undefined,
);
const rawLongGun = findRawEntry<Record<string, unknown>>(
  'items',
  (e) => e.firearm !== undefined && e.twoHanded === true,
);
const rawEntranceTemplateId = findRawEntry<Record<string, unknown>>('templates', (e) => e.access !== undefined)
  .id as string;
const rawCityScenario = findRawEntry<Record<string, unknown>>('scenarios', (e) => e.kind === 'assembledCity');
const rawComposedScenario = findRawEntry<Record<string, unknown>>('scenarios', (e) => e.kind === 'composedSite');

const makeLayoutJson = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  bounds: { x0: -16, x1: 32, z0: -16, z1: 32 },
  ground: 1,
  lootContext: { tier: 'Tier1', usage: ['Residential'] },
  player: { position: [2, 1.5, 2], bearing: 0 },
  buildings: [],
  actors: [],
  hordes: [],
  terrain: [],
  tracks: [],
  woodlands: [],
  ...extra,
});

const makeStartJson = (overrides: Record<string, unknown> = {}) => ({
  id: 'fx_start',
  site: 'fx_layout',
  debugOnly: true,
  kit: [],
  wounds: [],
  skills: {},
  recipes: [],
  attributes: defaultAttributes,
  reentry: {
    id: 'fx_reentry',
    kit: [],
    wounds: [],
    skills: {},
    recipes: [],
    attributes: defaultAttributes,
    blockedSpawnRadiusMetres: 4,
    spawnAttemptsPerFrame: 8,
  },
  ...overrides,
});

const makeTemplateJson = (
  id: string,
  palette: Record<string, unknown>,
  layers: string[][],
  extra: Record<string, unknown> = {},
) => ({
  id,
  lootContext: { tier: 'Tier1', usage: ['Residential'] },
  size: [layers[0]![0]!.length, layers.length, layers[0]!.length],
  palette: { '.': 'air', ...palette },
  layers,
  ...extra,
});

const makeItemJson = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  workInProgress: false,
  name: id,
  category: 'material',
  weight: 1,
  size: [1, 1],
  ...extra,
});

const makeRecipeJson = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  category: sampleRecipeCategory,
  tags: [],
  searchTerms: [],
  result: { item: 'fx_out', count: 1 },
  timeGameMinutes: 1,
  skills: {},
  qualities: {},
  components: [],
  ...extra,
});

const makeFurnitureJson = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  size: [1, 1, 1],
  color: sampleFurniture.color,
  massKg: 10,
  material: sampleFurniture.material,
  breach: { minimumStrength: 1, durability: 20 },
  ...extra,
});

const makeLiquidJson = (id: string) => ({
  id,
  name: id,
  densityGramsPerMillilitre: sampleLiquid.densityGramsPerMillilitre,
});

const buildValidated = (
  data: Record<string, unknown>,
  startId = 'fx_start',
): { readonly registry: Registry; readonly start: StartDef } => {
  const { registry, issues } = buildRegistry([...fixtureBaseSources, { source: 'relaxation-fixture.json', data }], {
    parsed: sharedParsed,
    reuse: sharedReuse,
  });
  const reqIssues = requiredContentIssues(registry);
  if (issues.length > 0 || reqIssues.length > 0) {
    throw new Error(`Invalid fixture registry: ${JSON.stringify([...issues, ...reqIssues])}`);
  }
  const start = registry.starts.get(startId);
  if (!start) {
    throw new Error(`Missing start "${startId}"`);
  }
  return { registry, start };
};

/** Computes the internal capability closure for a validated start (without going through the public API). */
const closureForStart = (registry: Registry, start: StartDef): ClosureResult => {
  const bounds = createWorldBounds();
  const folded = foldSiteBounds(registry, start.site, { includeStartPlacement: start.placement });
  mergeWorldBounds(bounds, folded.bounds, 'add');
  addStartKitBounds({ registry }, bounds, start, resolveStartBlockAtCell(registry, start));
  const input = buildWorldClosureInput({
    registry,
    bounds,
    defaultOutfitMixes: folded.defaultOutfitMixes,
    startingSkills: startSkills(registry.skills, start),
    startingKnownRecipes: new Set(start.recipes),
    startAttributes: start.attributes,
  });
  return computeClosure(input);
};

/** Builds a lightweight live Character + Inventory + CraftCommands + Simulation harness from a validated start. */
const createCraftHarness = (
  registry: Registry,
  start: StartDef,
  opts: {
    readonly entities?: BlockEntities;
    readonly power?: SitePower;
    readonly rubble?: RubbleClearing;
    readonly clearRubble?: (cell: Readonly<Vec3>, epoch: number) => string | undefined;
    readonly position?: Vec3;
    readonly sim?: Simulation;
  } = {},
) => {
  let inventory!: Inventory;
  const character = new Character(registry, {
    handedness: 'right',
    modifierSource: () => inventory.itemModifiers(),
  });
  if (start.attributes) {
    character.initializeAttributes(start.attributes);
  }
  character.initializeProgression(startSkills(registry.skills, start), start.recipes);
  inventory = new Inventory(registry, undefined, opts.entities, character);
  if (opts.rubble) {
    inventory.rubble = opts.rubble;
  }
  if (opts.power) {
    const { power } = opts;
    inventory.machineRefusal = (entity) => power.machineRefusal(entity);
  }
  const position: Vec3 = opts.position ?? [0, 0, 0];
  const sim = opts.sim ?? new Simulation({ seed: 1, clock: BASE_CLOCK });
  applyStartKit(inventory, start, sim.calendar);
  const queue = new HandlingQueue(inventory);
  const reach = bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory,
    position,
    blockSize: 0.5,
    clock: sim.clock,
  });
  const hooks = craftActionHooks(inventory, character, reach, {
    feet: () => position,
    calendar: () => sim.calendar,
    parts: partHostsBySite({
      slot: housingPartHosts(inventory),
      vehicle: vehiclePartHosts(inventory, (req) => inventory.vehicleTransfer(req)),
    }),
    ...(opts.clearRubble ? { rubble: { clear: opts.clearRubble } } : {}),
  });
  sim.actions.craft = hooks;
  const commands = new CraftCommands({ inventory, character, sim, queue, reach });
  const finishWork = (work?: Item): string | undefined => {
    const active = work ?? inventory.hands.right ?? inventory.hands.left;
    if (!active?.work) {
      return 'missing work item';
    }
    const refusal = hooks.validate(active.uid);
    if (refusal) {
      sim.actions.stop();
      return typeof refusal === 'string' ? refusal : refusal.reason;
    }
    hooks.finish(active.uid);
    sim.actions.stop();
    return undefined;
  };
  const runCraft = (recipeId: string): string | undefined => {
    const started = commands.start(recipeId);
    if (started) {
      return typeof started === 'string' ? started : started.key;
    }
    return finishWork();
  };
  const moveTo = (next: Readonly<Vec3>): void => {
    position[0] = next[0];
    position[1] = next[1];
    position[2] = next[2];
  };
  return { character, inventory, queue, sim, reach, commands, hooks, position, moveTo, finishWork, runCraft };
};

const collectFurnitureItemToPile = (
  h: ReturnType<typeof createCraftHarness>,
  item: Item,
  dest: Readonly<Vec3>,
): boolean => {
  const loc = h.inventory.locate(item);
  if (loc?.kind === 'furniture') {
    loc.entity.searched = true;
    h.moveTo(loc.entity.pos);
  } else if (loc?.kind === 'pile') {
    h.moveTo(loc.pile.pos);
  }
  const taken = h.inventory.move(item, { kind: 'hand', side: 'right' }).ok;
  if (!taken) {
    return false;
  }
  h.moveTo(dest);
  return h.inventory.move(item, { kind: 'pile', pos: [...dest] }).ok;
};

const moveNearVehicleFiller = (
  registry: Registry,
  session: ReturnType<typeof createSession>,
  vehicleId: number,
  tankId: string,
): void => {
  const vehicle = session.inventory.vehicles.get(vehicleId)!;
  const parts = VehicleParts.of(registry, session.inventory.vehicles, 0.5).partsOf(vehicleId);
  const filler = vehicleFillers(registry, vehicle, parts).find((f) => f.tankId === tankId);
  if (!filler) {
    throw new Error(`No filler found for tank "${tankId}"`);
  }
  const { min, max } = fillerBounds(filler);
  session.body.pos[0] = (min[0] + max[0]) / 2 / 0.5;
  session.body.pos[1] = 1;
  session.body.pos[2] = (min[2] + max[2]) / 2 / 0.5;
};

const columnsOfPlacements = (placements: readonly Placement[]): [number, number][] => {
  const seen = new Map<string, [number, number]>();
  for (const placement of placements) {
    const [w, d] = footprint(placement);
    const [ox, , oz] = placement.origin;
    for (let cx = toChunk(ox); cx <= toChunk(ox + Math.max(0, w - 1)); cx += 1) {
      for (let cz = toChunk(oz); cz <= toChunk(oz + Math.max(0, d - 1)); cz += 1) {
        seen.set(`${cx},${cz}`, [cx, cz]);
      }
    }
  }
  return [...seen.values()];
};

const furnishSitePlacements = (
  site: Pick<Site, 'furnitureIn'>,
  placements: readonly Placement[],
  inventory: Inventory,
) =>
  columnsOfPlacements(placements).flatMap(([cx, cz]) =>
    site.furnitureIn(cx, cz).flatMap((spawn) => {
      const entity = inventory.furnishSpawn(spawn);
      return entity ? [entity] : [];
    }),
  );

const NONE_KEYS: DriveKeys = { throttle: false, brake: false, left: false, right: false, starter: false };
const VEHICLE_STEP = 1 / 60;

const createFloorWorld = (registry: Registry, minC = -1, maxC = 3): World => {
  const solid = registry.blocks.findIndex((block) => block.solid);
  const world = new World();
  for (let cx = minC; cx <= maxC; cx += 1) {
    for (let cz = minC; cz <= maxC; cz += 1) {
      const floor = new Chunk(cx, 0, cz);
      for (let x = 0; x < CHUNK; x += 1) {
        for (let z = 0; z < CHUNK; z += 1) {
          floor.set(x, 0, z, solid);
        }
      }
      world.addChunk(floor);
      world.addChunk(new Chunk(cx, 1, cz));
    }
  }
  return world;
};

const firstVehicleId = (inventory: Inventory): number => {
  for (const [id] of inventory.vehicles.records) {
    return id;
  }
  throw new Error('Expected a registered vehicle');
};

const createIdleVehiclePort = (blockSize: number): VehicleMotionPort => {
  let car: { pose: BodyPose; wheels: number } | undefined;
  return {
    contactModel: 'scripted',
    activate(build: MovingBuild, pose: BodyPose) {
      car = { pose, wheels: build.car.wheels.length };
    },
    step(request: MotionStepRequest) {
      const at = car!;
      const still = new Array<number>(at.wheels).fill(0);
      request.powertrain?.step(
        { throttle: request.input.throttle, starter: request.input.starter },
        { speeds: still, weights: still, answer: () => still },
      );
      return { pose: at.pose, velocity: { x: 0, y: 0, z: 0 }, heldUp: true, wheels: [] };
    },
    reshape: () => undefined,
    wheelSpeeds: () => new Array<number>(car!.wheels).fill(0),
    snapshot: () => ({ pose: car!.pose }),
    restore(state: unknown) {
      car = { ...car!, ...(state as { pose: BodyPose }) };
    },
    groundNeeded({ position }: BodyPose, _velocity: Velocity) {
      const col = (metres: number) => Math.floor(metres / blockSize / CHUNK);
      return [[col(position.x), col(position.z)]];
    },
    release() {
      car = undefined;
    },
  };
};

const createAuthoredSiteSession = (
  registry: Registry,
  start: StartDef,
  opts: { readonly seed?: number; readonly spawn?: Vec3; readonly withVehicles?: boolean } = {},
) => {
  const seed = opts.seed ?? 1;
  const scale = { ...makeScale(0.5), minCy: 0, maxCy: 1 };
  const layout = registry.layouts.get(start.site)!;
  const site = new AuthoredSite(seed, registry, scale, layout);
  const world = createFloorWorld(registry);
  const { powerDevices, powerRegions } = placementPower(registry, site.authoredPlacements);
  const hands = { keys: NONE_KEYS };
  const port = createIdleVehiclePort(scale.blockSize);
  const resolvedVehicles = opts.withVehicles
    ? resolveSiteVehicles(registry, site, { blockSize: scale.blockSize, seed, groundAt: () => 0.5 }).vehicles
    : [];
  const vehicleOrigin = resolvedVehicles[0]?.placement.origin;
  const spawn: Vec3 = opts.spawn ?? (vehicleOrigin ? [vehicleOrigin[0] + 2, 1, vehicleOrigin[2] + 2] : [1, 1, 1]);
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed,
    start: 43_200,
    spawn,
    startState: { def: start },
    powerDevices,
    powerRegions,
    isSolid: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    isOpaque: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    ready: () => true,
    terrainDestruction: {
      terrain: new CanonicalTerrain(world, fixtureTerrain({ scale })),
      source: { furnitureIn: () => [], lootPointsIn: () => [], supplySourcesIn: () => [], actorsIn: () => [] },
    },
    vehicleMotion: { port, columnPublished: () => true },
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
      sampleAtPlayerTick: (_tick, live) => ({ ...live, drive: hands.keys }),
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  session.sim.paused = false;
  for (const [cx, cz] of columnsOfPlacements(site.authoredPlacements)) {
    session.onColumn(cx, cz, site);
  }
  if (resolvedVehicles.length > 0) {
    registerLayoutVehicles(session.inventory, resolvedVehicles);
  }
  const run = (seconds: number): void => {
    for (let step = 0; step < Math.round(seconds / VEHICLE_STEP); step += 1) {
      session.frame(VEHICLE_STEP);
    }
  };
  const hold = (keys: Partial<DriveKeys>): void => {
    hands.keys = { ...NONE_KEYS, ...keys };
  };
  const finishWork = (work?: Item): string | undefined => {
    const active = work ?? session.inventory.hands.right ?? session.inventory.hands.left;
    if (!active?.work) {
      return 'missing work item';
    }
    const hooks = session.sim.actions.craft!;
    const refusal = hooks.validate(active.uid);
    if (refusal) {
      session.sim.actions.stop();
      return typeof refusal === 'string' ? refusal : refusal.reason;
    }
    hooks.finish(active.uid);
    session.sim.actions.stop();
    return undefined;
  };
  const runCraft = (recipeId: string): string | undefined => {
    const started = session.crafting.start(recipeId);
    if (started) {
      return typeof started === 'string' ? started : started.key;
    }
    return finishWork();
  };
  return { session, site, world, run, hold, finishWork, runCraft };
};

const runQueueToCompletion = (queue: HandlingQueue): void => {
  for (let i = 0; i < 100 && queue.busy; i += 1) {
    queue.tick(10);
  }
};

const FUEL_TANK_ID = 'fuel_tank';

const cloneHatchbackShellWithTankSite = (id: string) => {
  const shell = structuredClone(rawHatchbackShell);
  const veh = shell.vehicle as Record<string, unknown>;
  const sites = (veh.sites as Record<string, unknown> | undefined) ?? {};
  return {
    ...shell,
    id,
    name: id,
    vehicle: { ...veh, sites: { ...sites, [FUEL_TANK_ID]: 'Fuel tank' } },
  };
};

interface HatchbackCloneOptions {
  readonly shellPart?: string;
  readonly enginePart?: string;
  readonly tankPart?: string;
  readonly tankService?: Record<string, unknown>;
  readonly batteryPart?: string;
  readonly batteryService?: Record<string, unknown>;
}

const patchTankOrBattery = (next: Record<string, unknown>, opts: HatchbackCloneOptions): void => {
  if (next.id === FUEL_TANK_ID) {
    if (opts.tankPart) {
      next.part = opts.tankPart;
    }
    if (opts.tankService) {
      next.service = opts.tankService;
      next.site = { key: FUEL_TANK_ID, provider: opts.shellPart ?? 'hatchback_shell' };
    }
    return;
  }
  if (next.id === 'battery') {
    if (opts.batteryPart) {
      next.part = opts.batteryPart;
    }
    if (opts.batteryService) {
      next.service = opts.batteryService;
    }
  }
};

const patchHatchbackFitting = (
  fitting: Record<string, unknown>,
  opts: HatchbackCloneOptions,
): Record<string, unknown> => {
  const next = { ...fitting };
  if (opts.shellPart && next.id === 'shell') {
    next.part = opts.shellPart;
  }
  if (opts.shellPart && next.site && (next.site as Record<string, unknown>).provider === 'hatchback_shell') {
    next.site = { ...(next.site as Record<string, unknown>), provider: opts.shellPart };
  }
  if (opts.enginePart && next.id === 'engine') {
    next.part = opts.enginePart;
  }
  patchTankOrBattery(next, opts);
  return next;
};

const cloneHatchbackBlueprint = (id: string, opts: HatchbackCloneOptions) => {
  const bp = structuredClone(rawHatchback);
  const fittings = (bp.fittings as Record<string, unknown>[]).map((f) => patchHatchbackFitting(f, opts));
  return { ...bp, id, name: id, fittings };
};

const dropHandsToPile = (inventory: Inventory): void => {
  for (const side of ['right', 'left'] as const) {
    const held = inventory.hands[side];
    if (held) {
      inventory.move(held, { kind: 'pile', pos: [0, 0, 0] });
    }
  }
};

describe('Gate D: runtime-to-abstract relaxation proofs (37 cases)', () => {
  it('1. loose non-pourable vessel supplies a craft and spends liquid', () => {
    const { registry, start } = buildValidated({
      liquids: [makeLiquidJson('fx_liq1')],
      items: [
        makeItemJson('fx_np_jug', {
          vessel: {
            capacityMicrolitres: 1000,
            accepts: ['fx_liq1'],
            initialContents: { kind: 'filled', liquid: 'fx_liq1', volumeMicrolitres: 1000 },
          },
        }),
        makeItemJson('fx_out1'),
      ],
      recipes: [
        makeRecipeJson('fx_craft1', {
          result: { item: 'fx_out1', count: 1 },
          components: [[{ liquid: 'fx_liq1', volumeMicrolitres: 1000 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_craft1'],
          kit: [{ id: 'jug', item: 'fx_np_jug', destination: { kind: 'pile', pos: [0, 0, 0] } }],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    expect(h.runCraft('fx_craft1')).toBeUndefined();
    const jug = [...h.inventory.items()].find(({ item }) => item.type === 'fx_np_jug')!.item;
    expect(jug.liquidContents).toEqual({ kind: 'empty' });
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_out1')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.drawableLiquids.has('fx_liq1')).toBe(true);
    expect(closure.admittedRecipes.has('fx_craft1')).toBe(true);
    expect(closure.presentItems.has('fx_out1')).toBe(true);
    expect(
      closure.queryGoal({
        directDemands: [{ stock: itemStock('fx_out1'), amount: ONE_RAT }],
        groups: [],
        requiredLevels: {},
      }).kind,
    ).toBe('feasible');
  });

  it('2. two identical recovery tools allow one to be taken apart using the other', () => {
    const { registry, start } = buildValidated({
      items: [
        makeItemJson('fx_part2'),
        makeItemJson('fx_self_tool', {
          tool: { qualities: { fxq2: 1 } },
          disassembly: {
            timeGameMinutes: 1,
            skill: 'crafting',
            qualities: { fxq2: 1 },
            yields: [{ item: 'fx_part2', count: 2, fractions: [0.5, 1], rounding: 'floor' }],
          },
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          kit: [
            { id: 't1', item: 'fx_self_tool', destination: { kind: 'pile', pos: [0, 0, 0] } },
            { id: 't2', item: 'fx_self_tool', destination: { kind: 'pile', pos: [0, 0, 0] } },
          ],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    const copies = [...h.inventory.items()].filter(({ item }) => item.type === 'fx_self_tool');
    expect(copies).toHaveLength(2);
    expect(h.commands.act(copies[0]!.item.uid, 'disassemble')).toBeUndefined();
    expect(h.finishWork()).toBeUndefined();
    expect([...h.inventory.items()].filter(({ item }) => item.type === 'fx_self_tool')).toHaveLength(1);
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_part2')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.mayHaveTwo('fx_self_tool')).toBe(true);
    expect(closure.presentItems.has('fx_part2')).toBe(true);
    expect(
      closure.queryGoal({
        directDemands: [
          { stock: itemStock('fx_part2'), amount: ONE_RAT },
          { stock: itemStock('fx_self_tool'), amount: ONE_RAT },
        ],
        groups: [],
        requiredLevels: {},
      }).kind,
    ).toBe('feasible');
  });

  it('3. switching off a competing load lets the target machine receive service', () => {
    const { registry, start } = buildValidated({
      powerDevices: [
        { id: 'fx_gen3', kind: 'generator', priority: 0, outputWatts: 500, burnLitresPerGameHour: 1 },
        { id: 'fx_hi3', kind: 'consumer', priority: 0, demandWatts: 400 },
        { id: 'fx_mach3_dev', kind: 'consumer', priority: 1, demandWatts: 300 },
      ],
      furniture: [
        makeFurnitureJson('fx_gen3_f', { power: { device: 'fx_gen3', enabled: true, fuelLitres: 5 } }),
        makeFurnitureJson('fx_hi3_f', { power: { device: 'fx_hi3', enabled: true, fuelLitres: 0 } }),
        makeFurnitureJson('fx_mach3_f', {
          power: { device: 'fx_mach3_dev', enabled: true, fuelLitres: 0 },
          workstation: { id: 'fx_ws3', qualities: {}, workFactorBonus: 0 },
        }),
      ],
      items: [makeItemJson('fx_tok3'), makeItemJson('fx_out3')],
      recipes: [
        makeRecipeJson('fx_r3', {
          workstation: 'fx_ws3',
          result: { item: 'fx_out3', count: 1 },
          components: [[{ item: 'fx_tok3', count: 1 }]],
        }),
      ],
      templates: [
        makeTemplateJson(
          'fx_tpl3',
          {
            g: { furniture: 'fx_gen3_f' },
            h: { furniture: 'fx_hi3_f' },
            m: { furniture: 'fx_mach3_f' },
          },
          [['ghm']],
        ),
      ],
      layouts: [
        makeLayoutJson('fx_layout', {
          buildings: [{ template: 'fx_tpl3', position: [0, 1, 0], rotation: 0 }],
        }),
      ],
      starts: [
        makeStartJson({
          recipes: ['fx_r3'],
          kit: [{ id: 'tok', item: 'fx_tok3', destination: { kind: 'pile', pos: [1, 1, 1] } }],
        }),
      ],
    });

    const { session, runCraft } = createAuthoredSiteSession(registry, start, { spawn: [1, 1, 1] });
    const allEntities = [...session.entities.all];
    const genE = allEntities.find((e) => e.type === 'fx_gen3_f')!;
    const hiE = allEntities.find((e) => e.type === 'fx_hi3_f')!;
    const machE = allEntities.find((e) => e.type === 'fx_mach3_f')!;
    session.power!.advance(simTimestamp(0));
    expect(session.power!.machineRefusal(machE)).toBeDefined();
    expect(runCraft('fx_r3')).toBeDefined();
    expect(session.powerControl(hiE.uid, false)).toBeUndefined();
    expect(session.power!.control(genE)?.enabled).toBe(true);
    expect(session.power!.machineRefusal(machE)).toBeUndefined();
    expect(runCraft('fx_r3')).toBeUndefined();
    expect([...session.inventory.items()].some(({ item }) => item.type === 'fx_out3')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.operationalMachines.has('fx_mach3_f')).toBe(true);
    expect(closure.admittedRecipes.has('fx_r3')).toBe(true);
  });

  it('4. built machine placed inside existing building wiring receives service without a cable', () => {
    const { registry, start } = buildValidated({
      powerDevices: [
        { id: 'fx_gen4', kind: 'generator', priority: 0, outputWatts: 500, burnLitresPerGameHour: 1 },
        { id: 'fx_mach4_dev', kind: 'consumer', priority: 0, demandWatts: 200 },
      ],
      furniture: [
        makeFurnitureJson('fx_gen4_f', { power: { device: 'fx_gen4', enabled: true, fuelLitres: 5 } }),
        makeFurnitureJson('fx_mach4_f', {
          power: { device: 'fx_mach4_dev', enabled: true, fuelLitres: 0 },
          workstation: { id: 'fx_ws4', qualities: {}, workFactorBonus: 0 },
        }),
      ],
      items: [makeItemJson('fx_tok4'), makeItemJson('fx_tok4b'), makeItemJson('fx_out4')],
      recipes: [
        makeRecipeJson('fx_build_mach4', {
          result: { entity: 'fx_mach4_f', count: 1 },
          placementReviewOrder: 'spot-first',
          components: [[{ item: 'fx_tok4', count: 1 }]],
        }),
        makeRecipeJson('fx_r4', {
          workstation: 'fx_ws4',
          result: { item: 'fx_out4', count: 1 },
          components: [[{ item: 'fx_tok4b', count: 1 }]],
        }),
      ],
      templates: [makeTemplateJson('fx_tpl4', { g: { furniture: 'fx_gen4_f' } }, [['g..']])],
      layouts: [
        makeLayoutJson('fx_layout', {
          ground: 0.5,
          player: { position: [2, 1, 2], bearing: 0 },
          buildings: [{ template: 'fx_tpl4', position: [0, 0.5, 0], rotation: 0 }],
        }),
      ],
      starts: [
        makeStartJson({
          recipes: ['fx_build_mach4', 'fx_r4'],
          kit: [
            { id: 'tok', item: 'fx_tok4', destination: { kind: 'pile', pos: [1, 1, 1] } },
            { id: 'tokb', item: 'fx_tok4b', destination: { kind: 'pile', pos: [1, 1, 1] } },
          ],
        }),
      ],
    });

    const { session, run, finishWork, runCraft } = createAuthoredSiteSession(registry, start, { spawn: [1, 1, 1] });
    expect([...session.entities.all].some((e) => e.type === 'fx_mach4_f')).toBe(false);
    expect(session.crafting.place('fx_build_mach4', { kind: 'entity', pos: [2, 1, 0], facing: 'n' })).toBeUndefined();
    expect(finishWork()).toBeUndefined();
    run(VEHICLE_STEP);
    const built = [...session.entities.all].find((e) => e.type === 'fx_mach4_f')!;
    expect(built).toBeDefined();
    expect(session.power!.machineRefusal(built)).toBeUndefined();
    expect(runCraft('fx_r4')).toBeUndefined();
    expect([...session.inventory.items()].some(({ item }) => item.type === 'fx_out4')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.operationalMachines.has('fx_mach4_f')).toBe(true);
    expect(closure.admittedRecipes.has('fx_r4')).toBe(true);
  });

  it('5. paused duplicate repair awards practice only for the legal repair', () => {
    const { registry, start } = buildValidated({
      skills: [{ ...structuredClone(rawCraftingSkill), training: { craftingTierOffset: 3 } }],
      skillProgression: [{ ...structuredClone(rawProgression), practicePerLevel: 10 }],
      items: [makeItemJson('fx_item5'), makeItemJson('fx_mat5')],
      recipes: [
        makeRecipeJson('fx_rep5', {
          kind: 'repair',
          result: { item: 'fx_item5', count: 1 },
          timeGameMinutes: 10,
          skills: { crafting: 0 },
          components: [[{ item: 'fx_mat5', count: 1 }]],
          repair: { skill: 'crafting', amount: 0.4, perSkill: 0, ceiling: topConditionBandWord },
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_rep5'],
          kit: [
            { id: 't', item: 'fx_item5', condition: 0.8, destination: { kind: 'pile', pos: [0, 0, 0] } },
            { id: 'm1', item: 'fx_mat5', destination: { kind: 'pile', pos: [0, 0, 0] } },
            { id: 'm2', item: 'fx_mat5', destination: { kind: 'pile', pos: [0, 0, 0] } },
          ],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    expect(h.commands.start('fx_rep5')).toBeUndefined();
    const workA = h.inventory.hands.right!;
    h.sim.actions.stop();
    expect(h.inventory.move(workA, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    expect(h.runCraft('fx_rep5')).toBeUndefined();
    const levelAfterLegal = h.character.skills[craftingSkillId]!;
    const practiceAfterLegal = h.character.practice[craftingSkillId]!;
    expect(levelAfterLegal).toBe(1);

    expect(h.inventory.move(workA, { kind: 'hand', side: 'right' }).ok).toBe(true);
    const refusal = h.hooks.validate(workA.uid);
    expect(typeof refusal === 'string' ? refusal : refusal?.reason).toBe(coreMessage(registry, 'noRepairTarget'));
    h.hooks.finish(workA.uid);
    expect(h.character.skills[craftingSkillId]).toBe(levelAfterLegal);
    expect(h.character.practice[craftingSkillId]).toBe(practiceAfterLegal);

    const closure = closureForStart(registry, start);
    expect(closure.admittedRecipes.has('fx_rep5')).toBe(true);
    expect(closure.achievableSkillLevels.get(craftingSkillId) ?? 0).toBeGreaterThanOrEqual(levelAfterLegal);
  });

  it('6. additive and multiplicative practice modifiers are included in the skill bound', () => {
    const { registry, start } = buildValidated({
      skills: [{ ...structuredClone(rawCraftingSkill), training: { craftingTierOffset: 4 } }],
      skillProgression: [{ ...structuredClone(rawProgression), practicePerLevel: 10 }],
      items: [
        makeItemJson('fx_out6'),
        makeItemJson('fx_tok6'),
        makeItemJson('fx_hat6', {
          category: 'clothing',
          wearable: { slot: 'head', encumbrance: 0 },
          modifiers: [{ effect: 'practice.gain', add: 12, while: 'worn' }],
        }),
        makeItemJson('fx_charm6', {
          category: 'clothing',
          wearable: { slot: 'vest', encumbrance: 0 },
          modifiers: [{ effect: 'practice.gain', multiply: 3, while: 'worn' }],
        }),
      ],
      recipes: [
        makeRecipeJson('fx_r6', {
          result: { item: 'fx_out6', count: 1 },
          timeGameMinutes: 2,
          skills: { crafting: 0 },
          components: [[{ item: 'fx_tok6', count: 1 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_r6'],
          kit: [
            { id: 'h', item: 'fx_hat6', destination: { kind: 'worn' } },
            { id: 'c', item: 'fx_charm6', destination: { kind: 'worn' } },
            { id: 't', item: 'fx_tok6', destination: { kind: 'pile', pos: [0, 0, 0] } },
          ],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    expect(h.runCraft('fx_r6')).toBeUndefined();
    const observed = h.character.skills[craftingSkillId]!;
    expect(observed).toBeGreaterThanOrEqual(1);

    const closure = closureForStart(registry, start);
    expect(closure.achievableSkillLevels.get(craftingSkillId) ?? 0).toBeGreaterThanOrEqual(observed);
  });

  it('7. same practice multipliers equipped in different orders stay within the abstract bound', () => {
    const { registry, start } = buildValidated({
      skills: [{ ...structuredClone(rawCraftingSkill), training: { craftingTierOffset: 4 } }],
      skillProgression: [{ ...structuredClone(rawProgression), practicePerLevel: 3.1 }],
      items: [
        makeItemJson('fx_out7'),
        makeItemJson('fx_tok7'),
        makeItemJson('fx_m7a', {
          category: 'clothing',
          wearable: { slot: 'head', encumbrance: 0 },
          modifiers: [{ effect: 'practice.gain', multiply: 1.1, while: 'worn' }],
        }),
        makeItemJson('fx_m7b', {
          category: 'clothing',
          wearable: { slot: 'vest', encumbrance: 0 },
          modifiers: [{ effect: 'practice.gain', multiply: 1.3, while: 'worn' }],
        }),
        makeItemJson('fx_m7c', {
          category: 'clothing',
          wearable: { slot: 'feet', encumbrance: 0 },
          modifiers: [{ effect: 'practice.gain', multiply: 1.7, while: 'worn' }],
        }),
      ],
      recipes: [
        makeRecipeJson('fx_r7', {
          result: { item: 'fx_out7', count: 1 },
          timeGameMinutes: 1.3,
          skills: { crafting: 0 },
          components: [[{ item: 'fx_tok7', count: 1 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_r7'],
          kit: [
            { id: 'a', item: 'fx_m7a', destination: { kind: 'worn' } },
            { id: 'b', item: 'fx_m7b', destination: { kind: 'worn' } },
            { id: 'c', item: 'fx_m7c', destination: { kind: 'worn' } },
            { id: 't', item: 'fx_tok7', destination: { kind: 'pile', pos: [0, 0, 0] } },
          ],
        }),
      ],
    });

    const startReversed: StartDef = { ...start, kit: [...start.kit].reverse() };
    const h1 = createCraftHarness(registry, start);
    expect(h1.runCraft('fx_r7')).toBeUndefined();
    const h2 = createCraftHarness(registry, startReversed);
    expect(h2.runCraft('fx_r7')).toBeUndefined();
    const maxObserved = Math.max(h1.character.skills[craftingSkillId]!, h2.character.skills[craftingSkillId]!);
    expect(maxObserved).toBeGreaterThanOrEqual(1);

    const closure = closureForStart(registry, start);
    expect(closure.achievableSkillLevels.get(craftingSkillId) ?? 0).toBeGreaterThanOrEqual(maxObserved);
  });

  it('8. crafted result supplies the decisive wielded modifier for its own practice award', () => {
    const { registry, start } = buildValidated({
      skills: [{ ...structuredClone(rawCraftingSkill), training: { craftingTierOffset: 3 } }],
      skillProgression: [{ ...structuredClone(rawProgression), practicePerLevel: 5 }],
      items: [
        makeItemJson('fx_tok8'),
        makeItemJson('fx_boost8', {
          modifiers: [{ effect: 'practice.gain', multiply: 6, while: 'wielded' }],
        }),
      ],
      recipes: [
        makeRecipeJson('fx_r8', {
          result: { item: 'fx_boost8', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          components: [[{ item: 'fx_tok8', count: 1 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_r8'],
          kit: [{ id: 't', item: 'fx_tok8', destination: { kind: 'pile', pos: [0, 0, 0] } }],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    expect(h.runCraft('fx_r8')).toBeUndefined();
    expect(h.character.skills[craftingSkillId]).toBe(1);

    const closure = closureForStart(registry, start);
    expect(closure.achievableSkillLevels.get(craftingSkillId) ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('9. practice accumulator overflow reaches tier 4 on two awards of 1.5e308', () => {
    const { registry, start } = buildValidated({
      skills: [{ ...structuredClone(rawCraftingSkill), training: { craftingTierOffset: 4 } }],
      skillProgression: [{ ...structuredClone(rawProgression), practicePerLevel: 4e307 }],
      items: [
        makeItemJson('fx_tok9'),
        makeItemJson('fx_out9'),
        makeItemJson('fx_amp9', {
          category: 'clothing',
          wearable: { slot: 'head', encumbrance: 0 },
          modifiers: [{ effect: 'practice.gain', multiply: 150, while: 'worn' }],
        }),
      ],
      recipes: [
        makeRecipeJson('fx_r9', {
          result: { item: 'fx_out9', count: 1 },
          timeGameMinutes: 1e306,
          skills: { crafting: 0 },
          components: [[{ item: 'fx_tok9', count: 1 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_r9'],
          kit: [
            { id: 'amp', item: 'fx_amp9', destination: { kind: 'worn' } },
            { id: 't1', item: 'fx_tok9', destination: { kind: 'pile', pos: [0, 0, 0] } },
            { id: 't2', item: 'fx_tok9', destination: { kind: 'pile', pos: [0, 0, 0] } },
          ],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    expect(h.runCraft('fx_r9')).toBeUndefined();
    expect(h.character.skills[craftingSkillId]).toBe(2);
    dropHandsToPile(h.inventory);
    expect(h.runCraft('fx_r9')).toBeUndefined();
    expect(h.character.skills[craftingSkillId]).toBe(4);

    const closure = closureForStart(registry, start);
    expect(closure.achievableSkillLevels.get(craftingSkillId) ?? 0).toBeGreaterThanOrEqual(4);
  });

  it('10. subnormal scaling intermediate rounds up and reaches level 1', () => {
    const { registry, start } = buildValidated({
      attributes: [
        { id: 'fxhalfattr', name: 'Half attr' },
        { id: 'fxdoubleattr', name: 'Double attr' },
      ],
      skills: [{ ...structuredClone(rawCraftingSkill), training: { craftingTierOffset: 3 } }],
      skillProgression: [
        {
          ...structuredClone(rawProgression),
          practicePerLevel: 3.5e-16,
          attributes: {
            practice: {
              fxhalfattr: { exponent: 1074 },
              fxdoubleattr: { exponent: 1023 },
            },
          },
        },
      ],
      items: [makeItemJson('fx_tok10'), makeItemJson('fx_out10')],
      recipes: [
        makeRecipeJson('fx_r10', {
          result: { item: 'fx_out10', count: 1 },
          timeGameMinutes: 0.6,
          skills: { crafting: 0 },
          components: [[{ item: 'fx_tok10', count: 1 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_r10'],
          attributes: {
            ...defaultAttributes,
            fxhalfattr: ATTRIBUTE_AVERAGE / 2,
            fxdoubleattr: ATTRIBUTE_AVERAGE * 2,
          },
          kit: [{ id: 't', item: 'fx_tok10', destination: { kind: 'pile', pos: [0, 0, 0] } }],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    expect(h.runCraft('fx_r10')).toBeUndefined();
    expect(h.character.skills[craftingSkillId]).toBe(1);

    const closure = closureForStart(registry, start);
    expect(closure.achievableSkillLevels.get(craftingSkillId) ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('11. same city template placed repeatedly combines finite stock to fund the goal', () => {
    const { registry, start } = buildValidated({
      items: [makeItemJson('fx_city_tok'), makeItemJson('fx_city_out')],
      furniture: [makeFurnitureJson('fx_city_shelf')],
      recipes: [
        makeRecipeJson('fx_city_goal', {
          result: { item: 'fx_city_out', count: 1 },
          components: [[{ item: 'fx_city_tok', count: 2 }]],
        }),
      ],
      templates: [
        makeTemplateJson(
          'fx_city_tpl',
          {
            s: {
              furniture: 'fx_city_shelf',
              items: [{ item: 'fx_city_tok', count: 1, placement: 'surface' }],
            },
          },
          [['s.'], ['..']],
          { eligibility: { settlementKinds: ['city'] } },
        ),
      ],
      mapPools: [{ id: 'fx_city_pool11', choices: [{ ref: { kind: 'template', id: 'fx_city_tpl' }, weight: 1 }] }],
      scenarios: [
        {
          ...structuredClone(rawCityScenario),
          id: 'fx_city_site',
          composition: undefined,
          city: {
            ...(structuredClone(rawCityScenario.city) as Record<string, unknown>),
            blocksX: 2,
            blocksZ: 1,
            blockX: 24,
            blockZ: 24,
            street: 6,
            pad: 2,
            gap: 2,
            rows: 2,
            bounds: undefined,
            ring: undefined,
            lots: undefined,
            perimeter: undefined,
            streetProps: undefined,
            underground: undefined,
            service: undefined,
            paving: undefined,
            fillRows: undefined,
            pool: 'fx_city_pool11',
          },
        },
      ],
      starts: [makeStartJson({ site: 'fx_city_site', recipes: ['fx_city_goal'] })],
    });

    const scenario = registry.scenarios.get('fx_city_site')!;
    if (scenario.kind !== 'assembledCity') {
      throw new Error('Expected assembledCity');
    }
    const site = new ScenarioCitySite({ seed: 1, registry, scale: makeScale(0.5), scenario });
    const placedCount = site.placements.filter((p) => p.template.id === 'fx_city_tpl').length;
    expect(placedCount).toBeGreaterThanOrEqual(2);

    const h = createCraftHarness(registry, start, { entities: new BlockEntities(registry, 1) });
    furnishSitePlacements(site, site.placements, h.inventory);
    const spawned = [...h.inventory.items()].filter(({ item }) => item.type === 'fx_city_tok');
    expect(spawned.length).toBeGreaterThanOrEqual(2);
    for (const { item } of spawned.slice(0, 2)) {
      expect(collectFurnitureItemToPile(h, item, [0, 0, 0])).toBe(true);
    }
    expect(h.runCraft('fx_city_goal')).toBeUndefined();
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_city_out')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.admittedRecipes.has('fx_city_goal')).toBe(true);
    expect(closure.presentItems.has('fx_city_out')).toBe(true);
  });

  it('12. decimal repair accumulation from 0.5 to 1 by 0.1 yields six repairs and six awards', () => {
    const { registry, start } = buildValidated({
      skills: [{ ...structuredClone(rawCraftingSkill), training: { craftingTierOffset: 3 } }],
      skillProgression: [{ ...structuredClone(rawProgression), practicePerLevel: 5.5 }],
      items: [makeItemJson('fx_item12'), makeItemJson('fx_mat12')],
      recipes: [
        makeRecipeJson('fx_rep12', {
          kind: 'repair',
          result: { item: 'fx_item12', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          components: [[{ item: 'fx_mat12', count: 1 }]],
          repair: { skill: 'crafting', amount: 0.1, perSkill: 0, ceiling: topConditionBandWord },
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_rep12'],
          kit: [
            { id: 't', item: 'fx_item12', condition: 0.5, destination: { kind: 'pile', pos: [0, 0, 0] } },
            ...Array.from({ length: 6 }, (_, i) => ({
              id: `m${i}`,
              item: 'fx_mat12',
              destination: { kind: 'pile', pos: [0, 0, 0] },
            })),
          ],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    for (let i = 0; i < 6; i += 1) {
      expect(h.runCraft('fx_rep12')).toBeUndefined();
    }
    const target = [...h.inventory.items()].find(({ item }) => item.type === 'fx_item12')!.item;
    expect(target.condition).toBe(repairCeiling(registry, registry.recipes.get('fx_rep12')!));
    expect(h.character.skills[craftingSkillId]).toBe(1);

    const closure = closureForStart(registry, start);
    expect(closure.achievableSkillLevels.get(craftingSkillId) ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('13. sub-ULP repair gain awards practice repeatedly with no condition change', () => {
    const { registry, start } = buildValidated({
      skills: [{ ...structuredClone(rawCraftingSkill), training: { craftingTierOffset: 3 } }],
      skillProgression: [{ ...structuredClone(rawProgression), practicePerLevel: 4 }],
      items: [makeItemJson('fx_item13'), makeItemJson('fx_mat13')],
      recipes: [
        makeRecipeJson('fx_rep13', {
          kind: 'repair',
          result: { item: 'fx_item13', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          components: [[{ item: 'fx_mat13', count: 1 }]],
          repair: { skill: 'crafting', amount: Number.MIN_VALUE, perSkill: 0, ceiling: topConditionBandWord },
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_rep13'],
          kit: [
            { id: 't', item: 'fx_item13', condition: 0.5, destination: { kind: 'pile', pos: [0, 0, 0] } },
            ...Array.from({ length: 5 }, (_, i) => ({
              id: `m${i}`,
              item: 'fx_mat13',
              destination: { kind: 'pile', pos: [0, 0, 0] },
            })),
          ],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    const target = [...h.inventory.items()].find(({ item }) => item.type === 'fx_item13')!.item;
    for (let i = 0; i < 5; i += 1) {
      expect(h.runCraft('fx_rep13')).toBeUndefined();
      expect(target.condition).toBe(0.5);
    }
    expect(h.character.skills[craftingSkillId]).toBe(1);

    const closure = closureForStart(registry, start);
    expect(closure.achievableSkillLevels.get(craftingSkillId) ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('14. awake practice rounding across many decimal awards stays within the abstract bound', () => {
    const { registry, start } = buildValidated({
      skills: [{ ...structuredClone(rawCraftingSkill), training: { craftingTierOffset: 4 } }],
      skillProgression: [{ ...structuredClone(rawProgression), practicePerLevel: 0.3 }],
      items: [makeItemJson('fx_tok14'), makeItemJson('fx_out14')],
      recipes: [
        makeRecipeJson('fx_r14', {
          result: { item: 'fx_out14', count: 1 },
          timeGameMinutes: 0.1,
          skills: { crafting: 0 },
          components: [[{ item: 'fx_tok14', count: 1 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_r14'],
          kit: Array.from({ length: 30 }, (_, i) => ({
            id: `t${i}`,
            item: 'fx_tok14',
            destination: { kind: 'pile', pos: [0, 0, 0] },
          })),
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    for (let i = 0; i < 30; i += 1) {
      expect(h.runCraft('fx_r14')).toBeUndefined();
      dropHandsToPile(h.inventory);
    }
    const observed = h.character.skills[craftingSkillId]!;
    expect(observed).toBeGreaterThanOrEqual(2);

    const closure = closureForStart(registry, start);
    expect(closure.achievableSkillLevels.get(craftingSkillId) ?? 0).toBeGreaterThanOrEqual(observed);
  });

  it('15. waiting recovery with very large and very small levelsPerFullRecovery is included', () => {
    for (const rate of [1e6, 1e-6]) {
      const { registry, start } = buildValidated({
        skills: [
          {
            ...structuredClone(rawCraftingSkill),
            waitingRecovery: { levelsPerFullRecovery: rate },
            training: { craftingTierOffset: 3 },
          },
        ],
        skillProgression: [{ ...structuredClone(rawProgression), practicePerLevel: 10 }],
        items: [makeItemJson('fx_tok15'), makeItemJson('fx_out15')],
        recipes: [
          makeRecipeJson('fx_r15', {
            result: { item: 'fx_out15', count: 1 },
            timeGameMinutes: 100,
            skills: { crafting: 0 },
            components: [[{ item: 'fx_tok15', count: 1 }]],
          }),
        ],
        layouts: [makeLayoutJson('fx_layout')],
        starts: [
          makeStartJson({
            recipes: ['fx_r15'],
            kit: [{ id: 't', item: 'fx_tok15', destination: { kind: 'pile', pos: [0, 0, 0] } }],
          }),
        ],
      });

      let liveChar!: Character;
      const sim = new Simulation({
        seed: 1,
        clock: { ratio: 3600, start: 0 },
        compressionCaps: { wait: 30, rest: 30, sleep: 30, craft: 30, reading: 30, treatment: 30 },
        bodyTuning: {
          ...BODY_TUNING_FIXTURE,
          fatigueRisePerGameHour: gamePerHour(0),
          needs: {
            ...BODY_TUNING_FIXTURE.needs,
            spawn: { calories: 100, hydration: 100, fatigue: 100 },
            drainPerGameHour: { calories: gamePerHour(0), hydration: gamePerHour(0) },
            healthLossPerGameHour: { starving: gamePerHour(0), dehydrated: gamePerHour(0) },
            critical: [],
          },
        },
        onSleepingRecovery: (before, after) => liveChar.convertSleepingRecovery(before, after),
      });
      const h = createCraftHarness(registry, start, { sim });
      liveChar = h.character;
      expect(h.runCraft('fx_r15')).toBeUndefined();
      expect(
        sim.actions.startRest('sleep', -10, 1, {
          sleepOnsetGameSeconds: 1,
          wakeAtGameTimestamp: sim.calendar + 25 * sim.clock.ratio,
        }),
      ).toBeUndefined();
      planRealFrame(sim.compression, realSeconds(2));
      for (let step = 0; step < 30; step += 1) {
        sim.frame(simSeconds(1));
      }
      const observed = liveChar.skills[craftingSkillId]!;
      if (rate > 1) {
        expect(observed).toBeGreaterThanOrEqual(1);
      } else {
        expect(liveChar.practice[craftingSkillId] ?? 0).toBeGreaterThan(0);
      }

      const closure = closureForStart(registry, start);
      expect(closure.achievableSkillLevels.get(craftingSkillId) ?? 0).toBeGreaterThanOrEqual(observed);
    }
  });

  it('16. landing damage with no actors wears a worn item so it can be repaired', () => {
    const { landing } = sampleBaseRegistry.body.get('player')!;
    const { registry, start } = buildValidated({
      items: [
        makeItemJson('fx_boots16', {
          category: 'clothing',
          wearable: { slot: 'feet', encumbrance: 0, wearPerDamage: 0.05 },
        }),
        makeItemJson('fx_patch16'),
      ],
      recipes: [
        makeRecipeJson('fx_rep_boots16', {
          kind: 'repair',
          result: { item: 'fx_boots16', count: 1 },
          components: [[{ item: 'fx_patch16', count: 1 }]],
          repair: { skill: 'crafting', amount: 0.25, perSkill: 0, ceiling: topConditionBandWord },
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_rep_boots16'],
          kit: [
            { id: 'b', item: 'fx_boots16', condition: 1, destination: { kind: 'worn' } },
            { id: 'p', item: 'fx_patch16', destination: { kind: 'pile', pos: [0, 0, 0] } },
          ],
        }),
      ],
    });

    let liveInventory!: Inventory;
    const sim = new Simulation({
      seed: 1,
      clock: BASE_CLOCK,
      onImpact: (amount, region, kind) =>
        playerWearHooks(liveInventory, registry.body.get('player')!).onImpact(amount, region, kind),
    });
    const h = createCraftHarness(registry, start, { sim });
    liveInventory = h.inventory;
    sim.land(landing.safeSpeedMetresPerSimSecond + 1.5);
    const boots = h.inventory.worn.feet!;
    expect(boots.condition).toBeLessThan(1);
    const damaged = boots.condition;
    expect(h.runCraft('fx_rep_boots16')).toBeUndefined();
    expect(boots.condition).toBeGreaterThan(damaged);

    const closure = closureForStart(registry, start);
    expect(closure.damageableBy.get('fx_boots16')?.has('environmentalImpact')).toBe(true);
    expect(closure.admittedRecipes.has('fx_rep_boots16')).toBe(true);
  });

  it('17. unarmed block of a hostile guardable strike awards block practice with empty hands', () => {
    const meleeId = meleeSkillId;
    const rawMelee = structuredClone(rawMeleeSkill);
    const rawTraining = rawMelee.training as Record<string, unknown>;
    const rawActivities = rawTraining.activities as Record<string, unknown>;
    const { registry, start } = buildValidated({
      skills: [
        {
          ...rawMelee,
          training: {
            ...rawTraining,
            activities: {
              ...rawActivities,
              block: { practice: 10, tier: 2 },
            },
          },
        },
      ],
      skillProgression: [{ ...structuredClone(rawProgression), practicePerLevel: 10 }],
      layouts: [
        makeLayoutJson('fx_layout', {
          actors: [{ type: 'shambler', position: [2, 1.5, 4] }],
        }),
      ],
      starts: [makeStartJson()],
    });

    const session = createSession({
      registry,
      actorFigureFiles: stackActorFigureFiles(registry),
      world: new World(),
      isSolid: (_x, y) => y === 0,
      isOpaque: (_x, y) => y === 0,
      scale: makeScale(0.5),
      seed: 73,
      start: 43_200,
      spawn: [0, 1, 0],
      ready: () => true,
      controls: {
        active: () => true,
        blocking: () => true,
        intent: () => IDLE,
        yaw: () => 0,
        pitch: () => 0,
        walking: () => false,
        descending: () => false,
      },
      audio: { play: () => undefined },
      notice: () => undefined,
      onRead: () => undefined,
    });
    expect(session.inventory.hands.left).toBeUndefined();
    expect(session.inventory.hands.right).toBeUndefined();
    const shambler = registry.actors.get('shambler')!;
    const player = session.body.pos;
    session.actors.add(shambler, [player[0], player[1], player[2] - 1.2], [0, 0, 1]);
    session.sim.paused = false;
    for (let i = 0; i < 240 && (session.character.skills[meleeId] ?? 0) < 1; i += 1) {
      session.frame(1 / 60);
    }
    const observed = session.character.skills[meleeId] ?? 0;
    expect(observed).toBeGreaterThanOrEqual(1);

    const closure = closureForStart(registry, start);
    expect(closure.achievableSkillLevels.get(meleeId) ?? 0).toBeGreaterThanOrEqual(observed);
  });

  it('18. unarmed contact with a piece awards contact practice with no actor, no weapon, and no item wear', () => {
    const meleeId = meleeSkillId;
    const rawMelee = structuredClone(rawMeleeSkill);
    const rawTraining = rawMelee.training as Record<string, unknown>;
    const rawActivities = rawTraining.activities as Record<string, unknown>;
    const { registry, start } = buildValidated({
      skills: [
        {
          ...rawMelee,
          training: {
            ...rawTraining,
            activities: {
              ...rawActivities,
              hit: { practice: 10, tier: 2 },
            },
          },
        },
      ],
      skillProgression: [{ ...structuredClone(rawProgression), practicePerLevel: 10 }],
      furniture: [makeFurnitureJson('fx_crate18', { solid: true, breach: { minimumStrength: 0.1, durability: 50 } })],
      templates: [makeTemplateJson('fx_tpl18', { c: { furniture: 'fx_crate18' } }, [['c']])],
      layouts: [
        makeLayoutJson('fx_layout', {
          buildings: [{ template: 'fx_tpl18', position: [0, 1, 0], rotation: 0 }],
        }),
      ],
      starts: [makeStartJson()],
    });

    const session = createSession({
      registry,
      actorFigureFiles: stackActorFigureFiles(registry),
      world: new World(),
      isSolid: (_x, y) => y === 0,
      isOpaque: (_x, y) => y === 0,
      scale: makeScale(0.5),
      seed: 1,
      start: 43_200,
      spawn: [2.25, 1, 4.25],
      ready: () => true,
      controls: {
        active: () => true,
        intent: () => IDLE,
        yaw: () => 0,
        pitch: () => 0,
        walking: () => false,
        descending: () => false,
      },
      audio: { play: () => undefined },
      notice: () => undefined,
      onRead: () => undefined,
    });
    session.entities.add({
      type: 'fx_crate18',
      pos: [4, 3, 6],
      size: [1, 1, 1],
      facing: 'n',
    });
    const fists = unarmedMeleeWeapon(registry.meleeClasses);
    const hands = { right: null, left: null };
    expect(
      session.playerCombat.beginMeleeSwing({
        origin: [4.5, 3.5, 7.2],
        direction: [0, 0, -1],
        weapon: fists,
        profile: 'fists',
        twoHanded: false,
        hands,
      }),
    ).toBe(true);
    session.playerCombat.tick(session.playerCombat.activeMeleeAction!.contactAt, hands);
    const observed = session.character.skills[meleeId] ?? 0;
    expect(observed).toBeGreaterThanOrEqual(1);

    const closure = closureForStart(registry, start);
    expect(closure.achievableSkillLevels.get(meleeId) ?? 0).toBeGreaterThanOrEqual(observed);
  });

  it('19. initially lit kit light stays on with no igniter', () => {
    const { registry, start } = buildValidated({
      items: [
        makeItemJson('fx_kit_torch19', {
          light: {
            color: '#ffaa44',
            intensity: 1,
            radius: 4,
            seenFrom: 8,
            burning: {
              ignition: 'firestarter',
              douse: true,
              sprint: 'stay',
              stow: 'douse',
              drop: 'stay',
              relight: true,
            },
            burnTimeGameHours: 2,
          },
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          kit: [{ id: 'torch', item: 'fx_kit_torch19', lit: true, destination: { kind: 'hand', role: 'off' } }],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    expect(h.inventory.hands.left?.on).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.litLights.has('fx_kit_torch19')).toBe(true);
  });

  it('20. light with no charge mechanism turns on both from the kit and by hand', () => {
    const plainLight = makeItemJson('fx_plain_light20', {
      light: { color: '#ffffff', intensity: 1, radius: 4, seenFrom: 8 },
    });
    const kitFixture = buildValidated({
      items: [plainLight],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          kit: [{ id: 'l', item: 'fx_plain_light20', lit: true, destination: { kind: 'hand', role: 'off' } }],
        }),
      ],
    });
    const handFixture = buildValidated({
      items: [plainLight],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          kit: [{ id: 'l', item: 'fx_plain_light20', destination: { kind: 'hand', role: 'off' } }],
        }),
      ],
    });

    const hKit = createCraftHarness(kitFixture.registry, kitFixture.start);
    expect(hKit.inventory.hands.left?.on).toBe(true);
    const hHand = createCraftHarness(handFixture.registry, handFixture.start);
    expect(hHand.inventory.hands.left?.on).not.toBe(true);
    expect(toggleLight(handFixture.registry, hHand.inventory.hands.left!, 0)).toBeUndefined();
    expect(hHand.inventory.hands.left?.on).toBe(true);

    expect(closureForStart(kitFixture.registry, kitFixture.start).litLights.has('fx_plain_light20')).toBe(true);
    expect(closureForStart(handFixture.registry, handFixture.start).litLights.has('fx_plain_light20')).toBe(true);
  });

  it('21. filled non-pourable lamp burns out with no receiver and is consumed as a solid component', () => {
    const { registry, start } = buildValidated({
      liquids: [makeLiquidJson('fx_oil21')],
      items: [
        makeItemJson('fx_lamp21', {
          vessel: {
            capacityMicrolitres: 1000,
            accepts: ['fx_oil21'],
            initialContents: { kind: 'filled', liquid: 'fx_oil21', volumeMicrolitres: 500 },
          },
          light: {
            color: '#ffaa44',
            intensity: 1,
            radius: 4,
            seenFrom: 8,
            liquidFuel: { accepts: ['fx_oil21'], microlitresPerGameSecond: 10 },
          },
        }),
        makeItemJson('fx_out21'),
      ],
      recipes: [
        makeRecipeJson('fx_r21', {
          result: { item: 'fx_out21', count: 1 },
          components: [[{ item: 'fx_lamp21', count: 1 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_r21'],
          kit: [{ id: 'lamp', item: 'fx_lamp21', destination: { kind: 'hand', role: 'off' } }],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    const lamp = h.inventory.hands.left!;
    expect(toggleLight(registry, lamp, 0)).toBeUndefined();
    expect(drainLight(registry, lamp, gameSeconds(100), 100)).toBeDefined();
    expect(lamp.liquidContents).toEqual({ kind: 'empty' });
    expect(lamp.on).toBe(false);
    dropHandsToPile(h.inventory);
    expect(h.runCraft('fx_r21')).toBeUndefined();
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_out21')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.admittedRecipes.has('fx_r21')).toBe(true);
    expect(closure.presentItems.has('fx_out21')).toBe(true);
  });

  it('22. filled jar poured into a distinct empty receiver lets one craft consume both empty jar and liquid', () => {
    const { registry, start } = buildValidated({
      liquids: [makeLiquidJson('fx_liq22')],
      items: [
        makeItemJson('fx_jar22', {
          vessel: {
            capacityMicrolitres: 1000,
            accepts: ['fx_liq22'],
            pour: POUR,
            initialContents: { kind: 'filled', liquid: 'fx_liq22', volumeMicrolitres: 1000 },
          },
        }),
        makeItemJson('fx_recv22', {
          vessel: {
            capacityMicrolitres: 1000,
            accepts: ['fx_liq22'],
            pour: POUR,
            initialContents: { kind: 'empty' },
          },
        }),
        makeItemJson('fx_out22'),
      ],
      recipes: [
        makeRecipeJson('fx_r22', {
          result: { item: 'fx_out22', count: 1 },
          components: [[{ item: 'fx_jar22', count: 1 }], [{ liquid: 'fx_liq22', volumeMicrolitres: 1000 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_r22'],
          kit: [
            { id: 'jar', item: 'fx_jar22', destination: { kind: 'hand', role: 'dominant' } },
            { id: 'recv', item: 'fx_recv22', destination: { kind: 'hand', role: 'off' } },
          ],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    const pours = createPourJobs({
      inventory: h.inventory,
      power: undefined,
      reach: h.reach,
      now: () => simTimestamp(0),
      bodyRefusal: () => undefined,
      handRefusal: () => undefined,
      terrain: noTerrain,
    });
    pours.bind(h.queue);
    expect(pours.pour(h.inventory.hands.right!.uid, h.inventory.hands.left!.uid)).toBeUndefined();
    runQueueToCompletion(h.queue);
    expect(h.inventory.hands.right!.liquidContents).toEqual({ kind: 'empty' });
    expect(h.inventory.hands.left!.liquidContents).toEqual({
      kind: 'filled',
      liquid: 'fx_liq22',
      volumeMicrolitres: 1000,
    });
    dropHandsToPile(h.inventory);
    expect(h.runCraft('fx_r22')).toBeUndefined();
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_out22')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.admittedRecipes.has('fx_r22')).toBe(true);
    expect(closure.presentItems.has('fx_out22')).toBe(true);
  });

  it('23. unlit pourable lamp is poured into another vessel with no igniter and consumed as a solid component', () => {
    const { registry, start } = buildValidated({
      liquids: [makeLiquidJson('fx_oil23')],
      items: [
        makeItemJson('fx_plamp23', {
          vessel: {
            capacityMicrolitres: 1000,
            accepts: ['fx_oil23'],
            pour: POUR,
            initialContents: { kind: 'filled', liquid: 'fx_oil23', volumeMicrolitres: 500 },
          },
          light: {
            color: '#ffaa44',
            intensity: 1,
            radius: 4,
            seenFrom: 8,
            burning: {
              ignition: 'firestarter',
              douse: true,
              sprint: 'stay',
              stow: 'douse',
              drop: 'stay',
              relight: true,
            },
            liquidFuel: { accepts: ['fx_oil23'], microlitresPerGameSecond: 10 },
          },
        }),
        makeItemJson('fx_recv23', {
          vessel: {
            capacityMicrolitres: 1000,
            accepts: ['fx_oil23'],
            pour: POUR,
            initialContents: { kind: 'empty' },
          },
        }),
        makeItemJson('fx_out23'),
      ],
      recipes: [
        makeRecipeJson('fx_r23', {
          result: { item: 'fx_out23', count: 1 },
          components: [[{ item: 'fx_plamp23', count: 1 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_r23'],
          kit: [
            { id: 'lamp', item: 'fx_plamp23', destination: { kind: 'hand', role: 'dominant' } },
            { id: 'recv', item: 'fx_recv23', destination: { kind: 'hand', role: 'off' } },
          ],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    expect(selectPrimaryAction(h.inventory, 'right').kind).toBe('light');
    const pours = createPourJobs({
      inventory: h.inventory,
      power: undefined,
      reach: h.reach,
      now: () => simTimestamp(0),
      bodyRefusal: () => undefined,
      handRefusal: () => undefined,
      terrain: noTerrain,
    });
    pours.bind(h.queue);
    expect(pours.pour(h.inventory.hands.right!.uid, h.inventory.hands.left!.uid)).toBeUndefined();
    runQueueToCompletion(h.queue);
    expect(h.inventory.hands.right!.liquidContents).toEqual({ kind: 'empty' });
    dropHandsToPile(h.inventory);
    expect(h.runCraft('fx_r23')).toBeUndefined();
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_out23')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.admittedRecipes.has('fx_r23')).toBe(true);
    expect(closure.presentItems.has('fx_out23')).toBe(true);
  });

  it('24. earlier craft draws a non-pourable jar empty so a later craft consumes the jar', () => {
    const { registry, start } = buildValidated({
      liquids: [makeLiquidJson('fx_liq24')],
      items: [
        makeItemJson('fx_np_jar24', {
          vessel: {
            capacityMicrolitres: 1000,
            accepts: ['fx_liq24'],
            initialContents: { kind: 'filled', liquid: 'fx_liq24', volumeMicrolitres: 1000 },
          },
        }),
        makeItemJson('fx_draw_out24'),
        makeItemJson('fx_jar_out24'),
      ],
      recipes: [
        makeRecipeJson('fx_draw24', {
          result: { item: 'fx_draw_out24', count: 1 },
          components: [[{ liquid: 'fx_liq24', volumeMicrolitres: 1000 }]],
        }),
        makeRecipeJson('fx_use24', {
          result: { item: 'fx_jar_out24', count: 1 },
          components: [[{ item: 'fx_np_jar24', count: 1 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_draw24', 'fx_use24'],
          kit: [{ id: 'jar', item: 'fx_np_jar24', destination: { kind: 'pile', pos: [0, 0, 0] } }],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    expect(h.runCraft('fx_draw24')).toBeUndefined();
    dropHandsToPile(h.inventory);
    expect(h.runCraft('fx_use24')).toBeUndefined();
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_jar_out24')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.admittedRecipes.has('fx_use24')).toBe(true);
    expect(closure.presentItems.has('fx_jar_out24')).toBe(true);
  });

  it('25. host with a detachable filled child under consumeFitted has its child removed before consumption', () => {
    const { registry, start } = buildValidated({
      liquids: [makeLiquidJson('fx_liq25')],
      items: [
        makeItemJson('fx_vial25', {
          lightMount: { kind: 'fx_lm25' },
          vessel: {
            capacityMicrolitres: 500,
            accepts: ['fx_liq25'],
            initialContents: { kind: 'filled', liquid: 'fx_liq25', volumeMicrolitres: 500 },
          },
        }),
        {
          ...structuredClone(rawLongGun),
          id: 'fx_host25',
          name: 'fx_host25',
          lightMountSite: { kind: 'fx_lm25', at: [0, 0, 0], turn: [0, 0, 0] },
        },
        makeItemJson('fx_out25'),
      ],
      recipes: [
        makeRecipeJson('fx_r25', {
          consumeFitted: true,
          result: { item: 'fx_out25', count: 1 },
          components: [[{ item: 'fx_host25', count: 1 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_r25'],
          kit: [
            { id: 'host', item: 'fx_host25', destination: { kind: 'pile', pos: [0, 0, 0] } },
            {
              id: 'vial',
              item: 'fx_vial25',
              destination: { kind: 'slot', parent: 'host', slot: LIGHT_MOUNT_SLOT },
            },
          ],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    const host = [...h.inventory.items()].find(({ item }) => item.type === 'fx_host25')!.item;
    expect(host.slots?.[LIGHT_MOUNT_SLOT]?.type).toBe('fx_vial25');
    expect(h.runCraft('fx_r25')).toBeDefined();
    const attachments = new FirearmAttachmentHandling(h.inventory, h.queue, () => h.position);
    expect(attachments.remove(host.uid, LIGHT_MOUNT_SLOT)).toBeUndefined();
    runQueueToCompletion(h.queue);
    expect(h.runCraft('fx_r25')).toBeUndefined();
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_out25')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.admittedRecipes.has('fx_r25')).toBe(true);
    expect(closure.presentItems.has('fx_out25')).toBe(true);
  });

  it('26. engine burns its fitted tank empty so the tank can be removed and consumed as a solid component', () => {
    const eng = structuredClone(rawHatchbackEngine);
    const engVeh = eng.vehicle as Record<string, unknown>;
    const engSpec = engVeh.engine as Record<string, unknown>;
    const tank = structuredClone(rawHatchbackTank);
    const tankVeh = tank.vehicle as Record<string, unknown>;
    const { registry, start } = buildValidated({
      vehicleMounts: [{ id: 'fx_mnt26', name: 'Fuel mount 26', capability: 'fuel' }],
      liquids: [makeLiquidJson('fx_fuel26')],
      items: [
        cloneHatchbackShellWithTankSite('fx_shell26'),
        {
          ...eng,
          id: 'fx_eng26',
          name: 'fx_eng26',
          vehicle: { ...engVeh, engine: { ...engSpec, fuel: 'fx_fuel26' } },
        },
        {
          ...tank,
          id: 'fx_tank26',
          name: 'fx_tank26',
          vehicle: { ...tankVeh, mount: 'fx_mnt26' },
          vessel: {
            capacityMicrolitres: 1000,
            accepts: ['fx_fuel26'],
            initialContents: { kind: 'filled', liquid: 'fx_fuel26', volumeMicrolitres: 1000 },
          },
        },
        makeItemJson('fx_out26'),
      ],
      recipes: [
        makeRecipeJson('fx_r26', {
          result: { item: 'fx_out26', count: 1 },
          components: [[{ item: 'fx_tank26', count: 1 }]],
        }),
      ],
      vehicleBlueprints: [
        cloneHatchbackBlueprint('fx_car26', {
          shellPart: 'fx_shell26',
          enginePart: 'fx_eng26',
          tankPart: 'fx_tank26',
          tankService: { mount: 'fx_mnt26', qualities: {}, timeGameMinutes: 1 },
        }),
      ],
      layouts: [
        makeLayoutJson('fx_layout', {
          ground: 0.5,
          player: { position: [2, 1, 2], bearing: 0 },
          vehicles: [{ blueprint: 'fx_car26', placementKey: 'v26', position: [14, 0.5, 14], facing: 'n' }],
        }),
      ],
      starts: [makeStartJson({ recipes: ['fx_r26'] })],
    });

    const { session, run, hold, finishWork, runCraft } = createAuthoredSiteSession(registry, start, {
      withVehicles: true,
    });
    const vehicleId = firstVehicleId(session.inventory);
    const vehicle = session.inventory.vehicles.get(vehicleId)!;
    expect(session.seat.sit(vehicleId)).toBe('seated');
    run(VEHICLE_STEP * 2);
    hold({ starter: true });
    let started = false;
    for (let i = 0; i < 180; i += 1) {
      session.frame(VEHICLE_STEP);
      if (session.inventory.vehicles.driven(vehicleId)?.powertrain?.running) {
        started = true;
        break;
      }
    }
    hold({});
    expect(started).toBe(true);
    for (let i = 0; i < 600 && session.inventory.vehicles.driven(vehicleId)?.powertrain?.running; i += 1) {
      session.frame(VEHICLE_STEP);
    }
    expect(session.inventory.vehicles.driven(vehicleId)?.powertrain?.running).toBe(false);
    expect(fuelHeld(tanksFor(registry, vehicle, 'fx_fuel26'), 'fx_fuel26')).toBe(0);
    const tankFitting = vehicle.fittings.find(({ id }) => id === 'fuel_tank')!;
    const tankItem = tankFitting.item;
    expect(tankItem.liquidContents).toEqual({ kind: 'empty' });
    const way = ownDoorway(session);
    session.seat.door(way);
    run(3);
    expect(session.seat.leave(way)).toBe('left');
    run(VEHICLE_STEP * 2);
    const parkedVehicle = session.inventory.vehicles.get(vehicleId)!;
    const tankSite = parkedVehicle.sites.find(({ id }) => id === 'fuel_tank')!;
    expect(
      session.crafting.servicePart({
        target: { kind: 'vehicle', vehicleId, site: tankSite },
        operation: 'remove',
      }),
    ).toBeUndefined();
    expect(finishWork(session.inventory.vehicles.get(vehicleId)!.work!)).toBeUndefined();
    expect(session.inventory.vehicles.get(vehicleId)!.fittings.some(({ id }) => id === 'fuel_tank')).toBe(false);
    expect(session.inventory.locate(tankItem)?.kind).toBe('pile');
    expect(runCraft('fx_r26')).toBeUndefined();
    expect([...session.inventory.items()].some(({ item }) => item.type === 'fx_out26')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.runnableVehicles.size).toBeGreaterThan(0);
    expect(closure.admittedRecipes.has('fx_r26')).toBe(true);
    expect(closure.presentItems.has('fx_out26')).toBe(true);
  });

  it('27. fitted tank is drained into a held receiver while the tank stays fitted', () => {
    const tank = structuredClone(rawHatchbackTank);
    const { registry, start } = buildValidated({
      liquids: [makeLiquidJson('fx_fuel27')],
      items: [
        {
          ...tank,
          id: 'fx_tank27',
          name: 'fx_tank27',
          vessel: {
            capacityMicrolitres: 1000,
            accepts: ['fx_fuel27', 'gasoline'],
            pour: POUR,
            initialContents: { kind: 'filled', liquid: 'fx_fuel27', volumeMicrolitres: 1000 },
          },
        },
        makeItemJson('fx_recv27', {
          vessel: {
            capacityMicrolitres: 1000,
            accepts: ['fx_fuel27'],
            pour: POUR,
            initialContents: { kind: 'empty' },
          },
        }),
        makeItemJson('fx_out27'),
      ],
      recipes: [
        makeRecipeJson('fx_r27', {
          result: { item: 'fx_out27', count: 1 },
          components: [[{ liquid: 'fx_fuel27', volumeMicrolitres: 500 }]],
        }),
      ],
      vehicleBlueprints: [cloneHatchbackBlueprint('fx_car27', { tankPart: 'fx_tank27' })],
      layouts: [
        makeLayoutJson('fx_layout', {
          vehicles: [{ blueprint: 'fx_car27', placementKey: 'v27', position: [14, 1.5, 14], facing: 'n' }],
        }),
      ],
      starts: [
        makeStartJson({
          recipes: ['fx_r27'],
          kit: [{ id: 'recv', item: 'fx_recv27', destination: { kind: 'hand', role: 'off' } }],
        }),
      ],
    });

    const { session, runCraft } = createAuthoredSiteSession(registry, start, { withVehicles: true });
    const vehicleId = firstVehicleId(session.inventory);
    moveNearVehicleFiller(registry, session, vehicleId, FUEL_TANK_ID);
    expect(session.inventory.canReachFiller(vehicleId, FUEL_TANK_ID)).toBe(true);
    const vehicle = session.inventory.vehicles.get(vehicleId)!;
    const fittedTank = vehicle.fittings.find(({ id }) => id === 'fuel_tank')!.item;
    const receiver = session.inventory.hands.left!;
    expect(session.pours.pour(fittedTank.uid, receiver.uid)).toBeUndefined();
    runQueueToCompletion(session.queue);
    expect(vehicle.fittings.some(({ id }) => id === 'fuel_tank')).toBe(true);
    expect(receiver.liquidContents).toEqual({ kind: 'filled', liquid: 'fx_fuel27', volumeMicrolitres: 1000 });
    expect(session.inventory.move(receiver, { kind: 'pile', pos: session.inventory.dropFeet()! }).ok).toBe(true);
    expect(runCraft('fx_r27')).toBeUndefined();
    expect([...session.inventory.items()].some(({ item }) => item.type === 'fx_out27')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.drawableLiquids.has('fx_fuel27')).toBe(true);
    expect(closure.admittedRecipes.has('fx_r27')).toBe(true);
  });

  it('28. loose filled tank poured into permanently fitted empty tank of the same type is consumed with mayHaveTwo false', () => {
    const tank = structuredClone(rawHatchbackTank);
    const tankVeh = tank.vehicle as Record<string, unknown>;
    const eng = structuredClone(rawHatchbackEngine);
    const engVeh = eng.vehicle as Record<string, unknown>;
    const engSpec = engVeh.engine as Record<string, unknown>;
    const { registry, start } = buildValidated({
      vehicleMounts: [{ id: 'fx_mnt28', name: 'Fuel mount 28', capability: 'fuel' }],
      liquids: [makeLiquidJson('fx_fuel28')],
      items: [
        cloneHatchbackShellWithTankSite('fx_shell28'),
        {
          ...eng,
          id: 'fx_eng28',
          name: 'fx_eng28',
          vehicle: { ...engVeh, engine: { ...engSpec, fuel: 'fx_fuel28' } },
        },
        {
          ...tank,
          id: 'fx_same_tank28',
          name: 'fx_same_tank28',
          vehicle: { ...tankVeh, mount: 'fx_mnt28' },
          vessel: {
            capacityMicrolitres: 1000,
            accepts: ['fx_fuel28', 'gasoline'],
            pour: POUR,
            initialContents: { kind: 'filled', liquid: 'fx_fuel28', volumeMicrolitres: 1000 },
          },
        },
        makeItemJson('fx_out28'),
      ],
      recipes: [
        makeRecipeJson('fx_r28', {
          result: { item: 'fx_out28', count: 1 },
          components: [[{ item: 'fx_same_tank28', count: 1 }]],
        }),
      ],
      vehicleBlueprints: [
        cloneHatchbackBlueprint('fx_car28', {
          shellPart: 'fx_shell28',
          enginePart: 'fx_eng28',
          tankPart: 'fx_same_tank28',
          tankService: { mount: 'fx_mnt28', qualities: { fxunobtainableq28: 5 }, timeGameMinutes: 1 },
        }),
      ],
      layouts: [
        makeLayoutJson('fx_layout', {
          ground: 0.5,
          player: { position: [2, 1, 2], bearing: 0 },
          vehicles: [{ blueprint: 'fx_car28', placementKey: 'v28', position: [14, 0.5, 14], facing: 'n' }],
        }),
      ],
      starts: [
        makeStartJson({
          recipes: ['fx_r28'],
          kit: [
            {
              id: 'loose_tank',
              item: 'fx_same_tank28',
              fill: 1,
              destination: { kind: 'hand', role: 'dominant' },
            },
          ],
        }),
      ],
    });

    const { session, run, hold, runCraft } = createAuthoredSiteSession(registry, start, { withVehicles: true });
    expect(selectPrimaryAction(session.inventory, 'right').kind).toBe('none');
    const vehicleId = firstVehicleId(session.inventory);
    const vehicle = session.inventory.vehicles.get(vehicleId)!;
    // Burn the permanently fitted tank empty with its engine so it becomes an empty same-type fitted receiver.
    expect(session.seat.sit(vehicleId)).toBe('seated');
    run(VEHICLE_STEP * 2);
    hold({ starter: true });
    let started = false;
    for (let i = 0; i < 180; i += 1) {
      session.frame(VEHICLE_STEP);
      if (session.inventory.vehicles.driven(vehicleId)?.powertrain?.running) {
        started = true;
        break;
      }
    }
    hold({});
    expect(started).toBe(true);
    for (let i = 0; i < 600 && session.inventory.vehicles.driven(vehicleId)?.powertrain?.running; i += 1) {
      session.frame(VEHICLE_STEP);
    }
    expect(session.inventory.vehicles.driven(vehicleId)?.powertrain?.running).toBe(false);
    const way = ownDoorway(session);
    session.seat.door(way);
    run(3);
    expect(session.seat.leave(way)).toBe('left');
    run(VEHICLE_STEP * 2);

    const fittedTank = vehicle.fittings.find(({ id }) => id === 'fuel_tank')!.item;
    expect(fittedTank.liquidContents).toEqual({ kind: 'empty' });
    moveNearVehicleFiller(registry, session, vehicleId, FUEL_TANK_ID);
    expect(session.inventory.canReachFiller(vehicleId, FUEL_TANK_ID)).toBe(true);
    expect(
      session.pours.pressFiller('right', { kind: 'vehicle', vehicleId, fittingId: 'shell', port: 'filler' }),
    ).toBeUndefined();
    runQueueToCompletion(session.queue);
    expect(session.inventory.hands.right!.liquidContents).toEqual({ kind: 'empty' });
    session.body.pos[0] = 2;
    session.body.pos[1] = 1;
    session.body.pos[2] = 2;
    expect(
      session.inventory.move(session.inventory.hands.right!, { kind: 'pile', pos: session.inventory.dropFeet()! }).ok,
    ).toBe(true);
    expect(runCraft('fx_r28')).toBeUndefined();
    expect([...session.inventory.items()].some(({ item }) => item.type === 'fx_out28')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.mayHaveTwo('fx_same_tank28')).toBe(false);
    expect(closure.admittedRecipes.has('fx_r28')).toBe(true);
    expect(closure.presentItems.has('fx_out28')).toBe(true);
  });

  it('29. permanently fitted filled tank drained into loose empty tank of the same type supplies a craft with mayHaveTwo false', () => {
    const tank = structuredClone(rawHatchbackTank);
    const tankVeh = tank.vehicle as Record<string, unknown>;
    const { registry, start } = buildValidated({
      vehicleMounts: [{ id: 'fx_mnt29', name: 'Fuel mount 29', capability: 'fuel' }],
      liquids: [makeLiquidJson('fx_fuel29')],
      items: [
        cloneHatchbackShellWithTankSite('fx_shell29'),
        {
          ...tank,
          id: 'fx_same_tank29',
          name: 'fx_same_tank29',
          vehicle: { ...tankVeh, mount: 'fx_mnt29' },
          vessel: {
            capacityMicrolitres: 1000,
            accepts: ['fx_fuel29', 'gasoline'],
            pour: POUR,
            initialContents: { kind: 'empty' },
          },
        },
        makeItemJson('fx_out29'),
      ],
      recipes: [
        makeRecipeJson('fx_r29', {
          result: { item: 'fx_out29', count: 1 },
          components: [[{ liquid: 'fx_fuel29', volumeMicrolitres: 500 }]],
        }),
      ],
      vehicleBlueprints: [
        cloneHatchbackBlueprint('fx_car29', {
          shellPart: 'fx_shell29',
          tankPart: 'fx_same_tank29',
          tankService: { mount: 'fx_mnt29', qualities: { fxunobtainableq29: 5 }, timeGameMinutes: 1 },
        }),
      ],
      layouts: [
        makeLayoutJson('fx_layout', {
          vehicles: [
            {
              blueprint: 'fx_car29',
              placementKey: 'v29',
              position: [14, 1.5, 14],
              facing: 'n',
              liquids: { [FUEL_TANK_ID]: { liquid: 'fx_fuel29', volumeMicrolitres: 1000 } },
            },
          ],
        }),
      ],
      starts: [
        makeStartJson({
          recipes: ['fx_r29'],
          kit: [{ id: 'loose_tank', item: 'fx_same_tank29', destination: { kind: 'hand', role: 'off' } }],
        }),
      ],
    });

    const { session, runCraft } = createAuthoredSiteSession(registry, start, { withVehicles: true });
    expect(selectPrimaryAction(session.inventory, 'left').kind).toBe('none');
    const vehicleId = firstVehicleId(session.inventory);
    moveNearVehicleFiller(registry, session, vehicleId, FUEL_TANK_ID);
    expect(session.inventory.canReachFiller(vehicleId, FUEL_TANK_ID)).toBe(true);
    const fittedTank = session.inventory.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === 'fuel_tank')!.item;
    expect(fittedTank.liquidContents).toEqual({ kind: 'filled', liquid: 'fx_fuel29', volumeMicrolitres: 1000 });
    const receiver = session.inventory.hands.left!;
    expect(session.pours.pour(fittedTank.uid, receiver.uid)).toBeUndefined();
    runQueueToCompletion(session.queue);
    expect(receiver.liquidContents).toEqual({ kind: 'filled', liquid: 'fx_fuel29', volumeMicrolitres: 1000 });
    expect(session.inventory.move(receiver, { kind: 'pile', pos: session.inventory.dropFeet()! }).ok).toBe(true);
    expect(runCraft('fx_r29')).toBeUndefined();
    expect([...session.inventory.items()].some(({ item }) => item.type === 'fx_out29')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.mayHaveTwo('fx_same_tank29')).toBe(false);
    expect(closure.drawableLiquids.has('fx_fuel29')).toBe(true);
    expect(closure.admittedRecipes.has('fx_r29')).toBe(true);
  });

  it('30. ordinary station with no power supplies a quality to a recipe naming no workstation', () => {
    const { registry, start } = buildValidated({
      furniture: [
        makeFurnitureJson('fx_bench30', {
          workstation: { id: 'fx_ws30', qualities: { fxq30: 2 }, workFactorBonus: 0 },
        }),
      ],
      items: [makeItemJson('fx_tok30'), makeItemJson('fx_out30')],
      recipes: [
        makeRecipeJson('fx_r30', {
          result: { item: 'fx_out30', count: 1 },
          qualities: { fxq30: 2 },
          components: [[{ item: 'fx_tok30', count: 1 }]],
        }),
      ],
      templates: [makeTemplateJson('fx_tpl30', { b: { furniture: 'fx_bench30' } }, [['b']])],
      layouts: [
        makeLayoutJson('fx_layout', {
          buildings: [{ template: 'fx_tpl30', position: [0, 1, 0], rotation: 0 }],
        }),
      ],
      starts: [
        makeStartJson({
          recipes: ['fx_r30'],
          kit: [{ id: 'tok', item: 'fx_tok30', destination: { kind: 'pile', pos: [0, 0, 0] } }],
        }),
      ],
    });

    const entities = new BlockEntities(registry, 1);
    const site = new AuthoredSite(1, registry, makeScale(0.5), registry.layouts.get('fx_layout')!);
    const h = createCraftHarness(registry, start, { entities, position: [0, 1, 0] });
    furnishSitePlacements(site, site.authoredPlacements, h.inventory);
    expect([...entities.all].some((e) => e.type === 'fx_bench30')).toBe(true);
    expect(h.runCraft('fx_r30')).toBeUndefined();
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_out30')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.admittedRecipes.has('fx_r30')).toBe(true);
    expect(closure.presentItems.has('fx_out30')).toBe(true);
  });

  it('31. unserved machine used as a sharpening wheel sharpens a blade when the method lists no qualities', () => {
    const { registry, start } = buildValidated({
      powerDevices: [{ id: 'fx_wheel_dev31', kind: 'consumer', priority: 0, demandWatts: 300 }],
      furniture: [
        makeFurnitureJson('fx_wheel31', {
          power: { device: 'fx_wheel_dev31', enabled: true, fuelLitres: 0 },
          workstation: { id: 'fx_wheel_ws31', qualities: {}, workFactorBonus: 0 },
        }),
      ],
      items: [makeItemJson('fx_blade31')],
      recipes: [
        makeRecipeJson('fx_sharpen31', {
          kind: 'repair',
          activation: 'sharpen',
          workstation: 'fx_wheel_ws31',
          result: { item: 'fx_blade31', count: 1 },
          qualities: {},
          repair: { skill: 'crafting', amount: 0.3, perSkill: 0, ceiling: topConditionBandWord },
        }),
      ],
      templates: [makeTemplateJson('fx_tpl31', { w: { furniture: 'fx_wheel31' } }, [['w']])],
      layouts: [
        makeLayoutJson('fx_layout', {
          buildings: [{ template: 'fx_tpl31', position: [0, 1, 0], rotation: 0 }],
        }),
      ],
      starts: [
        makeStartJson({
          recipes: ['fx_sharpen31'],
          kit: [{ id: 'blade', item: 'fx_blade31', condition: 0.5, destination: { kind: 'hand', role: 'dominant' } }],
        }),
      ],
    });

    const { session } = createAuthoredSiteSession(registry, start, { spawn: [0, 1, 0] });
    const wheel = [...session.entities.all].find((e) => e.type === 'fx_wheel31')!;
    expect(wheel).toBeDefined();
    session.power!.advance(simTimestamp(0));
    expect(session.power!.machineRefusal(wheel)).toBeDefined();
    expect(session.sharpening.activate('right', wheel)).toBeUndefined();
    runQueueToCompletion(session.queue);
    expect(session.inventory.hands.right!.condition).toBeGreaterThan(0.5);

    const closure = closureForStart(registry, start);
    expect(closure.getInternalError()).toBeUndefined();
    expect(closure.operationalMachines.has('fx_wheel31')).toBe(false);
    expect(closure.admittedRecipes.has('fx_sharpen31')).toBe(true);
  });

  it('32. tool with zero draw and an empty slot completes a craft', () => {
    const { registry, start } = buildValidated({
      items: [
        makeItemJson('fx_cell32', { consumable: { capacity: 10 } }),
        makeItemJson('fx_zd_tool32', {
          tool: { qualities: { fxzdq32: 1 } },
          consumableSlot: {
            accepts: ['fx_cell32'],
            swapSimSeconds: 1,
            drainPerGameHour: Number.MIN_VALUE,
          },
        }),
        makeItemJson('fx_tok32'),
        makeItemJson('fx_out32'),
      ],
      recipes: [
        makeRecipeJson('fx_r32', {
          result: { item: 'fx_out32', count: 1 },
          qualities: { fxzdq32: 1 },
          components: [[{ item: 'fx_tok32', count: 1 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          recipes: ['fx_r32'],
          kit: [
            { id: 'tool', item: 'fx_zd_tool32', destination: { kind: 'pile', pos: [0, 0, 0] } },
            { id: 'tok', item: 'fx_tok32', destination: { kind: 'pile', pos: [0, 0, 0] } },
          ],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    const tool = [...h.inventory.items()].find(({ item }) => item.type === 'fx_zd_tool32')!.item;
    expect(tool.slots?.[CONSUMABLE_SLOT]).toBeUndefined();
    expect(h.runCraft('fx_r32')).toBeUndefined();
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_out32')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.admittedRecipes.has('fx_r32')).toBe(true);
  });

  it('33. zero-weight quota building supplies its sole component to fund the craft', () => {
    const { registry, start } = buildValidated({
      items: [makeItemJson('fx_qtok33'), makeItemJson('fx_out33')],
      furniture: [makeFurnitureJson('fx_qshelf33')],
      recipes: [
        makeRecipeJson('fx_r33', {
          result: { item: 'fx_out33', count: 1 },
          components: [[{ item: 'fx_qtok33', count: 1 }]],
        }),
      ],
      templates: [
        makeTemplateJson('fx_filler_tpl33', {}, [['..'], ['..']], { eligibility: { settlementKinds: ['city'] } }),
        makeTemplateJson(
          'fx_quota_tpl33',
          {
            s: {
              furniture: 'fx_qshelf33',
              items: [{ item: 'fx_qtok33', count: 1, placement: 'surface' }],
            },
          },
          [['s.'], ['..']],
          { eligibility: { settlementKinds: ['city'] } },
        ),
      ],
      mapPools: [
        {
          id: 'fx_quota_pool33',
          choices: [
            { ref: { kind: 'template', id: 'fx_filler_tpl33' }, weight: 1 },
            { ref: { kind: 'template', id: 'fx_quota_tpl33' }, weight: 0, atLeast: 1 },
          ],
        },
      ],
      scenarios: [
        {
          ...structuredClone(rawCityScenario),
          id: 'fx_quota_city33',
          composition: undefined,
          city: {
            ...(structuredClone(rawCityScenario.city) as Record<string, unknown>),
            blocksX: 2,
            blocksZ: 1,
            blockX: 24,
            blockZ: 24,
            street: 6,
            pad: 2,
            gap: 2,
            rows: 2,
            bounds: undefined,
            ring: undefined,
            lots: undefined,
            perimeter: undefined,
            streetProps: undefined,
            underground: undefined,
            service: undefined,
            paving: undefined,
            fillRows: undefined,
            pool: 'fx_quota_pool33',
          },
        },
      ],
      starts: [makeStartJson({ site: 'fx_quota_city33', recipes: ['fx_r33'] })],
    });

    const scenario = registry.scenarios.get('fx_quota_city33')!;
    if (scenario.kind !== 'assembledCity') {
      throw new Error('Expected assembledCity');
    }
    const site = new ScenarioCitySite({ seed: 1, registry, scale: makeScale(0.5), scenario });
    expect(site.placements.some((p) => p.template.id === 'fx_quota_tpl33')).toBe(true);
    const h = createCraftHarness(registry, start, { entities: new BlockEntities(registry, 1) });
    furnishSitePlacements(site, site.placements, h.inventory);
    const spawned = [...h.inventory.items()].find(({ item }) => item.type === 'fx_qtok33');
    expect(spawned).toBeDefined();
    expect(collectFurnitureItemToPile(h, spawned!.item, [0, 0, 0])).toBe(true);
    expect(h.runCraft('fx_r33')).toBeUndefined();
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_out33')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.presentItems.has('fx_qtok33')).toBe(true);
    expect(closure.admittedRecipes.has('fx_r33')).toBe(true);
  });

  it('34. two optional children both appear and both contribute to a craft', () => {
    const { registry, start } = buildValidated({
      items: [makeItemJson('fx_opt_a34'), makeItemJson('fx_opt_b34'), makeItemJson('fx_out34')],
      furniture: [makeFurnitureJson('fx_shelf34')],
      recipes: [
        makeRecipeJson('fx_r34', {
          result: { item: 'fx_out34', count: 1 },
          components: [[{ item: 'fx_opt_a34', count: 1 }], [{ item: 'fx_opt_b34', count: 1 }]],
        }),
      ],
      templates: [
        makeTemplateJson('fx_start_tpl34', {}, [['....'], ['....'], ['....'], ['....']]),
        makeTemplateJson(
          'fx_opt_tpl_a34',
          {
            s: { furniture: 'fx_shelf34', items: [{ item: 'fx_opt_a34', count: 1, placement: 'surface' }] },
          },
          [['s.'], ['..']],
        ),
        makeTemplateJson(
          'fx_opt_tpl_b34',
          {
            s: { furniture: 'fx_shelf34', items: [{ item: 'fx_opt_b34', count: 1, placement: 'surface' }] },
          },
          [['s.'], ['..']],
        ),
      ],
      scenarios: [
        {
          ...structuredClone(rawComposedScenario),
          id: 'fx_opt_site34',
          bounds: { x0: 0, x1: 64, z0: 0, z1: 64 },
          ground: 1,
          lootContext: { tier: 'Tier1', usage: ['Residential'] },
          woodlands: [],
          relief: undefined,
          anchors: [],
          waves: undefined,
          guarantee: {},
          links: [],
          population: { authoredMarkers: false, roaming: [] },
          eventRules: [],
          start: { ask: 'home', stand: 'door' },
          asks: [
            { kind: 'place', id: 'home', template: rawEntranceTemplateId, at: [4, 4] },
            {
              kind: 'compound',
              id: 'opt_a',
              chance: 0.99,
              cellMetres: 16,
              size: [8, 8],
              children: [{ id: 'c1', template: 'fx_opt_tpl_a34', at: [0, 0], rotation: 0 }],
            },
            {
              kind: 'compound',
              id: 'opt_b',
              chance: 0.99,
              cellMetres: 16,
              size: [8, 8],
              children: [{ id: 'c1', template: 'fx_opt_tpl_b34', at: [0, 0], rotation: 0 }],
            },
          ],
        },
      ],
      starts: [makeStartJson({ site: 'fx_opt_site34', recipes: ['fx_r34'] })],
    });

    const scenario = registry.scenarios.get('fx_opt_site34')!;
    if (scenario.kind !== 'composedSite') {
      throw new Error('Expected composedSite');
    }
    const composed = composeLayout(1, registry, scenario);
    const placedTemplates = new Set(composed.layout.buildings.map((b) => b.template));
    expect(placedTemplates.has('fx_opt_tpl_a34')).toBe(true);
    expect(placedTemplates.has('fx_opt_tpl_b34')).toBe(true);

    const site = new AuthoredSite(1, registry, makeScale(0.5), composed.layout, {
      eventRules: composed.eventRules,
      composition: composed.composition,
    });
    const h = createCraftHarness(registry, start, { entities: new BlockEntities(registry, 1) });
    furnishSitePlacements(site, site.authoredPlacements, h.inventory);
    const itemA = [...h.inventory.items()].find(({ item }) => item.type === 'fx_opt_a34');
    const itemB = [...h.inventory.items()].find(({ item }) => item.type === 'fx_opt_b34');
    expect(itemA).toBeDefined();
    expect(itemB).toBeDefined();
    expect(collectFurnitureItemToPile(h, itemA!.item, [0, 0, 0])).toBe(true);
    expect(collectFurnitureItemToPile(h, itemB!.item, [0, 0, 0])).toBe(true);
    expect(h.runCraft('fx_r34')).toBeUndefined();
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_out34')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.presentItems.has('fx_opt_a34')).toBe(true);
    expect(closure.presentItems.has('fx_opt_b34')).toBe(true);
    expect(closure.admittedRecipes.has('fx_r34')).toBe(true);
  });

  it('35. vehicle engine charges a battery that is removed and powers a tool it could not run before', () => {
    const bat = structuredClone(rawCarBattery);
    const eng = structuredClone(rawHatchbackEngine);
    const engVeh = eng.vehicle as Record<string, unknown>;
    const engSpec = engVeh.engine as Record<string, unknown>;
    const { registry, start } = buildValidated({
      items: [
        {
          ...eng,
          id: 'fx_eng35',
          name: 'fx_eng35',
          vehicle: { ...engVeh, engine: { ...engSpec, chargingWatts: 36_000 } },
        },
        {
          ...bat,
          id: 'fx_bat35',
          name: 'fx_bat35',
          consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 3_600_000_000 } },
        },
        makeItemJson('fx_tool35', {
          tool: { qualities: { fxq35: 1 } },
          consumableSlot: { accepts: ['fx_bat35'], swapSimSeconds: 1, drainPerGameHour: 50 },
        }),
        makeItemJson('fx_tok35'),
        makeItemJson('fx_out35'),
      ],
      recipes: [
        makeRecipeJson('fx_r35', {
          result: { item: 'fx_out35', count: 1 },
          timeGameMinutes: 60,
          qualities: { fxq35: 1 },
          components: [[{ item: 'fx_tok35', count: 1 }]],
        }),
      ],
      vehicleBlueprints: [
        cloneHatchbackBlueprint('fx_car35', {
          enginePart: 'fx_eng35',
          batteryPart: 'fx_bat35',
          batteryService: { mount: 'car_battery', qualities: {}, timeGameMinutes: 1 },
        }),
      ],
      layouts: [
        makeLayoutJson('fx_layout', {
          ground: 0.5,
          player: { position: [2, 1, 2], bearing: 0 },
          vehicles: [
            {
              blueprint: 'fx_car35',
              placementKey: 'v35',
              position: [14, 0.5, 14],
              facing: 'n',
              charge: { battery: 0.2 },
              liquids: { [FUEL_TANK_ID]: { liquid: 'gasoline', volumeMicrolitres: 5_000_000 } },
            },
          ],
        }),
      ],
      starts: [
        makeStartJson({
          recipes: ['fx_r35'],
          kit: [
            { id: 'tool', item: 'fx_tool35', destination: { kind: 'pile', pos: [30, 1, 30] } },
            { id: 'tok', item: 'fx_tok35', destination: { kind: 'pile', pos: [30, 1, 30] } },
          ],
        }),
      ],
    });

    const { session, run, hold, finishWork, runCraft } = createAuthoredSiteSession(registry, start, {
      withVehicles: true,
    });
    const vehicleId = firstVehicleId(session.inventory);
    const vehicle = session.inventory.vehicles.get(vehicleId)!;
    const batFitting = vehicle.fittings.find(({ id }) => id === 'battery')!;
    const batItem = batFitting.item;
    const initialCharge = consumableCharge(registry, batItem);
    expect(initialCharge).toBeGreaterThan(7.2);
    expect(initialCharge).toBeLessThan(50);

    expect(session.seat.sit(vehicleId)).toBe('seated');
    run(VEHICLE_STEP * 2);
    hold({ starter: true });
    run(2);
    hold({});
    expect(session.inventory.vehicles.driven(vehicleId)?.powertrain?.running).toBe(true);
    for (let i = 0; i < 600 && batteryEnergy(registry, batItem) < 50 * 3_600_000_000; i += 1) {
      session.frame(VEHICLE_STEP);
    }
    expect(energyHeld(registry, batteriesOf(registry, vehicle))).toBeGreaterThanOrEqual(50 * 3_600_000_000);
    expect(batteryEnergy(registry, batItem)).toBeGreaterThanOrEqual(50 * 3_600_000_000);
    hold({ starter: true });
    run(2);
    hold({});
    expect(session.inventory.vehicles.driven(vehicleId)?.powertrain?.running).toBe(false);
    const way = ownDoorway(session);
    session.seat.door(way);
    run(3);
    expect(session.seat.leave(way)).toBe('left');
    run(VEHICLE_STEP * 2);
    expect(vehicleOpeningPlan(session.inventory, vehicleId, 'bonnet').ok).toBe(true);
    session.inventory.vehicles.setOpen(registry, vehicleId, 'bonnet', true);
    const parkedVehicle = session.inventory.vehicles.get(vehicleId)!;
    const batSite = parkedVehicle.sites.find(({ id }) => id === 'battery')!;
    expect(
      session.crafting.servicePart({
        target: { kind: 'vehicle', vehicleId, site: batSite },
        operation: 'remove',
      }),
    ).toBeUndefined();
    expect(finishWork(session.inventory.vehicles.get(vehicleId)!.work!)).toBeUndefined();
    expect(session.inventory.vehicles.get(vehicleId)!.fittings.some(({ id }) => id === 'battery')).toBe(false);
    const tool = [...session.inventory.items()].find(({ item }) => item.type === 'fx_tool35')!.item;
    const tok = [...session.inventory.items()].find(({ item }) => item.type === 'fx_tok35')!.item;
    const feet = session.inventory.dropFeet()!;
    expect(session.inventory.move(tool, { kind: 'pile', pos: feet }).ok).toBe(true);
    expect(session.inventory.move(tok, { kind: 'pile', pos: feet }).ok).toBe(true);
    expect(swapConsumable(session.inventory, tool, batItem, () => ({ kind: 'pile', pos: feet }))).toBeUndefined();
    expect(runCraft('fx_r35')).toBeUndefined();
    expect([...session.inventory.items()].some(({ item }) => item.type === 'fx_out35')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.runnableVehicles.size).toBeGreaterThan(0);
    expect(closure.itemCharge.get('fx_bat35') ?? 0).toBeGreaterThanOrEqual(50 * 3_600_000_000);
    expect(closure.admittedRecipes.has('fx_r35')).toBe(true);
  });

  it('36. book read and then consumed as a component completes the craft with one book', () => {
    const { registry, start } = buildValidated({
      items: [
        makeItemJson('fx_book36', {
          category: 'book',
          book: { title: 'Book 36', readingGameMinutes: 5, recipes: ['fx_r36'] },
        }),
        makeItemJson('fx_out36'),
      ],
      recipes: [
        makeRecipeJson('fx_r36', {
          result: { item: 'fx_out36', count: 1 },
          components: [[{ item: 'fx_book36', count: 1 }]],
        }),
      ],
      layouts: [makeLayoutJson('fx_layout')],
      starts: [
        makeStartJson({
          kit: [{ id: 'book', item: 'fx_book36', destination: { kind: 'hand', role: 'dominant' } }],
        }),
      ],
    });

    const h = createCraftHarness(registry, start);
    const book = h.inventory.hands.right!;
    expect(h.character.knownRecipes.has('fx_r36')).toBe(false);
    const reading = bookReadingHooks(h.inventory, h.character, () => undefined);
    expect(reading.validate(book.uid)).toBeUndefined();
    reading.finish(book.uid);
    expect(h.character.knownRecipes.has('fx_r36')).toBe(true);
    expect(h.inventory.move(book, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    expect(h.runCraft('fx_r36')).toBeUndefined();
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_out36')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.admittedRecipes.has('fx_r36')).toBe(true);
    expect(closure.presentItems.has('fx_out36')).toBe(true);
  });

  it('37. burnt block cleared yields its rubble drop', () => {
    const { registry, start } = buildValidated({
      items: [makeItemJson('fx_ash37'), makeItemJson('fx_out37')],
      blockMaterials: [
        {
          ...structuredClone(rawBlockMat),
          id: 'fx_char_mat37',
          span: 0,
          breakable: true,
          crumblesUnderLoad: false,
          rubbleClearTimeGameMinutes: 1,
          rubble: [{ item: 'fx_ash37', count: 1 }],
          fallsTo: { block: 'fx_char_blk37' },
          flammability: undefined,
        },
        {
          ...structuredClone(rawBlockMat),
          id: 'fx_burn_mat37',
          span: 1,
          breakable: false,
          crumblesUnderLoad: false,
          rubbleClearTimeGameMinutes: 1,
          rubble: [],
          fallsTo: { block: 'fx_burn_blk37' },
          flammability: { ignitionStrength: 1, burnDurationGameMinutes: 1, burnsTo: 'fx_char_blk37' },
        },
      ],
      blocks: [
        {
          ...structuredClone(rawSolidBlock),
          id: 'fx_char_blk37',
          name: 'Char Block 37',
          material: 'fx_char_mat37',
          solid: true,
          color: '#333333',
          footsteps: undefined,
        },
        {
          ...structuredClone(rawSolidBlock),
          id: 'fx_burn_blk37',
          name: 'Burn Block 37',
          material: 'fx_burn_mat37',
          solid: true,
          color: '#885522',
          footsteps: undefined,
          burnsTo: 'fx_char_blk37',
        },
      ],
      recipes: [
        makeRecipeJson('fx_r37', {
          result: { item: 'fx_out37', count: 1 },
          components: [[{ item: 'fx_ash37', count: 1 }]],
        }),
      ],
      templates: [makeTemplateJson('fx_tpl37', { b: 'fx_burn_blk37' }, [['b']])],
      layouts: [
        makeLayoutJson('fx_layout', {
          buildings: [{ template: 'fx_tpl37', position: [2, 1, 2], rotation: 0 }],
        }),
      ],
      starts: [
        makeStartJson({
          recipes: ['fx_r37'],
          fires: [{ cell: [4, 2, 4], strength: 5 }],
        }),
      ],
    });

    const layout = registry.layouts.get(start.site)!;
    const scale = { ...makeScale(0.5), minCy: 0, maxCy: 1 };
    const site = new AuthoredSite(1, registry, scale, layout);
    const evaluator = terrainFor(site, registry, scale, 1);
    const world = new World();
    const terrain = new CanonicalTerrain(world, evaluator);
    installColumn(world, evaluator.generateColumn(0, 0));
    const cell: Vec3 = [4, 2, 4];
    expect(world.getBlock(cell[0], cell[1], cell[2])).toBe(registry.blockIds.get('fx_burn_blk37'));
    expect(world.getBlock(2, 1, 2)).not.toBe(registry.blockIds.get('fx_burn_blk37'));

    const fire = new Fire(world);
    const rubbleClearing = worldRubbleClearing(world, registry);
    const clearRubble = (target: Readonly<Vec3>): string | undefined => {
      const edited = world.setBlock(target[0], target[1], target[2], 0);
      if (edited.length === 0) {
        return coreMessage(registry, 'noRoom');
      }
      world.rubble.release(target);
      return undefined;
    };
    const h = createCraftHarness(registry, start, {
      position: [4, 2, 3],
      rubble: rubbleClearing,
      clearRubble,
    });
    applyStartState(h.inventory, start, {
      fresh: true,
      calendar: h.sim.calendar,
      character: h.character,
      body: new Body(claimed(registry.body, 'player')!),
      damageCell: (target, amount) => world.blockDamage.record(terrain, registry, target, amount),
      igniteCell: (target, strength) => fire.ignite(terrain, registry, target, strength),
    });
    fire.tick(terrain, registry, gameSeconds(120), 10);
    expect(standingRubble(world, registry, cell)).toBe('fx_char_blk37');

    const preview = h.commands.previewTakeApartCell(cell);
    expect(preview.refusal).toBeUndefined();
    expect(preview.identity).toBeDefined();
    expect(h.commands.takeApartCell(cell, preview.identity!)).toBeUndefined();
    expect(h.finishWork()).toBeUndefined();
    expect(standingRubble(world, registry, cell)).toBeUndefined();
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_ash37')).toBe(true);
    expect(h.runCraft('fx_r37')).toBeUndefined();
    expect([...h.inventory.items()].some(({ item }) => item.type === 'fx_out37')).toBe(true);

    const closure = closureForStart(registry, start);
    expect(closure.presentItems.has('fx_ash37')).toBe(true);
    expect(closure.admittedRecipes.has('fx_r37')).toBe(true);
  });
});
