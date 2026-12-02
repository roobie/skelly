// biome-ignore-all lint/style/noProcessEnv: a lap recorded in the browser is handed to the run by path (SKELLY_DRIVE_LAP)
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { percentile } from '@skelly/engine/math';
import { bundledModIdsFromUrl, selectBundledMods } from '@skelly/engine/packs';
import { configFromUrl } from '@skelly/engine/session';
import { countText, decimalText, hundredthsText, percentText } from '@skelly/engine/text';
import { CHUNK, createWorldSetup, toChunk } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { beforeAll, expect, it } from 'vitest';
import spikeManifest from '../mods/skelly.deadvox.scenario.drive-spike/pack/manifest.json' with { type: 'json' };
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import type { ParkedPlacement } from '../src/debug/driveSpike/carModel.ts';
import { CONTACT_MODEL_NAMES, CONTACT_MODELS, type ContactModelName } from '../src/debug/driveSpike/contactModels.ts';
import { type DriveInput, IDLE_INPUT, PARKED_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { finishOf, LAP_LIFT_METRES, type Lap, parseLap } from '../src/debug/driveSpike/lap.ts';
import { type CarPose, DEFAULT_REACH, SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import {
  DEFAULT_RAMP_RUN_CELLS,
  SURFACE_KINDS,
  type SurfaceKind,
  surfaceName,
  type TerrainSource,
} from '../src/debug/driveSpike/terrainSurfaces.ts';
import { GRAVITY, staticLoadShares } from '../src/debug/driveSpike/vehicleFrame.ts';
import { productModIntake } from '../src/product/mods.ts';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { forwardOf, RideLog, steerTowards, upOf } from './driveSpikeRide.ts';
import { api, axlesOf, cruise, FLAT, type ParkedCar, parkedCars, sourceOf } from './driveSpikeSupport.ts';
import { quietMesherSource } from './fixtures/quietMesherSource.ts';
import { sweepGroup } from './sweeps.ts';

/**
 * The canned lap's route over the fixture track (`mods/skelly.deadvox.scenario.drive-spike/layouts.jsonnet`), in
 * metres on the ground plane. Each point names the stretch that starts there, so a stall is reported by what stopped
 * the car rather than by coordinates alone.
 */
const ROUTE: readonly { readonly at: readonly [number, number]; readonly stretch: string }[] = [
  { at: [-10, 42], stretch: 'flat road' },
  { at: [18, 42], stretch: 'step' },
  { at: [28, 42], stretch: 'flat road' },
  { at: [38, 42], stretch: 'kerb row' },
  { at: [58, 42], stretch: 'flat road past the wall' },
  { at: [78, 42], stretch: 'ledge treads' },
  { at: [110, 42], stretch: 'ledge drop' },
  { at: [118, 42], stretch: 'rough ground' },
  { at: [122, -45], stretch: 'long slope' },
  { at: [-10, -45], stretch: 'end' },
];
/**
 * The canned lap is driven on the heightfield because there the arcade follower climbs the step and runs furthest
 * without flipping; on voxels the step stops it, and on ramps it climbs the step as far as on the heightfield.
 */
const CANNED_SURFACE: SurfaceKind = 'heightfield';
const CRUISE_SPEED = 8;
const LOOKAHEAD_METRES = 8;
const STEER_GAIN = 2;
/** A car within this of the route counts as on it, so a replay that wanders off makes no progress by its position. */
const ON_ROUTE_METRES = 8;
/** Progress within this of the route's length completes the lap. */
const FINISH_METRES = 5;
const LAP_STEPS_MAX = Math.ceil(90 / STEP_SECONDS);
/** The canned lap ends once its car has made no progress for this long, so a stall does not pad the lap. */
const STALL_STEPS = Math.ceil(5 / STEP_SECONDS);
/** Progress counts once it is this far on, so a car rocking against an obstacle is still stalled. */
const STALL_GAIN_METRES = 1;
/**
 * A car whose mean speed over its last `STOPPED_STEPS` is below this, in metres per second, has stopped. The mean,
 * not each step's speed, so a car rocking or bouncing in place still counts.
 */
const STOPPED_SPEED = 0.5;
const STOPPED_STEPS = Math.ceil(3 / STEP_SECONDS);

const STREET_BUILDS = 20;
const STREET_SETTLE_STEPS = Math.ceil(10 / STEP_SECONDS);
const STREET_MEASURE_STEPS = Math.ceil(10 / STEP_SECONDS);
/** Far enough that every build in the street stands on the terrain window that follows the car. */
const STREET_REACH = { halfMetres: 40, belowMetres: 6, aboveMetres: 8 };
const STREET_SPACING_METRES = 6;
const STREET_COLUMNS = 5;

type Point = readonly [number, number];

/** The speeds compared: the one the driving was built at, and the one past 100 km/h. */
const SPEEDS = [10, 28] as const;
/** Off the fixture's grid lines, where a ray straight down can miss a heightfield cell's edge. */
const OFF_GRID_METRES = 0.13;
interface Course {
  /** Where the run goes, in metres on the ground plane, in order of x. */
  readonly points: readonly Point[];
  /** Whether a full-lock keypress each way, as a player without analogue steering gives, opens the measured stretch. */
  readonly swerve: boolean;
}
/** Every run starts at the straight's start; the rough course then crosses to the rough ground beside it. */
const COURSES: Readonly<Record<string, Course>> = {
  straight: {
    points: [
      [-8, 14],
      [610, 14],
    ],
    swerve: false,
  },
  rough: {
    points: [
      [-8, 14],
      [200, 14],
      [280, 44],
      [610, 44],
    ],
    swerve: false,
  },
  swerve: {
    points: [
      [-8, 14],
      [610, 14],
    ],
    swerve: true,
  },
};
/** Far enough down a course for the 4x4 to have reached its speed and settled. */
const MEASURE_FROM_X = 290;
const MEASURE_TO_X = 560;
const SPEED_STEPS_MAX = Math.ceil(100 / STEP_SECONDS);
/** The driver looks a second ahead, as one does at speed, so it steers more gently the faster it goes. */
const LOOKAHEAD_SECONDS = 1;
const COURSE_STEER_GAIN = 1;
const SWERVE_STEPS = Math.ceil(0.5 / STEP_SECONDS);
const SPEED_CONTACTS = ['arcade', 'raycast'] as const;

const legs = ROUTE.slice(1).map(({ at }, index) => {
  const from = ROUTE[index]!.at;
  return { from, to: at, length: Math.hypot(at[0] - from[0], at[1] - from[1]), stretch: ROUTE[index]!.stretch };
});
const routeLength = legs.reduce((sum, { length }) => sum + length, 0);

/** The nearest point on the route: its distance along the route, its distance off it, and its stretch. */
const onRoute = ([x, z]: Point) => {
  let best = { along: 0, off: Number.POSITIVE_INFINITY, stretch: ROUTE[0]!.stretch };
  let start = 0;
  for (const { from, to, length, stretch } of legs) {
    const dx = to[0] - from[0];
    const dz = to[1] - from[1];
    const share = Math.min(1, Math.max(0, ((x - from[0]) * dx + (z - from[1]) * dz) / (length * length)));
    const off = Math.hypot(x - from[0] - share * dx, z - from[1] - share * dz);
    if (off < best.off) {
      best = { along: start + share * length, off, stretch };
    }
    start += length;
  }
  return best;
};

const pointAlong = (distance: number): Point => {
  let left = Math.min(distance, routeLength);
  for (const { from, to, length } of legs) {
    if (left <= length) {
      const share = left / length;
      return [from[0] + share * (to[0] - from[0]), from[1] + share * (to[1] - from[1])];
    }
    left -= length;
  }
  return ROUTE.at(-1)!.at;
};

const groundPoint = ({ position }: CarPose): Point => [position.x, position.z];

/** A driver that chases a point a little way down the route, the way a player holds a line by eye. */
const followRoute = (pose: CarPose, progress: number): DriveInput => {
  const steer = steerTowards(pose, pointAlong(progress + LOOKAHEAD_METRES), STEER_GAIN);
  const fast = pose.speed > CRUISE_SPEED;
  return { ...IDLE_INPUT, throttle: fast ? 0 : 1, brake: fast ? 0.3 : 0, steer };
};

let source: TerrainSource;

/** A build the fixture's layout parks, under the placement key a lap names it by. */
interface LayoutCar {
  readonly placementKey: string;
  readonly car: ParkedCar;
}

interface Fixture {
  readonly source: TerrainSource;
  readonly layoutCars: readonly LayoutCar[];
}

/** The fixture's own terrain, generated as the game generates it, with the stamped features in place. */
const fixtureOf = (): Fixture => {
  const query = new URLSearchParams({ 'start-mod': spikeManifest.id });
  const linked = withReusedBuilds(() =>
    selectBundledMods(productModIntake, bundledModIdsFromUrl(query), [], {
      startMod: { form: 'id', id: spikeManifest.id },
    }),
  );
  const config = configFromUrl(query, { debug: true }, linked.content, ragdollSweepViewer);
  const { registry } = linked.content;
  const { canonicalTerrain } = createWorldSetup(
    config,
    new ChunkMeshes(config.scale.blockSize, registry),
    quietMesherSource(),
  );
  const cars = parkedCars(registry);
  return {
    source: {
      blockSize: config.scale.blockSize,
      minBlockY: config.scale.minCy * CHUNK,
      // Past the world's height there is only air, as the game's own source reads it, where a car can be thrown.
      solid: (x, y, z) =>
        toChunk(y) >= config.scale.minCy &&
        toChunk(y) <= config.scale.maxCy &&
        registry.blocks[canonicalTerrain.getBlock(x, y, z)]!.solid,
      watch: () => () => undefined,
    },
    layoutCars: [...registry.layouts.values()]
      .flatMap(({ vehicles }) => vehicles ?? [])
      .map(({ placementKey, blueprint }) => ({
        placementKey,
        car: cars.find((each) => each.blueprint === blueprint)!,
      })),
  };
};

/** The top of the ground at `[x, z]`, in metres. */
const groundAt = ([x, z]: Point): number => {
  const { blockSize: s } = source;
  const bx = Math.floor(x / s);
  const bz = Math.floor(z / s);
  for (let y = Math.floor(40 / s); y >= source.minBlockY; y--) {
    if (source.solid(bx, y, bz)) {
      return (y + 1) * s;
    }
  }
  throw new Error(`No ground under ${x}, ${z}`);
};

const startOfRoute = (): ParkedPlacement => {
  const [[x, z], [nx, nz]] = [ROUTE[0]!.at, ROUTE[1]!.at];
  // Yaw 0 faces +z, so the nose's bearing towards the next point is atan2 of x over z.
  return { position: [x, groundAt([x, z]), z], yaw: Math.atan2(nx - x, nz - z) };
};

const openSpike = (
  car: ParkedCar,
  { surface, rampRunCells }: Pick<Lap['recorded'], 'surface' | 'rampRunCells'>,
  contact: ContactModelName,
  start: ParkedPlacement,
) => {
  const spike = new SpikeWorld({ api, source, surface, rampRunCells });
  spike.addCar(car.model, start, LAP_LIFT_METRES, CONTACT_MODELS[contact]);
  return spike;
};

/** The canned lap: the route driven by `followRoute` on the arcade model over `surface`, its input kept per step. */
const cannedLap = ({ placementKey, car }: LayoutCar, surface: SurfaceKind): Lap => {
  const start = startOfRoute();
  const spike = openSpike(car, { surface, rampRunCells: DEFAULT_RAMP_RUN_CELLS }, 'arcade', start);
  const steps: DriveInput[] = [];
  let progress = 0;
  let gained = { at: 0, progress: 0 };
  while (
    steps.length < LAP_STEPS_MAX &&
    steps.length - gained.at < STALL_STEPS &&
    progress < routeLength - FINISH_METRES
  ) {
    const pose = spike.carPose()!;
    const place = onRoute(groundPoint(pose));
    progress = place.off < ON_ROUTE_METRES ? Math.max(progress, place.along) : progress;
    if (progress > gained.progress + STALL_GAIN_METRES) {
      gained = { at: steps.length, progress };
    }
    spike.driveInput = followRoute(pose, progress);
    steps.push(spike.driveInput);
    spike.step();
  }
  const finish = finishOf(spike.carPose()!);
  spike.dispose();
  return {
    car: placementKey,
    start,
    steps,
    recorded: { model: 'arcade', surface, rampRunCells: DEFAULT_RAMP_RUN_CELLS, finish },
  };
};

interface CellRun {
  readonly final: CarPose;
  /** How far along the route the car got while inside the corridor, and the stretch it got to. */
  readonly progress: number;
  readonly stretch: string;
  /** How far the car ended from the route. */
  readonly offRoute: number;
  /** The car's speed on each of the last `STOPPED_STEPS`. */
  readonly lastSpeeds: readonly number[];
  readonly flips: number;
  readonly invertedSteps: number;
  readonly launches: number;
  readonly meanMs: number;
  /** The slowest step that kept the terrain collider, and the slowest that rebuilt it first. */
  readonly maxMs: number;
  readonly rebuildMaxMs: number;
}

const replay = (car: ParkedCar, lap: Lap, contact: ContactModelName, surface: SurfaceKind): CellRun => {
  const spike = openSpike(car, { surface, rampRunCells: lap.recorded.rampRunCells }, contact, lap.start);
  let progress = 0;
  let { stretch } = ROUTE[0]!;
  const lastSpeeds: number[] = [];
  const ride = new RideLog();
  let totalMs = 0;
  let maxMs = 0;
  let rebuildMaxMs = 0;
  for (const input of lap.steps) {
    spike.driveInput = input;
    const started = performance.now();
    const rebuilt = spike.step();
    const took = performance.now() - started;
    totalMs += took;
    if (rebuilt) {
      rebuildMaxMs = Math.max(rebuildMaxMs, took);
    } else {
      maxMs = Math.max(maxMs, took);
    }
    const pose = spike.carPose()!;
    const place = onRoute(groundPoint(pose));
    if (place.off < ON_ROUTE_METRES && place.along > progress) {
      ({ along: progress, stretch } = place);
    }
    lastSpeeds.push(pose.speed);
    if (lastSpeeds.length > STOPPED_STEPS) {
      lastSpeeds.shift();
    }
    ride.step(pose, spike.wheelPoses());
  }
  const final = spike.carPose()!;
  spike.dispose();
  return {
    final,
    progress,
    stretch,
    offRoute: onRoute(groundPoint(final)).off,
    lastSpeeds,
    flips: ride.flips,
    invertedSteps: ride.invertedSteps,
    launches: ride.launches,
    meanMs: totalMs / lap.steps.length,
    maxMs,
    rebuildMaxMs,
  };
};

/** How the replay ended, judged in this order: overturned, off the lane, through, stopped, or still going. */
const endOf = (run: CellRun): string => {
  if (upOf(run.final).y < 0) {
    return 'overturned';
  }
  if (run.offRoute >= ON_ROUTE_METRES) {
    return `left the lane, ${decimalText(run.final.speed)} m/s at the end`;
  }
  if (run.progress >= routeLength - FINISH_METRES) {
    return 'completed';
  }
  const meanSpeed = run.lastSpeeds.reduce((sum, speed) => sum + speed, 0) / run.lastSpeeds.length;
  if (run.lastSpeeds.length === STOPPED_STEPS && meanSpeed < STOPPED_SPEED) {
    return 'stopped on route';
  }
  return `still moving on route, ${decimalText(run.final.speed)} m/s`;
};

const headingDegrees = (from: CarPose, to: CarPose): number => {
  const [a, b] = [forwardOf(from).setY(0).normalize(), forwardOf(to).setY(0).normalize()];
  return (Math.acos(Math.min(1, Math.max(-1, a.dot(b)))) * 180) / Math.PI;
};

const wheelRadius = ({ car }: LayoutCar) =>
  Math.max(...car.model.wheels.map(({ rollingRadiusMetres }) => rollingRadiusMetres));

const twoAxled = (layoutCars: readonly LayoutCar[]): LayoutCar[] =>
  layoutCars.filter(({ car }) => axlesOf(car.model).length === 2);

/** The tallest-wheeled build on two axles, since a course or lap is steered for one wheelbase. */
const tallestOf = (layoutCars: readonly LayoutCar[]): LayoutCar =>
  twoAxled(layoutCars).reduce((best, each) => (wheelRadius(each) > wheelRadius(best) ? each : best));

/**
 * The lap to replay and the build that drives it: a lap recorded in the browser and named by `SKELLY_DRIVE_LAP`,
 * driven by the build the layout parks under its placement key, else the canned lap on the tallest-wheeled build on
 * two axles, whose wheels clear the track's one-block features on every model, so the lap measures more than a stall.
 * A build on more axles drives the canned lap in the comparison with it.
 */
const lapToReplay = (layoutCars: readonly LayoutCar[]): { lap: Lap; driver: ParkedCar } => {
  const path = process.env.SKELLY_DRIVE_LAP;
  if (!path) {
    const tallest = tallestOf(layoutCars);
    return { lap: cannedLap(tallest, CANNED_SURFACE), driver: tallest.car };
  }
  const lap = parseLap(readFileSync(path, 'utf8'));
  const named = layoutCars.find(({ placementKey }) => placementKey === lap.car);
  if (!named) {
    throw new Error(`The fixture parks no build under ${lap.car}`);
  }
  return { lap, driver: named.car };
};

interface Spread {
  readonly median: number;
  readonly max: number;
}

const spreadOf = (values: readonly number[]): Spread => ({
  median: percentile(values, 0.5),
  max: values.reduce((most, value) => Math.max(most, value), 0),
});

interface SpeedCell {
  readonly contact: ContactModelName;
  readonly surface: SurfaceKind;
}

interface SpeedRun {
  readonly final: CarPose;
  /** Whether the car got to the start of the measured stretch, and to its end. */
  readonly reached: boolean;
  readonly finished: boolean;
  readonly speeds: readonly number[];
  readonly rebuildRealMs: readonly number[];
  readonly stepRealMs: readonly number[];
  /** The least ground the window held ahead of the car's nose, in metres; negative once the nose stuck out of it. */
  readonly leastAhead: number;
  readonly highest: number;
  readonly ride: RideLog;
}

/** The point of a course at `x`, which its points run in order of. */
const courseAt = (points: readonly Point[], x: number): Point => {
  const next = points.findIndex(([px]) => px > x);
  const to = points.at(next)!;
  const from = points.at(Math.max(0, next === -1 ? points.length - 2 : next - 1))!;
  const share = Math.max(0, (x - from[0]) / (to[0] - from[0]));
  return [from[0] + share * (to[0] - from[0]), from[1] + share * (to[1] - from[1])];
};

const steerAlong = ({ points }: Course, pose: CarPose): number => {
  const lookahead = Math.max(LOOKAHEAD_METRES, pose.speed * LOOKAHEAD_SECONDS);
  return steerTowards(pose, courseAt(points, pose.position.x + lookahead), COURSE_STEER_GAIN);
};

/** The steer `since` steps into the measured stretch: the swerve's lock each way, then back along the course. */
const steerAt = (course: Course, pose: CarPose, since: number): number => {
  if (!course.swerve || since >= SWERVE_STEPS * 2) {
    return steerAlong(course, pose);
  }
  return since < SWERVE_STEPS ? 1 : -1;
};

const speedStart = ({ points }: Course): ParkedPlacement => {
  const [x, z] = points[0]!;
  return { position: [x, groundAt([x, z]), z + OFF_GRID_METRES], yaw: Math.PI / 2 };
};

/** Brings the car to `target` metres per second along a course, then reads what it did over the measured stretch. */
const driveAtSpeed = (car: ParkedCar, course: Course, { contact, surface }: SpeedCell, target: number): SpeedRun => {
  const spike = openSpike(car, { surface, rampRunCells: DEFAULT_RAMP_RUN_CELLS }, contact, speedStart(course));
  const nose = Math.max(...car.model.boxes.map(({ max }) => max[2]));
  const ride = new RideLog();
  const stepRealMs: number[] = [];
  const rebuildRealMs: number[] = [];
  const speeds: number[] = [];
  let reached = false;
  let centreX = Number.NEGATIVE_INFINITY;
  let leastAhead = Number.POSITIVE_INFINITY;
  let highest = 0;
  const [, floor] = speedStart(course).position;
  spike.onStepTiming = ({ solverRealMs, contactRealMs }) => {
    if (reached) {
      stepRealMs.push(solverRealMs + contactRealMs);
    }
  };
  spike.onRebuild = ({ centre, collectRealMs, collidersRealMs }) => {
    centreX = centre.x;
    if (reached) {
      rebuildRealMs.push(collectRealMs + collidersRealMs);
    }
  };
  let pose = spike.carPose()!;
  const underway = (): boolean => pose.position.x < MEASURE_TO_X && !(reached && pose.speed < STOPPED_SPEED);
  for (let tick = 0; tick < SPEED_STEPS_MAX && underway(); tick++) {
    reached ||= pose.position.x >= MEASURE_FROM_X;
    const steer = reached ? steerAt(course, pose, speeds.length) : steerAlong(course, pose);
    spike.driveInput = { ...IDLE_INPUT, ...cruise(pose.speed, target), steer };
    spike.step();
    pose = spike.carPose()!;
    if (reached) {
      speeds.push(pose.speed);
      ride.step(pose, spike.wheelPoses());
      highest = Math.max(highest, pose.position.y - floor);
      leastAhead = Math.min(leastAhead, centreX + DEFAULT_REACH.halfMetres - pose.position.x - nose);
    }
  }
  spike.dispose();
  const finished = pose.position.x >= MEASURE_TO_X;
  return { final: pose, reached, finished, speeds, rebuildRealMs, stepRealMs, leastAhead, highest, ride };
};

const speedEnd = ({ reached, finished, final }: SpeedRun): string => {
  if (!reached) {
    return 'never got there';
  }
  if (upOf(final).y < 0) {
    return 'overturned';
  }
  return finished ? 'completed' : 'stopped';
};

const ratioText = (value: number, base: number): string =>
  Number.isFinite(value) && base > 0 ? `${hundredthsText(value / base)}x` : '-';

/** Timings as multiples of the slow run's, since a shared machine's own are no measure of anything else. */
const speedRow = (run: SpeedRun, slow: SpeedRun): string => {
  if (!run.reached) {
    return speedEnd(run);
  }
  const seconds = run.speeds.length * STEP_SECONDS;
  const [rebuild, slowRebuild] = [spreadOf(run.rebuildRealMs), spreadOf(slow.rebuildRealMs)];
  const [step, slowStep] = [spreadOf(run.stepRealMs), spreadOf(slow.stepRealMs)];
  const { ride } = run;
  return [
    speedEnd(run),
    decimalText(spreadOf(run.speeds).median),
    hundredthsText(run.rebuildRealMs.length / seconds),
    `${ratioText(rebuild.median, slowRebuild.median)} / ${ratioText(rebuild.max, slowRebuild.max)}`,
    `${ratioText(step.median, slowStep.median)} / ${ratioText(step.max, slowStep.max)}`,
    ratioText(rebuild.median, step.median),
    `${decimalText(run.leastAhead)} m`,
    percentText(100 * ride.wheelsOffShare),
    `${countText(ride.launches)}, ${hundredthsText(ride.longestAirSteps * STEP_SECONDS)} s`,
    `${countText(ride.steepestPitchDegrees)}° / ${countText(ride.steepestRollDegrees)}°`,
    countText(ride.flips),
    `${decimalText(run.highest)} m`,
  ].join(' | ');
};

/**
 * First touch of every column the courses cross, so a run's rebuilds do not pay for generating terrain, and what each
 * took: a column the game's streamer would have to make before the car arrives.
 */
const generateCourseColumns = (): readonly number[] => {
  const columnMetres = CHUNK * source.blockSize;
  const zs = Object.values(COURSES).flatMap(({ points }) => points.map(([, z]) => z));
  const reach = DEFAULT_REACH.halfMetres + columnMetres;
  const columnOf = (metres: number) => Math.floor(metres / columnMetres);
  const took: number[] = [];
  for (let cx = columnOf(-reach); cx <= columnOf(MEASURE_TO_X + reach); cx++) {
    for (let cz = columnOf(Math.min(...zs) - reach); cz <= columnOf(Math.max(...zs) + reach); cz++) {
      const started = performance.now();
      source.solid(cx * CHUNK, 0, cz * CHUNK);
      took.push(performance.now() - started);
    }
  }
  return took;
};

/** Step time with `street` parked in a grid beside the driven car, and how many of the street fell asleep. */
const streetCost = (car: ParkedCar, street: readonly ParkedCar[]) => {
  const [x, z] = ROUTE[0]!.at;
  const spike = new SpikeWorld({ api, source, surface: 'voxels', reach: STREET_REACH });
  spike.addCar(car.model, { position: [x, groundAt([x, z]), z], yaw: 0 }, LAP_LIFT_METRES, CONTACT_MODELS.arcade);
  for (const [index, build] of street.entries()) {
    const at: Point = [
      x + STREET_SPACING_METRES * ((index % STREET_COLUMNS) - (STREET_COLUMNS - 1) / 2),
      z - STREET_SPACING_METRES * (1 + Math.floor(index / STREET_COLUMNS)),
    ];
    spike.addParked(build.model, { position: [at[0], groundAt(at), at[1]], yaw: 0 }, LAP_LIFT_METRES);
  }
  spike.driveInput = PARKED_INPUT;
  for (let index = 0; index < STREET_SETTLE_STEPS; index++) {
    spike.step();
  }
  let totalMs = 0;
  let maxMs = 0;
  for (let index = 0; index < STREET_MEASURE_STEPS; index++) {
    const started = performance.now();
    spike.step();
    const took = performance.now() - started;
    totalMs += took;
    maxMs = Math.max(maxMs, took);
  }
  const asleep = spike.parkedAsleep;
  const pose = spike.carPose()!;
  spike.dispose();
  return { meanMs: totalMs / STREET_MEASURE_STEPS, maxMs, asleep, pose };
};

/** The surfaces the handling comparison runs on: the shipped ramps, and voxels to compare them with. */
const HANDLING_SURFACES: readonly SurfaceKind[] = ['voxels', 'ramps'];
const HANDLING_CONTACTS: readonly ContactModelName[] = ['arcade', 'raycast'];
const HANDLING_SETTLE_STEPS = Math.ceil(3 / STEP_SECONDS);
const HANDLING_STILL_STEPS = Math.ceil(3 / STEP_SECONDS);
/** Just under the top speed the driving was built at, so every build gets there under its own drive. */
const LAUNCH_SPEEDS = [5, 9] as const;
const LAUNCH_STEPS_MAX = Math.ceil(20 / STEP_SECONDS);
const BRAKED_SPEED = 0.1;
const TURN_LOCKS = [0.5, 1] as const;
const TURN_STEPS = Math.ceil(6 / STEP_SECONDS);
const TURN_MEASURE_STEPS = Math.ceil(2 / STEP_SECONDS);
const DEGREES = 180 / Math.PI;

/** The car parked on endless flat ground, so what it does is its model's and not the fixture's. */
const flatSpike = (car: ParkedCar, contact: ContactModelName, surface: SurfaceKind): SpikeWorld => {
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface });
  spike.addCar(car.model, { ...car.placement, yaw: 0 }, LAP_LIFT_METRES, CONTACT_MODELS[contact]);
  spike.driveInput = IDLE_INPUT;
  for (let tick = 0; tick < HANDLING_SETTLE_STEPS; tick++) {
    spike.step();
  }
  return spike;
};

const tiltDegrees = (pose: CarPose): number => Math.acos(Math.min(1, upOf(pose).y)) * DEGREES;
const headingOf = (pose: CarPose): number => {
  const forward = forwardOf(pose);
  return Math.atan2(forward.x, forward.z);
};
const groundDistance = (from: CarPose, to: CarPose): number =>
  Math.hypot(to.position.x - from.position.x, to.position.z - from.position.z);

/** What a settled car's axles carry, front first, as shares of its weight, and how level and still it then stays. */
const restOf = (car: ParkedCar, contact: ContactModelName, surface: SurfaceKind) => {
  const spike = flatSpike(car, contact, surface);
  const settled = spike.carPose()!;
  const loads = spike.wheelPoses().map(({ loadNewtons }) => loadNewtons ?? 0);
  for (let tick = 0; tick < HANDLING_STILL_STEPS; tick++) {
    spike.step();
  }
  const pose = spike.carPose()!;
  spike.dispose();
  const weight = car.model.massKg * GRAVITY;
  return {
    axleShares: axlesOf(car.model).map((axle) => axle.reduce((sum, index) => sum + loads[index]!, 0) / weight),
    tilt: tiltDegrees(pose),
    drift: groundDistance(settled, pose),
  };
};

/** The equal-spring statics of the build: the share of its weight each axle carries, front first. */
const staticAxleShares = ({ model }: ParkedCar): number[] => {
  const shares = staticLoadShares(
    model.wheels.map(({ axle }) => axle),
    model.centreOfMass,
  );
  return axlesOf(model).map((axle) => axle.reduce((sum, index) => sum + shares[index]!, 0));
};

/** From rest at full throttle to the top launch speed, then on the full brake to a stop, timing every step. */
const launchOf = (car: ParkedCar, contact: ContactModelName, surface: SurfaceKind) => {
  const spike = flatSpike(car, contact, surface);
  const reachedAt: (number | undefined)[] = LAUNCH_SPEEDS.map(() => undefined);
  let steps = 0;
  let realMs = 0;
  const timedStep = () => {
    const started = performance.now();
    spike.step();
    realMs += performance.now() - started;
    steps += 1;
  };
  const top = LAUNCH_SPEEDS.at(-1)!;
  spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
  while (steps < LAUNCH_STEPS_MAX && spike.carPose()!.speed < top) {
    timedStep();
    LAUNCH_SPEEDS.forEach((speed, index) => {
      if (reachedAt[index] === undefined && spike.carPose()!.speed >= speed) {
        reachedAt[index] = steps * STEP_SECONDS;
      }
    });
  }
  const braking = spike.carPose()!;
  const brakeStart = steps;
  spike.driveInput = { ...IDLE_INPUT, brake: 1 };
  while (steps - brakeStart < LAUNCH_STEPS_MAX && spike.carPose()!.speed > BRAKED_SPEED) {
    timedStep();
  }
  const stopped = spike.carPose()!;
  spike.dispose();
  return {
    reachedAt,
    brakeFrom: braking.speed,
    brakeMetres: groundDistance(braking, stopped),
    brakeSeconds: (steps - brakeStart) * STEP_SECONDS,
    stepMs: realMs / steps,
  };
};

/** Brings the car to the cruising speed, holds the lock and the speed, and reads the steady turn's last seconds. */
const turnOf = (car: ParkedCar, contact: ContactModelName, surface: SurfaceKind, lock: number) => {
  const spike = flatSpike(car, contact, surface);
  const throttleFor = (current: number) => Math.min(1, Math.max(0.05, CRUISE_SPEED - current + 0.4));
  for (let tick = 0; tick < LAUNCH_STEPS_MAX && spike.carPose()!.speed < CRUISE_SPEED; tick++) {
    spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
    spike.step();
  }
  let turned = 0;
  let speeds = 0;
  let lifted = 0;
  let tilt = 0;
  let flipped = false;
  for (let tick = 0; tick < TURN_STEPS; tick++) {
    const before = spike.carPose()!;
    spike.driveInput = { ...IDLE_INPUT, throttle: throttleFor(before.speed), steer: lock };
    spike.step();
    const pose = spike.carPose()!;
    flipped ||= upOf(pose).y < 0;
    tilt = Math.max(tilt, tiltDegrees(pose));
    lifted = Math.max(lifted, spike.wheelPoses().filter(({ inContact }) => !inContact).length);
    if (tick >= TURN_STEPS - TURN_MEASURE_STEPS) {
      const delta = headingOf(pose) - headingOf(before);
      turned += Math.atan2(Math.sin(delta), Math.cos(delta));
      speeds += pose.speed;
    }
  }
  spike.dispose();
  const yawRate = Math.abs(turned) / (TURN_MEASURE_STEPS * STEP_SECONDS);
  const speed = speeds / TURN_MEASURE_STEPS;
  return { speed, radius: speed / yawRate, lateralG: (speed * yawRate) / GRAVITY, lifted, tilt, flipped };
};

/** The sideways acceleration, in g, at which a rigid car on rigid wheels would start to lift its inner wheels. */
const tipThresholdG = ({ model }: ParkedCar): number => {
  const xs = model.wheels.map(({ axle }) => axle[0]);
  const ground = Math.min(...model.wheels.map(({ axle, rollingRadiusMetres }) => axle[1] - rollingRadiusMetres));
  return (Math.max(...xs) - Math.min(...xs)) / 2 / (model.centreOfMass[1] - ground);
};

const sharesText = (shares: readonly number[]): string => shares.map((share) => hundredthsText(share)).join(' / ');
const secondsText = (seconds: number | undefined): string => (seconds === undefined ? '-' : hundredthsText(seconds));

interface HandlingCell {
  readonly contact: ContactModelName;
  readonly surface: SurfaceKind;
}

const HANDLING_CELLS: readonly HandlingCell[] = HANDLING_CONTACTS.flatMap((contact) =>
  HANDLING_SURFACES.map((surface) => ({ contact, surface })),
);

/** The canned lap as `layoutCar` drives it, replayed in every handling cell: each run's table row and final pose. */
const lapRows = (layoutCar: LayoutCar): { row: string; final: CarPose }[] => {
  const lap = cannedLap(layoutCar, CANNED_SURFACE);
  return HANDLING_CELLS.map(({ contact, surface }) => {
    const run = replay(layoutCar.car, lap, contact, surface);
    return {
      final: run.final,
      row:
        `| ${layoutCar.car.blueprint} | ${contact} | ${surfaceName(surface, DEFAULT_RAMP_RUN_CELLS)} | ${endOf(run)} | ` +
        `${decimalText(run.progress)} m | ${run.stretch} | ${countText(run.flips)} | ${countText(run.launches)} |`,
    };
  });
};

const turnText = (turn: ReturnType<typeof turnOf>): string =>
  `${decimalText(turn.speed)}, ${decimalText(turn.radius)} m, ${hundredthsText(turn.lateralG)}, ` +
  `${countText(turn.lifted)}, ${decimalText(turn.tilt)}°${turn.flipped ? ', flipped' : ''}`;

/** One build's row of the handling comparison; its step time as a multiple of the reference's in the same cell. */
const handlingRow = (
  car: ParkedCar,
  { contact, surface }: HandlingCell,
  launch: ReturnType<typeof launchOf>,
  referenceStepMs: number,
): string => {
  const rest = restOf(car, contact, surface);
  const turns = TURN_LOCKS.map((lock) => turnText(turnOf(car, contact, surface, lock)));
  return (
    `| ${car.blueprint} | ${contact} | ${surfaceName(surface, DEFAULT_RAMP_RUN_CELLS)} | ${sharesText(rest.axleShares)} | ` +
    `${decimalText(rest.tilt)}° | ${hundredthsText(rest.drift)} m | ${launch.reachedAt.map(secondsText).join(' / ')} | ` +
    `${decimalText(launch.brakeFrom)}, ${decimalText(launch.brakeMetres)} m, ${hundredthsText(launch.brakeSeconds)} s | ` +
    `${turns.join(' | ')} | ${hundredthsText(launch.stepMs / referenceStepMs)}x |`
  );
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

sweepGroup('drive spike matrix', () => {
  it('compares each layout build on more than two axles with the heaviest on two, at rest, driven and over the lap', () => {
    const fixture = fixtureOf();
    ({ source } = fixture);
    const pairs = twoAxled(fixture.layoutCars);
    const reference = pairs.reduce((best, each) => (each.car.model.massKg > best.car.model.massKg ? each : best));
    const heavier = fixture.layoutCars.filter(({ car }) => axlesOf(car.model).length > 2);
    expect(heavier.length, 'a layout build on more than two axles').toBeGreaterThan(0);
    const builds = [reference, ...heavier];
    const report = [
      `Reference ${reference.car.blueprint}; each build's mass, ratio to the reference's, and its rigid tip threshold`,
      ...builds.map(
        ({ car }) =>
          `- ${car.blueprint}: ${countText(car.model.massKg)} kg, ${hundredthsText(car.model.massKg / reference.car.model.massKg)}x, ` +
          `${countText(car.model.wheels.length)} wheels on ${countText(axlesOf(car.model).length)} axles, ` +
          `tips at ${hundredthsText(tipThresholdG(car))} g, equal-spring axle shares ${sharesText(staticAxleShares(car))}`,
      ),
      '',
      '| Build | Model | Surface | Axle loads at rest | Tilt at rest | Drift over 3 s | 0-5 / 0-9 m/s s | Brake from, m, s | Half lock: m/s, radius, g, wheels off, tilt | Full lock: m/s, radius, g, wheels off, tilt | Step time against the reference |',
      '|---|---|---|---|---|---|---|---|---|---|---|',
    ];
    for (const cell of HANDLING_CELLS) {
      // The reference first in every cell, so a build's step time is set against one taken in the same conditions.
      const referenceLaunch = launchOf(reference.car, cell.contact, cell.surface);
      for (const { car } of builds) {
        const launch = car === reference.car ? referenceLaunch : launchOf(car, cell.contact, cell.surface);
        report.push(handlingRow(car, cell, launch, referenceLaunch.stepMs));
      }
    }
    const laps = builds.flatMap(lapRows);
    report.push(
      '',
      '| Build | Model | Surface | End | Along the route | Feature | Flips | Launches |',
      '|---|---|---|---|---|---|---|---|',
      ...laps.map(({ row }) => row),
    );
    for (const { row, final } of laps) {
      expect(Number.isFinite(final.position.x + final.position.y + final.position.z), row).toBe(true);
    }
    process.stdout.write(`${report.join('\n')}\n`);
  });

  it('replays one lap on every contact model and surface over the fixture track, and prices a parked street', () => {
    const fixture = fixtureOf();
    ({ source } = fixture);
    const { lap, driver } = lapToReplay(fixture.layoutCars);

    const rows = new Map<string, { contact: ContactModelName; surface: SurfaceKind; run: CellRun }>();
    for (const contact of CONTACT_MODEL_NAMES) {
      for (const surface of SURFACE_KINDS) {
        rows.set(`${contact} ${surface}`, { contact, surface, run: replay(driver, lap, contact, surface) });
      }
    }
    const reference = rows.get(`${lap.recorded.model} ${lap.recorded.surface}`)!.run;
    const report = [
      `Lap: ${driver.blueprint}, ${countText(lap.steps.length)} steps, route ${decimalText(routeLength)} m`,
      '| Model | Surface | End | Along the route | Feature | Final (x, z) | Diverged from the recording | Flips | Steps inverted | Launches | Step ms mean / max / max rebuilding |',
      '|---|---|---|---|---|---|---|---|---|---|---|',
    ];
    for (const [cell, { contact, surface, run }] of rows) {
      const off = Math.hypot(
        run.final.position.x - reference.final.position.x,
        run.final.position.y - reference.final.position.y,
        run.final.position.z - reference.final.position.z,
      );
      report.push(
        `| ${contact} | ${surfaceName(surface, lap.recorded.rampRunCells)} | ${endOf(run)} | ${decimalText(run.progress)} m | ${run.stretch} | ` +
          `(${decimalText(run.final.position.x)}, ${decimalText(run.final.position.z)}) | ` +
          `${decimalText(off)} m, ${countText(Math.round(headingDegrees(reference.final, run.final)))}° | ` +
          `${countText(run.flips)} | ${countText(run.invertedSteps)} | ${countText(run.launches)} | ` +
          `${hundredthsText(run.meanMs)} / ${hundredthsText(run.maxMs)} / ${hundredthsText(run.rebuildMaxMs)} |`,
      );
      expect(Number.isFinite(run.final.position.x + run.final.position.y + run.final.position.z), cell).toBe(true);
    }

    const builds = fixture.layoutCars.map(({ car }) => car);
    const alone = streetCost(driver, []);
    const street = Array.from({ length: STREET_BUILDS }, (_, index) => builds[index % builds.length]!);
    const parked = streetCost(driver, street);
    const boxes = street.reduce((sum, { model }) => sum + model.boxes.length, 0);
    report.push(
      '',
      `Street, timed after ${countText(STREET_SETTLE_STEPS)} settling steps: step ms mean / max ` +
        `${hundredthsText(alone.meanMs)} / ${hundredthsText(alone.maxMs)} alone, ` +
        `${hundredthsText(parked.meanMs)} / ${hundredthsText(parked.maxMs)} beside ${countText(STREET_BUILDS)} parked builds ` +
        `of ${countText(boxes)} collider boxes in all, ${countText(parked.asleep)} of them asleep`,
    );
    expect(Number.isFinite(parked.pose.position.y)).toBe(true);
    process.stdout.write(`${report.join('\n')}\n`);
  });

  it('drives the tallest-wheeled build on two axles along the straight and over rough ground, slowly and past 100 km/h', () => {
    const fixture = fixtureOf();
    ({ source } = fixture);
    const { car } = tallestOf(fixture.layoutCars);
    const columns = spreadOf(generateCourseColumns());
    const report = [
      `${car.blueprint}; a column takes ${hundredthsText(columns.median)} / ${hundredthsText(columns.max)} ms median / max to generate`,
      '| Course | Model | Surface | m/s | End | Held | Rebuilds/s | Rebuild against slow, median / max | Step against slow, median / max | Rebuild in steps | Least ahead of nose | Wheels off | Launches, longest air | Pitch / roll | Flips | Highest |',
      '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ];
    for (const [name, course] of Object.entries(COURSES)) {
      for (const contact of SPEED_CONTACTS) {
        for (const surface of SURFACE_KINDS) {
          const runs = SPEEDS.map((target) => driveAtSpeed(car, course, { contact, surface }, target));
          runs.forEach((run, index) => {
            const cell = `${name} | ${contact} | ${surfaceName(surface, DEFAULT_RAMP_RUN_CELLS)} | ${countText(SPEEDS[index]!)}`;
            report.push(`| ${cell} | ${speedRow(run, runs[0]!)} |`);
            const { x, y, z } = run.final.position;
            expect(Number.isFinite(x + y + z), cell).toBe(true);
          });
        }
      }
    }
    process.stdout.write(`${report.join('\n')}\n`);
  });
});
