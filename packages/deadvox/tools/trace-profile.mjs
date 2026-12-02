import { gunzipSync } from 'node:zlib';
import { distribution } from './perf-baseline-stats.mjs';

/** @typedef {{ functionName: string; url?: string; lineNumber?: number; columnNumber?: number }} CallFrame */
/** @typedef {{ id: number; parent?: number; callFrame: CallFrame }} TraceNode */
/**
 * The event fields the report reads; `data` differs by event name.
 * @typedef {object} EventData
 * @property {number} [startTime]
 * @property {{ nodes?: readonly TraceNode[]; samples?: readonly number[] }} [cpuProfile]
 * @property {readonly number[]} [timeDeltas]
 * @property {readonly { url: string; isInPrimaryMainFrame?: boolean }[]} [frames]
 * @property {string} [type]
 * @property {string | number} [scriptId]
 * @property {string} [url]
 * @property {number} [splitIndex]
 * @property {string} [sourceText]
 * @property {number} [dpr]
 * @property {readonly number[]} [viewport_rect]
 */
/**
 * @typedef {object} TraceEvent
 * @property {string} name
 * @property {string} ph
 * @property {number} pid
 * @property {number} tid
 * @property {number} ts
 * @property {number} [dur]
 * @property {string} [id]
 * @property {{ name?: string; data?: EventData; navigation_handle?: { url?: string } }} [args]
 */
/** @typedef {{ start: number; end: number }} Span */
/** @typedef {{ name: string; url: string; line: number; column: number; parent: number | undefined }} Node */
/** @typedef {{ time: number; node: number; weight: number }} Sample */
/** @typedef {{ time: number; nodes: Map<number, Node>; samples: Omit<Sample, 'weight'>[] }} RawProfile */
/** @typedef {{ nodes: Map<number, Node>; samples: Sample[] }} Profile */
/** @typedef {Map<string, { node: Node; us: number }>} NodeTotals */
/** @typedef {{ label: string; name: string; owner?: string; under?: string; notUnder?: string }} Row */
/** @typedef {{ name: string; place: string; ms: number; source: string }} Hot */

/** Game callbacks below this are paused or second callbacks of a drawn frame. */
const DRAWN_FRAME_MS = 2;
const SLICE_MS = 500;
const SNIPPET = 70;
const HOT_COUNT = 20;
const NO_ROW = 'in no row';

/**
 * Every row matches a method name, because a method keeps its name through minification and a function does not.
 * `owner` is the file that defines the method, from the repository root, so a rename fails the test rather than
 * silently emptying a row. A row without an owner is a browser API. Rows are inclusive and overlap.
 * @type {readonly Row[]}
 */
export const ROWS = [
  {
    label: 'sun scratch (debug only)',
    name: 'drawSunScratch',
    owner: 'packages/presentation/src/render/shadows.ts',
  },
  { label: 'shadow maps', name: 'drawMaps', owner: 'packages/presentation/src/render/shadows.ts' },
  { label: 'item lamp shadows', name: 'drawItems', owner: 'packages/presentation/src/render/shadows.ts' },
  {
    label: 'draws outside shadow maps',
    name: 'renderBufferDirect',
    notUnder: 'drawMaps',
    owner: 'node_modules/three/src/renderers/WebGLRenderer.js',
  },
  {
    label: 'draws in shadow maps',
    name: 'renderBufferDirect',
    under: 'drawMaps',
    owner: 'node_modules/three/src/renderers/WebGLRenderer.js',
  },
  { label: 'uniform upload', name: 'upload', owner: 'node_modules/three/src/renderers/webgl/WebGLUniforms.js' },
  { label: 'matrix update', name: 'updateMatrixWorld', owner: 'node_modules/three/src/core/Object3D.js' },
  { label: 'world sync', name: 'syncWorld', owner: 'packages/presentation/src/render/playView.ts' },
  { label: 'pose and held items', name: 'poseFrame', owner: 'packages/presentation/src/render/playView.ts' },
  { label: 'ragdolls', name: 'advanceCorpses', owner: 'packages/presentation/src/render/mobActors.ts' },
  { label: 'active actors', name: 'tickActive', owner: 'packages/engine/src/core/actorSystem.ts' },
  { label: 'background actors', name: 'tickBackground', owner: 'packages/engine/src/core/actorSystem.ts' },
  { label: 'layout hit test', name: 'elementFromPoint' },
  { label: 'garbage collection', name: '(garbage collector)' },
];

/**
 * @param {Uint8Array} bytes a trace as DevTools or the harness saves it, plain or gzipped
 * @returns {TraceEvent[]}
 */
export function parseTrace(bytes) {
  const plain = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
  const parsed = JSON.parse(new TextDecoder().decode(plain));
  const events = Array.isArray(parsed) ? parsed : parsed.traceEvents;
  if (!Array.isArray(events)) {
    throw new Error('Not a Chrome trace: no traceEvents');
  }
  return events;
}

/** @param {readonly TraceEvent[]} events */
function drawnFrames(events) {
  return events
    .filter(({ name, ph, dur = 0 }) => name === 'FireAnimationFrame' && ph === 'X' && dur >= DRAWN_FRAME_MS * 1000)
    .sort((a, b) => a.ts - b.ts);
}

/**
 * @param {TraceEvent} event
 * @returns {Span}
 */
const spanOf = ({ ts, dur = 0 }) => ({ start: ts, end: ts + dur });

/**
 * @param {Map<number, Node>} nodes
 * @param {readonly TraceNode[]} added
 */
function addNodes(nodes, added) {
  for (const { id, parent, callFrame } of added) {
    nodes.set(id, {
      name: callFrame.functionName,
      url: callFrame.url ?? '',
      line: callFrame.lineNumber ?? -1,
      column: callFrame.columnNumber ?? -1,
      parent,
    });
  }
}

/**
 * @param {RawProfile} profile
 * @param {EventData} chunk
 */
function addChunk(profile, { cpuProfile, timeDeltas }) {
  addNodes(profile.nodes, cpuProfile?.nodes ?? []);
  for (const [index, node] of (cpuProfile?.samples ?? []).entries()) {
    profile.time += timeDeltas?.[index] ?? 0;
    profile.samples.push({ time: profile.time, node });
  }
}

/**
 * @param {readonly TraceEvent[]} events
 * @param {number} pid the process whose main thread runs the game
 * @returns {Profile}
 */
function mainProfile(events, pid) {
  const owned = events.filter((event) => event.pid === pid).sort((a, b) => a.ts - b.ts);
  /** @type {Map<string | undefined, RawProfile>} */
  const profiles = new Map(
    owned
      .filter(({ name }) => name === 'Profile')
      .map(({ id, args }) => [id, { time: args?.data?.startTime ?? 0, nodes: new Map(), samples: [] }]),
  );
  for (const { id, args } of owned.filter(({ name }) => name === 'ProfileChunk')) {
    const profile = profiles.get(id);
    if (profile && args?.data) {
      addChunk(profile, args.data);
    }
  }
  const [main] = [...profiles.values()].sort((a, b) => b.samples.length - a.samples.length);
  if (!main || main.samples.length < 2) {
    throw new Error('The trace has no CPU samples for the page that draws frames');
  }
  // Deltas can be negative, so samples are put in time order before each is weighed by the gap to the next.
  main.samples.sort((a, b) => a.time - b.time);
  const samples = main.samples.map(({ time, node }, index) => ({
    time,
    node,
    weight: (main.samples[index + 1]?.time ?? time) - time,
  }));
  return { nodes: main.nodes, samples };
}

/**
 * The scripts newer DevTools traces carry, by URL. Large ones come in pieces.
 * @param {readonly TraceEvent[]} events
 */
export function embeddedSources(events) {
  /** @type {Map<string | number, string>} */
  const urls = new Map();
  /** @type {Map<string | number, { index: number; text: string }[]>} */
  const pieces = new Map();
  for (const { name, args } of events) {
    const data = args?.data;
    if (!((name === 'ScriptCatchup' || name === 'LargeScriptCatchup') && data?.scriptId !== undefined)) {
      continue;
    }
    if (data.url) {
      urls.set(data.scriptId, data.url);
    }
    if (data.sourceText) {
      const found = pieces.get(data.scriptId) ?? [];
      found.push({ index: data.splitIndex ?? 0, text: data.sourceText });
      pieces.set(data.scriptId, found);
    }
  }
  return new Map(
    [...pieces].flatMap(([id, parts]) => {
      const url = urls.get(id);
      const text = parts.sort((a, b) => a.index - b.index).map((part) => part.text);
      return url ? [/** @type {const} */ ([url, text.join('')])] : [];
    }),
  );
}

/**
 * A constructor-assigned method is profiled as `Owner.method`, and minification renames only the owner.
 * @param {string} name
 */
const methodOf = (name) => name.slice(name.lastIndexOf('.') + 1);

/**
 * @param {Profile} profile
 * @param {number} id
 * @returns {Node[]} from the leaf to the root
 */
function stackOf({ nodes }, id) {
  const stack = [];
  for (let node = nodes.get(id); node; node = node.parent === undefined ? undefined : nodes.get(node.parent)) {
    stack.push(node);
  }
  return stack;
}

/**
 * @param {Row} row
 * @param {ReadonlySet<string>} names
 */
const matches = ({ name, under, notUnder }, names) =>
  names.has(name) && (under === undefined || names.has(under)) && (notUnder === undefined || !names.has(notUnder));

/**
 * @template K
 * @param {Map<K, number>} totals
 * @param {K} key
 * @param {number} value
 */
const add = (totals, key, value) => totals.set(key, (totals.get(key) ?? 0) + value);

/**
 * Names a minified uniform setter by the WebGL call it makes.
 * @param {Profile} profile
 */
function uniformCalls({ nodes }) {
  /** @type {Map<string, string>} */
  const calls = new Map();
  for (const { name, parent } of nodes.values()) {
    const setter = parent === undefined ? undefined : nodes.get(parent);
    if (setter && name.startsWith('uniform')) {
      calls.set(placeOf(setter), name);
    }
  }
  return calls;
}

/** @param {Node} node */
const placeOf = ({ url, line, column }) => `${url.slice(url.lastIndexOf('/') + 1)}:${line}:${column}`;

/** @param {Node} node */
const keyOf = (node) => `${node.name}@${placeOf(node)}`;

/**
 * @param {Node} node
 * @param {ReadonlyMap<string, string>} sources
 */
function snippetOf({ url, line, column }, sources) {
  const text = sources.get(url)?.split('\n')[line];
  return text === undefined ? '' : text.slice(Math.max(0, column - SNIPPET), column + SNIPPET).trim();
}

/**
 * @param {NodeTotals} totals
 * @param {Node} node
 * @param {number} us
 */
function spend(totals, node, us) {
  const key = keyOf(node);
  totals.set(key, { node, us: (totals.get(key)?.us ?? 0) + us });
}

/**
 * @param {NodeTotals} totals
 * @param {number} frames
 * @param {ReadonlyMap<string, string>} sources
 * @returns {Hot[]}
 */
function hottest(totals, frames, sources) {
  return [...totals.values()]
    .sort((a, b) => b.us - a.us)
    .slice(0, HOT_COUNT)
    .map(({ node, us }) => ({
      name: node.name,
      place: placeOf(node),
      ms: us / 1000 / frames,
      source: snippetOf(node, sources),
    }));
}

/**
 * @param {Profile} profile
 * @param {readonly Span[]} frames
 */
function samplesInFrames({ samples }, frames) {
  let at = 0;
  return samples.filter(({ time }) => {
    while (at < frames.length && time > /** @type {Span} */ (frames[at]).end) {
      at += 1;
    }
    const frame = frames[at];
    return frame !== undefined && time >= frame.start;
  });
}

/**
 * @param {Profile} profile
 * @param {readonly Span[]} frames
 * @param {ReadonlyMap<string, string>} sources
 */
function attribute(profile, frames, sources) {
  const calls = uniformCalls(profile);
  /** @type {Map<number, number>} */
  const spent = new Map();
  for (const { node, weight } of samplesInFrames(profile, frames)) {
    add(spent, node, weight);
  }
  /** @type {Map<string, number>} */
  const rows = new Map();
  /** @type {Map<string, number>} */
  const setters = new Map();
  /** @type {NodeTotals} */
  const self = new Map();
  /** @type {NodeTotals} */
  const inclusive = new Map();
  for (const [id, us] of spent) {
    const stack = stackOf(profile, id);
    const names = stack.map(({ name }) => methodOf(name));
    const found = new Set(names);
    const labels = ROWS.filter((row) => matches(row, found)).map(({ label }) => label);
    for (const label of labels.length > 0 ? labels : [NO_ROW]) {
      add(rows, label, us);
    }
    const setter = stack.slice(0, Math.max(0, names.indexOf('upload'))).find((node) => calls.has(placeOf(node)));
    if (setter) {
      add(setters, calls.get(placeOf(setter)) ?? '', us);
    }
    for (const leaf of stack.slice(0, 1)) {
      spend(self, leaf, us);
    }
    // A recursive function is on its own stack more than once but its time counts once.
    for (const node of new Map(stack.map((at) => [keyOf(at), at])).values()) {
      spend(inclusive, node, us);
    }
  }
  /** @param {number} us */
  const perFrame = (us) => us / 1000 / frames.length;
  return {
    rows: [...ROWS.map(({ label }) => label), NO_ROW].map((label) => ({ label, ms: perFrame(rows.get(label) ?? 0) })),
    uniformSetters: [...setters].map(([label, us]) => ({ label, ms: perFrame(us) })).sort((a, b) => b.ms - a.ms),
    self: hottest(self, frames.length, sources),
    inclusive: hottest(inclusive, frames.length, sources),
  };
}

/**
 * @param {readonly TraceEvent[]} events
 * @param {Span} window
 * @param {number} pid the renderer
 */
function busyThreads(events, window, pid) {
  const names = new Map(
    events
      .filter(({ ph, name }) => ph === 'M' && name === 'thread_name')
      .map((event) => [`${event.pid}:${event.tid}`, event.args?.name ?? '']),
  );
  /** @type {Map<string, number>} */
  const busy = new Map();
  for (const event of events) {
    const thread = names.get(`${event.pid}:${event.tid}`);
    const wanted = thread === 'CrGpuMain' || (thread === 'CrRendererMain' && event.pid === pid);
    // Tasks on one thread do not nest, so their durations add up.
    if (wanted && event.name === 'RunTask' && event.ph === 'X') {
      const { start, end } = spanOf(event);
      add(busy, thread, Math.max(0, Math.min(end, window.end) - Math.max(start, window.start)));
    }
  }
  return [...busy].map(([thread, us]) => ({ thread, share: us / (window.end - window.start) }));
}

/**
 * Phases show as slices whose frame time or input differs.
 * @param {readonly TraceEvent[]} events
 * @param {readonly Span[]} frames
 * @param {Span} window
 * @param {number} pid
 */
function slices(events, frames, window, pid) {
  const inputs = events.filter(({ name, pid: owner }) => name === 'EventDispatch' && owner === pid);
  const count = Math.ceil((window.end - window.start) / (SLICE_MS * 1000));
  return Array.from({ length: count }, (_, index) => {
    const start = window.start + index * SLICE_MS * 1000;
    const end = start + SLICE_MS * 1000;
    const drawn = frames.filter((frame) => frame.start >= start && frame.start < end);
    const held = inputs.filter(({ ts }) => ts >= start && ts < end);
    /** @param {string} type */
    const typed = (type) => held.filter(({ args }) => args?.data?.type === type).length;
    return {
      fromMs: index * SLICE_MS,
      frames: drawn.length,
      meanMs: drawn.reduce((sum, frame) => sum + frame.end - frame.start, 0) / 1000 / Math.max(1, drawn.length),
      keydowns: typed('keydown'),
      pointerMoves: typed('pointermove'),
    };
  });
}

/** @param {readonly TraceEvent[]} events */
function setup(events) {
  const started = events.find(({ name }) => name === 'TracingStartedInBrowser')?.args?.data?.frames;
  const viewport = events.find(({ name }) => name === 'PaintTimingVisualizer::Viewport')?.args?.data;
  const page = started?.find(({ isInPrimaryMainFrame }) => isInPrimaryMainFrame)?.url ?? started?.[0]?.url ?? '';
  // Debug play writes the camera into the URL hash, so a later navigation tells what a trace was looking at.
  const poses = events.flatMap(({ name, ts, args }) => {
    const url = args?.navigation_handle?.url;
    return name === 'WebContentsImpl::DidStartNavigation' && url?.startsWith(`${page}#`) ? [{ ts, url }] : [];
  });
  return {
    page,
    lastPose: poses
      .sort((a, b) => a.ts - b.ts)
      .at(-1)
      ?.url.slice(page.length),
    dpr: viewport?.dpr,
    viewport: viewport?.viewport_rect,
  };
}

/**
 * Rows whose method the traced build does not contain: renamed since, or not there yet.
 * @param {ReadonlyMap<string, string>} sources
 */
function unknownRows(sources) {
  if (sources.size === 0) {
    return [];
  }
  const texts = [...sources.values()];
  return ROWS.filter(({ name, owner }) => owner && !texts.some((text) => text.includes(name))).map(
    ({ label }) => label,
  );
}

/**
 * @param {readonly TraceEvent[]} events
 * @param {{ fromMs?: number; untilMs?: number }} [window] from the first frame after the profiler has started
 */
export function reportTrace(events, { fromMs = 0, untilMs = Number.POSITIVE_INFINITY } = {}) {
  const all = drawnFrames(events);
  const pid = all[0]?.pid;
  if (pid === undefined) {
    throw new Error('The trace has no drawn frames');
  }
  // Starting the profiler stalls the page it profiles, so frames up to its end are not the game's.
  const profilerReady = events
    .filter(({ name, pid: owner }) => name === 'CpuProfiler::StartProfiling' && owner === pid)
    .reduce((latest, event) => Math.max(latest, spanOf(event).end), Number.NEGATIVE_INFINITY);
  const game = all.filter(({ ts, pid: owner }) => owner === pid && ts >= profilerReady).map(spanOf);
  const origin = game[0]?.start ?? 0;
  const frames = game.filter(({ start }) => start >= origin + fromMs * 1000 && start < origin + untilMs * 1000);
  const [first] = frames;
  const last = frames.at(-1);
  if (!(first && last) || frames.length < 2) {
    throw new Error('The chosen window has fewer than two drawn frames');
  }
  const window = { start: first.start, end: last.end };
  const sources = embeddedSources(events);
  const intervals = frames.slice(1).map(({ start }, index) => (start - (frames[index]?.start ?? start)) / 1000);
  return {
    ...setup(events),
    sources: sources.size,
    frames: frames.length,
    framesPerSecond: (frames.length - 1) / ((last.start - first.start) / 1e6),
    intervalMs: distribution(intervals),
    callbackMs: distribution(frames.map(({ start, end }) => (end - start) / 1000)),
    threads: busyThreads(events, window, pid),
    ...attribute(mainProfile(events, pid), frames, sources),
    slices: slices(events, frames, window, pid),
    unknownRows: unknownRows(sources),
  };
}
