// One benchmark run: load the world around spawn, look around, look around again
// timing each render until the GPU has drawn it, then fly away at jog and sprint
// speed while streaming. Each phase records frame times; moving phases also record
// holes (nearby columns not meshed yet). The next run starts from a fresh page.

import { type ActorFigureFiles, type Registry, requireDayCycle } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/inventory';
import { graphicsTuningOf, lookDefaultsOf } from '@skelly/engine/look';
import type { StartupContent } from '@skelly/engine/packs';
import { type GameConfig, makeConfig, requireStart, runStartId, startForSite } from '@skelly/engine/session';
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
  type StorageStats,
  standingChestMetres,
  storageStats,
  worldGravity,
} from '@skelly/engine/sim';
import { skyAt } from '@skelly/engine/sky';
import type { StreamerStats } from '@skelly/engine/world';
import { BLOCK_SIZE, type Body, siteGenerationOf } from '@skelly/engine/world';
import type { RenderedEngine } from '@skelly/presentation/play';
import { applySky, flashlightDaylightScale, MobActorMeshes } from '@skelly/presentation/render';
import { reloadPage, replacePage } from '@skelly/presentation/ui';
import { type HashState, writeHash } from '../hashState.ts';
import { pageUrl, replacePageUrl } from '../pageUrl.ts';
import { linkStartMod } from '../product/page.ts';
import { ragdollConfig } from '../product/ragdoll.ts';
import { frameStats, mean, sampleStats } from '../timingStats.ts';
import { createBenchLightFixture } from './lightFixture.ts';
import { withLayoutVehicles } from './placementWorld.ts';
import {
  type BenchConfig,
  type BenchRecord,
  DEFAULT_PLAN,
  type Environment,
  loadRecord,
  type MovingStats,
  parsePlan,
  parseRenderScales,
  parseShamblerCounts,
  type RenderScaleRefusal,
  type Resolution,
  type RunResult,
  rampCostPlan,
  renderScalePlan,
  renderScaleRefusal,
  renderScaleRefusalText,
  saveRecord,
} from './plan.ts';
import { applyBenchWeathering, benchDraw } from './post.ts';
import { syncClock } from './renderClock.ts';
import { findShamblerBenchPlayer } from './shamblerPlacement.ts';
import { spawnShamblerRing } from './shamblerSpawn.ts';

export interface BenchRun {
  plan: BenchConfig[];
  index: number;
  quick: boolean;
  seed: number;
  /** Select the independent full-post workload (hash `post`, bench/post.ts). */
  post: boolean;
  /** Detailed shambler population to keep active through every phase; undefined rejects a malformed URL. */
  shamblers: number | undefined;
  /** The scene render scales each plan entry runs at (hash `renderScale`); empty keeps the content's, undefined rejects a malformed URL. */
  renderScales: readonly number[] | undefined;
}

/** Seconds per phase. Quick mode is for checking the benchmark itself, not for results. */
const DURATIONS = {
  full: { settle: 2, look: 12, render: 6, jog: 15, sprint: 15, loadTimeout: 120 },
  quick: { settle: 0.5, look: 3, render: 1, jog: 3, sprint: 3, loadTimeout: 60 },
} as const;

/** Away from the house, across open terrain. */
const HEADING: readonly [number, number] = [-0.9, 0.44];

type Phase = 'load' | 'settle' | 'look' | 'render' | 'jog' | 'sprint';

const parseBenchShamblers = (values: readonly number[]): number[] | undefined =>
  values.length === 1 && values[0] === 0 ? [0] : parseShamblerCounts(values);

/**
 * The hash's plan, else the default. A slope-cost run (hash `rampCost`) without a plan measures the game's own block
 * size at `viewRadiusM` alone, since the slope cost players pay is the one at the view radius they get. Each entry
 * then runs at each scale of `renderScales`.
 */
const planFromUrl = (hash: HashState, viewRadiusM: number, renderScales: readonly number[]): BenchConfig[] => {
  const written = parsePlan(hash.plan ?? []);
  const plan =
    hash.rampCost === true
      ? rampCostPlan(written ?? [{ blockSize: BLOCK_SIZE, radiusM: viewRadiusM }])
      : (written ?? [...DEFAULT_PLAN]);
  return renderScales.length > 0 ? renderScalePlan(plan, renderScales) : plan;
};

/**
 * The world bench's run settings and seed, from the hash; its world is the run's start (`benchStartConfig`), and
 * `viewRadiusM` is the content's view radius.
 */
export const benchRunFromUrl = (hash: HashState, viewRadiusM: number): BenchRun => {
  const renderScales = hash.renderScale === undefined ? [] : parseRenderScales(hash.renderScale);
  const plan = planFromUrl(hash, viewRadiusM, renderScales ?? []);
  const index = hash.i ?? 0;
  const shamblerValues = parseBenchShamblers(hash.shamblers ?? [0]);
  return {
    plan,
    renderScales,
    index: Number.isInteger(index) && index >= 0 && index < plan.length ? index : 0,
    quick: hash.quick === true,
    seed: (hash.seed ?? 1) | 0,
    post: hash.post === true,
    shamblers: shamblerValues?.length === 1 ? shamblerValues[0]! : undefined,
  };
};

/**
 * A bench config at the run's start, as a played run picks it (the `start-mod` row, else a `mods` scenario's default,
 * else the product default): its site, storeys, density and time of day. The bench sets the seed and view.
 */
export const benchStartConfig = (
  content: StartupContent,
  seed: number,
  radiusM: number,
  blockSize?: number,
): GameConfig => {
  const start = requireStart(content, runStartId(content));
  const config = makeConfig(seed, radiusM, content, blockSize);
  config.startId = start.id;
  config.site = start.site;
  config.storeys = start.storeys ?? 1;
  config.density = start.density ?? null;
  config.start = start.startTimeGameTimeOfDay ?? requireDayCycle(content.registry).defaultStartGameTimeOfDay;
  applyBenchWeathering(config);
  return config;
};

/**
 * The workload each benchmark link runs: its site's default start at its own time. A link carries it as its own start
 * mod, so a rerun measures the scene its earlier results measured whatever the product's default start becomes; a
 * bare `?bench=` link takes the shared start order.
 */
export const BENCH_WORKLOADS = {
  world: { bench: '1', site: 'testHouse', startTimeGameTimeOfDay: '12:00' },
  shamblers: { bench: 'shamblers', site: 'forest', startTimeGameTimeOfDay: '23:30' },
} as const;

/** The game page's link that runs the `name` benchmark on its own workload. */
export const benchHref = (content: StartupContent, name: keyof typeof BENCH_WORKLOADS): string => {
  const { bench, site, startTimeGameTimeOfDay } = BENCH_WORKLOADS[name];
  const start = { ...startForSite(content, site), id: `bench_${name}_start` };
  const startMod = linkStartMod(`link.bench-${name}`, start, startTimeGameTimeOfDay);
  return `?${new URLSearchParams({ bench, 'start-mod': startMod })}`;
};

/**
 * The game page's link that measures what ground slopes cost. It runs the world benchmark's workload, not the start
 * a bare game link opens: a slope lies only where loose ground rises a block, so a start on levelled ground measures
 * the cost of looking for slopes and none of the cost of drawing them.
 */
export const rampCostHref = (content: StartupContent): string =>
  `${benchHref(content, 'world')}#${writeHash({ rampCost: true })}`;

const currentConfig = (run: BenchRun): BenchConfig => run.plan[run.index]!;

export const benchGameConfig = (run: BenchRun, content: StartupContent): GameConfig => {
  const { blockSize, radiusM, ramps } = currentConfig(run);
  const config = benchStartConfig(content, run.seed, radiusM, blockSize);
  config.ramps = ramps ?? config.ramps;
  return config;
};

/** A calendar time's time of day as "HH:MM". */
export const timeOfDayText = (calendar: number): string => {
  const minutes = Math.round(hourOfDay(calendar) * 60) % (24 * 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
};

export const environment = (engine: RenderedEngine): Environment => {
  const { renderer } = engine;
  const gl = renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  const { deviceMemory } = navigator as Navigator & { deviceMemory?: number };
  return {
    userAgent: navigator.userAgent,
    cores: navigator.hardwareConcurrency,
    ...(deviceMemory === undefined ? {} : { deviceMemory }),
    gpu,
    canvas: `${renderer.domElement.width}×${renderer.domElement.height}`,
    pixelRatio: renderer.getPixelRatio(),
  };
};

const movingStats = (frames: number[], work: number[], holes: number[]): MovingStats => ({
  ...frameStats(frames),
  work: sampleStats(work),
  holesMax: holes.length === 0 ? 0 : Math.max(...holes),
  holeFraction: holes.length === 0 ? 0 : holes.filter((h) => h > 0).length / holes.length,
});

/**
 * The hash of the run after `index`, or undefined after the last run. Only the run index changes: the query and the
 * rest of the hash stay, so every run of a bench reads the same world and settings.
 * @internal Exported for tests.
 */
export const nextRunHash = (hash: HashState, index: number, runCount: number): HashState | undefined =>
  index + 1 < runCount ? { ...hash, i: index + 1 } : undefined;

/**
 * Starts the next run from a fresh page, or shows the report after the last. The replaced address fires no
 * `hashchange`, so the page's own reload on a hash change does not load it a second time.
 */
export const loadNextRun = (index: number, runCount: number): void => {
  const { query, hash } = pageUrl();
  const next = nextRunHash(hash, index, runCount);
  if (next === undefined) {
    replacePage('?bench=report');
    return;
  }
  replacePageUrl(query, next);
  reloadPage();
};

/** @internal Exported for tests. */
export const forestWorkload = (registry: Registry, seed: number, density: number | null) => {
  const { vegetation } = siteGenerationOf(registry);
  const Player = playerTuning(registry);
  return {
    seed,
    density,
    densityField: density === null ? vegetation.forestDensityField : null,
    extentMetres: 2 * vegetation.forestHalfExtentMetres,
    cellMetres: vegetation.treeCellMetres,
    shapeMix: vegetation.forestTreeMix,
    foliage: 'passable-opaque' as const,
    routes: {
      heading: HEADING,
      lookSeconds: DURATIONS.full.look,
      jogSeconds: DURATIONS.full.jog,
      jogMetresPerSecond: Player.jog,
      sprintSeconds: DURATIONS.full.sprint,
      sprintMetresPerSecond: Player.sprint,
    },
  };
};

export const benchSiteLabel = (config: Pick<GameConfig, 'site' | 'storeys' | 'density'>): string =>
  ({
    forest: config.density === null ? 'forest, seeded density field' : `forest, density ${config.density}`,
    city: `city, up to ${config.storeys} storeys`,
    gauntlet: 'gauntlet',
    testHouse: 'test house',
  })[config.site] ?? `authored site ${config.site}`;

type BenchRefusal = { readonly reason: 'shamblers' } | RenderScaleRefusal;

/**
 * Why the world bench cannot run this link, or undefined when it can.
 * @internal Exported for tests.
 */
export const benchRefusal = (
  run: BenchRun,
  bounds: { readonly min: number; readonly max: number },
): BenchRefusal | undefined =>
  run.shamblers === undefined ? { reason: 'shamblers' } : renderScaleRefusal(run.renderScales, run.post, bounds);

/** The HUD's text in place of the run. */
const benchRefusalText = (refusal: BenchRefusal): string =>
  refusal.reason === 'shamblers'
    ? 'Set the hash shamblers to a single valid detailed population, as in #{shamblers:[60]}.'
    : renderScaleRefusalText(refusal);

/** What the run draws at now: the buffer and ratios of the canvas, and the scene target on the post path. */
const resolutionNow = (engine: RenderedEngine, post: boolean): Omit<Resolution, 'changed'> => {
  const { renderer, mood } = engine;
  const gl = renderer.getContext();
  const target = post ? mood.sceneTargetSize : undefined;
  return {
    buffer: { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight },
    rendererRatio: renderer.getPixelRatio(),
    devicePixelRatio: globalThis.devicePixelRatio,
    ...(target ? { target } : {}),
  };
};

const sameResolution = (a: Omit<Resolution, 'changed'>, b: Omit<Resolution, 'changed'>): boolean =>
  a.buffer.width === b.buffer.width &&
  a.buffer.height === b.buffer.height &&
  a.rendererRatio === b.rendererRatio &&
  a.target?.width === b.target?.width &&
  a.target?.height === b.target?.height;

export const startBench = (
  engine: RenderedEngine,
  run: BenchRun,
  stats: StreamerStats,
  actorFigureFiles: ActorFigureFiles,
): void => {
  const { config, streamer, renderer, camera, world } = engine;
  const Player = playerTuning(engine.registry);
  const s = config.scale.blockSize;
  const durations = run.quick ? DURATIONS.quick : DURATIONS.full;
  const hud = document.getElementById('hud')!;
  const refusal = benchRefusal(run, graphicsTuningOf(engine.registry).renderScale);
  const shamblerCount = run.shamblers;
  if (refusal !== undefined || shamblerCount === undefined) {
    hud.textContent = refusal === undefined ? '' : benchRefusalText(refusal);
    return;
  }
  document.body.classList.add('bench');
  document.getElementById('overlay')!.hidden = true;
  const startTime = config.start;
  const hour = hourOfDay(startTime);
  const dayCycle = requireDayCycle(engine.registry);
  applySky(engine.sky, skyAt(hour, dayCycle));
  const lightFixture = createBenchLightFixture(engine, startTime);
  window.addEventListener('pagehide', lightFixture.dispose, { once: true });
  const daylightScale = flashlightDaylightScale(skyAt(hour, dayCycle));
  const gl = renderer.getContext();
  const pixel = new Uint8Array(4);
  let sceneRender = { calls: 0, triangles: 0 };
  const drawScene = benchDraw(engine, {
    reportSceneRender: (counted) => {
      sceneRender = counted;
    },
    post: run.post,
    ...(currentConfig(run).renderScale === undefined ? {} : { renderScale: currentConfig(run).renderScale }),
    skyAngle: hour,
  });
  // The first measured draw builds the scene target; any later change of buffer, ratio or target means the
  // timings span more than one resolution. Loading and settling are not timed, so a resize there costs nothing.
  let drawnAt: Omit<Resolution, 'changed'> | undefined;
  let resolutionChanged = false;
  const observeResolution = (): Omit<Resolution, 'changed'> => {
    const now = resolutionNow(engine, run.post);
    drawnAt ??= now;
    resolutionChanged ||= !sameResolution(drawnAt, now);
    return now;
  };
  const draw = () => {
    lightFixture.update(camera, daylightScale);
    drawScene();
    if (phase !== 'load' && phase !== 'settle') {
      observeResolution();
    }
  };

  const record: BenchRecord | undefined =
    run.index === 0
      ? {
          startedAt: new Date().toISOString(),
          quick: run.quick,
          site: benchSiteLabel(config),
          ...(config.site === 'forest' ? { forest: forestWorkload(engine.registry, config.seed, config.density) } : {}),
          time: timeOfDayText(startTime),
          ...(run.post ? { post: true } : {}),
          lightWorkload: {
            active: lightFixture.activeCount(),
            carried: lightFixture.carried,
            dropped: lightFixture.dropped,
            pointLightSlots: lightFixture.lightPool.size,
            shamblers: shamblerCount,
            actors: 'detailed',
            settings: Object.fromEntries(
              ['torch', 'candle', 'glowstick'].map((id) => {
                const light = engine.registry.items.get(id)?.light;
                if (!light) {
                  throw new Error(`Missing benchmark light content: ${id}`);
                }
                return [
                  id,
                  {
                    color: light.color,
                    emissive: light.emissive,
                    intensity: light.intensity,
                    radius: light.radius,
                    seenFrom: light.seenFrom,
                    burnTimeGameHours: light.burnTimeGameHours,
                  },
                ];
              }),
            ),
          },
          env: environment(engine),
          runs: [],
        }
      : loadRecord();
  if (!record) {
    hud.textContent = 'The benchmark needs site storage (localStorage) to keep results between runs.';
    return;
  }

  const frames: Record<'look' | 'jog' | 'sprint', number[]> = { look: [], jog: [], sprint: [] };
  const work: Record<'look' | 'jog' | 'sprint', number[]> = { look: [], jog: [], sprint: [] };
  const holes: Record<'jog' | 'sprint', number[]> = { jog: [], sprint: [] };
  const drawCalls: number[] = [];
  const triangles: number[] = [];
  const renderMs: number[] = [];
  let renderWarm = false;
  const within = Math.max(1, config.radiusChunks - 1);
  let memory: StorageStats | undefined;
  let terrainTriangles = Number.NaN;
  let loadSeconds = Number.NaN;
  let timedOut = false;
  let interrupted = false;
  document.addEventListener('visibilitychange', () => {
    interrupted ||= document.hidden;
  });

  // Camera position in metres; x/z move, y follows the terrain at eye height.
  const heading = Math.hypot(...HEADING);
  const dir = [HEADING[0] / heading, HEADING[1] / heading] as const;
  let [x, , z] = engine.spawn.pos;
  let playerBody: Body | undefined;
  let actors: ActorSystem | undefined;
  let actorMeshes: MobActorMeshes | undefined;
  let movement: 'still' | 'jogging' | 'sprinting' = 'still';
  const place = (yaw: number, pitch: number) => {
    const ground = engine.groundAt(x, z);
    camera.position.set(x, Math.max(ground, engine.spawn.pos[1]) + Player.eye, z);
    camera.rotation.set(pitch, yaw, 0);
    if (playerBody) {
      playerBody.pos[0] = x / s;
      playerBody.pos[1] = ground / s;
      playerBody.pos[2] = z / s;
      playerBody.vel[0] = 0;
      playerBody.vel[1] = 0;
      playerBody.vel[2] = 0;
      playerBody.onGround = true;
    }
  };
  const travelYaw = Math.atan2(-dir[0], -dir[1]);
  let aborted = false;
  const prepareShamblers = (): void => {
    if (shamblerCount === 0 || actors) {
      return;
    }
    try {
      const parked = withLayoutVehicles(engine);
      playerBody = findShamblerBenchPlayer(parked);
      x = playerBody.pos[0] * s;
      z = playerBody.pos[2] * s;
      const simulation = new Simulation({
        seed: config.seed,
        registry: engine.registry,
        bodyTuning: claimed(engine.registry.body, 'player')!,
        compressionCaps: claimed(engine.registry.compression, 'player')!.caps,
        clock: { ratio: dayCycle.clockRatio, start: startTime },
      });
      simulation.godMode = true;
      const lightSeenFrom = engine.registry.items.get('torch')!.light!.seenFrom;
      actors = new ActorSystem({
        attributes: engine.registry.attributes,
        activeActorRadiusMetres: siteGenerationOf(engine.registry).activeActorRadiusMetres,
        meleeClasses: engine.registry.meleeClasses,
        damageKinds: engine.registry.damageKinds,
        actorFigureFiles,
        seed: config.seed,
        isSolid: parked.isSolid,
        isOpaque: parked.isOpaque,
        blockSize: s,
        tuning: claimed(engine.registry.senses, 'player')!,
        physics: physicsFor(config.scale, Player),
        player: () => ({
          pos: [...playerBody!.pos] as [number, number, number],
          body: playerBody!,
          facing: [-Math.sin(camera.rotation.y), 0, -Math.cos(camera.rotation.y)],
          movement,
          lit: true,
          lightSeenFrom,
          eyeHeightMetres: Player.eye,
          chestHeightMetres: standingChestMetres(engine.registry),
        }),
        dayPhase: () => dayPhaseAt(dayCycle, startTime),
        hurtPlayer: ({ damage }) => simulation.hurt(damage, 'a shambler'),
      });
      spawnShamblerRing({
        count: shamblerCount,
        seed: config.seed,
        player: playerBody,
        engine: parked,
        registry: engine.registry,
        actors,
      });
      const graphics = graphicsTuningOf(engine.registry);
      actorMeshes = new MobActorMeshes(s, shamblerCount, {
        ragdoll: ragdollConfig,
        actors: engine.registry.actors,
        actorFigureFiles,
        look: lookDefaultsOf(engine.registry).mobActors,
        maxCorpses: graphics.mobActors.maxCorpses,
        handlingReachMetres: reachTuning(engine.registry).reachMetres,
        gravityMetresPerSimSecondSquared: worldGravity(engine.registry),
      });
      engine.scene.add(actorMeshes.group);
    } catch (error) {
      aborted = true;
      hud.textContent = error instanceof Error ? error.message : String(error);
    }
  };
  let actorAccumulator = 0;
  let backgroundAccumulator = 0;
  let backgroundSlice = 0;
  let backgroundStepTime = 0;
  const advanceShamblers = (dt: number): void => {
    if (!(actors && actorMeshes)) {
      return;
    }
    actorAccumulator += dt;
    backgroundAccumulator += dt;
    while (actorAccumulator >= 1 / ACTIVE_ACTOR_RATE) {
      actors.tickActive(1 / ACTIVE_ACTOR_RATE);
      actorAccumulator -= 1 / ACTIVE_ACTOR_RATE;
    }
    while (backgroundAccumulator >= 1 / BACKGROUND_ACTOR_SLICE_RATE) {
      backgroundStepTime += 1 / BACKGROUND_ACTOR_SLICE_RATE;
      actors.tickBackground(
        1 / BACKGROUND_ACTOR_RATE,
        backgroundStepTime,
        backgroundSlice,
        BACKGROUND_ACTOR_SLICE_COUNT,
      );
      backgroundSlice = (backgroundSlice + 1) % BACKGROUND_ACTOR_SLICE_COUNT;
      backgroundAccumulator -= 1 / BACKGROUND_ACTOR_SLICE_RATE;
    }
    actorMeshes.setCamera?.(camera);
    const renderTime = backgroundStepTime + backgroundAccumulator;
    const clock = syncClock(renderTime, renderTime - actorAccumulator, backgroundStepTime);
    actorMeshes.sync(actors.store, dt, clock.alpha, false, clock.backgroundAlpha, clock.simSeconds);
  };

  let phase: Phase = 'load';
  let phaseStart = performance.now();
  let last = phaseStart;
  let skipFrame = true; // the first frame of a phase includes the transition
  let recorded = false; // this frame's time went into a bucket, so its work time should too
  const enter = (next: Phase, now: number) => {
    phase = next;
    phaseStart = now;
    skipFrame = true;
  };
  const recordFrame = (bucket: number[], ms: number) => {
    if (skipFrame) {
      skipFrame = false;
    } else {
      bucket.push(ms);
      recorded = true;
    }
  };

  const finish = () => {
    const result: RunResult = {
      blockSize: s,
      radiusM: config.radiusM,
      radiusChunks: config.radiusChunks,
      ...(run.post ? { renderScale: engine.mood.renderScale } : {}),
      resolution: { ...observeResolution(), changed: resolutionChanged },
      ramps: config.ramps,
      load: { realSeconds: loadSeconds, timedOut },
      terrainTriangles,
      memory: memory ?? storageStats(world.chunks.values()),
      gen: sampleStats(stats.genMs),
      meshMs: sampleStats(stats.meshMs),
      meshTriangles: sampleStats(stats.triangles),
      look: {
        ...frameStats(frames.look),
        work: sampleStats(work.look),
        drawCalls: mean(drawCalls),
        triangles: mean(triangles),
      },
      render: sampleStats(renderMs),
      jog: movingStats(frames.jog, work.jog, holes.jog),
      sprint: movingStats(frames.sprint, work.sprint, holes.sprint),
      interrupted,
    };
    record.runs = [...record.runs.slice(0, run.index), result];
    if (record.lightWorkload) {
      record.lightWorkload.activeAfterSprint = lightFixture.activeCount();
    }
    if (!saveRecord(record)) {
      hud.textContent = 'Could not save results to site storage; the benchmark stopped.';
      return;
    }
    loadNextRun(run.index, run.plan.length);
  };

  const loadStep = (now: number, t: number) => {
    place(engine.spawn.yaw, -0.15);
    if (streamer.unmeshedColumns(x / s, z / s, config.radiusChunks) === 0 || t > durations.loadTimeout) {
      loadSeconds = t;
      timedOut = t > durations.loadTimeout;
      memory = storageStats(world.chunks.values());
      terrainTriangles = engine.meshes.triangles;
      prepareShamblers();
      enter('settle', now);
    }
  };

  const lookStep = (now: number, t: number, ms: number) => {
    place(engine.spawn.yaw + (2 * Math.PI * t) / durations.look, -0.1);
    recordFrame(frames.look, ms);
    if (t >= durations.look) {
      enter('render', now);
    }
  };

  // Turns a full circle like the look phase; `frame` times each render until the GPU has drawn it.
  const renderStep = (now: number, t: number) => {
    place(engine.spawn.yaw + (2 * Math.PI * t) / durations.render, -0.1);
    if (t >= durations.render) {
      enter('jog', now);
    }
  };

  /** Returns false when the run is over. */
  const moveStep = (moving: 'jog' | 'sprint', now: number, t: number, ms: number): boolean => {
    movement = moving === 'jog' ? 'jogging' : 'sprinting';
    lightFixture.setSprinting(moving === 'sprint');
    const speed = moving === 'jog' ? Player.jog : Player.sprint;
    x += (dir[0] * speed * ms) / 1000;
    z += (dir[1] * speed * ms) / 1000;
    place(travelYaw, -0.05);
    recordFrame(frames[moving], ms);
    holes[moving].push(streamer.unmeshedColumns(x / s, z / s, within));
    if (t < durations[moving]) {
      return true;
    }
    if (moving === 'sprint') {
      finish();
      return false;
    }
    enter('sprint', now);
    return true;
  };

  /** Advances the current phase; returns false when the run is over. */
  const step = (now: number): boolean => {
    const ms = now - last;
    const t = (now - phaseStart) / 1000;
    if (phase === 'load') {
      loadStep(now, t);
    } else if (phase === 'settle') {
      if (t >= durations.settle) {
        enter('look', now);
      }
    } else if (phase === 'look') {
      lookStep(now, t, ms);
    } else if (phase === 'render') {
      renderStep(now, t);
    } else {
      return moveStep(phase, now, t, ms);
    }
    return true;
  };

  /** Renders and waits for the GPU to draw the frame, timing both. */
  const timedRender = () => {
    const renderStart = performance.now();
    draw();
    // Reading a pixel waits for the GPU to finish the frame (gl.finish() needn't, in
    // browsers that run WebGL in another process). The stall is why this phase's frame
    // times aren't recorded.
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    if (renderWarm) {
      renderMs.push(performance.now() - renderStart);
    }
    renderWarm = true; // the phase's first frame includes the transition
  };

  const frame = (now: number) => {
    if (aborted) {
      return;
    }
    const start = performance.now();
    const frameDt = Math.max(0, Math.min(0.1, (now - last) / 1000));
    const measured = phase;
    recorded = false;
    if (!step(now)) {
      return;
    }
    last = now;
    advanceShamblers(frameDt);
    if (aborted) {
      return;
    }
    streamer.update(x / s, z / s);
    if (measured === 'render') {
      timedRender();
    } else {
      draw();
    }
    if (recorded && measured !== 'load' && measured !== 'settle' && measured !== 'render') {
      work[measured].push(performance.now() - start);
    }
    if (measured === 'look') {
      drawCalls.push(sceneRender.calls);
      triangles.push(sceneRender.triangles);
    }
    hud.textContent = [
      `Benchmark ${run.index + 1}/${run.plan.length}: ${s} m blocks, ${config.radiusM} m radius, slopes ${config.ramps ? 'on' : 'off'}, ${benchSiteLabel(config)}`,
      `${phase} ${((now - phaseStart) / 1000).toFixed(1)} s`,
      `chunks ${engine.meshes.count} meshed, ${streamer.pending} pending`,
      interrupted ? 'Tab was hidden: this run will be marked unreliable.' : 'Keep this tab visible.',
    ].join('\n');
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};
