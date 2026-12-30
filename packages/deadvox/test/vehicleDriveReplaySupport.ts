/**
 * A drive as play runs it, without its page: the session on the game's own physics, the command router and the driver
 * that take the keys, and the simulation stepper that records them and plays a recording back.
 */

import type { Registry } from '@skelly/engine/content';
import {
  InputReplayDriver,
  InputReplayPlayer,
  InputReplayRecorder,
  PlayerControls,
  type ReplayControlSample,
} from '@skelly/engine/input';
import { SimulationTerrain } from '@skelly/engine/internal/core/simulationTerrain.ts';
import { NOT_LOADED } from '@skelly/engine/internal/core/terrainRead.ts';
import {
  DEFAULT_REPLAY_START_STATE,
  type DecodedInputReplay,
  decodeInputReplay,
  encodeInputReplay,
} from '@skelly/engine/internal/game/inputReplay.ts';
import { createSimulationStepper, type InputRecording } from '@skelly/engine/internal/game/simulationStepper.ts';
import { Inventory } from '@skelly/engine/inventory';
import type { SaveSnapshot } from '@skelly/engine/save';
import { createCommandRouter, createSession, type Session } from '@skelly/engine/session';
import { PlayerTickActions, realSeconds } from '@skelly/engine/sim';
import type { ActionRefusal } from '@skelly/engine/text';
import { carModelOf, driverSeatOf } from '@skelly/engine/vehicles';
import { BlockEntities, CHUNK, Chunk, makeScale, type Vec3 } from '@skelly/engine/world';
import { createDriver, type Driver } from '@skelly/presentation/internal/presentation/driver.ts';
import { contentLookup } from '@skelly/presentation/ui';
import { onTestFinished, vi } from 'vitest';
import { createRapierPort, type RapierPort } from '../src/vehicleMotion/rapierPort.ts';
import { simulationTerrainSource } from '../src/vehicleMotion/terrainSource.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { routerPorts } from './commandRouterPorts.ts';
import { registerFuelled } from './fixtures/fuelledVehicle.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { formatWorldOptions } from './snapshotTestSupport.ts';
import { api, drivesWheels, GRAVITY } from './vehicleTestSupport.ts';

export const registry: Registry = baseRegistry();
export const scale = { ...makeScale(0.5), minCy: 0, maxCy: 1 };
export const ORIGIN: Vec3 = [8, 1, 8];
const SOLID = registry.blocks.findIndex((block) => block.solid);

/** The lightest shipped build that a driver can sit in and drive. */
export const SMALLEST_DRIVABLE = (() => {
  const inventory = new Inventory(registry, undefined, new BlockEntities(registry, 1));
  const [lightest] = [...registry.vehicleBlueprints.keys()]
    .flatMap((blueprint) => {
      const id = inventory.registerVehicle({ blueprint, placementKey: blueprint, origin: ORIGIN, facing: 'n' });
      const vehicle = inventory.vehicles.get(id)!;
      const car = carModelOf(registry, vehicle);
      return driverSeatOf(registry, vehicle) && drivesWheels(car) ? [{ blueprint, massKg: car.massKg }] : [];
    })
    .sort((a, b) => a.massKg - b.massKg);
  return lightest!.blueprint;
})();

/** Ground of one block, filled in each column up to `top`; flat at the bottom row without one. */
export interface Floor {
  readonly block: number;
  readonly top: (x: number, z: number) => number;
}
const FLAT_FLOOR: Floor = { block: SOLID, top: () => 0 };

/** The ground, which is no more there to read than play's until its column is published. */
const groundOfFloor = ({ block, top }: Floor): SimulationTerrain =>
  new SimulationTerrain({
    ...fixtureTerrain({ scale }),
    generateColumn: (cx, cz) => {
      const chunks = [new Chunk(cx, 0, cz), new Chunk(cx, 1, cz)];
      for (let x = 0; x < CHUNK; x++) {
        for (let z = 0; z < CHUNK; z++) {
          for (let y = 0; y <= top(cx * CHUNK + x, cz * CHUNK + z); y++) {
            chunks[Math.floor(y / CHUNK)]!.set(x, y % CHUNK, z, block);
          }
        }
      }
      return chunks;
    },
  });

/** The first column of those held back, ahead of the car and a stretch of road away. */
const HELD_FROM = Math.floor(ORIGIN[0] / CHUNK) + 2;

/** Ground well past anywhere a drive here reaches. */
const columns = Array.from({ length: 7 }, (_, x) => x - 2).flatMap((cx) =>
  Array.from({ length: 8 }, (_, z) => [cx, z - 4] as const),
);

interface GameOptions {
  /** A replay to play back; without one the game is live and records once `startRecording` is called. */
  readonly replay?: DecodedInputReplay;
  readonly restore?: Readonly<SaveSnapshot>;
  readonly blueprint?: string;
  /** Put into the new world before its build is seated; a restored world has its own. */
  readonly furnish?: (session: Session) => void;
  /** Whether the ground ahead is not there until `publishHeld`, or until a replay publishes it. */
  readonly heldAhead?: boolean;
  /** What each fuel tank of a new world's build holds; full without one. */
  readonly litres?: number;
  /** The content the game runs on, where it differs from the base content. */
  readonly content?: Registry;
  /** Fittings a new world's build comes without. */
  readonly absent?: readonly string[];
  /** The share of charge a new world's build has in each named battery; full where unnamed. */
  readonly charge?: Readonly<Record<string, number>>;
  /** The ground where it is not flat. */
  readonly floor?: Floor;
  /** Where the player stands as the world begins. */
  readonly spawn?: Vec3;
  /** Where a new world's build is placed. */
  readonly origin?: Vec3;
  /** Whether the session has no physics to move a build with. */
  readonly noPhysics?: boolean;
}

export const driveGame = ({
  replay,
  restore,
  blueprint = SMALLEST_DRIVABLE,
  furnish,
  heldAhead = false,
  litres,
  content = registry,
  absent,
  charge,
  floor = FLAT_FLOOR,
  spawn = [ORIGIN[0] + 6, 1, ORIGIN[2] + 3],
  origin = ORIGIN,
  noPhysics = false,
}: GameOptions = {}) => {
  const world = groundOfFloor(floor);
  const solidAt = (x: number, y: number, z: number): boolean => {
    const block = world.getBlock(x, y, z);
    return block === NOT_LOADED || registry.blocks[block]!.solid;
  };
  const withheld = heldAhead ? columns.filter(([cx]) => cx >= HELD_FROM) : [];
  for (const [cx, cz] of columns) {
    if (!(heldAhead && cx >= HELD_FROM)) {
      world.arrive(cx, cz);
    }
  }
  const port: RapierPort = createRapierPort({
    api,
    registry: content,
    source: simulationTerrainSource({ terrain: world, blocks: registry.blocks, blockSize: scale.blockSize, minCy: 0 }),
    gravity: GRAVITY,
  });
  onTestFinished(() => port.release());
  const held = new Set<string>();
  const controls = new PlayerControls({ playing: () => true, viewerInputAllowed: () => true, held: () => false });
  const nextTick = new PlayerTickActions();
  const recording: InputRecording = { recorder: undefined, previous: undefined, stoppedReason: undefined };
  let session!: Session;
  let driver: Driver | undefined;
  let replaySample: ReplayControlSample | undefined;
  let player: InputReplayPlayer | undefined;
  const start = replay?.snapshot ?? restore;
  /** What the router told the player it refused. */
  const refusals: ActionRefusal[] = [];
  const router = createCommandRouter(
    routerPorts({
      registry,
      controls,
      session: () => session,
      inventory: () => session.inventory,
      sim: () => session.sim,
      worldReady: () => true,
      inputContext: () => driver?.carContext ?? 'play',
      recorder: () => recording.recorder,
      replaying: () => player !== undefined,
      replayPlayer: () => player,
      replaySample: () => replaySample,
      setReplaySample: (sample) => {
        replaySample = sample;
      },
      pendingPlayerTickActions: {
        enqueue: (action) => nextTick.enqueue(action),
        applyAtNextTick: () => nextTick.applyAtNextTick(),
      },
      scale: { blockSize: scale.blockSize, minCy: 0 },
      presentation: {
        ...routerPorts({}).presentation,
        refusal: (reason) => {
          refusals.push(reason);
        },
        spectatorAllows: () => true,
        locomotionPressed: () => undefined,
        hintCommand: () => false,
        // Nothing is open, so a key that could belong to a screen goes on to play.
        modal: {
          ...routerPorts({}).presentation.modal,
          readingOpen: () => false,
          screenOpen: () => false,
          mainMenuOpen: () => false,
        },
        // A command that starts a long action leaves the inventory, which is never open here.
        closeInventoryScreen: () => undefined,
        syncMenuState: () => undefined,
        // The driving keys reach the driver where play hands them to its debug consumers.
        debugCommand: (action) => driver?.handleAction(action) === true,
        debugRelease: (action) => driver?.handleRelease(action) === true,
      },
    }),
  );
  player =
    replay && new InputReplayPlayer(replay.inputs, (action, sample) => router.dispatchReplayAction(action, sample));
  /** What the game told the player: completion notices, and what it refused on its own. */
  const notices: ActionRefusal[] = [];
  /** The sounds the session played, by event. */
  const sounds: string[] = [];
  session = createSession({
    registry: content,
    actorFigureFiles: stackActorFigureFiles(content),
    world,
    scale,
    seed: 3,
    start: 43_200,
    spawn,
    isSolid: solidAt,
    isOpaque: solidAt,
    ready: () => true,
    terrainDestruction: {
      terrain: world.canonical,
      source: { furnitureIn: () => [], lootPointsIn: () => [], supplySourcesIn: () => [], actorsIn: () => [] },
    },
    ...(noPhysics
      ? {}
      : { vehicleMotion: { port, columnPublished: (cx, cz) => world.getChunk(cx, 0, cz) !== NOT_LOADED } }),
    controls: Object.assign(router.controls, { drive: () => driver?.driveKeys }),
    audio: { play: ({ event }) => void sounds.push(event) },
    notice: (notice) => {
      notices.push(notice);
    },
    onRead: () => undefined,
    ...(start ? { restore: start } : {}),
  });
  if (!start) {
    furnish?.(session);
  }
  const { inventory, sim } = session;
  const id = start
    ? [...inventory.vehicles.records][0]![0]
    : registerFuelled(inventory, { blueprint, placementKey: 'drive', origin, facing: 'n' }, { litres, absent, charge });
  driver = createDriver({
    registry: content,
    blockSize: scale.blockSize,
    vehicles: inventory.vehicles,
    seat: session.seat,
    drive: session.drive,
    nowSimSeconds: () => sim.time,
    blockAt: () => SOLID,
    meshes: { carry: () => undefined },
    keyHeld: (action) => held.has(action),
    admitted: () => router.keyAdmitted(),
    keysRefused: () => !router.admitsKey(),
    lookSensitivityRadiansPerPixel: 0.002,
    viewRadiusChunks: () => 2,
  });
  const capture = (): Readonly<SaveSnapshot> =>
    session.snapshot({ worldId: 'drive-fixture', characterId: 'drive-character' });
  const replayDriver =
    player &&
    new InputReplayDriver({
      player,
      terrain: {
        publishReplayColumn: (cx, cz) => {
          world.arrive(cx, cz);
          return true;
        },
        unloadForReplay: () => undefined,
        isReady: () => true,
      },
      onColumnLoad: () => undefined,
      onColumnUnload: () => undefined,
      simulation: {
        currentSimSeconds: () => sim.time,
        nextPlayerTickEnd: () => {
          const cursor = sim.scheduler.snapshotState().systems.find((system) => system.id === 'player')!;
          return cursor.done + sim.scheduler.stepOf('player', sim.compression.c);
        },
        playerTicks: () => sim.scheduler.tickCounts().get('player') ?? 0,
        compression: sim.compression,
      },
      frameReplay: (seconds) => session.frameReplay(seconds),
      playerPosition: () => session.body.pos,
    });
  const stepper = createSimulationStepper({
    sim,
    advance: (dt, until) => session.frame(dt, until),
    worldReady: () => true,
    gameFrozen: () => false,
    replayPlayer: player,
    replayDriver,
    replay,
    recording,
    captureSnapshot: capture,
    generatedColumns: () => [],
    captureReplayStartState: () => DEFAULT_REPLAY_START_STATE,
  });
  sim.paused = false;

  const frame = (dt = 1 / 60): void => {
    stepper.step(realSeconds(dt), { menuPaused: false });
  };
  const frames = (count: number): void => {
    for (let done = 0; done < count; done++) {
      frame();
    }
  };
  const press = (action: string): void => {
    held.add(action);
    router.dispatchInputCommand({ action, phase: 'down', at: 0 });
  };
  const release = (action: string): void => {
    held.delete(action);
    router.dispatchInputCommand({ action, phase: 'up', at: 0 });
  };
  /** A key pressed and let go between two frames. */
  const tap = (action: string): void => {
    press(action);
    release(action);
  };

  return {
    session,
    inventory,
    port,
    id,
    recording,
    stepper,
    player,
    refusals,
    notices,
    sounds,
    driver,
    controls,
    capture,
    frame,
    frames,
    /** Runs frames until `done`, and fails rather than run on when `limit` of them do not get there. */
    until: (done: () => boolean, limit: number): void => {
      for (let count = 0; !done(); count++) {
        if (count >= limit) {
          throw new Error(`Not reached in ${limit} frames`);
        }
        frame();
      }
    },
    press,
    release,
    tap,
    command: router.dispatchScreenCommand,
    /** Gives the world the ground held ahead, telling the recording as play's column arrival does. */
    publishHeld: (): void => {
      for (const [cx, cz] of withheld) {
        world.arrive(cx, cz);
        recording.recorder?.queueColumnChange({
          cx,
          cz,
          generated: true,
          simTimestamp: sim.time,
          simCompression: sim.compression.c,
        });
      }
    },
    /** Gets the driver in and starts recording, in windows of `ticksPerWindow`. */
    startRecording: (ticksPerWindow?: number, columnChangeEventLimit?: number): void => {
      if (session.seat.occupied === undefined && session.seat.sit(id) !== 'seated') {
        throw new Error('The fixture could not seat the driver');
      }
      frames(2);
      recording.recorder = new InputReplayRecorder(capture(), ticksPerWindow, [], {
        contentLookup: (...query) => contentLookup(registry, ...query),
        ...(columnChangeEventLimit === undefined ? {} : { columnChangeEventLimit }),
      });
    },
  };
};

export type DriveGame = ReturnType<typeof driveGame>;

/** The recording of one window as a file, decoded as a game about to play it decodes it. */
export const exportWindow = async (
  window: InputReplayRecorder,
  end: Readonly<SaveSnapshot>,
): Promise<DecodedInputReplay> => {
  const bytes = await encodeInputReplay(window.startSnapshot, window.copyInputs(), formatWorldOptions, end);
  return decodeInputReplay(bytes, { contentLookup: (...query) => contentLookup(registry, ...query) });
};

/** Plays `replay` to its end at `frameSeconds` a frame and returns the game it left. */
export const playBack = async (
  replay: DecodedInputReplay,
  frameSeconds = 1 / 60,
  heldAhead = false,
  content = registry,
) => {
  const game = driveGame({ replay, heldAhead, content });
  let framesTaken = 0;
  while (!game.player!.finished) {
    game.frame(frameSeconds);
    framesTaken += 1;
    if (framesTaken > replay.inputs.frames.length * 4) {
      throw new Error('The replay did not consume its recorded ticks');
    }
  }
  // The stepper hashes the end state off the frame.
  await vi.waitFor(
    () => {
      if (game.stepper.replayVerification === undefined) {
        throw new Error('The replay has not hashed its end state');
      }
    },
    { timeout: 10_000, interval: 1 },
  );
  return { game, framesTaken };
};
