import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { buildRegistry, requireDayCycle } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/inventory';
import {
  ActorSystem,
  BACKGROUND_ACTOR_RATE,
  BACKGROUND_ACTOR_SLICE_COUNT,
  dayPhaseAt,
  parseTimeOfDay,
  physicsFor,
  playerTuning,
  standingChestMetres,
} from '@skelly/engine/sim';
import { CHUNK, RampGround, raycast, siteGenerationOf, slopeRays } from '@skelly/engine/world';
import { readStackActorFigureFiles, readStackContentSources } from '../../tools/readBundledPacks.ts';
import { ACTIVE_SHAMBLER_TARGET, parseShamblerSeed } from './plan.ts';
import { findShamblerBenchPlayer } from './shamblerPlacement.ts';
import { spawnShamblerRing } from './shamblerSpawn.ts';
import { createHeadlessShamblerWorld } from './shamblerWorld.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { registry } = buildRegistry(readStackContentSources(root, 'skelly.deadvox'));
const actorFigureFiles = readStackActorFigureFiles(root, 'skelly.deadvox', registry);
const PLAYER = playerTuning(registry);
const shambler = registry.actors.get('shambler');
if (!shambler) {
  console.error('The base content has no shambler definition.');
  process.exit(1);
}
const tuning = claimed(registry.senses, 'player');
if (!tuning) {
  console.error('The base content has no player senses.');
  process.exit(1);
}

/**
 * @param {readonly number[]} samples
 * @param {number} p
 */
const percentile = (samples, p) => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * p) - 1] ?? Number.NaN;
/** @param {readonly number[]} samples */
const summarize = (samples) => {
  const mean = samples.reduce((sum, ms) => sum + ms, 0) / samples.length;
  return `mean=${mean.toFixed(3)} p50=${percentile(samples, 0.5).toFixed(3)} p95=${percentile(samples, 0.95).toFixed(3)} max=${Math.max(...samples).toFixed(3)}`;
};
/** Rounds of sight rays timed, the first half as warm-up. */
const SIGHT_ROUNDS = 400;
const args = process.argv.slice(2).values();
/** @type {number[]} */
const requestedCounts = [];
/** @type {number | undefined} */
let seed = 1;
let sawSeed = false;
// Slopes are off unless asked for, so a run with and one without `--ramps` show what they cost.
let ramps = false;
// The forest floor is flat and so has no slope; hills give the slopes rises to ease.
let hills = false;
for (const arg of args) {
  if (arg === '--ramps') {
    ramps = true;
  } else if (arg === '--hills') {
    hills = true;
  } else if (arg === '--seed') {
    const value = args.next();
    if (sawSeed || value.done) {
      console.error('Usage: npm run bench:shamblers -- [N ...] [--seed signed-32-bit-integer] [--hills] [--ramps]');
      process.exit(2);
    }
    seed = parseShamblerSeed(value.value);
    sawSeed = true;
  } else if (arg.startsWith('--seed=')) {
    if (sawSeed) {
      console.error('Specify --seed only once.');
      process.exit(2);
    }
    seed = parseShamblerSeed(arg.slice('--seed='.length));
    sawSeed = true;
  } else {
    requestedCounts.push(Number(arg));
  }
}
if (seed === undefined) {
  console.error('--seed must be a signed 32-bit integer.');
  process.exit(2);
}
const counts = requestedCounts.length > 0 ? requestedCounts : [60, 360];
if (counts.some((n) => !Number.isSafeInteger(n) || n <= 0 || n > 500) || new Set(counts).size !== counts.length) {
  console.error('N values must be unique positive integers no greater than 500.');
  process.exit(2);
}

const engine = createHeadlessShamblerWorld(seed, registry, { hills });
engine.world.ramps.set(ramps);
const ground = new RampGround(engine.world, registry.blocks);
// Streaming builds a column's slopes before a body gets there, so the ticks timed below meet built ground as a game's do.
for (const { cx, cy, cz } of engine.world.chunks.values()) {
  ground.warmColumn(cx, cz, [cy, cy]);
}
const sightCells = slopeRays(engine.isOpaque, ground);
const playerBody = findShamblerBenchPlayer(engine);
/** @type {import('@skelly/engine/sim').PlayerSense} */
const player = {
  pos: playerBody.pos,
  body: playerBody,
  facing: [1, 0, 0],
  movement: 'still',
  lit: true,
  lightSeenFrom: 40,
  eyeHeightMetres: PLAYER.eye,
  chestHeightMetres: standingChestMetres(registry),
};
const startTime = parseTimeOfDay('23:30');
if (startTime === undefined) {
  throw new Error('The bench start time does not parse');
}

for (const count of counts) {
  const activeCount = Math.min(count, ACTIVE_SHAMBLER_TARGET);
  const backgroundCount = count - activeCount;
  const system = new ActorSystem({
    attributes: registry.attributes,
    activeActorRadiusMetres: siteGenerationOf(registry).activeActorRadiusMetres,
    meleeClasses: registry.meleeClasses,
    damageKinds: registry.damageKinds,
    actorFigureFiles,
    isSolid: engine.isSolid,
    isOpaque: engine.isOpaque,
    sightCells,
    blockSize: engine.config.scale.blockSize,
    physics: { ...physicsFor(engine.config.scale, PLAYER), slopes: ground.slopeAt },
    tuning,
    player: () => player,
    dayPhase: () => dayPhaseAt(requireDayCycle(registry), startTime),
    hurtPlayer: () => undefined,
  });
  spawnShamblerRing({
    count: activeCount,
    seed,
    player: playerBody,
    engine,
    registry,
    actors: system,
    tier: 'active',
  });
  if (backgroundCount > 0) {
    spawnShamblerRing({
      count: backgroundCount,
      seed,
      player: playerBody,
      engine,
      registry,
      actors: system,
      tier: 'background',
    });
  }

  /**
   * @param {number} activeTicks
   * @param {boolean} collect
   */
  const runSteps = (activeTicks, collect) => {
    let simTime = 0;
    const activeSamples = [];
    const backgroundSamples = [];
    const frameSamples = [];
    const frames = activeTicks * 3;
    for (let frame = 0; frame < frames; frame++) {
      simTime += 1 / 60;
      const frameStart = process.hrtime.bigint();
      if ((frame + 1) % 3 === 0) {
        const start = process.hrtime.bigint();
        system.tickActive(1 / 20, simTime);
        if (collect) {
          activeSamples.push(Number(process.hrtime.bigint() - start) / 1e6);
        }
      }
      const backgroundStart = process.hrtime.bigint();
      system.tickBackground(
        1 / BACKGROUND_ACTOR_RATE,
        simTime,
        frame % BACKGROUND_ACTOR_SLICE_COUNT,
        BACKGROUND_ACTOR_SLICE_COUNT,
      );
      if (collect) {
        backgroundSamples.push(Number(process.hrtime.bigint() - backgroundStart) / 1e6);
        frameSamples.push(Number(process.hrtime.bigint() - frameStart) / 1e6);
      }
    }
    return { activeSamples, backgroundSamples, frameSamples };
  };
  runSteps(60, false);
  const { activeSamples, backgroundSamples, frameSamples } = runSteps(300, true);
  // Each actor's line of sight to the player, alone: the rays a tick casts among its other work.
  const { blockSize } = engine.config.scale;
  const eye = PLAYER.eye / blockSize;
  const [targetX, feetY, targetZ] = playerBody.pos;
  const sightSamples = [];
  for (let round = 0; round < SIGHT_ROUNDS; round++) {
    const start = process.hrtime.bigint();
    for (const [, actor] of system.store.entries()) {
      const [x, y, z] = actor.body.pos;
      const toward = [targetX - x, feetY - y, targetZ - z];
      const distance = Math.hypot(...toward);
      raycast(
        [x, y + eye, z],
        /** @type {[number, number, number]} */ (toward.map((value) => value / distance)),
        distance,
        sightCells,
      );
    }
    sightSamples.push(Number(process.hrtime.bigint() - start) / 1e6);
  }
  console.log(
    `N=${count} (${activeCount} active, ${backgroundCount} background, ${hills ? 'hills' : 'flat'}, slopes ${ramps ? 'on' : 'off'}): active tick ms ${summarize(activeSamples)}; background slice ms ${summarize(backgroundSamples)}; simulation frame ms ${summarize(frameSamples)} at 60 fps (${frameSamples.length} frames; seed=${seed}, hour=23.5, ${engine.loadedChunks} chunks/${engine.loadedColumns} columns loaded); sight rays ms per round of ${count} ${summarize(sightSamples.slice(SIGHT_ROUNDS / 2))}`,
  );
}

if (ramps) {
  // A fresh ground has no field, so the first query of each chunk pays for building its field.
  const cold = new RampGround(engine.world, registry.blocks);
  const buildSamples = [];
  for (const chunk of engine.world.chunks.values()) {
    if (chunk.uniformId === undefined) {
      const start = process.hrtime.bigint();
      cold.slopeAt(chunk.cx * CHUNK, chunk.cy * CHUNK + 1, chunk.cz * CHUNK);
      buildSamples.push(Number(process.hrtime.bigint() - start) / 1e6);
    }
  }
  console.log(`cold ramp field build ms over ${buildSamples.length} mixed chunks: ${summarize(buildSamples)}`);
}
