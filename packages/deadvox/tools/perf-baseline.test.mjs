import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { install } from './perf-baseline-browser.mjs';
import { cleanUpAfter, waitForFrames, watchPageErrors } from './perf-baseline-page.mjs';
import { distribution, rankProfile, summarize } from './perf-baseline-stats.mjs';
import { startTrace } from './perf-baseline-trace.mjs';

/**
 * @import { InstrumentedEngine, PerfPage, PerfRuntime } from './perf-baseline-browser.mjs'
 * @import { FrameSample } from './perf-baseline-stats.mjs'
 * @import { TraceSession, TracingComplete } from './perf-baseline-trace.mjs'
 */

const { errors: playwrightErrors } = await import('playwright');
const collectionWindow = / {6}await waitForRecords\(config.warmFrames\);[\s\S]+?(?= {6}if \(cdp\) \{)/;
const engineStartupLiteral = /'[^'\n]*installPerfBaseline\(\{[^'\n]*'/;

/** A renderer, scene and actor group that implement only what a query-free frame reaches. */
function queryFreeEngine() {
  const group = { userData: {} };
  const mob = { parent: group, userData: {} };
  const scene = {};
  const gl = {
    getExtension: () => ({}),
    getParameter: () => 'fixture GPU',
    isContextLost: () => false,
    blitFramebuffer: () => undefined,
    clear: () => undefined,
    createQuery: () => ({}),
    beginQuery: () => {
      throw new Error('query-free mode opened a GPU timer');
    },
    endQuery: () => undefined,
  };
  const renderer = {
    getContext: () => gl,
    domElement: new EventTarget(),
    /** @param {...unknown} _args */
    renderBufferDirect: (..._args) => undefined,
    /** @param {unknown} _root */
    render: (_root) => renderer.renderBufferDirect(null, null, null, null, mob),
  };
  const engine = {
    renderer,
    scene,
    meshes: { batch: { userData: {} } },
    shadows: { drawMaps: () => undefined },
    mood: { renderScale: 1 },
  };
  const view = { actorMeshes: { group }, playerMeshes: { group: { userData: {} } } };
  return { engine, view, renderer, scene };
}

/**
 * Runs `check` against a fresh install, then removes what install published on the page.
 * @param {(fixture: ReturnType<typeof queryFreeEngine>) => void} check
 */
function withInstall(check) {
  const page = /** @type {PerfPage} */ (globalThis);
  const previous = page.perfBaseline;
  const fixture = queryFreeEngine();
  try {
    install(/** @type {InstrumentedEngine} */ (/** @type {unknown} */ (fixture.engine)));
    check(fixture);
  } finally {
    page.perfBaseline = previous;
    Reflect.deleteProperty(globalThis, 'skellyPlayTest');
  }
}

test('publishing the play-test handle attaches the live actor store before routing frames through measurement', () => {
  withInstall(({ engine, view }) => {
    const actorStore = { size: 1 };
    /** @type {((now: number, frame: (now: number) => boolean) => boolean) | undefined} */
    let intercept;
    const handle = {
      engine,
      session: { actorStore },
      view,
      debugTools: {},
      /** @param {typeof intercept} routed */
      interceptFrames: (routed) => {
        intercept = routed;
      },
    };
    // As `src/main.ts`, `publishPlayTest`, publishes the handle.
    Object.assign(globalThis, { skellyPlayTest: handle });
    const perf = /** @type {PerfPage} */ (globalThis).perfBaseline;
    assert.ok(perf);
    assert.equal(perf.actorStore, actorStore);
    assert.ok(intercept);
    perf.enabled = true;
    perf.mode = 'off';
    intercept(0, () => true);
    assert.equal(perf.records.length, 1);
  });
});

test('engine instrumentation attaches the constructed shadow owner and skips non-rendered engines', async () => {
  const source = await readFile(new URL('./perf-baseline.mjs', import.meta.url), 'utf8');
  const literal = source.match(engineStartupLiteral)?.[0];
  assert.ok(literal, 'engine instrumentation exists');
  const injection = runInNewContext(literal);
  const engine = await readFile(new URL('../../presentation/src/presentation/engine.ts', import.meta.url), 'utf8');
  assert.ok(engine.includes('  const resize = () => {'), 'engine retains the injection anchor');
  const drawing = { shadows: {} };
  for (const renderer of [{}, undefined]) {
    /** @type {Record<string, unknown> | undefined} */
    let attached;
    runInNewContext(`${injection}\n};`, {
      renderer,
      drawing,
      scene: {},
      camera: {},
      meshes: {},
      /** @param {Record<string, unknown>} runtime */
      installPerfBaseline: (runtime) => {
        attached = runtime;
      },
    });
    assert.equal(attached?.shadows, renderer ? drawing.shadows : undefined);
    assert.equal(attached?.renderer, renderer);
  }
});

test('CPU collection starts after prewarm and before measurement for both route drivers', async () => {
  const source = await readFile(new URL('./perf-baseline.mjs', import.meta.url), 'utf8');
  const window = source.match(collectionWindow)?.[0];
  assert.ok(window, 'collection window exists');
  await Promise.all(
    ['sky', 'orbit'].map(async (driver) => {
      /** @type {string[]} */
      const events = [];
      const config = { warmFrames: 10, sampleFrames: 20 };
      await runInNewContext(`(async () => { let cdp; ${window} })()`, {
        route: { driver },
        mode: 'cpu',
        config,
        /** @param {number} count */
        waitForRecords: (count) => {
          events.push(count === config.warmFrames ? 'warm' : 'sample');
        },
        waitFor: () => {
          events.push('route');
        },
        trace: { start: () => undefined },
        page: {
          evaluate: () => undefined,
          context: () => ({ newCDPSession: () => ({ send: (/** @type {string} */ method) => events.push(method) }) }),
        },
      });
      assert.deepEqual(events, ['warm', 'Profiler.enable', 'Profiler.start', driver === 'sky' ? 'route' : 'sample']);
    }),
  );
});

test('query-free scene draws retain actor evidence without opening GPU timers', () => {
  withInstall(({ engine, view, renderer, scene }) => {
    const perf = /** @type {PerfPage} */ (globalThis).perfBaseline;
    assert.ok(perf);
    perf.attach(/** @type {PerfRuntime} */ (/** @type {unknown} */ ({ engine, view })));
    perf.enabled = true;
    perf.mode = 'off';
    perf.frame(() => renderer.render(scene), 0);
    const [record] = perf.records;
    assert.ok(record);
    assert.ok(record.mobDraws > 0);
    assert.ok(record.actorDraws > 0);
    assert.deepEqual(record.segments, []);
  });
});

test('shader console errors invalidate collection without treating warnings as failures', () => {
  const page = new EventEmitter();
  /** @type {Error[]} */
  const errors = [];
  watchPageErrors(page, (error) => errors.push(error));
  page.emit('console', { type: () => 'warning', text: () => 'diagnostic warning' });
  assert.equal(errors.length, 0);
  page.emit('console', { type: () => 'error', text: () => 'Shader Error: fragment shader is not compiled' });
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.message, 'Shader Error: fragment shader is not compiled');
  const exception = new Error('page exception');
  page.emit('pageerror', exception);
  assert.equal(errors[1], exception);
});

/**
 * @param {Partial<Parameters<typeof waitForFrames>[0]>} parts
 * @returns {Promise<Error>} The error the wait rejected with.
 */
const frameWait = (parts) =>
  waitForFrames({
    frames: () => Promise.reject(new Error('wait timeout')),
    isWaitTimeout: (error) => error instanceof Error && error.message === 'wait timeout',
    probe: () => Promise.resolve('answered'),
    pageFailed: new Promise(() => undefined),
    probeDeadlineMs: 1000,
    report: (stall) => new Error(`stall: ${stall}`),
    ...parts,
  }).then(
    () => {
      throw new Error('the wait resolved');
    },
    (error) => /** @type {Error} */ (error),
  );

/**
 * Settles a wait whose deadline timer is set as soon as the given step returns, without waiting on the clock.
 * @param {(expire: () => void) => Promise<Error>} wait
 */
const withMockDeadline = async (wait) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    return await wait(() => queueMicrotask(() => mock.timers.tick(1000)));
  } finally {
    mock.timers.reset();
  }
};

test('a probe the stalled page never answers ends at the Node deadline, undiagnosed', async () => {
  let diagnosed = false;
  const error = await withMockDeadline((expire) =>
    frameWait({
      probe: () => {
        expire();
        return new Promise(() => undefined);
      },
      diagnose: () => {
        diagnosed = true;
        return Promise.resolve();
      },
    }),
  );
  assert.equal(error.message, 'stall: unanswered');
  assert.equal(diagnosed, false);
});

test('a page failure during the probe wins over the stall report', async () => {
  const failure = new Error('Shader Error');
  /** @type {PromiseWithResolvers<never>} */
  const { promise: pageFailed, reject } = Promise.withResolvers();
  pageFailed.catch(() => undefined);
  const error = await frameWait({
    pageFailed,
    probe: () => {
      reject(failure);
      return new Promise(() => undefined);
    },
  });
  assert.equal(error, failure);
});

test('a page exception that Playwright rebuilds as its TimeoutError never starts the probe', async () => {
  const exception = new playwrightErrors.TimeoutError('page exception');
  /** @type {PromiseWithResolvers<never>} */
  const { promise: pageFailed, reject } = Promise.withResolvers();
  pageFailed.catch(() => undefined);
  reject(exception);
  let probed = false;
  const error = await frameWait({
    frames: () => new Promise(() => undefined),
    isWaitTimeout: (candidate) => candidate instanceof playwrightErrors.TimeoutError,
    pageFailed,
    probe: () => {
      probed = true;
      return Promise.resolve('answered');
    },
  });
  assert.equal(error, exception);
  assert.equal(probed, false);
});

test('a frames wait that rejects with no reason is a failure, not a success', async () => {
  const error = await frameWait({ frames: () => Promise.reject(undefined) });
  assert.equal(error, undefined);
});

test('a wait timeout reports what the probe found', async () => {
  assert.equal((await frameWait({})).message, 'stall: answered');
});

/** @param {unknown} stall @param {unknown} _cause @param {string[]} diagnosis */
const reportDiagnosis = (stall, _cause, diagnosis) => new Error([`stall: ${stall}`, ...diagnosis].join('; '));

test('an answered stall reports the evidence its diagnosis recorded', async () => {
  const error = await frameWait({
    diagnose: (_stall, record) => {
      record('profile written');
      return Promise.resolve();
    },
    diagnoseDeadlineMs: 1000,
    report: reportDiagnosis,
  });
  assert.equal(error.message, 'stall: answered; profile written');
});

test('a failing diagnosis keeps the evidence it finished and still reports the stall', async () => {
  const error = await frameWait({
    diagnose: (_stall, record) => {
      record('profile written');
      return Promise.reject(new Error('screenshot failed'));
    },
    diagnoseDeadlineMs: 1000,
    report: reportDiagnosis,
  });
  assert.equal(error.message, 'stall: answered; profile written; diagnosis failed: screenshot failed');
});

test('a diagnosis that never settles ends at its deadline with the evidence it finished', async () => {
  const error = await withMockDeadline((expire) =>
    frameWait({
      diagnose: (_stall, record) => {
        record('profile written');
        expire();
        return new Promise(() => undefined);
      },
      diagnoseDeadlineMs: 1000,
      report: reportDiagnosis,
    }),
  );
  assert.equal(error.message, 'stall: answered; profile written; diagnosis did not finish within 1000 ms');
});

test('a page failure during the diagnosis wins over the stall report', async () => {
  const failure = new Error('Shader Error');
  /** @type {PromiseWithResolvers<never>} */
  const { promise: pageFailed, reject } = Promise.withResolvers();
  pageFailed.catch(() => undefined);
  const error = await frameWait({
    pageFailed,
    diagnose: () => {
      reject(failure);
      return new Promise(() => undefined);
    },
    diagnoseDeadlineMs: 1000,
  });
  assert.equal(error, failure);
});

test('a run that fails keeps its own error through a failing cleanup, and later cleanups still run', async () => {
  const stall = new Error('Fewer than 300 frames: CPU profile out/route-cpu-1-stall-300.cpuprofile');
  const traceLost = new Error('trace data lost');
  let closed = false;
  const error = await cleanUpAfter({ error: stall }, [
    () => Promise.reject(traceLost),
    () => {
      closed = true;
      return Promise.resolve();
    },
  ]).then(
    () => {
      throw new Error('the cleanup resolved');
    },
    (rejection) => /** @type {AggregateError} */ (rejection),
  );
  assert.equal(error.cause, stall);
  assert.ok(error.message.startsWith(stall.message));
  assert.deepEqual(error.errors, [stall, traceLost]);
  assert.equal(closed, true);
});

test('nearest-rank percentiles do not mutate samples', () => {
  const samples = [40, 10, 30, 20];
  assert.deepEqual(distribution(samples), { count: 4, mean: 25, p50: 20, p95: 40, p99: 40 });
  assert.deepEqual(samples, [40, 10, 30, 20]);
  for (const invalid of [[], [Number.NaN], [-1], [Number.POSITIVE_INFINITY]]) {
    assert.throws(() => distribution(invalid));
  }
});

/**
 * @param {number} now
 * @param {FrameSample['segments']} [segments]
 * @returns {FrameSample}
 */
const frame = (now, segments = []) => ({ now, cpuMs: 2, segments, disjoint: false, actorDraws: 0, mobDraws: 0 });
test('frame JSON preserves interval denominator and averages absent passes as zero', () => {
  const result = summarize(
    [
      frame(0, [
        { label: 'chunks', ms: 1 },
        { label: 'chunks', ms: 2 },
      ]),
      frame(16, [{ label: 'shadows', ms: 6 }]),
      frame(34, [{ label: 'chunks', ms: 3 }]),
      frame(54, [{ label: 'chunks', ms: 3 }]),
    ],
    'passes',
  );
  assert.equal(result.frameIntervalMs.count, 3);
  assert.equal(result.frameIntervalMs.over16Point7Share, 2 / 3);
  assert.equal(result.frameIntervalMs.over18Share, 1 / 3);
  assert.equal(result.passes.shadows?.mean, 1.5);
  assert.equal(result.passes.chunks?.mean, 2.25);
  assert.equal(result.wholeFrameGpuMs?.mean, 3.75);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test('unresolved or disjoint timing cannot become a baseline', () => {
  for (const invalid of [{ ...frame(1), disjoint: true }, frame(1, [{ label: 'chunks', ms: null }]), frame(1)]) {
    assert.throws(() => summarize([frame(0, [{ label: 'whole', ms: 1 }]), invalid], 'whole'));
  }
});

test('query-free JSON represents GPU measurement as absent rather than zero', () => {
  for (const mode of /** @type {const} */ (['cpu', 'off'])) {
    const result = summarize([frame(0), frame(20)], mode);
    assert.equal(result.wholeFrameGpuMs, null);
    assert.deepEqual(result.passes, {});
  }
});

test('browser trace waits for completion and preserves streamed bytes before closing the handle', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'perf-trace-'));
  const path = join(directory, 'trace.json');
  /** @type {[string, object | undefined][]} */
  const calls = [];
  const chunks = [
    { data: '{"traceEvents":', eof: false },
    { data: Buffer.from('[]}').toString('base64'), base64Encoded: true, eof: true },
  ];
  const session = Object.assign(new EventEmitter(), {
    /**
     * @param {string} method
     * @param {object} [args]
     */
    send: async (method, args) => {
      calls.push([method, args]);
      if (method === 'Tracing.end') {
        queueMicrotask(() => session.emit('Tracing.tracingComplete', { stream: 'fixture-stream' }));
      }
      if (method === 'IO.close') {
        assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { traceEvents: [] });
      }
      return method === 'IO.read' ? chunks.shift() : undefined;
    },
  });
  try {
    // The fixture answers only the commands one trace drives.
    const stop = await startTrace(/** @type {TraceSession} */ (session), path, ['fixture-category']);
    await stop();
    assert.deepEqual(
      calls.map(([method]) => method),
      ['Tracing.start', 'Tracing.end', 'IO.read', 'IO.read', 'IO.close'],
    );
    assert.deepEqual(calls[0]?.[1], { categories: 'fixture-category', transferMode: 'ReturnAsStream' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('lost trace data closes its stream without publishing an artifact', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'perf-trace-loss-'));
  const path = join(directory, 'trace.json');
  /** @type {string[]} */
  const calls = [];
  /** @type {((payload: TracingComplete) => void) | undefined} */
  let complete;
  const session = {
    /**
     * @param {string} _name
     * @param {(payload: TracingComplete) => void} listener
     */
    once: (_name, listener) => {
      complete = listener;
    },
    /** @param {string} method */
    send: (method) => {
      calls.push(method);
      if (method === 'Tracing.end') {
        assert.ok(complete);
        complete({ stream: 'trace-stream', dataLossOccurred: true });
      }
      return Promise.resolve();
    },
  };
  try {
    // The fixture never streams, so it answers no read.
    const stop = await startTrace(/** @type {TraceSession} */ (session), path, ['test-category']);
    await assert.rejects(stop(), { message: 'Incomplete Chrome trace' });
    assert.equal(calls.at(-1), 'IO.close');
    assert.ok(!calls.includes('IO.read'));
    await assert.rejects(readFile(path), { code: 'ENOENT' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('CPU attribution counts descendants once, includes parentless actor steps and keeps GC and native gaps separate', () => {
  /**
   * @param {number} id
   * @param {string} functionName
   * @param {number[]} [children]
   */
  const node = (id, functionName, children = []) => ({ id, callFrame: { functionName }, children });
  const ranking = rankProfile({
    nodes: [
      node(1, '(root)', [2, 5, 6, 7, 8, 9]),
      node(2, 'tickActive', [3, 4]),
      node(3, 'overlapsTerrain'),
      node(4, '(garbage collector)'),
      node(5, 'prepareStreaming'),
      node(6, '(program)'),
      node(7, '(idle)'),
      node(8, 'stepActorBody'),
      node(9, 'finishActorTick'),
    ],
    samples: [3, 4, 5, 6, 7, 8, 9],
    timeDeltas: [1000, 2000, 3000, 4000, 5000, 1000, 1000],
  });
  assert.equal(ranking.sampledMs, 17);
  assert.equal(ranking.categories.find((row) => row.name === 'ai')?.ms, 3);
  assert.equal(ranking.categories.find((row) => row.name === 'gc')?.ms, 2);
  assert.equal(ranking.categories.find((row) => row.name === 'streamingMeshing')?.ms, 3);
  assert.equal(ranking.categories.find((row) => row.name === 'unattributed')?.ms, 4);
});
