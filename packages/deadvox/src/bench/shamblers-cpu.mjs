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
} from '@skelly/engine/sim';
import { siteGenerationOf } from '@skelly/engine/world';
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
const args = process.argv.slice(2).values();
/** @type {number[]} */
const requestedCounts = [];
/** @type {number | undefined} */
let seed = 1;
let sawSeed = false;
for (const arg of args) {
  if (arg === '--seed') {
    const value = args.next();
    if (sawSeed || value.done) {
      console.error('Usage: npm run bench:shamblers -- [N ...] [--seed signed-32-bit-integer]');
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

const engine = createHeadlessShamblerWorld(seed, registry);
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
    blockSize: engine.config.scale.blockSize,
    physics: physicsFor(engine.config.scale, PLAYER),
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
  /** @param {readonly number[]} samples */
  const summarize = (samples) => {
    const mean = samples.reduce((sum, ms) => sum + ms, 0) / samples.length;
    return `mean=${mean.toFixed(3)} p50=${percentile(samples, 0.5).toFixed(3)} p95=${percentile(samples, 0.95).toFixed(3)} max=${Math.max(...samples).toFixed(3)}`;
  };
  console.log(
    `N=${count} (${activeCount} active, ${backgroundCount} background): active tick ms ${summarize(activeSamples)}; background slice ms ${summarize(backgroundSamples)}; simulation frame ms ${summarize(frameSamples)} at 60 fps (${frameSamples.length} frames; seed=${seed}, hour=23.5, ${engine.loadedChunks} chunks/${engine.loadedColumns} columns loaded)`,
  );
}
