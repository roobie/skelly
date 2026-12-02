import { performance } from 'node:perf_hooks';
import process from 'node:process';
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
import { CHUNK, createWorldSetup, type ViewShape, type WorldSetup } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { expect, it } from 'vitest';
import spikeManifest from '../mods/skelly.deadvox.scenario.drive-spike/pack/manifest.json' with { type: 'json' };
import { yawRangeAt } from '../src/debug/driveSpike/driveLook.ts';
import { drawnAhead, generatedAhead } from '../src/debug/driveSpike/terrainSource.ts';
import { halfDiagonalFovOf, type ViewArc, ViewArcs } from '../src/debug/driveSpike/viewArc.ts';
import { productModIntake } from '../src/product/mods.ts';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { sweepGroup } from './sweeps.ts';

/*
 * Streams the drive spike fixture as a car on its straight would see it, meshing the full disc or the view arc, and
 * reports what each costs and how far ahead it draws. Time is simulated: frames come 60 a second, and each mesher is
 * busy for as long as building each mesh really took here, so throughput and lag compare between the two shapes while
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
}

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
  const arcs = new ViewArcs(config.radiusChunks, halfDiagonalFovOf(VERTICAL_FOV_DEGREES, ASPECT));
  return { setup, meshes, meshers, clock, arcs };
};

interface Frame {
  /** Worker time of the meshes that arrived in the frame. */
  readonly workerMs: number;
  /** Main-thread time taking them in, each mesh's geometry included, and of the streamer's update. */
  readonly mainMs: number;
}

/** One simulated frame: the replies that arrived since the last, then the streamer's update. */
const frame = (rig: Rig, at: { x: number; z: number }, shape: ViewShape | undefined): Frame => {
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
    shape,
  );
  return { workerMs, mainMs: performance.now() - started };
};

const postedOf = (rig: Rig): number => rig.meshers.reduce((sum, mesher) => sum + mesher.posted, 0);

/**
 * The share of ground points across the screen of a level look ahead that are not drawn, out to a chunk short of the
 * far plane, as the last chunk before it lies in the fog.
 */
const voidShare = (rig: Rig, camera: { x: number; z: number }, heading: number): number => {
  const { blockSize } = rig.setup.config.scale;
  const halfWidth = Math.atan(Math.tan((VERTICAL_FOV_DEGREES * Math.PI) / 360) * ASPECT);
  let missing = 0;
  let all = 0;
  for (let index = 0; index <= 8; index++) {
    const bearing = heading - halfWidth + (2 * halfWidth * index) / 8;
    for (let metres = 4; metres <= rig.setup.config.radiusM - CHUNK * blockSize; metres += 4) {
      const x = camera.x + metres * Math.sin(bearing);
      const z = camera.z + metres * Math.cos(bearing);
      all += 1;
      missing += Number(!rig.meshes.isRevealed(x / blockSize, z / blockSize));
    }
  }
  return missing / all;
};

/** Streams around `at` with `shape` until the meshers have had nothing to do for a second. */
const settle = (rig: Rig, at: { x: number; z: number }, shape: () => ViewShape | undefined): void => {
  let quiet = 0;
  for (let frames = 0; frames < 60 * 60 && quiet < 60; frames++) {
    const posted = postedOf(rig);
    const { workerMs } = frame(rig, at, shape());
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
  readonly shape: string;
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

const drive = (radiusM: number | undefined, arcOn: boolean, speed: number): DriveRow => {
  const rig = rigOf(radiusM);
  const { config } = rig.setup;
  const arcAt = (moving: number): ViewArc | undefined => (arcOn ? rig.arcs.at(HEADING_EAST, moving, 0) : undefined);
  const camera = (carX: number) => ({ x: carX - CAMERA_BEHIND_METRES, z: STRAIGHT_Z });
  settle(rig, camera(STRAIGHT_FROM_X), () => arcAt(0));
  const startPosted = postedOf(rig);
  const frames: Frame[] = [];
  const generated: number[] = [];
  const drawn: number[] = [];
  const voids: number[] = [];
  const limit = 2 * config.radiusM;
  const heading = { x: 1, z: 0 };
  for (let carX = STRAIGHT_FROM_X; carX < STRAIGHT_TO_X; carX += speed * FRAME_SECONDS) {
    const view = camera(carX);
    frames.push(frame(rig, view, arcAt(speed)));
    const from = { x: carX, y: rig.setup.groundAt(carX, STRAIGHT_Z) - 0.25, z: STRAIGHT_Z };
    generated.push(generatedAhead(rig.setup, from, heading, limit));
    drawn.push(drawnAhead({ meshes: rig.meshes, config }, from, heading, limit));
    voids.push(voidShare(rig, view, HEADING_EAST));
  }
  const worker = frames.map(({ workerMs }) => workerMs);
  const main = frames.map(({ mainMs }) => mainMs);
  const arc = arcAt(speed);
  return {
    radiusM: config.radiusM,
    shape: arc ? `arc ${decimalText((arc.halfAngle * 180) / Math.PI)} deg, reach ${decimalText(arc.reach)}` : 'disc',
    speed,
    columns: arc
      ? columnsOf(arc)
      : columnsOf({ includes: (dx, dz) => Math.hypot(dx, dz) <= config.radiusChunks, extent: config.radiusChunks }),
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

interface TurnRow {
  readonly radiusM: number;
  readonly speed: number;
  readonly lookSweepMeshes: number;
  readonly lookSweepReshapes: number;
  readonly turnMeshes: readonly number[];
}

const TURN_DEGREES = [15, 45, 90];

/** The re-meshing the arc asks for when the look sweeps its whole range, and when the heading turns, standing still. */
const turns = (radiusM: number | undefined, speed: number): TurnRow => {
  const rig = rigOf(radiusM);
  const at = { x: 300, z: STRAIGHT_Z };
  let heading = HEADING_EAST;
  let yaw = 0;
  const shape = () => rig.arcs.at(heading, speed, yaw);
  settle(rig, at, shape);
  const range = yawRangeAt(speed);
  const posted = postedOf(rig);
  const seen = new Set<ViewShape>([shape()]);
  // Two seconds from one edge of the range to the other and back.
  for (let step = 0; step <= 120; step++) {
    yaw = -range * Math.cos((2 * Math.PI * step) / 120);
    seen.add(shape());
    frame(rig, at, shape());
  }
  yaw = 0;
  settle(rig, at, shape);
  const lookSweepMeshes = postedOf(rig) - posted;
  const turnMeshes = TURN_DEGREES.map((degrees) => {
    const before = postedOf(rig);
    heading += (degrees * Math.PI) / 180;
    settle(rig, at, shape);
    return postedOf(rig) - before;
  });
  return { radiusM: rig.setup.config.radiusM, speed, lookSweepMeshes, lookSweepReshapes: seen.size - 1, turnMeshes };
};

const text = (value: number): string => decimalText(value);

sweepGroup('the drive spike view arc on the fixture straight', () => {
  it('reports streaming cost and reach for the disc and the arc at each speed', () => {
    const rows = VIEW_RADII_M.flatMap((radiusM) =>
      SPEEDS.flatMap((speed) => [drive(radiusM, false, speed), drive(radiusM, true, speed)]),
    );
    const turnRows = VIEW_RADII_M.flatMap((radiusM) => SPEEDS.map((speed) => turns(radiusM, speed)));
    const lines = [
      '| View radius m | m/s | Shape | Meshed columns | Chunks meshed/s | Worker mesh ms/frame mean, worst | Main ms/frame median, worst | Generated ahead m least, median | Drawn ahead m least, median | Frames with void, worst share |',
      '|---|---|---|---|---|---|---|---|---|---|',
      ...rows.map(
        (row) =>
          `| ${row.radiusM} | ${row.speed} | ${row.shape} | ${row.columns} | ${text(row.chunksPerSecond)} | ` +
          `${text(row.workerMs.mean)}, ${text(row.workerMs.worst)} | ${text(row.mainMs.median)}, ${text(row.mainMs.worst)} | ` +
          `${text(row.generatedAhead.least)}, ${text(row.generatedAhead.median)} | ` +
          `${text(row.drawnAhead.least)}, ${text(row.drawnAhead.median)} | ` +
          `${row.voidFrames} of ${row.frames}, ${percentText(100 * row.worstVoidShare)} |`,
      ),
      '',
      `| View radius m | m/s | Look sweep: chunks re-meshed, reshapes | Chunks re-meshed after heading turns of ${TURN_DEGREES.join(', ')} deg |`,
      '|---|---|---|---|',
      ...turnRows.map(
        (row) =>
          `| ${row.radiusM} | ${row.speed} | ${row.lookSweepMeshes}, ${row.lookSweepReshapes} | ${row.turnMeshes.join(', ')} |`,
      ),
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
    expect(rows.every((row) => row.frames > 0)).toBe(true);
  });
});
