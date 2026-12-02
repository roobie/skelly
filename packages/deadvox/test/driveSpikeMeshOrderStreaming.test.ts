import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { requireDayCycle } from '@skelly/engine/content';
import type { MesherHandlers } from '@skelly/engine/internal/game/mesherProtocol.ts';
import type { ViewMeshing } from '@skelly/engine/internal/game/streamer.ts';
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
import { skyAt } from '@skelly/engine/sky';
import { decimalText, percentText } from '@skelly/engine/text';
import { CHUNK, createWorldSetup, type ViewShape, type WorldSetup } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { expect, it } from 'vitest';
import spikeManifest from '../mods/skelly.deadvox.scenario.drive-spike/pack/manifest.json' with { type: 'json' };
import { HeadingOrders } from '../src/debug/driveSpike/headingOrder.ts';
import { LookAheadCircles } from '../src/debug/driveSpike/lookAhead.ts';
import { drawnAhead, generatedAhead } from '../src/debug/driveSpike/terrainSource.ts';
import { halfDiagonalFovOf, ViewArcs } from '../src/debug/driveSpike/viewArc.ts';
import { productModIntake } from '../src/product/mods.ts';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { sweepGroup } from './sweeps.ts';

/*
 * Streams the drive spike fixture as a car on its straight would see it, meshing the full disc nearest first or
 * heading first, the view arc, or the disc led ahead of the car, and reports what each costs, how far ahead it draws,
 * what a turn leaves undrawn and what a stop does. The led disc is measured twice: with the lead the fixture's noon fog
 * allows, as the spike would drive it by day, and with the lead of the car's travel alone, which no free look limits,
 * so the gain of leading shows whatever the look allows. Time is simulated: frames come 60 a second, and each mesher
 * is busy for as long as building each mesh really took here, so throughput and lag compare between the modes while
 * the absolute times belong to this host. Terrain is generated on the main thread at the tuned columns per frame.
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
/** The fixture starts at noon, so the spike drives it under the day's fog. */
const NOON_HOUR = 12;

const MODES = ['disc', 'heading first', 'arc', 'look ahead', 'look ahead by travel'] as const;
type Mode = (typeof MODES)[number];
const STOP_MODES: readonly Mode[] = ['disc', 'look ahead', 'look ahead by travel'];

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
  posted = 0;

  constructor(clock: { readonly seconds: number }) {
    this.clock = clock;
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
      this.queue.push({ request: this.held.receive(copy) });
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
        const mesh = buildRequestedMesh(this.init!, job.request);
        const ms = performance.now() - started;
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
}

interface Rig {
  readonly setup: WorldSetup;
  readonly meshes: ChunkMeshes;
  readonly meshers: TimedMesher[];
  readonly clock: { seconds: number };
  readonly arcs: ViewArcs;
  readonly orders: HeadingOrders;
  readonly circles: LookAheadCircles;
  /** Where the fixture's noon fog ends, in chunk columns from the eye. */
  readonly sightChunks: number;
}

interface Point {
  readonly x: number;
  readonly z: number;
}

/**
 * What the view streams in `mode` for a car moving at `speed` m/s along the bearing `heading`, looking ahead, one frame
 * after the last.
 */
const streamedOf = (rig: Rig, mode: Mode, heading: number, speed: number): ViewMeshing => {
  if (mode === 'heading first') {
    return { order: rig.orders.at(heading, speed) };
  }
  if (mode === 'arc') {
    return { shape: rig.arcs.at(heading, speed, 0) };
  }
  if (mode === 'disc') {
    return {};
  }
  // A sight of nothing leaves only the near circle to keep, so the lead is the car's travel alone.
  const sight = mode === 'look ahead' ? rig.sightChunks : 0;
  const motion = { speed, heading, facing: heading, lookYaw: 0 };
  return { shape: rig.circles.at(motion, sight, FRAME_SECONDS) };
};

/** How far the look-ahead circle's centre leads the view, in metres. */
const leadMetres = (rig: Rig): number => Math.hypot(...rig.circles.offset) * CHUNK * rig.setup.config.scale.blockSize;

/** Where the chase camera stands for a car at `car` heading along `heading`. */
const cameraOf = (car: Point, heading: number): Point => ({
  x: car.x - CAMERA_BEHIND_METRES * Math.sin(heading),
  z: car.z - CAMERA_BEHIND_METRES * Math.cos(heading),
});

const rigOf = (radiusM: number | undefined): Rig => {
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
      const mesher = new TimedMesher(clock);
      meshers.push(mesher);
      return mesher;
    },
  };
  const setup = createWorldSetup(config, meshes, source);
  const halfDiagonalFov = halfDiagonalFovOf(VERTICAL_FOV_DEGREES, ASPECT);
  const arcs = new ViewArcs(config.radiusChunks, halfDiagonalFov);
  const chunkMetres = CHUNK * config.scale.blockSize;
  const circles = new LookAheadCircles({ radiusChunks: config.radiusChunks, chunkMetres, halfDiagonalFov });
  const fogEndMetres = skyAt(NOON_HOUR, requireDayCycle(linked.content.registry)).fogFar * config.radiusM;
  return {
    setup,
    meshes,
    meshers,
    clock,
    arcs,
    orders: new HeadingOrders(),
    circles,
    sightChunks: fogEndMetres / chunkMetres,
  };
};

interface Frame {
  /** Worker time of the meshes that arrived in the frame. */
  readonly workerMs: number;
  /** Main-thread time taking them in, each mesh's geometry included, and of the streamer's update. */
  readonly mainMs: number;
}

/** One simulated frame: the replies that arrived since the last, then the streamer's update. */
const frame = (rig: Rig, at: Point, streamed: ViewMeshing): Frame => {
  const { setup, meshers, clock } = rig;
  clock.seconds += FRAME_SECONDS;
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
  return { workerMs, mainMs: performance.now() - started };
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
const settle = (rig: Rig, at: Point, streamed: () => ViewMeshing): void => {
  let quiet = 0;
  for (let frames = 0; frames < 60 * 60 && quiet < 60; frames++) {
    const posted = postedOf(rig);
    const { workerMs } = frame(rig, at, streamed());
    quiet = postedOf(rig) === posted && workerMs === 0 ? quiet + 1 : 0;
  }
};

const columnsOf = (shape: ViewShape): number => {
  let count = 0;
  const r = Math.ceil(shape.extent);
  for (let dz = -r; dz <= r; dz++) {
    for (let dx = -r; dx <= r; dx++) {
      count += Number(shape.includes(dx, dz, 0));
    }
  }
  return count;
};

interface DriveRow {
  readonly radiusM: number;
  readonly mode: string;
  readonly speed: number;
  readonly columns: number;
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
const parked = (radiusM: number | undefined, mode: Mode): Rig => {
  const rig = rigOf(radiusM);
  settle(rig, cameraOf({ x: STRAIGHT_FROM_X, z: STRAIGHT_Z }, HEADING_EAST), () =>
    streamedOf(rig, mode, HEADING_EAST, 0),
  );
  return rig;
};

const drive = (radiusM: number | undefined, mode: Mode, speed: number): DriveRow => {
  const rig = parked(radiusM, mode);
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
    generated.push(generatedAhead(rig.setup, from, heading, limit));
    drawn.push(drawnAhead({ meshes: rig.meshes, config }, from, heading, limit));
    voids.push(voidShare(rig, view, HEADING_EAST));
  }
  const worker = frames.map(({ workerMs }) => workerMs);
  const main = frames.map(({ mainMs }) => mainMs);
  const arc = mode === 'arc' ? rig.arcs.at(HEADING_EAST, speed, 0) : undefined;
  const label = mode.startsWith('look ahead') ? `${mode}, lead ${decimalText(leadMetres(rig))} m` : mode;
  return {
    radiusM: config.radiusM,
    mode: arc ? `arc ${decimalText((arc.halfAngle * 180) / Math.PI)} deg, reach ${decimalText(arc.reach)}` : label,
    speed,
    columns: columnsOf(
      arc ?? {
        includes: (dx, dz) => dx * dx + dz * dz <= config.radiusChunks ** 2,
        extent: config.radiusChunks,
      },
    ),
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
const remeshOnTurns = (
  radiusM: number | undefined,
  mode: Mode,
  speed: number,
): { readonly radiusM: number; readonly remeshed: number[] } => {
  const rig = rigOf(radiusM);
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
const afterTurn = (radiusM: number | undefined, mode: Mode, speed: number, degrees: number): AfterTurn => {
  const rig = parked(radiusM, mode);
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
const stop = (radiusM: number | undefined, mode: Mode): StopRow => {
  const rig = parked(radiusM, mode);
  let carX = STRAIGHT_FROM_X;
  let speed = STOP_FROM_SPEED;
  const step = () => {
    carX += speed * FRAME_SECONDS;
    frame(rig, cameraOf({ x: carX, z: STRAIGHT_Z }, HEADING_EAST), streamedOf(rig, mode, HEADING_EAST, speed));
  };
  for (let frames = 0; frames < LEAD_SECONDS / FRAME_SECONDS; frames++) {
    step();
  }
  const lead = leadMetres(rig);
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
    if (backFrame === undefined && leadMetres(rig) === 0) {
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

sweepGroup('the drive spike meshing orders on the fixture straight', () => {
  it('reports streaming cost, reach and void after turns and a stop for each mode at each speed', () => {
    const rows = VIEW_RADII_M.flatMap((radiusM) =>
      SPEEDS.flatMap((speed) => MODES.map((mode) => drive(radiusM, mode, speed))),
    );
    const turnRows: TurnRow[] = VIEW_RADII_M.flatMap((radiusM) =>
      SPEEDS.flatMap((speed) =>
        MODES.map((mode) => ({
          ...remeshOnTurns(radiusM, mode, speed),
          speed,
          mode,
          after: TURN_DEGREES.map((degrees) => afterTurn(radiusM, mode, speed, degrees)),
        })),
      ),
    );
    const stopRows = VIEW_RADII_M.flatMap((radiusM) => STOP_MODES.map((mode) => stop(radiusM, mode)));
    const turnHeads = TURN_DEGREES.map((degrees) => `After ${degrees} deg: void-ahead frames, worst beside, behind`);
    const lines = [
      '| View radius m | m/s | Mode | Meshed columns | Chunks meshed/s | Worker mesh ms/frame mean, worst | Main ms/frame median, worst | Generated ahead m least, median | Drawn ahead m least, median | Frames with void ahead, worst share |',
      '|---|---|---|---|---|---|---|---|---|---|',
      ...rows.map(
        (row) =>
          `| ${row.radiusM} | ${row.speed} | ${row.mode} | ${row.columns} | ${text(row.chunksPerSecond)} | ` +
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
