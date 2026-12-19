import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { readHash, writeHash } from '../src/hashState.ts';
import { gameUrl, inlineStartMod } from '../test/browser/gameUrl.mjs';
import { hostGpuArgs } from '../test/browser/stage-mode.mjs';
import { cleanUpAfter, waitForFrames, watchPageErrors, withCleanup } from './perf-baseline-page.mjs';
import { rankProfile, summarize } from './perf-baseline-stats.mjs';
import { traceCapture } from './perf-baseline-trace.mjs';

/**
 * @import { Browser, CDPSession, Page } from 'playwright'
 * @import { HashState } from '../src/hashState.ts'
 * @import { GameUrlParts } from '../test/browser/gameUrl.mjs'
 * @import { AttachedPerfBaseline, PerfPage, QueryMode } from './perf-baseline-browser.mjs'
 */

/** @typedef {{ route: string; repeat: number; path: string; ranking: ReturnType<typeof rankProfile> }} ProfileEvidence */
/**
 * @typedef {object} RouteBase
 * @property {string} id
 * @property {Record<string, unknown>} start
 * @property {GameUrlParts['harness']} [harness]
 * @property {HashState} [hash]
 * @property {number} [spawnCount]
 * @property {boolean} [cpuProfile]
 */
/** @typedef {RouteBase & { driver: 'sky' }} SkyRoute */
/** @typedef {RouteBase & { driver: 'orbit'; yawAmplitudeDegrees: number; yawCycles: number; liftMetres?: number }} OrbitRoute */
/** @typedef {SkyRoute | OrbitRoute} Route */
/**
 * The workload config, `src/config/perf-baseline.json` unless `--config` names another.
 * @typedef {object} PerfConfig
 * @property {Route[]} routes
 * @property {QueryMode[]} modes
 * @property {number} repeats
 * @property {number} warmFrames
 * @property {number} sampleFrames
 * @property {number} timeoutMs
 * @property {number} queryDrainMs
 * @property {{ width: number; height: number }} viewport
 * @property {number} deviceScaleFactor
 * @property {string[]} traceCategories
 */
/** @typedef {{ status?: string }} SkyReport */
/** @typedef {typeof globalThis & { perfBaseline: AttachedPerfBaseline }} AttachedPage */

const { chromium, errors: playwrightErrors } = await import('playwright');
const softwareRenderer = /swiftshader|llvmpipe|software|lavapipe/i;
// A stalled frame takes about a second, so a few seconds hold several whole frames.
const stallProfileMs = 4000;

/**
 * @param {string} pageOrigin
 * @param {Route} route
 */
const routeUrl = (pageOrigin, route) =>
  gameUrl(pageOrigin, {
    startMod: inlineStartMod(`fixture.perf-baseline.${route.id}`, route.start),
    harness: { ...route.harness, 'play-test': 1 },
    hash: route.hash ?? {},
  });

/**
 * @param {Page} page
 * @param {string} directory
 * @param {{ route: Route; mode: QueryMode; repeat: number }} run
 */
async function captureLook(page, directory, { route, mode, repeat }) {
  if (mode !== 'whole' || repeat !== 1) {
    return;
  }
  const look = await page.evaluate(() => {
    const perf = /** @type {AttachedPage} */ (globalThis).perfBaseline;
    const { mood, renderer, config, graphics } = perf.engine;
    const settled = mood.renderScale;
    const seed = mood.grainFrame;
    const url = new URL(location.href);
    url.searchParams.delete('skyRoute');
    const cam = [
      ...perf.session.body.pos.map((value) => value * config.scale.blockSize),
      (perf.input.controls.yaw * 180) / Math.PI,
      (perf.input.controls.pitch * 180) / Math.PI,
      0,
    ];
    const images = [graphics.tuning.renderScale.max, settled].map((scale) => {
      mood.setRenderScale(scale);
      mood.grainFrame = seed;
      perf.view.render();
      const [, png] = renderer.domElement.toDataURL('image/png').split(',');
      if (png === undefined) {
        throw new Error('The canvas gave no PNG data URL');
      }
      return { scale, url: url.pathname + url.search, png };
    });
    return { images, hash: location.hash, cam, position: perf.engine.camera.position.toArray() };
  });
  const live = readHash(look.hash);
  const hash = `#${writeHash({ ...('hash' in live ? live.hash : {}), cam: look.cam, freeze: true })}`;
  const images = [];
  for (const [index, { scale, url, png }] of look.images.entries()) {
    const path = `${route.id}-look-${index === 0 ? 'full' : 'settled'}.png`;
    await writeFile(resolve(directory, path), Buffer.from(png, 'base64'));
    images.push({ scale, url: url + hash, path });
  }
  await writeFile(
    resolve(directory, `${route.id}-look.json`),
    JSON.stringify({ images, position: look.position }, null, 2),
  );
}

/**
 * @param {Route} route
 * @param {{ visibility: DocumentVisibilityState; sky: SkyReport | undefined }} observation
 * @param {readonly string[]} errors
 */
function validateObservation(route, observation, errors) {
  if (observation.visibility !== 'visible' || errors.length > 0) {
    throw new Error(`Invalid run: ${JSON.stringify(errors)}`);
  }
  if (route.driver === 'sky' && observation.sky?.status !== 'complete') {
    throw new Error('Sky route did not complete');
  }
}

const options = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const at = arg.indexOf('=');
    if (!arg.startsWith('--') || at < 0) {
      throw new Error('Use --root=deadvox --out=PATH [--route=ID] [--config=PATH] [--executable=PATH] [--trace=1]');
    }
    return [arg.slice(2, at), arg.slice(at + 1)];
  }),
);
const root = resolve(options.root ?? fileURLToPath(new URL('..', import.meta.url)));
if (!options.out) {
  throw new Error('--out is required; keep machine evidence outside tracked files');
}
const out = resolve(options.out);
await mkdir(out, { recursive: true });
const config = /** @type {PerfConfig} */ (
  JSON.parse(await readFile(options.config ?? resolve(root, 'src/config/perf-baseline.json'), 'utf8'))
);
const routes = config.routes.filter((route) => !options.route || route.id === options.route);
if (routes.length === 0) {
  throw new Error('No matching routes');
}
if (options.trace === '1' && routes.some((route) => route.driver === 'sky')) {
  throw new Error('Trace capture requires an orbit route with a separate warm-up');
}
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const sourceStatus = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim();
const runtime = fileURLToPath(new URL('./perf-baseline-browser.mjs', import.meta.url));
/**
 * @param {string} code
 * @param {string} match
 * @param {string} replacement
 */
function once(code, match, replacement) {
  if (code.split(match).length !== 2) {
    throw new Error(`Instrumentation boundary changed: ${match}`);
  }
  return code.replace(match, replacement);
}
await build({
  root,
  configFile: resolve(root, 'vite.config.ts'),
  logLevel: 'warn',
  build: { minify: false, sourcemap: false },
  plugins: [
    {
      name: 'perf-baseline',
      enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/src/presentation/engine.ts')) {
          return `import { install as installPerfBaseline } from ${JSON.stringify(runtime)};\n${once(code, '  const resize = () => {', '  if (renderer) installPerfBaseline({ renderer, scene, camera, meshes, shadows: drawing.shadows });\n  const resize = () => {')}`;
        }
        if (id.endsWith('/src/render/mood.ts')) {
          return once(
            code,
            '    this.composer = composer;',
            '    this.composer = composer;\n    globalThis.perfBaseline.wrapPasses(composer);',
          );
        }
        if (id.endsWith('/src/debug/skyRoute.ts')) {
          return once(
            once(
              code,
              'startedRealMs === undefined && active() && inputPermitsRoute()',
              'startedRealMs === undefined && active() && inputPermitsRoute() && globalThis.perfBaseline.skyReady?.()',
            ),
            '      frames.push({',
            '      if (globalThis.perfBaseline.current) globalThis.perfBaseline.current.phase = phase;\n      frames.push({',
          );
        }
        return null;
      },
    },
  ],
});
const server = await preview({
  root,
  configFile: resolve(root, 'vite.config.ts'),
  logLevel: 'error',
  preview: { host: '127.0.0.1', port: 0, open: false },
});
if (!server.resolvedUrls) {
  throw new Error('The preview server did not resolve its listening URLs');
}
const [localUrl] = server.resolvedUrls.local;
if (!localUrl) {
  throw new Error('The preview server has no local URL');
}
const origin = localUrl;
/** @type {Browser | undefined} */
let browser;
/** @type {{ error: unknown } | undefined} */
let failedRuns;
/**
 * @type {{
 *   schemaVersion: number;
 *   complete: boolean;
 *   revision: string;
 *   sourceStatus: string;
 *   config: PerfConfig;
 *   chromium: string | null;
 *   runs: object[];
 *   profiles: ProfileEvidence[];
 *   method: string;
 *   gpu?: unknown;
 *   gpuAfter?: unknown;
 * }}
 */
const result = {
  schemaVersion: 1,
  complete: false,
  revision,
  sourceStatus,
  config,
  chromium: null,
  runs: [],
  profiles: [],
  method:
    'Production unminified measurement build; whole and segmented GPU queries in separate interleaved runs; CPU submission surrounds game frame only; intervals include browser work. CPU profiles are separate, without GPU queries. Pass whole-frame value is the sum of non-overlapping segments. No synchronous GPU readback.',
};
try {
  await writeFile(resolve(out, 'baseline.json'), JSON.stringify(result, null, 2));
  const launched = await chromium.launch({
    channel: 'chromium',
    headless: false,
    ...(options.executable ? { executablePath: options.executable } : {}),
    // A headful window covered by another one may stop animation frames, so no frame would be measured.
    args: [
      ...hostGpuArgs,
      '--disable-backgrounding-occluded-windows',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  });
  browser = launched;
  result.chromium = launched.version();
  const browserSession = await launched.newBrowserCDPSession();
  result.gpu = (await browserSession.send('SystemInfo.getInfo')).gpu;
  const traceSession = options.trace === '1' ? browserSession : null;
  /**
   * @param {Route} route
   * @param {QueryMode} mode
   * @param {number} repeat
   */
  async function run(route, mode, repeat) {
    console.info(`START ${repeat} ${route.id} ${mode}`);
    const page = await launched.newPage({ viewport: config.viewport, deviceScaleFactor: config.deviceScaleFactor });
    /** @type {string[]} */
    const errors = [];
    /** @type {PromiseWithResolvers<never>} */
    const { promise: pageFailed, reject: rejectPage } = Promise.withResolvers();
    pageFailed.catch(() => undefined);
    watchPageErrors(page, (error) => {
      errors.push(String(error));
      rejectPage(error);
    });
    /**
     * @template Arg
     * @param {Parameters<typeof page.waitForFunction<unknown, Arg>>[0]} predicate
     * @param {Arg} arg
     * @param {{ timeout: number }} wait
     */
    const waitFor = (predicate, arg, wait) => Promise.race([page.waitForFunction(predicate, arg, wait), pageFailed]);
    /** @type {CDPSession | undefined} The cpu mode's measurement profiler, while it runs. */
    let cdp;
    /**
     * A timeout here has three causes that call for different fixes: the browser stopped animation frames
     * (a hidden or occluded window), play stopped running them, or frames are only slow. Say which.
     * @param {number} count
     */
    const waitForRecords = (count) =>
      waitForFrames({
        frames: () =>
          page.waitForFunction(
            (wanted) => /** @type {AttachedPage} */ (globalThis).perfBaseline.records.length >= wanted,
            count,
            { timeout: config.timeoutMs },
          ),
        isWaitTimeout: (error) => error instanceof playwrightErrors.TimeoutError,
        probe: () =>
          page.evaluate(async () => {
            const perf = /** @type {AttachedPage} */ (globalThis).perfBaseline;
            const before = perf.records.length;
            let ticks = 0;
            let probing = true;
            const tick = () => {
              ticks += 1;
              if (probing) {
                requestAnimationFrame(tick);
              }
            };
            requestAnimationFrame(tick);
            await new Promise((done) => setTimeout(done, 2000));
            probing = false;
            return {
              records: before,
              recordsInProbe: perf.records.length - before,
              animationFramesInProbe: ticks,
              visibility: document.visibilityState,
              focused: document.hasFocus(),
            };
          }),
        pageFailed,
        probeDeadlineMs: 5000,
        // Frames that tick but slowly are the stall only some hardware shows; a hidden window ticks none.
        diagnose: (stall, record) => (stall.animationFramesInProbe > 0 ? profileStall(page, count, record) : undefined),
        diagnoseDeadlineMs: stallProfileMs + 10_000,
        report: (stall, cause, diagnosis) =>
          new Error(
            `Fewer than ${count} frames in ${config.timeoutMs} ms: ${
              stall === 'unanswered'
                ? 'the page did not answer a probe, so its event loop is stalled'
                : JSON.stringify(stall)
            }${diagnosis.map((evidence) => `; ${evidence}`).join('')}`,
            { cause },
          ),
      });
    /**
     * A CPU profile separates main-thread work from a main thread that sits idle while frames are slow. Idle time
     * only suggests a wait on the GPU process or compositor: scheduling, throttling or recovery look the same.
     * @param {Page} stalled
     * @param {number} count
     * @param {(evidence: string) => void} record
     */
    const profileStall = async (stalled, count, record) => {
      // A cpu-mode sample's profiler would overlap this one and double the sampling cost.
      const measuring = cdp;
      cdp = undefined;
      if (measuring) {
        await withCleanup(() => measuring.send('Profiler.stop'), [() => measuring.detach()]);
      }
      const name = resolve(out, `${route.id}-${mode}-${repeat}-stall-${count}`);
      const session = await stalled.context().newCDPSession(stalled);
      const { profile } = await withCleanup(async () => {
        await session.send('Profiler.enable');
        await session.send('Profiler.start');
        await new Promise((done) => setTimeout(done, stallProfileMs));
        return await session.send('Profiler.stop');
      }, [() => session.detach()]);
      await writeFile(`${name}.cpuprofile`, JSON.stringify(profile));
      record(`CPU profile ${name}.cpuprofile`);
      const ranking = rankProfile(profile);
      const shares = ranking.categories
        .map((category) => `${category.name} ${Math.round(category.share * 100)}%`)
        .join(', ');
      const idle = ranking.categories.find((category) => category.name === 'idle')?.share ?? 0;
      record(
        `main thread over ${Math.round(ranking.sampledMs)} ms: ${shares}${
          idle >= 0.5
            ? ' (mostly idle: a wait on the GPU process or compositor is one hypothesis; scheduling, throttling or recovery look the same)'
            : ''
        }`,
      );
      await stalled.screenshot({ path: `${name}.png` });
      record(`screenshot ${name}.png`);
    };
    await page.addInitScript((count) => {
      globalThis.addEventListener('mousemove', (event) => event.stopImmediatePropagation(), true);
      if (count) {
        localStorage.setItem('skelly.shambler-spawn-count', String(count));
      }
    }, route.spawnCount);
    const tracePath = traceSession ? `${route.id}-${mode}-${repeat}.trace.json` : null;
    const trace = traceCapture(traceSession, resolve(out, tracePath ?? 'unused'), config.traceCategories);
    /** @type {{ error: unknown } | undefined} */
    let failed;
    try {
      await page.goto(routeUrl(origin, route));
      await waitFor(() => document.querySelector('#go')?.getAttribute('aria-disabled') === 'false', null, {
        timeout: config.timeoutMs,
      });
      await page.locator('#go').click();
      await waitFor(() => /** @type {PerfPage} */ (globalThis).perfBaseline?.worldLoading?.ready, null, {
        timeout: config.timeoutMs,
      });
      const identity = await page.evaluate(() => /** @type {AttachedPage} */ (globalThis).perfBaseline.identity);
      if (softwareRenderer.test(identity.renderer)) {
        throw new Error(`Not a real GPU: ${identity.renderer}`);
      }
      await page.evaluate(
        ({ route: workload, mode: queryMode, config: sampling }) => {
          const perf = /** @type {AttachedPage} */ (globalThis).perfBaseline;
          perf.mode = queryMode;
          perf.prepare();
          const skyReady = () => perf.enabled && perf.records.length >= sampling.warmFrames;
          perf.skyReady = skyReady;
          perf.debug.handleAction('debug.noclip-toggle');
          if (workload.driver === 'sky') {
            // A stationary prewarm must not let the horde kill the player before route movement starts.
            perf.debug.handleAction('debug.freeze-game');
          }
          if (workload.driver !== 'sky') {
            if (workload.spawnCount) {
              perf.debug.handleAction('debug.spawn-actors');
            }
            perf.session.body.pos[1] += (workload.liftMetres ?? 0) / perf.engine.config.scale.blockSize;
          }
          const { yaw } = perf.input.controls;
          let frame = 0;
          perf.resetPath = () => {
            frame = 0;
          };
          perf.before = () => {
            if (workload.driver === 'sky' && perf.debug.frozen && skyReady()) {
              perf.debug.handleAction('debug.freeze-game');
            }
            if (workload.driver === 'orbit') {
              perf.input.controls.yaw =
                yaw +
                ((workload.yawAmplitudeDegrees * Math.PI) / 180) *
                  Math.sin((2 * Math.PI * workload.yawCycles * frame) / sampling.sampleFrames);
              frame += 1;
            }
          };
          perf.enabled = true;
        },
        { route, mode, config },
      );
      await waitForRecords(config.warmFrames);
      if (route.driver !== 'sky') {
        await trace.start();
        await page.evaluate(() => {
          performance.mark('perf-baseline-sample-start');
          const perf = /** @type {AttachedPage} */ (globalThis).perfBaseline;
          const { resetPath } = perf;
          if (!resetPath) {
            throw new Error('The workload sets its path before sampling');
          }
          perf.records = [];
          resetPath();
        });
      }
      if (mode === 'cpu') {
        cdp = await page.context().newCDPSession(page);
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.start');
      }
      if (route.driver === 'sky') {
        await waitFor(
          () =>
            Boolean(
              /** @type {HTMLTextAreaElement | null} */ (document.querySelector('[data-sky-route] textarea'))?.value,
            ),
          null,
          {
            timeout: config.timeoutMs,
          },
        );
      } else {
        await waitForRecords(config.sampleFrames);
      }
      if (cdp) {
        const { profile } = await cdp.send('Profiler.stop');
        await cdp.detach();
        cdp = undefined;
        const profilePath = `${route.id}-${repeat}.cpuprofile`;
        await writeFile(resolve(out, profilePath), JSON.stringify(profile));
        result.profiles.push({ route: route.id, repeat, path: profilePath, ranking: rankProfile(profile) });
      }
      await page.evaluate(() => {
        performance.mark('perf-baseline-sample-end');
        /** @type {AttachedPage} */ (globalThis).perfBaseline.enabled = false;
      });
      await trace.stop();
      await waitFor(
        () => {
          const perf = /** @type {AttachedPage} */ (globalThis).perfBaseline;
          perf.poll();
          return perf.pending.length === 0;
        },
        null,
        { timeout: config.queryDrainMs },
      );
      const { sky, ...observed } = await page.evaluate(() => {
        const perf = /** @type {AttachedPage} */ (globalThis).perfBaseline;
        return {
          records: perf.records,
          visibility: document.visibilityState,
          position: perf.engine.camera.position.toArray(),
          mobCount: perf.actorStore.size,
          drawingBuffer: [perf.engine.renderer.domElement.width, perf.engine.renderer.domElement.height],
          renderScale: perf.engine.mood.renderScale,
          sky: /** @type {HTMLTextAreaElement | null} */ (document.querySelector('[data-sky-route] textarea'))?.value,
        };
      });
      const observation = {
        ...observed,
        sky: sky ? /** @type {SkyReport} */ (JSON.parse(sky)) : undefined,
      };
      validateObservation(route, observation, errors);
      const records =
        route.driver === 'sky'
          ? observation.records.filter((record) => record.phase === 'warm')
          : observation.records.slice(0, config.sampleFrames);
      const summary = summarize(records, mode);
      if (route.spawnCount && summary.mobDrawFrames !== summary.frames) {
        const rejected = `${route.id}-${mode}-${repeat}-rejected`;
        await writeFile(
          resolve(out, `${rejected}.json`),
          JSON.stringify({ route, mode, repeat, identity, errors, ...observation, records, summary }),
        );
        await page.screenshot({ path: resolve(out, `${rejected}.png`) });
        throw new Error('Horde is not drawn');
      }
      await page.screenshot({ path: resolve(out, `${route.id}-${mode}-${repeat}.png`) });
      await captureLook(page, out, { route, mode, repeat });
      const evidence = { route: route.id, mode, repeat, identity, errors, tracePath, ...observation, records, summary };
      result.runs.push(evidence);
      await writeFile(resolve(out, `${route.id}-${mode}-${repeat}.json`), JSON.stringify(evidence));
      console.info(
        `END ${repeat} ${route.id} ${mode}: GPU ${summary.wholeFrameGpuMs?.p50}, interval ${summary.frameIntervalMs.p50}`,
      );
      await writeFile(resolve(out, 'baseline.json'), JSON.stringify(result, null, 2));
    } catch (error) {
      failed = { error };
    }
    await cleanUpAfter(failed, [
      () => trace.stop(),
      // Closing the page ends the session anyway, so a failed detach is not a failure of its own.
      async () => await cdp?.detach().catch(() => undefined),
      () => page.close(),
    ]);
  }
  for (let repeat = 1; repeat <= config.repeats; repeat++) {
    const schedule = routes.flatMap((route) => config.modes.map((mode) => ({ route, mode })));
    if (repeat % 2 === 0) {
      schedule.reverse();
    }
    for (const { route, mode } of schedule) {
      await run(route, mode, repeat);
    }
  }
  for (const route of routes.filter((workload) => workload.cpuProfile)) {
    await run(route, 'cpu', 1);
  }
  result.gpuAfter = (await browserSession.send('SystemInfo.getInfo')).gpu;
  result.complete = true;
  await writeFile(resolve(out, 'baseline.json'), JSON.stringify(result, null, 2));
} catch (error) {
  failedRuns = { error };
}
await cleanUpAfter(failedRuns, [
  async () => await browser?.close(),
  () => new Promise((done) => server.httpServer.close(done)),
]);
