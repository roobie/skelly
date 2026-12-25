import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { serialize } from 'node:v8';
import type { MesherHandlers } from '@skelly/engine/internal/game/mesherProtocol.ts';
import { percentile } from '@skelly/engine/math';
import {
  buildRequestedMesh,
  HeldChunks,
  type MeshData,
  type MesherInit,
  type MesherPort,
  type MesherSource,
  type ReceivedMeshRequest,
  type ToMesher,
} from '@skelly/engine/mesh';
import { bundledModIdsFromUrl, selectBundledMods } from '@skelly/engine/packs';
import { configFromUrl } from '@skelly/engine/session';
import { decimalText, percentText } from '@skelly/engine/text';
import { CHUNK, createWorldSetup, toChunk, type ViewShape, type WorldSetup } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { LookAheadCircles } from '@skelly/presentation/vehicles';
import { expect, it } from 'vitest';
import spikeManifest from '../mods/skelly.deadvox.scenario.drive-spike/pack/manifest.json' with { type: 'json' };
import { productModIntake } from '../src/product/mods.ts';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { sweepGroup } from './sweeps.ts';

/*
 * Streams the drive spike fixture as a car on its straight would see it, meshing the full disc around the view or led
 * ahead of the car, and reports what each costs, how far ahead it draws, what a turn leaves undrawn and what a stop
 * does. Time is simulated: frames come 60 a second, and each mesher
 * is busy for as long as the one build of each mesh really took here, so throughput and lag compare between the modes
 * while the absolute times belong to this host. Terrain is generated on the main thread at the tuned columns per frame.
 */

const FRAME_SECONDS = 1 / 60;
/** The most meshers a browser starts. */
const MESHERS = 3;
const VERTICAL_FOV_DEGREES = 75;
const ASPECT = 16 / 9;
/** The chase camera's distance behind the car, which is where the view streams from. */
const CAMERA_BEHIND_METRES = 5;
const STRAIGHT_Z = 14;
const STRAIGHT_FROM_X = -8;
const STRAIGHT_TO_X = 610;
const SPEEDS = [10, 28, 40];
const HEADING_EAST = Math.PI / 2;
/** The fixture's own view radius, and the game's default. */
const VIEW_RADII_M = [undefined, 128];
const TURN_DEGREES = [15, 45, 90];
/** How long the car drives the straight before a turn, so streaming has settled into its pace. */
const LEAD_SECONDS = 3;
/** How long the car drives on after a turn while the probe watches for void. */
const AFTER_TURN_SECONDS = 2;
/** The stop: from this speed, braking this hard in m/s², then standing this long. */
const STOP_FROM_SPEED = 40;
const BRAKING = 8;
const STAND_SECONDS = 3;

const MODES = ['disc', 'look ahead'] as const;
type Mode = (typeof MODES)[number];

/** A fraction of a chunk, so a diagonal look ahead cannot miss one except at its very corner. */
const LOOK_AHEAD_BLOCKS = CHUNK / 4;

/** A look ahead of `from` along the ground direction `heading`, in metres up to `limitMetres`. */
interface Walk {
  readonly from: { readonly x: number; readonly y: number; readonly z: number };
  readonly heading: { readonly x: number; readonly z: number };
  readonly limitMetres: number;
}

/** How far `walk` goes, in metres, while `has` holds at every block it passes, read in blocks. */
const aheadWhile = (
  blockSize: number,
  { from, heading, limitMetres }: Walk,
  has: (x: number, y: number, z: number) => boolean,
): number => {
  const length = Math.hypot(heading.x, heading.z);
  const [dx, dz] = length > 0 ? [heading.x / length, heading.z / length] : [0, 0];
  for (let ahead = 0; ahead < limitMetres; ahead += LOOK_AHEAD_BLOCKS * blockSize) {
    if (!has((from.x + dx * ahead) / blockSize, from.y / blockSize, (from.z + dz * ahead) / blockSize)) {
      return ahead;
    }
  }
  return limitMetres;
};

/** How far along `walk` the world has generated terrain. */
const generatedAhead = (
  { world, config }: { world: { getChunk: (cx: number, cy: number, cz: number) => unknown }; config: ScaleOf },
  walk: Walk,
): number =>
  aheadWhile(config.scale.blockSize, walk, (x, y, z) =>
    Boolean(world.getChunk(toChunk(Math.floor(x)), toChunk(Math.floor(y)), toChunk(Math.floor(z)))),
  );

/**
 * How far along `walk` the terrain is meshed and drawn: past it the player sees void, however far the ground is
 * generated.
 */
const drawnAhead = (
  { meshes, config }: { meshes: { isRevealed: (x: number, z: number) => boolean }; config: ScaleOf },
  walk: Walk,
): number => aheadWhile(config.scale.blockSize, walk, (x, _y, z) => meshes.isRevealed(x, z));

interface ScaleOf {
  readonly scale: { readonly blockSize: number };
}

const digestOf = (bytes: NodeJS.ArrayBufferView | string): string => createHash('sha1').update(bytes).digest('hex');

interface Built {
  readonly mesh: MeshData;
  readonly ms: number;
}

/** Builds the mesh a mesher is asked for, with how long the build took. */
type BuildMesh = (init: MesherInit, request: ReceivedMeshRequest) => Built;

/**
 * Builds each distinct mesh once, keeping it by a digest of all the build reads with how long it took. Each row streams
 * the same ground from a fresh world, so nearly every request repeats one an earlier row built; replying with that mesh
 * and its measured time leaves the simulated clock as a rebuild would, while the case pays for each distinct mesh once.
 * Rows that mesh the same ground are charged the same for it, whatever their mode or speed.
 */
const buildingOnce = (): BuildMesh => {
  const byInput = new Map<string, Built>();
  const initDigests = new WeakMap<MesherInit, string>();
  // A mesher keeps the blocks a request sent and never changes them, so each array is digested once.
  const blockDigests = new WeakMap<Uint16Array, string>();
  const remembered = <K extends object>(digests: WeakMap<K, string>, value: K, bytes: () => NodeJS.ArrayBufferView) => {
    let digest = digests.get(value);
    if (digest === undefined) {
      digest = digestOf(bytes());
      digests.set(value, digest);
    }
    return digest;
  };
  const inputOf = (init: MesherInit, { key, slopes, neighbourhood }: ReceivedMeshRequest): string => {
    const chunks = neighbourhood.chunks.map((blocks) =>
      typeof blocks === 'number' ? blocks : remembered(blockDigests, blocks, () => blocks),
    );
    const { onFloor, playerWork } = neighbourhood;
    const initDigest = remembered(initDigests, init, () => serialize(init));
    return digestOf(JSON.stringify([initDigest, key, slopes ?? false, onFloor, playerWork ?? [], chunks]));
  };
  return (init, request) => {
    const input = inputOf(init, request);
    let built = byInput.get(input);
    if (!built) {
      const started = performance.now();
      const mesh = buildRequestedMesh(init, request);
      built = { mesh, ms: performance.now() - started };
      byInput.set(input, built);
    }
    // A worker's reply is the receiver's own copy.
    return { mesh: structuredClone(built.mesh), ms: built.ms };
  };
};

interface Job {
  readonly request: ReceivedMeshRequest;
}

/** A mesher that builds each mesh in process and replies once the simulated clock passes the time it took. */
class TimedMesher implements MesherPort {
  private handlers: MesherHandlers | undefined;
  private init: MesherInit | undefined;
  private readonly held = new HeldChunks();
  private readonly queue: Job[] = [];
  private freeSeconds = 0;
  private running: { key: string; version: number; mesh: MeshData; ms: number; doneSeconds: number } | undefined;
  private readonly clock: { readonly seconds: number };
  private readonly build: BuildMesh;
  /** Wall time spent on what a worker does off the main thread, since `takeOffMainMs` last read it. */
  private offMainMs = 0;
  posted = 0;

  constructor(clock: { readonly seconds: number }, build: BuildMesh) {
    this.clock = clock;
    this.build = build;
  }

  listen(handlers: MesherHandlers): void {
    this.handlers = handlers;
  }

  post(message: ToMesher, transfer: readonly ArrayBuffer[] = []): void {
    const copy = structuredClone(message, { transfer: [...transfer] });
    if (copy.type === 'init') {
      this.init = copy;
    } else if (copy.type === 'mesh') {
      this.posted += 1;
      const started = performance.now();
      this.queue.push({ request: this.held.receive(copy) });
      this.offMainMs += performance.now() - started;
    }
  }

  /** Replies with every mesh done by now; returns the worker milliseconds they took. */
  advance(): number {
    let workerMs = 0;
    for (;;) {
      if (!this.running) {
        const job = this.freeSeconds <= this.clock.seconds ? this.queue.shift() : undefined;
        if (!job) {
          return workerMs;
        }
        const started = performance.now();
        const { mesh, ms } = this.build(this.init!, job.request);
        this.offMainMs += performance.now() - started;
        const doneSeconds = Math.max(this.freeSeconds, this.clock.seconds) + ms / 1000;
        this.freeSeconds = doneSeconds;
        this.running = { key: job.request.key, version: job.request.version, mesh, ms, doneSeconds };
      }
      if (this.running.doneSeconds > this.clock.seconds) {
        return workerMs;
      }
      const { key, version, mesh, ms } = this.running;
      this.running = undefined;
      workerMs += ms;
      this.handlers?.message({ type: 'mesh', key, version, mesh, ms });
    }
  }

  /** The wall time spent on the worker's side since the last call, which the main thread would not have paid. */
  takeOffMainMs(): number {
    const ms = this.offMainMs;
    this.offMainMs = 0;
    return ms;
  }
}

interface Rig {
  readonly setup: WorldSetup;
  readonly meshes: ChunkMeshes;
  readonly meshers: TimedMesher[];
  readonly clock: { seconds: number };
  readonly circles: LookAheadCircles;
}

interface Point {
  readonly x: number;
  readonly z: number;
}

/**
 * The shape the view meshes in `mode` for a car moving at `speed` m/s along the bearing `heading`, one frame after the
 * last; undefined for the view's own disc.
 */
const streamedOf = (rig: Rig, mode: Mode, heading: number, speed: number): ViewShape | undefined =>
  mode === 'look ahead' ? rig.circles.at({ speed, heading }, FRAME_SECONDS) : undefined;

/** Where the chase camera stands for a car at `car` heading along `heading`. */
const cameraOf = (car: Point, heading: number): Point => ({
  x: car.x - CAMERA_BEHIND_METRES * Math.sin(heading),
  z: car.z - CAMERA_BEHIND_METRES * Math.cos(heading),
});

/** One view radius and meshing mode, with how the case builds meshes. */
interface Setting {
  readonly build: BuildMesh;
  readonly radiusM: number | undefined;
  readonly mode: Mode;
}

const rigOf = ({ build, radiusM }: Setting): Rig => {
  const query = new URLSearchParams({ 'start-mod': spikeManifest.id });
  const linked = withReusedBuilds(() =>
    selectBundledMods(productModIntake, bundledModIdsFromUrl(query), [], {
      startMod: { form: 'id', id: spikeManifest.id },
    }),
  );
  const hash = radiusM === undefined ? { debug: true } : { debug: true, radius: radiusM };
  const config = configFromUrl(query, hash, linked.content, ragdollSweepViewer);
  const meshes = new ChunkMeshes(config.scale.blockSize, linked.content.registry);
  const clock = { seconds: 0 };
  const meshers: TimedMesher[] = [];
  const source: MesherSource = {
    count: MESHERS,
    create: () => {
      const mesher = new TimedMesher(clock, build);
      meshers.push(mesher);
      return mesher;
    },
  };
  const setup = createWorldSetup(config, meshes, source);
  return {
    setup,
    meshes,
    meshers,
    clock,
    circles: new LookAheadCircles({ radiusChunks: config.radiusChunks, chunkMetres: CHUNK * config.scale.blockSize }),
  };
};

interface Frame {
  /** Worker time of the meshes that arrived in the frame. */
  readonly workerMs: number;
  /** Main-thread time taking them in, each mesh's geometry included, and of the streamer's update. */
  readonly mainMs: number;
}

/** One simulated frame: the replies that arrived since the last, then the streamer's update. */
const frame = (rig: Rig, at: Point, streamed: ViewShape | undefined): Frame => {
  const { setup, meshers, clock } = rig;
  clock.seconds += FRAME_SECONDS;
  for (const mesher of meshers) {
    mesher.takeOffMainMs();
  }
  const started = performance.now();
  const workerMs = meshers.reduce((sum, mesher) => sum + mesher.advance(), 0);
  // The parked avatar stays at the straight's start; the view streams from the chase camera. Both are in blocks.
  const { blockSize } = setup.config.scale;
  setup.streamer.update(
    STRAIGHT_FROM_X / blockSize,
    STRAIGHT_Z / blockSize,
    [at.x / blockSize, at.z / blockSize],
    streamed,
  );
  const offMainMs = meshers.reduce((sum, mesher) => sum + mesher.takeOffMainMs(), 0);
  return { workerMs, mainMs: performance.now() - started - offMainMs };
};

const postedOf = (rig: Rig): number => rig.meshers.reduce((sum, mesher) => sum + mesher.posted, 0);

/**
 * The share of ground points across the screen of a level look along `bearing` that are not drawn, out to a chunk
 * short of the far plane, as the last chunk before it lies in the fog.
 */
const voidShare = (rig: Rig, camera: Point, bearing: number): number => {
  const { blockSize } = rig.setup.config.scale;
  const halfWidth = Math.atan(Math.tan((VERTICAL_FOV_DEGREES * Math.PI) / 360) * ASPECT);
  let missing = 0;
  let all = 0;
  for (let index = 0; index <= 8; index++) {
    const ray = bearing - halfWidth + (2 * halfWidth * index) / 8;
    for (let metres = 4; metres <= rig.setup.config.radiusM - CHUNK * blockSize; metres += 4) {
      const x = camera.x + metres * Math.sin(ray);
      const z = camera.z + metres * Math.cos(ray);
      all += 1;
      missing += Number(!rig.meshes.isRevealed(x / blockSize, z / blockSize));
    }
  }
  return missing / all;
};

/**
 * Streams around `at` with what `streamed` hands over each frame until the meshers have had nothing to do for a
 * second.
 */
const settle = (rig: Rig, at: Point, streamed: () => ViewShape | undefined): void => {
  let quiet = 0;
  for (let frames = 0; frames < 60 * 60 && quiet < 60; frames++) {
    const posted = postedOf(rig);
    const { workerMs } = frame(rig, at, streamed());
    quiet = postedOf(rig) === posted && workerMs === 0 ? quiet + 1 : 0;
  }
};

interface DriveRow {
  readonly radiusM: number;
  readonly mode: string;
  readonly speed: number;
  readonly chunksPerSecond: number;
  readonly workerMs: { readonly mean: number; readonly worst: number };
  readonly mainMs: { readonly median: number; readonly worst: number };
  readonly generatedAhead: { readonly least: number; readonly median: number };
  readonly drawnAhead: { readonly least: number; readonly median: number };
  readonly voidFrames: number;
  readonly worstVoidShare: number;
  readonly frames: number;
}

/** The car at rest on the straight's start, with streaming settled around its camera. */
const parked = (setting: Setting): Rig => {
  const rig = rigOf(setting);
  const { mode } = setting;
  settle(rig, cameraOf({ x: STRAIGHT_FROM_X, z: STRAIGHT_Z }, HEADING_EAST), () =>
    streamedOf(rig, mode, HEADING_EAST, 0),
  );
  return rig;
};

const drive = (setting: Setting, speed: number): DriveRow => {
  const rig = parked(setting);
  const { mode } = setting;
  const { config } = rig.setup;
  const startPosted = postedOf(rig);
  const frames: Frame[] = [];
  const generated: number[] = [];
  const drawn: number[] = [];
  const voids: number[] = [];
  const limit = 2 * config.radiusM;
  const heading = { x: 1, z: 0 };
  for (let carX = STRAIGHT_FROM_X; carX < STRAIGHT_TO_X; carX += speed * FRAME_SECONDS) {
    const view = cameraOf({ x: carX, z: STRAIGHT_Z }, HEADING_EAST);
    frames.push(frame(rig, view, streamedOf(rig, mode, HEADING_EAST, speed)));
    const from = { x: carX, y: rig.setup.groundAt(carX, STRAIGHT_Z) - 0.25, z: STRAIGHT_Z };
    generated.push(generatedAhead(rig.setup, { from, heading, limitMetres: limit }));
    drawn.push(drawnAhead({ meshes: rig.meshes, config }, { from, heading, limitMetres: limit }));
    voids.push(voidShare(rig, view, HEADING_EAST));
  }
  const worker = frames.map(({ workerMs }) => workerMs);
  const main = frames.map(({ mainMs }) => mainMs);
  return {
    radiusM: config.radiusM,
    mode: mode === 'look ahead' ? `${mode}, lead ${decimalText(rig.circles.leadMetres)} m` : mode,
    speed,
    chunksPerSecond: (postedOf(rig) - startPosted) / (frames.length * FRAME_SECONDS),
    workerMs: { mean: worker.reduce((sum, each) => sum + each, 0) / worker.length, worst: Math.max(...worker) },
    mainMs: { median: percentile(main, 0.5), worst: Math.max(...main) },
    generatedAhead: { least: Math.min(...generated), median: percentile(generated, 0.5) },
    drawnAhead: { least: Math.min(...drawn), median: percentile(drawn, 0.5) },
    voidFrames: voids.filter((share) => share > 0).length,
    worstVoidShare: Math.max(...voids),
    frames: frames.length,
  };
};

/** Chunks meshed again after each heading turn of `TURN_DEGREES` in turn, standing still once streaming settled. */
const remeshOnTurns = (setting: Setting, speed: number): { readonly radiusM: number; readonly remeshed: number[] } => {
  const rig = rigOf(setting);
  const { mode } = setting;
  const at = { x: 300, z: STRAIGHT_Z };
  let heading = HEADING_EAST;
  settle(rig, at, () => streamedOf(rig, mode, heading, speed));
  const remeshed = TURN_DEGREES.map((degrees) => {
    const before = postedOf(rig);
    heading += (degrees * Math.PI) / 180;
    settle(rig, at, () => streamedOf(rig, mode, heading, speed));
    return postedOf(rig) - before;
  });
  return { radiusM: rig.setup.config.radiusM, remeshed };
};

/** What the screen shows undrawn while the car drives on after a turn. */
interface AfterTurn {
  readonly frames: number;
  readonly framesWithVoidAhead: number;
  /** The worst share undrawn looking square to either side of the new heading. */
  readonly worstBeside: number;
  readonly worstBehind: number;
}

/**
 * Drives the straight for `LEAD_SECONDS`, then turns the heading by `degrees` at once and drives on along it for
 * `AFTER_TURN_SECONDS`, noting what the screen shows undrawn ahead, beside and behind.
 */
const afterTurn = (setting: Setting, speed: number, degrees: number): AfterTurn => {
  const rig = parked(setting);
  const { mode } = setting;
  let car = { x: STRAIGHT_FROM_X, z: STRAIGHT_Z };
  let heading = HEADING_EAST;
  const step = () => {
    car = {
      x: car.x + speed * FRAME_SECONDS * Math.sin(heading),
      z: car.z + speed * FRAME_SECONDS * Math.cos(heading),
    };
    frame(rig, cameraOf(car, heading), streamedOf(rig, mode, heading, speed));
  };
  for (let frames = 0; frames < LEAD_SECONDS / FRAME_SECONDS; frames++) {
    step();
  }
  heading += (degrees * Math.PI) / 180;
  const seen = { frames: 0, framesWithVoidAhead: 0, worstBeside: 0, worstBehind: 0 };
  for (; seen.frames < AFTER_TURN_SECONDS / FRAME_SECONDS; seen.frames++) {
    step();
    const camera = cameraOf(car, heading);
    seen.framesWithVoidAhead += Number(voidShare(rig, camera, heading) > 0);
    seen.worstBeside = Math.max(
      seen.worstBeside,
      voidShare(rig, camera, heading - Math.PI / 2),
      voidShare(rig, camera, heading + Math.PI / 2),
    );
    seen.worstBehind = Math.max(seen.worstBehind, voidShare(rig, camera, heading + Math.PI));
  }
  return seen;
};

interface TurnRow {
  readonly radiusM: number;
  readonly speed: number;
  readonly mode: Mode;
  readonly remeshed: readonly number[];
  readonly after: readonly AfterTurn[];
}

/** What a stop from `STOP_FROM_SPEED` costs and leaves undrawn, from the first braking frame to the end of the stand. */
interface StopRow {
  readonly radiusM: number;
  readonly mode: Mode;
  /** How far the look-ahead circle led the view as braking began, in metres. */
  readonly leadMetres: number;
  /** Seconds from the first braking frame until the circle is back on the view; undefined if it never was. */
  readonly backSeconds: number | undefined;
  readonly meshed: number;
  /** The most chunks meshed in any one second. */
  readonly worstSecond: number;
  readonly frames: number;
  readonly framesWithVoidAhead: number;
  readonly worstBeside: number;
  readonly worstBehind: number;
}

/**
 * Drives the straight at `STOP_FROM_SPEED` for `LEAD_SECONDS`, then brakes at `BRAKING` to a halt and stands for
 * `STAND_SECONDS`, noting what the stop meshes and what the screen shows undrawn ahead, beside and behind meanwhile.
 */
const stop = (setting: Setting): StopRow => {
  const rig = parked(setting);
  const { mode } = setting;
  let carX = STRAIGHT_FROM_X;
  let speed = STOP_FROM_SPEED;
  const step = () => {
    carX += speed * FRAME_SECONDS;
    frame(rig, cameraOf({ x: carX, z: STRAIGHT_Z }, HEADING_EAST), streamedOf(rig, mode, HEADING_EAST, speed));
  };
  for (let frames = 0; frames < LEAD_SECONDS / FRAME_SECONDS; frames++) {
    step();
  }
  const lead = rig.circles.leadMetres;
  const before = postedOf(rig);
  const perFrame: number[] = [];
  const seen = { frames: 0, framesWithVoidAhead: 0, worstBeside: 0, worstBehind: 0 };
  let backFrame: number | undefined = lead === 0 ? 0 : undefined;
  const standFrames = STAND_SECONDS / FRAME_SECONDS;
  for (let standing = 0; standing < standFrames; seen.frames++) {
    speed = Math.max(0, speed - BRAKING * FRAME_SECONDS);
    standing += Number(speed === 0);
    const posted = postedOf(rig);
    step();
    perFrame.push(postedOf(rig) - posted);
    if (backFrame === undefined && rig.circles.leadMetres === 0) {
      backFrame = seen.frames + 1;
    }
    const camera = cameraOf({ x: carX, z: STRAIGHT_Z }, HEADING_EAST);
    seen.framesWithVoidAhead += Number(voidShare(rig, camera, HEADING_EAST) > 0);
    seen.worstBeside = Math.max(
      seen.worstBeside,
      voidShare(rig, camera, HEADING_EAST - Math.PI / 2),
      voidShare(rig, camera, HEADING_EAST + Math.PI / 2),
    );
    seen.worstBehind = Math.max(seen.worstBehind, voidShare(rig, camera, HEADING_EAST + Math.PI));
  }
  const second = Math.round(1 / FRAME_SECONDS);
  const windows = perFrame.map((_, index) =>
    perFrame.slice(index, index + second).reduce((sum, each) => sum + each, 0),
  );
  return {
    radiusM: rig.setup.config.radiusM,
    mode,
    leadMetres: lead,
    backSeconds: backFrame === undefined ? undefined : backFrame * FRAME_SECONDS,
    meshed: postedOf(rig) - before,
    worstSecond: Math.max(...windows),
    ...seen,
  };
};

const text = (value: number): string => decimalText(value);
const shareText = (share: number): string => percentText(100 * share);

it('looks ahead only as far as the ground is generated along the heading, and no further than asked', () => {
  const columns = new Set(['0,0', '0,1']);
  const world = { getChunk: (cx: number, _cy: number, cz: number) => columns.has(`${cx},${cz}`) || undefined };
  const blockSize = 0.25;
  const columnMetres = CHUNK * blockSize;
  const from = { x: columnMetres / 2, y: blockSize, z: columnMetres / 2 };
  const ahead = (heading: { x: number; z: number }, limitMetres: number) =>
    generatedAhead({ world, config: { scale: { blockSize } } }, { from, heading, limitMetres });

  expect(Math.abs(ahead({ x: 0, z: 1 }, columnMetres * 8) - columnMetres * 1.5)).toBeLessThan(columnMetres / 2);
  expect(Math.abs(ahead({ x: 1, z: 0 }, columnMetres * 8) - columnMetres * 0.5)).toBeLessThan(columnMetres / 2);
  expect(ahead({ x: 0, z: 1 }, columnMetres)).toBe(columnMetres);
});

sweepGroup('the drive spike look-ahead meshing on the fixture straight', () => {
  it('reports streaming cost, reach and void after turns and a stop for each mode at each speed', () => {
    const build = buildingOnce();
    const rows = VIEW_RADII_M.flatMap((radiusM) =>
      SPEEDS.flatMap((speed) => MODES.map((mode) => drive({ build, radiusM, mode }, speed))),
    );
    const turnRows: TurnRow[] = VIEW_RADII_M.flatMap((radiusM) =>
      SPEEDS.flatMap((speed) =>
        MODES.map((mode) => ({
          ...remeshOnTurns({ build, radiusM, mode }, speed),
          speed,
          mode,
          after: TURN_DEGREES.map((degrees) => afterTurn({ build, radiusM, mode }, speed, degrees)),
        })),
      ),
    );
    const stopRows = VIEW_RADII_M.flatMap((radiusM) => MODES.map((mode) => stop({ build, radiusM, mode })));
    const turnHeads = TURN_DEGREES.map((degrees) => `After ${degrees} deg: void-ahead frames, worst beside, behind`);
    const lines = [
      '| View radius m | m/s | Mode | Chunks meshed/s | Worker mesh ms/frame mean, worst | Main ms/frame median, worst | Generated ahead m least, median | Drawn ahead m least, median | Frames with void ahead, worst share |',
      '|---|---|---|---|---|---|---|---|---|',
      ...rows.map(
        (row) =>
          `| ${row.radiusM} | ${row.speed} | ${row.mode} | ${text(row.chunksPerSecond)} | ` +
          `${text(row.workerMs.mean)}, ${text(row.workerMs.worst)} | ${text(row.mainMs.median)}, ${text(row.mainMs.worst)} | ` +
          `${text(row.generatedAhead.least)}, ${text(row.generatedAhead.median)} | ` +
          `${text(row.drawnAhead.least)}, ${text(row.drawnAhead.median)} | ` +
          `${row.voidFrames} of ${row.frames}, ${shareText(row.worstVoidShare)} |`,
      ),
      '',
      `| View radius m | m/s | Mode | Chunks re-meshed after standing turns of ${TURN_DEGREES.join(', ')} deg | ${turnHeads.join(' | ')} |`,
      `|---|---|---|---|${turnHeads.map(() => '---|').join('')}`,
      ...turnRows.map(
        (row) =>
          `| ${row.radiusM} | ${row.speed} | ${row.mode} | ${row.remeshed.join(', ')} | ` +
          row.after
            .map(
              (seen) =>
                `${seen.framesWithVoidAhead} of ${seen.frames}, ${shareText(seen.worstBeside)}, ${shareText(seen.worstBehind)}`,
            )
            .join(' | ') +
          ' |',
      ),
      '',
      `| View radius m | Mode | Lead m as braking from ${STOP_FROM_SPEED} m/s began | Seconds until back on the view | Chunks meshed through stop and stand, worst second | Frames with void ahead | Worst void beside, behind |`,
      '|---|---|---|---|---|---|---|',
      ...stopRows.map(
        (row) =>
          `| ${row.radiusM} | ${row.mode} | ${text(row.leadMetres)} | ` +
          `${row.backSeconds === undefined ? 'never' : text(row.backSeconds)} | ${row.meshed}, ${row.worstSecond} | ` +
          `${row.framesWithVoidAhead} of ${row.frames} | ${shareText(row.worstBeside)}, ${shareText(row.worstBehind)} |`,
      ),
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
    expect(rows.every((row) => row.frames > 0)).toBe(true);
  });
});
