import type { PlacedPowerDevice } from '@skelly/engine/internal/core/sitePower.ts';
import { simRate, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { type Item, toggleLight } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { Chunk, makeScale, type Vec3, World, worldOpaque } from '@skelly/engine/world';
import { describe, expect, it, vi } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { contentLookup, encodeFixture, formatVersion } from './snapshotTestSupport.ts';

vi.mock('@skelly/engine/internal/game/streamer.ts', () => {
  class Streamer {}
  // biome-ignore lint/style/useNamingConvention: the mocked module exports this class name.
  return { Streamer };
});

const base = startupContent().registry;
const scale = makeScale(0.5);
const shambler = base.actors.get('shambler')!;
const PATIENCE_SIM_SECONDS = 3;
/** Stands where it spawned and, unless it looks around, keeps facing the lamp, so only the lamp's own state changes. */
const watcher = (sightCone: number, looksAround: boolean): typeof shambler => ({
  ...shambler,
  speed: {
    ...shambler.speed,
    wanderMetresPerSimSecond: simRate(0),
    chaseMetresPerSimSecond: simRate(0),
  },
  agent: {
    ...shambler.agent!,
    stimulusMemorySimSeconds: PATIENCE_SIM_SECONDS,
    sightCone,
    wander: {
      ...shambler.agent!.wander,
      idleSimSeconds: { min: simSeconds(100_000), max: simSeconds(100_000) },
      ...(looksAround ? {} : { bodyLookArcDegrees: 0, headLookArcDegrees: 0 }),
    },
  },
});

const EYE: Vec3 = [3, 1, 4.5];
const LAMP: Vec3 = [26, 1, 4];
const WALL_X = 14;
const FLOOR = base.blockIds.get('concrete')!;
const device = (type: string, pos: Vec3): PlacedPowerDevice => ({
  type,
  pos,
  entitySpec: { type, pos, size: [...base.furniture.get(type)!.size], facing: 'n', fixed: true },
});
const lureLamp = device('electric_lamp', LAMP);
// The breaker and the generator stand by the player, who works them.
const BREAKER: Vec3 = [3, 1, 30];
const GENERATOR: Vec3 = [5, 1, 30];
const grid = [device('main_breaker', BREAKER), device('fuel_generator', GENERATOR)];

const [, shadeLift] = base.furniture.get('electric_lamp')!.power!.light!.offset!;
const { run: runIndicator, ...panel } = [...base.furniture.values()].find(({ power }) => power?.instruments)!.power!
  .instruments!;
const generator = base.furniture.get('fuel_generator')!;
/** A generator whose run lamp, which has no lure's reach, shines from the lure lamp's own emitter. */
const runLampGenerator: typeof generator = {
  ...generator,
  power: {
    ...generator.power!,
    instruments: {
      ...panel,
      run: { ...runIndicator, position: [0, 0, 0] },
      offset: [LAMP[0] - GENERATOR[0], LAMP[1] + shadeLift - GENERATOR[1], LAMP[2] - GENERATOR[2]],
    },
  },
};
const registryFor = ({
  sightCone,
  looksAround,
  runLamp,
}: Required<Pick<Options, 'sightCone' | 'looksAround' | 'runLamp'>>) => ({
  ...base,
  actors: new Map([...base.actors, ['shambler', watcher(sightCone, looksAround)]]),
  furniture: runLamp ? new Map([...base.furniture, [generator.id, runLampGenerator]]) : base.furniture,
});

interface Options {
  devices?: PlacedPowerDevice[];
  sightCone?: number;
  looksAround?: boolean;
  background?: boolean;
  restore?: SaveSnapshot;
  /** A second column that also supplies the lamp's block and has not arrived. */
  lateSupplier?: boolean;
  runLamp?: boolean;
}

// biome-ignore-start lint/suspicious/noMisplacedAssertion: shared preconditions run synchronously inside the cases.
const fixture = ({
  devices = [],
  sightCone = shambler.agent!.sightCone,
  looksAround = false,
  background = false,
  restore,
  lateSupplier = false,
  runLamp = false,
}: Options = {}) => {
  const registry = registryFor({ sightCone, looksAround, runLamp });
  const world = new World();
  const chunk = new Chunk(0, 0, 0);
  for (let x = 0; x < 32; x++) {
    for (let z = 0; z < 32; z++) {
      chunk.set(x, 0, z, FLOOR);
    }
  }
  world.addChunk(chunk);
  let placed: ReturnType<typeof createSession>['entities'] | undefined;
  type Destruction = NonNullable<Parameters<typeof createSession>[0]['terrainDestruction']>;
  const source: Destruction['source'] = {
    furnitureIn: (cx, cz) =>
      cx === 0 && cz === 0 ? devices.map(({ entitySpec }) => ({ spec: { ...entitySpec! }, loot: [] })) : [],
    lootPointsIn: () => [],
    supplySourcesIn: () => (lateSupplier ? [[-1, 0]] : []),
    actorsIn: () => [],
  };
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    terrainDestruction: {
      terrain: {
        world,
        terrain: { scale },
        getBlock: (x: number, y: number, z: number) => world.getBlock(x, y, z),
        naturalBlock: (_x: number, y: number) => (y === 0 ? FLOOR : 0),
        ensureColumn: () => undefined,
        ensureCell: () => undefined,
      } as unknown as Destruction['terrain'],
      source,
    },
    scale,
    seed: 7,
    // Calendar zero is midnight, so the lamps are the only stimulus around.
    start: 0,
    // Out of the watcher's sight, beyond the active radius for a background watcher.
    spawn: [2, 1, background ? 200 : 30],
    ready: () => true,
    isSolid: (_x, y) => y === 0,
    isOpaque: (x, y, z) => worldOpaque(world, registry, placed ?? session.entities)(x, y, z),
    ...(devices.length > 0 ? { powerDevices: devices } : {}),
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => true,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
    ...(restore ? { restore } : {}),
  });
  placed = session.entities;
  if (!restore) {
    session.onColumn(0, 0, source);
    session.actors.add(registry.actors.get('shambler')!, EYE, [1, 0, 0]);
  }
  session.sim.paused = false;
  const actor = () => [...session.actorStore.entries()][0]![1];
  const mode = () => actor().agent!.mode;
  const attending = () => mode() === 'investigate' || mode() === 'search';
  const run = (duration: number) => session.sim.scheduler.advance(duration);
  const wall = (id: number) => {
    for (let y = 1; y < 12; y++) {
      for (let z = 0; z < 12; z++) {
        world.setBlock(WALL_X, y, z, id);
      }
    }
  };
  const control = (origin: Vec3, on: boolean) =>
    expect(session.powerControl(session.entities.atOrigin(origin)!.uid, on)).toBeUndefined();
  return {
    session,
    actor,
    mode,
    attending,
    run,
    /** Long enough for every perception tier to look at least once. */
    look: () => run(1),
    raiseWall: () => wall(FLOOR),
    dropWall: () => wall(0),
    blockLamp: (blocked: boolean) => world.setBlock(...LAMP, blocked ? FLOOR : 0),
    arrive: (cx: number, cz: number) => session.onColumn(cx, cz, source),
    breaker: (on: boolean) => control(BREAKER, on),
    generator: (on: boolean) => control(GENERATOR, on),
    dropLamp: (): Item => {
      const lamp = session.inventory.create('oil_lamp');
      expect(session.inventory.add(lamp, { kind: 'pile', pos: [...LAMP] })).toBe(true);
      return lamp;
    },
    toggle: (lamp: Item) => expect(toggleLight(registry, lamp, session.sim.calendar)).toBeUndefined(),
    /** Well outside the cone, so a look may turn a little within one tick. */
    facesAway: () => {
      const [x, , z] = actor().body.pos;
      const delta = [LAMP[0] + 0.5 - x, LAMP[2] + 0.5 - z] as const;
      const { facing } = actor();
      const cosine =
        (facing[0] * delta[0] + facing[2] * delta[1]) / (Math.hypot(...delta) * Math.hypot(facing[0], facing[2]));
      return cosine < Math.cos((1.5 * actor().type.agent!.sightCone * Math.PI) / 180);
    },
    /** Attends the lamp, gives up, and settles with it spent and in plain view. */
    spend: () => {
      run(1);
      expect(mode()).toBe('investigate');
      run(PATIENCE_SIM_SECONDS + 2);
      expect(attending()).toBe(false);
      expect(actor().agent!.finishedLight).toBeDefined();
    },
    snapshot: () => session.snapshot({ worldId: 'relit-lamps', characterId: 'survivor' }),
  };
};
type Fixture = ReturnType<typeof fixture>;

const renews = (f: Fixture) => {
  f.look();
  expect(f.mode()).toBe('investigate');
};
/** A lit lamp in view that the watcher leaves alone. */
const staysSpent = (f: Fixture) => {
  f.run(1);
  expect(f.attending()).toBe(false);
  expect(f.actor().agent!.finishedLight).toBeDefined();
};
const lampInPile = (options: Options = {}) => {
  const f = fixture(options);
  const lamp = f.dropLamp();
  f.toggle(lamp);
  f.spend();
  return { ...f, lamp };
};
// biome-ignore-end lint/suspicious/noMisplacedAssertion: shared preconditions.

describe('a spent lamp seen dark', () => {
  it.each(['active', 'background'] as const)('is new again by its glow’s reach beyond night sight, %s tier', (tier) => {
    // A background agent turns toward home as it gives up, so a full cone keeps its place in view.
    const f = lampInPile(tier === 'background' ? { background: true, sightCone: 180 } : {});
    expect(f.actor().tier).toBe(tier);
    expect((LAMP[0] + 0.5 - EYE[0]) * scale.blockSize).toBeGreaterThan(f.actor().type.agent!.nightSight);
    f.toggle(f.lamp);
    f.look();
    expect(f.attending()).toBe(false);
    f.toggle(f.lamp);
    renews(f);
  });

  it('is new again for a fixed lamp whose own body stands around its emitter', () => {
    const f = fixture({ devices: [lureLamp, ...grid] });
    f.spend();
    f.breaker(false);
    f.look();
    f.breaker(true);
    renews(f);
  });

  it('stays spent when it goes off and on again unseen between two looks', () => {
    const f = lampInPile();
    f.toggle(f.lamp);
    f.toggle(f.lamp);
    staysSpent(f);
  });

  it('stays spent when the switch is behind a wall, and is new after a later look at it dark', () => {
    const f = lampInPile();
    f.raiseWall();
    f.toggle(f.lamp);
    f.look();
    f.toggle(f.lamp);
    f.dropWall();
    staysSpent(f);
    f.raiseWall();
    f.toggle(f.lamp);
    f.look();
    f.dropWall();
    f.look();
    f.toggle(f.lamp);
    renews(f);
  });

  it('stays spent while it is dark only outside the cone', () => {
    const f = lampInPile({ sightCone: 20, looksAround: true });
    let darkTicks = 0;
    let looksBack = 0;
    let wasAway = false;
    for (let tick = 0; tick < 1200; tick++) {
      const away = f.facesAway();
      if (away) {
        f.toggle(f.lamp);
        darkTicks += 1;
      } else if (wasAway) {
        looksBack += 1;
      }
      wasAway = away;
      f.run(1 / 60);
      if (away) {
        f.toggle(f.lamp);
      }
      expect(f.actor().agent!.finishedLight).toBeDefined();
      expect(f.attending()).toBe(false);
    }
    expect(darkTicks).toBeGreaterThan(0);
    expect(looksBack).toBeGreaterThan(0);
  });

  it('stays spent while a column that supplies its place has not arrived', () => {
    const f = lampInPile({ lateSupplier: true });
    f.toggle(f.lamp);
    f.look();
    f.toggle(f.lamp);
    staysSpent(f);
    f.arrive(-1, 0);
    f.toggle(f.lamp);
    f.look();
    f.toggle(f.lamp);
    renews(f);
  });

  it('stays spent while a block fills its place', () => {
    const f = lampInPile();
    f.toggle(f.lamp);
    f.blockLamp(true);
    f.look();
    f.toggle(f.lamp);
    f.blockLamp(false);
    staysSpent(f);
  });

  it('counts a place its lamp was taken from as dark, so another lamp put there is new', () => {
    const f = lampInPile();
    expect(f.session.inventory.consume(f.lamp)).toBe(true);
    f.look();
    f.toggle(f.dropLamp());
    renews(f);
  });

  it('stays spent while another lamp at its place is lit', () => {
    const f = lampInPile();
    const other = f.dropLamp();
    f.toggle(other);
    f.toggle(f.lamp);
    staysSpent(f);
    f.toggle(other);
    f.look();
    f.toggle(f.lamp);
    renews(f);
  });

  it('stays spent while a lamp without a lure’s reach shines from its place', () => {
    const f = fixture({ devices: [lureLamp, ...grid], runLamp: true });
    f.spend();
    const [lure, runLamp] = f.session.power!.lights();
    expect(runLamp!.pos).toEqual(lure!.pos);
    f.breaker(false);
    expect(f.session.power!.lights()).toEqual([runLamp]);
    f.look();
    f.breaker(true);
    staysSpent(f);
    f.generator(false);
    f.look();
    f.generator(true);
    renews(f);
  });

  it('clears only the spot, not the work at another lamp', () => {
    const f = lampInPile();
    const second = f.session.inventory.create('oil_lamp');
    expect(f.session.inventory.add(second, { kind: 'pile', pos: [LAMP[0], 1, LAMP[2] + 2] })).toBe(true);
    f.toggle(second);
    f.look();
    const work = f.actor().agent!.activeLight;
    expect(work).toBeDefined();
    f.toggle(f.lamp);
    f.run(0.5);
    expect(f.actor().agent!.finishedLight).toBeUndefined();
    expect(f.actor().agent!.activeLight).toEqual(work);
    expect(f.mode()).toBe('investigate');
  });

  it('continues the same outcome from a save taken while it is spent', async () => {
    const f = lampInPile();
    const { snapshot } = await decodeSave(await encodeFixture(f.snapshot()), { version: formatVersion, contentLookup });
    const restored = fixture({ restore: snapshot });
    const restoredLamp = restored.session.inventory.itemByUid(f.lamp.uid)!;
    expect(restored.actor().agent!.finishedLight).toEqual(f.actor().agent!.finishedLight);
    for (const [played, lamp] of [
      [f, f.lamp],
      [restored, restoredLamp],
    ] as const) {
      played.toggle(lamp);
      played.look();
      played.toggle(lamp);
      renews(played);
    }
    expect(restored.actor().agent!.behaviorRng.state()).toEqual(f.actor().agent!.behaviorRng.state());
    expect(restored.actor().agent!.activeLight).toEqual(f.actor().agent!.activeLight);
  });
});
