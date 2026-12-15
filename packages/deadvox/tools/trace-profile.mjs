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
 * @property {readonly { url: string; frame?: string; processId?: number; isInPrimaryMainFrame?: boolean }[]} [frames]
 * @property {string} [frame] the frame an animation callback belongs to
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
/** @typedef {{ pid: number; tid: number; frame: string | undefined }} Thread the main thread of the page's renderer */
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

/**
 * @param {readonly TraceEvent[]} events
 * @param {Thread | undefined} [thread] only this thread's callbacks
 */
function drawnFrames(events, thread) {
  return events
    .filter(
      ({ name, ph, dur = 0, pid, tid, args }) =>
        name === 'FireAnimationFrame' &&
        ph === 'X' &&
        dur >= DRAWN_FRAME_MS * 1000 &&
        (thread === undefined ||
          (pid === thread.pid &&
            tid === thread.tid &&
            (thread.frame === undefined || args?.data?.frame === undefined || args.data.frame === thread.frame))),
    )
    .sort((a, b) => a.ts - b.ts);
}

/**
 * The page's own renderer and main thread, from the trace's metadata where it has any, so a subframe, a worker
 * or another tab cannot supply the workload.
 * @param {readonly TraceEvent[]} events
 * @returns {Thread}
 */
function primaryThread(events) {
  const primary = events
    .find(({ name }) => name === 'TracingStartedInBrowser')
    ?.args?.data?.frames?.find(({ isInPrimaryMainFrame }) => isInPrimaryMainFrame);
  const frame = primary?.frame;
  const callbacks = drawnFrames(events).filter(
    ({ pid, args }) =>
      (primary?.processId === undefined || pid === primary.processId) &&
      (frame === undefined || args?.data?.frame === undefined || args.data.frame === frame),
  );
  const keyOf = (/** @type {{ pid: number; tid: number }} */ { pid, tid }) => `${pid}:${tid}`;
  const named = new Set(
    events
      .filter(({ ph, name, args }) => ph === 'M' && name === 'thread_name' && args?.name === 'CrRendererMain')
      .map(keyOf),
  );
  const profiled = new Set(events.filter(({ name }) => name === 'Profile').map(keyOf));
  const threads = [...new Map(callbacks.map((callback) => [keyOf(callback), callback])).values()];
  // A process whose main thread is named has no other thread that can be the page, even when it drew nothing.
  const namedPids = new Set([...named].map((key) => key.slice(0, key.indexOf(':'))));
  const mains = threads.filter((thread) => !namedPids.has(String(thread.pid)) || named.has(keyOf(thread)));
  if (threads.length > 0 && mains.length === 0) {
    throw new Error("The page's main thread drew no frames in this trace, only other threads did");
  }
  // The profile narrows the candidates only while it leaves some, since a trace may lack the metadata it reads.
  const profiledMains = mains.filter((thread) => profiled.has(keyOf(thread)));
  const candidates = profiledMains.length > 0 ? profiledMains : mains;
  const [only] = candidates;
  if (only === undefined) {
    throw new Error('The trace has no drawn frames');
  }
  if (candidates.length > 1) {
    throw new Error('The trace has several threads drawing frames and no way to tell which is the page');
  }
  return { pid: only.pid, tid: only.tid, frame };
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
 * The profiles the page's main thread started. A profile's chunks are written by the profiler's own thread, so
 * they belong to it by process and id.
 * @param {readonly TraceEvent[]} events
 * @param {Thread} thread
 * @returns {Profile[]}
 */
function mainProfiles(events, { pid, tid }) {
  const owned = events.filter((event) => event.pid === pid).sort((a, b) => a.ts - b.ts);
  /** @type {Map<string | undefined, RawProfile>} */
  const profiles = new Map(
    owned
      .filter((event) => event.name === 'Profile' && event.tid === tid)
      .map(({ id, args }) => [id, { time: args?.data?.startTime ?? 0, nodes: new Map(), samples: [] }]),
  );
  for (const { id, args } of owned.filter(({ name }) => name === 'ProfileChunk')) {
    const profile = profiles.get(id);
    if (profile && args?.data) {
      addChunk(profile, args.data);
    }
  }
  return [...profiles.values()].map(({ nodes, samples }) => {
    // Deltas can be negative, so samples are put in time order before each is weighed by the gap to the next.
    // The last sample has no end, so it weighs nothing.
    samples.sort((a, b) => a.time - b.time);
    return {
      nodes,
      samples: samples.map(({ time, node }, index) => ({
        time,
        node,
        weight: (samples[index + 1]?.time ?? time) - time,
      })),
    };
  });
}

/**
 * The one profile with samples inside the chosen frames. Reporting another would show costs of work that was not
 * theirs, and one that lies between the callbacks would report nothing.
 * @param {readonly Profile[]} profiles
 * @param {readonly Span[]} frames
 * @returns {Profile}
 */
function profileOf(profiles, frames) {
  const sampling = profiles.filter((profile) => samplesInFrames(profile, frames).some(({ weight }) => weight > 0));
  const [only] = sampling;
  if (only === undefined || sampling.length > 1) {
    throw new Error(
      sampling.length === 0
        ? "The trace has no CPU samples of the page's main thread during the chosen frames"
        : "The trace has several CPU profiles of the page's main thread during the chosen frames",
    );
  }
  return only;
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
 * `under` and `notUnder` name ancestors of the row's method, not merely other methods on the same stack.
 * @param {Row} row
 * @param {readonly string[]} names method names from the leaf to the root
 */
function matches({ name, under, notUnder }, names) {
  const at = names.indexOf(name);
  const above = names.slice(at + 1);
  return (
    at >= 0 && (under === undefined || above.includes(under)) && (notUnder === undefined || !above.includes(notUnder))
  );
}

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
 * Each sample's time that falls inside the half-open frame spans, including a sample that began before a frame.
 * @param {Profile} profile
 * @param {readonly Span[]} frames in time order, not overlapping
 * @returns {{ node: number; weight: number }[]}
 */
function samplesInFrames({ samples }, frames) {
  let at = 0;
  return samples.flatMap(({ time, node, weight }) => {
    while (at < frames.length && /** @type {Span} */ (frames[at]).end <= time) {
      at += 1;
    }
    const inside = [];
    for (let next = at; next < frames.length && /** @type {Span} */ (frames[next]).start < time + weight; next += 1) {
      const { start, end } = /** @type {Span} */ (frames[next]);
      inside.push({ node, weight: Math.min(end, time + weight) - Math.max(start, time) });
    }
    return inside;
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
    const labels = ROWS.filter((row) => matches(row, names)).map(({ label }) => label);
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
 * Phases show as slices whose frame time or input differs. The last slice ends with the window, and `fromMs`
 * counts from `origin`, so a phase offset is also a `--from` boundary.
 * @param {readonly TraceEvent[]} events
 * @param {readonly Span[]} frames
 * @param {number} origin the start of the first frame after the profiler has started
 * @param {number} pid
 */
function slices(events, frames, origin, pid) {
  const window = { start: frames[0]?.start ?? origin, end: frames.at(-1)?.end ?? origin };
  const inputs = events.filter(({ name, pid: owner }) => name === 'EventDispatch' && owner === pid);
  const count = Math.ceil((window.end - window.start) / (SLICE_MS * 1000));
  return Array.from({ length: count }, (_, index) => {
    const start = window.start + index * SLICE_MS * 1000;
    const end = Math.min(start + SLICE_MS * 1000, window.end);
    const drawn = frames.filter((frame) => frame.start >= start && frame.start < end);
    const held = inputs.filter(({ ts }) => ts >= start && ts < end);
    /** @param {string} type */
    const typed = (type) => held.filter(({ args }) => args?.data?.type === type).length;
    return {
      fromMs: (start - origin) / 1000,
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
 * @param {string} text
 * @param {number} open the index of an opening parenthesis
 * @returns {number} the index just past its closing one, or -1
 */
function afterParenthesis(text, open) {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === '(') {
      depth += 1;
    } else if (text[at] === ')') {
      depth -= 1;
    }
    if (depth === 0) {
      return at + 1;
    }
  }
  return -1;
}

const REGEX_SPECIALS = /[$()*+.?[\\\]^{|}]/g;
/** A slash after one of these starts a regular expression; after anything else it divides. */
const BEFORE_REGEX = '(,=:[!&|?{};';
const REGEX_KEYWORDS = new Set([
  'return',
  'typeof',
  'case',
  'in',
  'of',
  'delete',
  'void',
  'throw',
  'new',
  'else',
  'do',
]);
const IDENTIFIER_CHAR = /[\w$]/;

/** @param {string} previous the last token of code before a slash */
const startsExpression = (previous) =>
  previous === '' || (previous.length === 1 && BEFORE_REGEX.includes(previous)) || REGEX_KEYWORDS.has(previous);
/** What follows a method's parameter list: a return type, then the body. */
const BODY = /^\s*(?::[^;={}]+)?\{/;

/** @param {string} text */
const escaped = (text) => text.replace(REGEX_SPECIALS, '\\$&');

/**
 * @param {string} source
 * @param {number} from the index of the opening delimiter
 * @param {string} close
 * @param {boolean} classes whether `[...]` shields the delimiter, as in a regular expression
 * @returns {number} the index just past the closing delimiter
 */
function endOfLiteral(source, from, close, classes) {
  let inClass = false;
  for (let at = from + 1; at < source.length; at += 1) {
    const ch = source[at];
    if (ch === '\\') {
      at += 1;
    } else if (classes && ch === '[') {
      inClass = true;
    } else if (classes && ch === ']') {
      inClass = false;
    } else if (ch === close && !inClass) {
      return at + 1;
    }
  }
  return source.length;
}

/**
 * @param {string} source
 * @param {number} from the index of a backtick
 * @returns {number} the index just past the template, whose `${}` expressions are skipped whole
 */
function endOfTemplate(source, from) {
  let at = from + 1;
  while (at < source.length) {
    const ch = source[at];
    if (ch === '`') {
      return at + 1;
    }
    if (ch === '\\') {
      at += 2;
    } else if (ch === '$' && source[at + 1] === '{') {
      at = endOfBraces(source, at + 2);
    } else {
      at += 1;
    }
  }
  return source.length;
}

/**
 * @param {string} source
 * @param {number} from just past an opening brace
 * @returns {number} the index just past its closing brace
 */
function endOfBraces(source, from) {
  let depth = 1;
  let at = from;
  while (at < source.length) {
    const skipped = endOfNoise(source, at, ')');
    if (skipped > at) {
      at = skipped;
      continue;
    }
    if (source[at] === '{') {
      depth += 1;
    } else if (source[at] === '}') {
      depth -= 1;
    }
    at += 1;
    if (depth === 0) {
      return at;
    }
  }
  return source.length;
}

/**
 * @param {string} source
 * @param {number} at
 * @param {string} previous the last token of code before `at`
 * @returns {number} the index past the comment, string or regular expression starting at `at`, else `at`
 */
function endOfNoise(source, at, previous) {
  const ch = source[at];
  const next = source[at + 1];
  if (ch === '`') {
    return endOfTemplate(source, at);
  }
  if (ch === '"' || ch === "'") {
    return endOfLiteral(source, at, ch, false);
  }
  if (ch === '/' && next === '/') {
    const end = source.indexOf('\n', at);
    return end < 0 ? source.length : end;
  }
  if (ch === '/' && next === '*') {
    const end = source.indexOf('*/', at + 2);
    return end < 0 ? source.length : end + 2;
  }
  return ch === '/' && startsExpression(previous) ? endOfLiteral(source, at, '/', true) : at;
}

/**
 * The source with comments, strings, templates and regular expressions blanked, so that only code is left to
 * read. A scan rather than a parser: the traced scripts are minified, and the repository has no parser of
 * JavaScript as a direct dependency.
 * @param {string} source
 */
function codeOf(source) {
  let code = '';
  let previous = '';
  let inWord = false;
  let at = 0;
  while (at < source.length) {
    const ch = source[at] ?? '';
    const end = endOfNoise(source, at, previous);
    if (end > at) {
      code += ' ';
      previous = '0';
      inWord = false;
      at = end;
    } else {
      code += ch;
      const word = IDENTIFIER_CHAR.test(ch);
      if (ch.trim() !== '') {
        previous = word && inWord ? previous + ch : ch;
      }
      inWord = word;
      at += 1;
    }
  }
  return code;
}

/**
 * Whether a source declares a method or a function-valued property of this name: a call, a comment, a string or a
 * longer identifier containing it does not. A minified build keeps method names, so the same test serves its
 * scripts.
 * @param {string} source
 * @param {string} name
 */
export function declares(source, name) {
  const code = codeOf(source);
  const word = escaped(name);
  const assigned = new RegExp(
    `(?<![\\w$])${word}\\s*[=:]\\s*(?:async\\s+)?(?:function\\b|\\([^)]*\\)\\s*(?::[^=]+)?=>|[\\w$]+\\s*=>)`,
  );
  if (assigned.test(code)) {
    return true;
  }
  return [...code.matchAll(new RegExp(`(?<=^|[\\s{};,])${word}\\s*\\(`, 'gm'))].some(({ index }) => {
    const end = afterParenthesis(code, code.indexOf('(', index));
    return end >= 0 && BODY.test(code.slice(end));
  });
}

/**
 * Rows whose method the traced build does not declare: renamed since, or not there yet. A trace that carries no
 * scripts cannot say, which is not the same as every row being known.
 * @param {ReadonlyMap<string, string>} sources
 */
function unknownRows(sources) {
  const texts = [...sources.values()];
  return ROWS.filter(({ name, owner }) => owner && !texts.some((text) => declares(text, name))).map(
    ({ label }) => label,
  );
}

/**
 * @param {readonly TraceEvent[]} events
 * @param {{ fromMs?: number; untilMs?: number }} [window] from the first frame after the profiler has started
 */
export function reportTrace(events, { fromMs = 0, untilMs = Number.POSITIVE_INFINITY } = {}) {
  const thread = primaryThread(events);
  // Starting the profiler stalls the page it profiles, so frames up to its end are not the game's.
  const profilerReady = events
    .filter(({ name, pid, tid }) => name === 'CpuProfiler::StartProfiling' && pid === thread.pid && tid === thread.tid)
    .reduce((latest, event) => Math.max(latest, spanOf(event).end), Number.NEGATIVE_INFINITY);
  const game = drawnFrames(events, thread)
    .filter(({ ts }) => ts >= profilerReady)
    .map(spanOf);
  const origin = game[0]?.start ?? 0;
  const frames = game.filter(({ start }) => start >= origin + fromMs * 1000 && start < origin + untilMs * 1000);
  const [first] = frames;
  const last = frames.at(-1);
  if (!(first && last) || frames.length < 2) {
    throw new Error('The chosen window has fewer than two drawn frames');
  }
  const window = { start: first.start, end: last.end };
  const sources = embeddedSources(events);
  const unknown = sources.size === 0 ? [] : unknownRows(sources);
  const intervals = frames.slice(1).map(({ start }, index) => (start - (frames[index]?.start ?? start)) / 1000);
  const attributed = attribute(profileOf(mainProfiles(events, thread), frames), frames, sources);
  return {
    ...setup(events),
    sources: sources.size,
    frames: frames.length,
    framesPerSecond: (frames.length - 1) / ((last.start - first.start) / 1e6),
    intervalMs: distribution(intervals),
    callbackMs: distribution(frames.map(({ start, end }) => (end - start) / 1000)),
    threads: busyThreads(events, window, thread.pid),
    ...attributed,
    // An unknown row is not free, so it carries no number a baseline could read as a regression from zero.
    rows: attributed.rows.map(({ label, ms }) => ({ label, ms: unknown.includes(label) ? null : ms })),
    slices: slices(events, frames, origin, thread.pid),
    unknownRows: unknown,
    rowsChecked: sources.size > 0,
  };
}
