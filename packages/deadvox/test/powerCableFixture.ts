// The wired plant and shed the cable cases share.

import type { FurnitureDef, Registry } from '@skelly/engine/content';
import type { BlockEntities } from '@skelly/engine/internal/core/blockEntities.ts';
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import type { PlacedPowerDevice } from '@skelly/engine/internal/core/sitePower.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import type { SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { type BlockEntity, Chunk, makeScale, type Vec3, World } from '@skelly/engine/world';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { BASE_DAY_CYCLE } from './dayPhaseFixture.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { bluntBlowLanding } from './pieceBlows.ts';

export const base = startupContent().registry;
export const kindOf = (type: string) => base.powerDevices.get(base.furniture.get(type)!.power!.device)!.kind;
/** The piece a placement recipe builds. */
export const builtType = (recipe: string) => {
  const { result } = base.recipes.get(recipe) ?? registry.recipes.get(recipe)!;
  if (!('entity' in result)) {
    throw new Error(`${recipe} builds no piece`);
  }
  return result.entity;
};
export const FLOODLIGHT = 'build_floodlight';
export const SIREN = 'build_siren';
/** The first admitted powered furniture type whose definition passes `test`. */
export const poweredType = (test: (id: string, power: NonNullable<FurnitureDef['power']>) => boolean) =>
  [...base.furniture.values()].find(({ id, power }) => power && test(id, power))!.id;
// The generator carries fuel, so switching it on powers its building. The lamps are found switched on, and are not the
// piece the floodlight recipe builds, so a built floodlight stays apart from them.
export const generatorType = poweredType((id, { fuelLitres }) => kindOf(id) === 'generator' && fuelLitres > 0);
export const lampType = poweredType(
  (id, { light, enabled }) => light !== undefined && enabled && id !== builtType(FLOODLIGHT),
);
/** Whether a furniture type's power device is a switch the player works only by its cables. */
const cableOnlySwitch = (type: string) => {
  const device = base.powerDevices.get(base.furniture.get(type)?.power?.device ?? '');
  return device?.kind === 'switch' && device.cableOnly === true;
};
/** The placement recipe that builds a cable-only switch box. */
export const SWITCH_BOX_BUILD = [...base.recipes.values()].find(
  ({ result }) => 'entity' in result && cableOnlySwitch(result.entity),
)!.id;
export const switchBoxType = builtType(SWITCH_BOX_BUILD);
export const breakerType = poweredType((id) => kindOf(id) === 'switch' && id !== switchBoxType);
/** The floodlight's recipe building a breaker, so a ruined breaker can be rebuilt where it stood. */
export const BREAKER_BUILD = 'fixture_build_breaker';
export const CABLE = [...base.items.values()].find((def) => def.cable)!.id;
export const SHORT_CABLE = 'fixture_short_cable';
/** A cable that only just reaches from the generator to the shed lamp where they stand. */
export const TIGHT_CABLE = 'fixture_tight_cable';
/** A short cable whose plug outlasts a walk to its limit, so the walk happens while the job runs. */
export const SLOW_CABLE = 'fixture_slow_cable';
export const FUELLED = [...base.furniture.values()].find(({ power }) => (power?.fuelLitres ?? 0) > 0)!.id;

// Two buildings beside the spawn: a plant with a generator, a breaker and a lamp, and a shed with only a lamp; a lamp
// in the far corner of the yard, beyond the player's reach; and a floodlight on its own porch grid. Every piece is one
// cell, so a box gap counts whole cells; the short cable spans one cell's gap and no more.
export const plant = { min: [2, 1, 3] as Vec3, max: [5, 4, 8] as Vec3 };
export const shed = { min: [6, 1, 3] as Vec3, max: [9, 4, 8] as Vec3 };
const regions = [
  { grid: 'plant', ...plant },
  { grid: 'shed', ...shed },
];
export const device = (type: string, pos: Vec3, grid: string): PlacedPowerDevice => ({
  type,
  pos,
  grid,
  entitySpec: { type, pos, size: [1, 1, 1], facing: 'n' },
});
export const devices = [
  device(generatorType, [3, 1, 4], 'plant'),
  device(lampType, [3, 1, 6], 'plant'),
  device(lampType, [7, 1, 6], 'shed'),
  device(breakerType, [3, 1, 7], 'plant'),
  device(lampType, [14, 1, 14], 'yard'),
  device(builtType(FLOODLIGHT), [5, 1, 8], 'porch'),
];
/** A switch box a placement authors into the plant, outside the fixture's usual devices. */
export const authoredBox = device(switchBoxType, [4, 1, 6], 'plant');
export const [generator, plantLamp, shedLamp, breaker, farLamp, porchLight] = devices as [
  PlacedPowerDevice,
  PlacedPowerDevice,
  PlacedPowerDevice,
  PlacedPowerDevice,
  PlacedPowerDevice,
  PlacedPowerDevice,
];
export const batteryType = poweredType((id) => kindOf(id) === 'battery');
/** The shed's own store, for cases whose shed holds energy. */
export const shedBattery = device(batteryType, [8, 1, 6], 'shed');
export const blockSize = 0.5;
/** The short cable's length in cells: enough to lay it beside the spawn, short enough to stretch within reach. */
const SHORT_CELLS = 5;
const FLOOR = base.blockIds.get('concrete')!;
type ItemDef = NonNullable<ReturnType<typeof base.items.get>>;
const cableDef = base.items.get(CABLE)!;
export const REMOTE = [...base.items.values()].find((def) => def.remote)!.id;
export const SHORT_REMOTE = 'fixture_short_remote';
const AIR = 0;
const remoteDef = base.items.get(REMOTE)!;
/** How long a fixture's plug, unplug or pairing job takes: long enough to walk out of reach meanwhile. */
export const JOB_SECONDS = 10;
export const registry = {
  ...base,
  furniture: new Map(
    [...base.furniture].map(([id, def]) => [id, { ...def, size: [1, 1, 1] as Vec3, shape: undefined }]),
  ),
  items: new Map<string, ItemDef>([
    ...base.items,
    [
      CABLE,
      {
        ...cableDef,
        cable: {
          ...cableDef.cable!,
          plugSimSeconds: simSeconds(JOB_SECONDS),
          unplugSimSeconds: simSeconds(JOB_SECONDS),
        },
      },
    ],
    [REMOTE, { ...remoteDef, remote: { ...remoteDef.remote!, pairSimSeconds: simSeconds(JOB_SECONDS) } }],
    [SHORT_REMOTE, { ...remoteDef, id: SHORT_REMOTE, remote: { ...remoteDef.remote!, rangeMetres: blockSize } }],
    [
      SHORT_CABLE,
      { ...cableDef, id: SHORT_CABLE, cable: { ...cableDef.cable!, lengthMetres: SHORT_CELLS * blockSize } },
    ],
    [
      TIGHT_CABLE,
      { ...cableDef, id: TIGHT_CABLE, cable: { ...cableDef.cable!, lengthMetres: (SHORT_CELLS - 1) * blockSize } },
    ],
    [
      SLOW_CABLE,
      {
        ...cableDef,
        id: SLOW_CABLE,
        cable: {
          ...cableDef.cable!,
          lengthMetres: SHORT_CELLS * blockSize,
          plugSimSeconds: simSeconds(JOB_SECONDS),
        },
      },
    ],
  ]),
  recipes: new Map([
    ...base.recipes,
    [BREAKER_BUILD, { ...base.recipes.get(FLOODLIGHT)!, id: BREAKER_BUILD, result: { entity: breakerType, count: 1 } }],
  ]),
};

/**
 * A builder's start: the given recipes, the skill the first asks, and inputs for as many of its builds and every
 * quality's tool at the feet, so a build runs the way a player starts it.
 */
export const builderOf = (recipes: readonly string[], builds: number) => {
  const recipe = base.recipes.get(recipes[0]!)!;
  const feet: Vec3 = [5, 1, 5];
  const tools = Object.keys(recipe.qualities).map(
    (quality) => [...base.items.values()].find((def) => (def.tool?.qualities[quality] ?? 0) > 0)!.id,
  );
  const inputs: { item: string; count: number }[] = [
    ...recipe.components.map((options) => {
      const { item, count } = options.find((option) => 'item' in option)!;
      return { item, count: count * builds };
    }),
    ...tools.map((item) => ({ item, count: 1 })),
  ];
  const start = [...base.starts.values()][0]!;
  return {
    ...start,
    recipes: [...recipes],
    skills: { ...recipe.skills },
    kit: inputs.map(({ item, count }, index) => ({
      id: `input_${index}`,
      item,
      count,
      destination: { kind: 'pile' as const, pos: feet },
    })),
  };
};
export const builder = builderOf([FLOODLIGHT], 1);
/** Two builds, either recipe; a save cannot carry the fixture's breaker recipe, so only unsaved cases use it. */
export const rebuilder = builderOf([FLOODLIGHT, BREAKER_BUILD], 2);

/** A fixture step that must succeed for the case to mean anything; a refusal names the step. */
export const arrange = (refusal: unknown, step: string) => {
  if (refusal !== undefined) {
    throw new Error(`Could not ${step}: ${JSON.stringify(refusal)}`);
  }
};

// Every placement stands in column 0,0, which arrives with them, so a gone piece reads gone rather than not streamed
// in. Column 1,0 furnishes one fuelled piece that no placement names, as content furnishes a city's.
const columnSource = (furniture: NonNullable<PlacedPowerDevice['entitySpec']>[]) => ({
  furnitureIn: (cx: number, cz: number) => {
    if (cx === 0 && cz === 0) {
      return furniture.map((spec) => ({ spec, loot: [] }));
    }
    return cx === 1 && cz === 0
      ? [
          {
            spec: { type: FUELLED, pos: [20, 1, 4] as Vec3, size: [1, 1, 1] as Vec3, facing: 'n' as const },
            loot: [],
          },
        ]
      : [];
  },
  lootPointsIn: () => [],
  supplySourcesIn: () => [[0, 0] as const],
  actorsIn: () => [],
});

/** The socket holding one end of a laid cable, at the piece that holds that end. */
const endOfCable = (entities: BlockEntities, cableUid: number, end: 'host' | 'far') => {
  for (const host of entities.cabled()) {
    for (const { item, socket, to } of host.cables ?? []) {
      if (item.uid === cableUid && to) {
        return end === 'host' ? { entity: host, socket } : { entity: entities.byUid(to.piece)!, socket: to.socket };
      }
    }
  }
  throw new Error('No such laid cable');
};

export const fixture = (
  restore?: SaveSnapshot,
  start?: ReturnType<typeof builderOf>,
  placements: readonly PlacedPowerDevice[] = devices,
  {
    powerRegions = regions,
    furniture = placements.map(({ entitySpec }) => entitySpec!),
    input,
    content = registry,
    audio = { play: () => undefined },
    piecesSolid = false,
    opaque = false,
    onTurretShot,
    actorReady,
    startAt = 43_200,
  }: {
    powerRegions?: typeof regions;
    furniture?: NonNullable<PlacedPowerDevice['entitySpec']>[];
    /** A router's controls, for a case that drives the hands through input. */
    input?: Parameters<typeof createSession>[0]['controls'];
    /** Content other than the cable cases', for a case that needs pieces at their real size. */
    content?: Registry;
    /** For a case that listens. */
    audio?: Parameters<typeof createSession>[0]['audio'];
    /** Bodies stop at furniture, as in play; the cable cases walk through it. */
    piecesSolid?: boolean;
    /** Walls and pieces stop sight too, as in play; the cable cases see through everything. */
    opaque?: boolean;
    onTurretShot?: Parameters<typeof createSession>[0]['onTurretShot'];
    /** Which ground actors may move and be met on; all of it when left out. */
    actorReady?: Parameters<typeof createSession>[0]['actorReady'];
    /** When a new game begins, in game seconds of the calendar; noon when left out. */
    startAt?: number;
  } = {},
) => {
  const world = new World();
  const chunk = new Chunk(0, 0, 0);
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      chunk.set(x, 0, z, FLOOR);
    }
  }
  world.addChunk(chunk);
  const scale = makeScale(blockSize);
  const source = columnSource(furniture);
  let walkingHome = false;
  /** Cells a case walls off, so nothing can be set down in them. */
  const walls = new Set<string>();
  const wall = ([x, y, z]: Vec3, solid: boolean) => {
    // A case may wall past the chunk, where only the session's solidity reads it.
    if (x >= 0 && x < 16 && z >= 0 && z < 16) {
      chunk.set(x, y, z, solid ? FLOOR : AIR);
    }
    if (solid) {
      walls.add(`${x},${y},${z}`);
    } else {
      walls.delete(`${x},${y},${z}`);
    }
  };
  let stands: BlockEntities | undefined;
  const session = createSession({
    registry: { ...content, dayCycle: BASE_DAY_CYCLE },
    actorFigureFiles: stackActorFigureFiles(content),
    world,
    scale,
    terrainDestruction: { terrain: new CanonicalTerrain(world, fixtureTerrain({ scale })), source },
    seed: 7,
    start: startAt,
    ...(restore ? { restore } : {}),
    ...(start ? { startState: { def: start } } : {}),
    spawn: [5, 1, 5],
    ready: () => true,
    ...(actorReady ? { actorReady } : {}),
    isSolid: (x, y, z) => y === 0 || walls.has(`${x},${y},${z}`) || (piecesSolid && stands?.isSolid(x, y, z) === true),
    isOpaque: (x, y, z) => opaque && (walls.has(`${x},${y},${z}`) || stands?.obstructs(x, y, z, 'sight') === true),
    ...(onTurretShot ? { onTurretShot } : {}),
    powerDevices: placements,
    powerRegions,
    controls: input ?? {
      active: () => true,
      intent: () => (walkingHome ? { ...IDLE, right: -1, walk: true } : IDLE),
      yaw: () => 0,
      pitch: () => 0,
      walking: () => true,
      descending: () => false,
    },
    audio,
    notice: () => undefined,
    onRead: () => undefined,
  });
  stands = session.entities;
  if (!restore) {
    session.onColumn(0, 0, source);
  }
  session.sim.paused = false;
  const { power } = session;
  const piece = (placed: Pick<PlacedPowerDevice, 'pos'>): BlockEntity => session.entities.atOrigin(placed.pos)!;
  const supply = (placed: PlacedPowerDevice) => power!.control(piece(placed))?.supply;
  const move = (placed: PlacedPowerDevice, to: Vec3) => {
    arrange(session.liftFurniture(piece(placed).uid), 'lift the piece');
    arrange(session.placeFurniture(to), 'set the piece down');
  };
  const ruin = (entity: BlockEntity) => {
    const { durability } = registry.furniture.get(entity.type)!.breach;
    if (session.bashFurniture(entity, bluntBlowLanding(registry, entity.type, durability)) !== 'ruined') {
      throw new Error('Could not ruin the piece');
    }
  };
  const holdCable = (type = CABLE, side: 'left' | 'right' = 'right') => {
    const cable = session.inventory.create(type);
    if (!session.inventory.add(cable, { kind: 'hand', side })) {
      throw new Error('Could not hold fixture cable');
    }
    return cable;
  };
  /** Runs any queued job to its end, as a use held that long does. */
  const finish = () => session.sim.scheduler.advance(JOB_SECONDS + 1);
  /** A held use of the coil in `side` at a piece, and the job it starts run to its end; the refusal at the press. */
  const plug = (entity: BlockEntity, side: 'left' | 'right' = 'right', part?: `socket:${number}`) => {
    const refusal = session.cables.pressCable(side, session.inventory.hands[side]!, entity, part);
    finish();
    return refusal;
  };
  /** The ring's unplug at a socket, run to its end; the refusal the choice gets. */
  const unplug = (entity: BlockEntity, socket: number) => {
    const held = session.entities.plugAt(entity, socket)!;
    const itemUid = held.kind === 'lead' ? held.itemUid : held.cable.item.uid;
    const refusal = session.cableControl({ operation: 'unplug', entityUid: entity.uid, itemUid, socket });
    finish();
    return refusal;
  };
  const endOf = (cableUid: number, end: 'host' | 'far') => endOfCable(session.entities, cableUid, end);
  /** Plugs a held cable into `from`, then `to`; the refusal is the second press's. */
  const lay = (from: PlacedPowerDevice, to: Pick<PlacedPowerDevice, 'pos'>, type = CABLE) => {
    const cable = holdCable(type);
    arrange(plug(piece(from)), 'plug the first end');
    if (!session.entities.leadPiece()) {
      throw new Error('The first end did not plug in');
    }
    return { cable, refusal: plug(piece(to)) };
  };
  /** Builds a piece by its recipe at `pos` and runs the work to its end. */
  const build = (pos: Vec3, recipe = FLOODLIGHT): BlockEntity => {
    arrange(session.crafting.place(recipe, { kind: 'entity', pos, facing: 'n' }), 'start the build');
    const work = [...session.inventory.items()].find(({ item }) => item.work?.kind === 'craft')!.item.work!;
    session.sim.scheduler.advance((work.duration - work.elapsed) / session.sim.clock.ratio + 1);
    const built = session.entities.atOrigin(pos);
    if (!built || built.type !== builtType(recipe)) {
      throw new Error(`The build left no ${recipe} piece at ${pos.join()}`);
    }
    return built;
  };
  // The generator is found off, so a fresh fixture switches it on as the player would.
  // A case with no devices at all has no generator to switch on.
  if (!restore && placements.length > 0) {
    const found = placements.find(({ type }) => type === generatorType) ?? generator;
    arrange(session.powerControl(piece(found).uid, true), 'switch the generator on');
  }
  return {
    session,
    wall,
    power: power!,
    /** Walks west until `away` is out of reach, or for `seconds` when given. */
    walkHome: (away: BlockEntity, seconds?: number) => {
      walkingHome = true;
      for (let frame = 0; frame < (seconds ?? 2) * 60 && (seconds || session.inventory.canReachEntity(away)); frame++) {
        session.frame(1 / 60);
      }
      walkingHome = false;
    },
    piece,
    supply,
    move,
    holdCable,
    ruin,
    arrive: (cx: number, cz: number) => session.onColumn(cx, cz, source),
    lay,
    plug,
    unplug,
    endOf,
    finish,
    build,
    snapshot: () => session.snapshot({ worldId: 'cable-fixture', characterId: 'survivor' }),
  };
};
