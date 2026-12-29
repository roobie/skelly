// The shambler mode of the shared ?bench= harness. It loads the run's start world, runs the
// real fixed-step ActorSystem and player physics, and records frame/tick/render costs.

import { type ActorFigureFiles, requireDayCycle } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/inventory';
import { graphicsTuningOf, lookDefaultsOf } from '@skelly/engine/look';
import { type ActorRenderMode, actorRendererFromUrl, PHYSICS_RATE } from '@skelly/engine/session';
import {
  ACTIVE_ACTOR_RATE,
  ActorSystem,
  BACKGROUND_ACTOR_RATE,
  BACKGROUND_ACTOR_SLICE_COUNT,
  BACKGROUND_ACTOR_SLICE_RATE,
  dayPhaseAt,
  hourOfDay,
  physicsFor,
  playerTuning,
  reachTuning,
  Simulation,
  standingChestMetres,
  terrainFloorOf,
  worldGravity,
} from '@skelly/engine/sim';
import { skyAt } from '@skelly/engine/sky';
import { type Body, siteGenerationOf, stepBody } from '@skelly/engine/world';
import type { RenderedEngine } from '@skelly/presentation/play';
import { ActorMeshes, type ActorRenderer, applySky, MobActorMeshes } from '@skelly/presentation/render';
import type { HashState } from '../hashState.ts';
import { ragdollConfig } from '../product/ragdoll.ts';
import { frameStats, sampleStats } from '../timingStats.ts';
import { withLayoutVehicles } from './placementWorld.ts';
import {
  ACTIVE_SHAMBLER_TARGET,
  type BenchRecord,
  DEFAULT_SHAMBLER_COUNTS,
  loadRecord,
  parseShamblerCounts,
  parseShamblerSeed,
  type ShamblerRunResult,
  saveRecord,
} from './plan.ts';
import { benchDraw } from './post.ts';
import { syncClock } from './renderClock.ts';
import { benchSiteLabel, environment, loadNextRun, timeOfDayText } from './run.ts';
import { findShamblerBenchPlayer } from './shamblerPlacement.ts';
import { spawnShamblerRing } from './shamblerSpawn.ts';

const ACTIVE_FRAMES_PER_TICK = PHYSICS_RATE / ACTIVE_ACTOR_RATE;
const BACKGROUND_FRAMES_PER_SLICE = PHYSICS_RATE / BACKGROUND_ACTOR_SLICE_RATE;

export interface ShamblerBenchRun {
  counts: number[];
  index: number;
  seed: number;
  actors: ActorRenderMode;
  /** Draw through the mood pass with the default look (hash `post`, bench/post.ts). */
  post: boolean;
}

/** Why the shambler bench refuses a link it cannot read; the render scale is a world bench setting only. */
export const shamblerRefusalText = (hash: HashState): string =>
  hash.renderScale === undefined
    ? 'Invalid shambler benchmark parameters. Use the hash shamblers as unique positive integers up to 500 and the hash seed as a signed 32-bit integer.'
    : 'The shambler benchmark does not take renderScale; use the world benchmark to compare render scales.';

/**
 * The shambler bench's run: its counts, run index and seed from the hash. Its world and time of day are the run's
 * start (`run.ts`, `benchStartConfig`).
 */
export const shamblerRunFromUrl = (hash: HashState): ShamblerBenchRun | undefined => {
  if (hash.renderScale !== undefined) {
    return undefined;
  }
  const counts = parseShamblerCounts(hash.shamblers ?? DEFAULT_SHAMBLER_COUNTS);
  const index = hash.i ?? 0;
  const seed = parseShamblerSeed(String(hash.seed ?? 1));
  if (!(counts && Number.isInteger(index)) || index < 0 || index >= counts.length || seed === undefined) {
    return undefined;
  }
  return {
    counts,
    index,
    seed,
    actors: actorRendererFromUrl(hash.actors),
    post: hash.post === true,
  };
};

const playerFacing = (yaw: number): [number, number, number] => [-Math.sin(yaw), 0, -Math.cos(yaw)];

export const startShamblerBench = (
  engine: RenderedEngine,
  run: ShamblerBenchRun,
  actorFigureFiles: ActorFigureFiles,
): void => {
  const { camera, scene, streamer, config } = engine;
  const Player = playerTuning(engine.registry);
  const hud = document.getElementById('hud')!;
  document.body.classList.add('bench');
  document.getElementById('overlay')!.hidden = true;
  const startTime = config.start;
  const time = timeOfDayText(startTime);
  const dayCycle = requireDayCycle(engine.registry);
  applySky(engine.sky, skyAt(hourOfDay(startTime), dayCycle));
  let sceneDraws = 0;
  let sceneTriangles = 0;
  const drawFrame = benchDraw(engine, {
    post: run.post,
    skyAngle: hourOfDay(startTime),
    reportSceneRender: (stats) => {
      sceneDraws = stats.calls;
      sceneTriangles = stats.triangles;
    },
  });
  streamer.onColumn = (cx, cz) => {
    for (const { spec } of engine.site?.furnitureIn(cx, cz) ?? []) {
      engine.entities.add(spec);
    }
  };

  const record: BenchRecord | undefined =
    run.index === 0
      ? {
          startedAt: new Date().toISOString(),
          quick: false,
          site: benchSiteLabel(config),
          time,
          ...(run.post ? { post: true } : {}),
          env: environment(engine),
          runs: [],
          shamblers: [],
        }
      : loadRecord();
  if (!record?.shamblers) {
    hud.textContent = 'The shambler benchmark needs site storage (localStorage) to keep results between runs.';
    return;
  }

  const { scale } = config;
  const s = scale.blockSize;
  const count = run.counts[run.index]!;
  const activeCount = Math.min(count, ACTIVE_SHAMBLER_TARGET);
  const backgroundCount = count - activeCount;
  let playerBody!: Body;
  let actors!: ActorSystem;
  let actorMeshes!: ActorRenderer;
  let simTime = 0;
  let lastActorStepTime = 0;
  let lastBackgroundStepTime = 0;
  const parked = withLayoutVehicles(engine);
  const prepare = (): void => {
    playerBody = findShamblerBenchPlayer(parked);
    const simulation = new Simulation({
      seed: run.seed,
      registry: engine.registry,
      bodyTuning: claimed(engine.registry.body, 'player')!,
      compressionCaps: claimed(engine.registry.compression, 'player')!.caps,
      clock: { ratio: dayCycle.clockRatio, start: startTime },
    });
    simulation.godMode = true;
    actors = new ActorSystem({
      attributes: engine.registry.attributes,
      activeActorRadiusMetres: siteGenerationOf(engine.registry).activeActorRadiusMetres,
      meleeClasses: engine.registry.meleeClasses,
      damageKinds: engine.registry.damageKinds,
      actorFigureFiles,
      seed: run.seed,
      isSolid: parked.isSolid,
      isOpaque: parked.isOpaque,
      blockSize: s,
      tuning: claimed(engine.registry.senses, 'player')!,
      terrainFloor: terrainFloorOf(engine.groundAt, s),
      physics: physicsFor(scale, Player),
      player: () => ({
        pos: [...playerBody.pos] as [number, number, number],
        body: playerBody,
        facing: playerFacing(camera.rotation.y),
        movement: 'still',
        // A visible flashlight lets the entire 8–20 m ring remain aware at night.
        lit: true,
        lightSeenFrom: 40,
        eyeHeightMetres: Player.eye,
        chestHeightMetres: standingChestMetres(engine.registry),
      }),
      dayPhase: () => dayPhaseAt(dayCycle, startTime),
      hurtPlayer: ({ damage }) => simulation.hurt(damage, 'a shambler'),
    });
    spawnShamblerRing({
      count: activeCount,
      seed: run.seed,
      player: playerBody,
      engine: parked,
      registry: engine.registry,
      actors,
      tier: 'active',
    });
    if (backgroundCount > 0) {
      spawnShamblerRing({
        count: backgroundCount,
        seed: run.seed + activeCount,
        player: playerBody,
        engine: parked,
        registry: engine.registry,
        actors,
        tier: 'background',
      });
    }
    const graphics = graphicsTuningOf(engine.registry);
    actorMeshes =
      run.actors === 'detailed'
        ? new MobActorMeshes(s, count, {
            ragdoll: ragdollConfig,
            actors: engine.registry.actors,
            actorFigureFiles,
            look: lookDefaultsOf(engine.registry).mobActors,
            maxCorpses: graphics.mobActors.maxCorpses,
            handlingReachMetres: reachTuning(engine.registry).reachMetres,
            gravityMetresPerSimSecondSquared: worldGravity(engine.registry),
          })
        : new ActorMeshes(s, count);
    scene.add(actorMeshes.group);
  };

  const duration = { warmup: 3, measure: 15 };
  type Phase = 'load' | 'warmup' | 'measure';
  let phase: Phase = 'load';
  let phaseStart = performance.now();
  let last = phaseStart;
  const baseYaw = engine.spawn.yaw;
  const loadStarted = phaseStart;
  let accumulator = 0;
  let physicsFrame = 0;
  let interrupted = false;
  const frames: number[] = [];
  const actorTick: number[] = [];
  const backgroundTick: number[] = [];
  const renderSubmit: number[] = [];
  const actorSync: number[] = [];
  const holes: number[] = [];
  let draws = 0;
  let triangles = 0;
  document.addEventListener('visibilitychange', () => {
    interrupted ||= document.hidden;
  });
  const within = Math.max(1, config.radiusChunks - 1);
  let completed = false;

  const finish = () => {
    if (completed) {
      return;
    }
    completed = true;
    const result: ShamblerRunResult = {
      n: count,
      active: activeCount,
      background: backgroundCount,
      seed: run.seed,
      actors: run.actors,
      frame: frameStats(frames),
      actorTick: sampleStats(actorTick),
      backgroundTick: sampleStats(backgroundTick),
      renderSubmit: sampleStats(renderSubmit),
      actorSync: sampleStats(actorSync),
      draws,
      triangles,
      holesMax: holes.length === 0 ? 0 : Math.max(...holes),
      holeFraction: holes.length === 0 ? 0 : holes.filter((value) => value > 0).length / holes.length,
      interrupted,
    };
    record.shamblers = [...record.shamblers!.slice(0, run.index), result];
    if (!saveRecord(record)) {
      hud.textContent = 'Could not save shambler results to site storage; the benchmark stopped.';
      return;
    }
    loadNextRun(run.index, run.counts.length);
  };

  const load = (now: number): boolean => {
    const spawnX = engine.spawn.pos[0] / s;
    const spawnZ = engine.spawn.pos[2] / s;
    streamer.update(spawnX, spawnZ);
    const holesAtSpawn = streamer.unmeshedColumns(spawnX, spawnZ, config.radiusChunks);
    if (holesAtSpawn === 0) {
      try {
        prepare();
      } catch (error) {
        hud.textContent = error instanceof Error ? error.message : String(error);
        completed = true;
        return false;
      }
      phase = 'warmup';
      phaseStart = now;
      accumulator = 0;
      return true;
    }
    if (now - loadStarted > 120_000) {
      hud.textContent = `The world did not finish loading (${holesAtSpawn} holes remain); benchmark stopped.`;
      completed = true;
      return false;
    }
    return true;
  };

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Keep benchmark sampling inside the exact fixed-step loop it measures.
  const fixedSteps = (dt: number, measuring: boolean): void => {
    accumulator += dt;
    while (accumulator >= 1 / PHYSICS_RATE) {
      simTime += 1 / PHYSICS_RATE;
      if (physicsFrame % ACTIVE_FRAMES_PER_TICK === 0) {
        const tickStart = performance.now();
        actors.tickActive(1 / ACTIVE_ACTOR_RATE, simTime);
        lastActorStepTime = simTime;
        if (measuring) {
          actorTick.push(performance.now() - tickStart);
        }
      }
      if (physicsFrame % BACKGROUND_FRAMES_PER_SLICE === 0) {
        const tickStart = performance.now();
        actors.tickBackground(
          1 / BACKGROUND_ACTOR_RATE,
          simTime,
          (physicsFrame / BACKGROUND_FRAMES_PER_SLICE) % BACKGROUND_ACTOR_SLICE_COUNT,
          BACKGROUND_ACTOR_SLICE_COUNT,
        );
        lastBackgroundStepTime = simTime;
        if (measuring) {
          backgroundTick.push(performance.now() - tickStart);
        }
      }
      playerBody.vel[0] = 0;
      playerBody.vel[2] = 0;
      stepBody(playerBody, 1 / PHYSICS_RATE, parked.isSolid, {
        ...physicsFor(scale, Player),
        obstacles: [...actors.store.entries()].map(([, actor]) => actor.body),
      });
      physicsFrame += 1;
      accumulator -= 1 / PHYSICS_RATE;
    }
  };

  const advance = (now: number, elapsedMs: number, dt: number): number | undefined => {
    const elapsed = (now - phaseStart) / 1000;
    const measuring = phase === 'measure';
    if (measuring) {
      frames.push(elapsedMs);
    }
    fixedSteps(dt, measuring);
    if (phase === 'warmup' && elapsed >= duration.warmup) {
      phase = 'measure';
      phaseStart = now;
      frames.length = 0;
      actorTick.length = 0;
      backgroundTick.length = 0;
      renderSubmit.length = 0;
      holes.length = 0;
      return 0;
    }
    if (phase === 'measure' && elapsed >= duration.measure) {
      finish();
      return undefined;
    }
    return elapsed;
  };

  const updateCamera = (elapsed: number, measuring: boolean): void => {
    if (!playerBody) {
      camera.position.set(engine.spawn.pos[0], engine.spawn.pos[1] + Player.eye, engine.spawn.pos[2]);
      camera.rotation.set(-0.1, baseYaw, 0);
      return;
    }
    camera.position.set(playerBody.pos[0] * s, playerBody.pos[1] * s + Player.eye, playerBody.pos[2] * s);
    camera.rotation.set(-0.1, baseYaw + (measuring ? (2 * Math.PI * elapsed) / duration.measure : 0), 0);
    streamer.update(playerBody.pos[0], playerBody.pos[2]);
  };

  const showHud = (elapsed: number): void => {
    hud.textContent = [
      `Shambler benchmark ${run.index + 1}/${run.counts.length}: N=${count} (${activeCount} active, ${backgroundCount} background), seed=${run.seed}, ${benchSiteLabel(config)}, ${time}, actors=${run.actors}`,
      phase === 'load'
        ? `loading world (${streamer.unmeshedColumns(engine.spawn.pos[0] / s, engine.spawn.pos[2] / s, config.radiusChunks)} holes)`
        : `${phase} ${Math.min(elapsed, phase === 'warmup' ? duration.warmup : duration.measure).toFixed(1)} s`,
      `actors ${actors?.store.size ?? 0}, player god mode on, ${interrupted ? 'tab hidden: unreliable' : 'keep tab visible'}`,
      `chunks ${engine.meshes.count} meshed, ${streamer.pending} pending`,
    ].join('\n');
  };

  const draw = (elapsed: number, dt: number): void => {
    const measuring = phase === 'measure';
    updateCamera(elapsed, measuring);
    if (playerBody) {
      const clock = syncClock(simTime + accumulator, lastActorStepTime, lastBackgroundStepTime);
      actorMeshes.setCamera?.(camera); // only MobActorMeshes uses this (distance LOD + frustum culling)
      const syncStart = performance.now();
      actorMeshes.sync(actors.store, dt, clock.alpha, false, clock.backgroundAlpha, clock.simSeconds);
      if (measuring) {
        actorSync.push(performance.now() - syncStart);
        holes.push(streamer.unmeshedColumns(playerBody.pos[0], playerBody.pos[2], within));
      }
    }
    const submitStart = performance.now();
    drawFrame();
    if (measuring) {
      renderSubmit.push(performance.now() - submitStart);
      // The population is fixed for the whole run, so one snapshot per measured frame is representative
      // (unlike run.ts's `look`/`jog`/`sprint`, which fly through a changing, streaming world) — see
      // report.ts's own draws/triangles column.
      draws = sceneDraws;
      triangles = sceneTriangles;
    }
    showHud(elapsed);
  };

  const frame = (now: number): void => {
    if (completed) {
      return;
    }
    const elapsedMs = Math.max(0, now - last);
    const dt = Math.min(0.1, elapsedMs / 1000);
    last = now;
    if (phase === 'load' && !load(now)) {
      return;
    }
    const elapsed = phase === 'load' ? 0 : advance(now, elapsedMs, dt);
    if (elapsed === undefined) {
      return;
    }
    draw(elapsed, dt);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};
