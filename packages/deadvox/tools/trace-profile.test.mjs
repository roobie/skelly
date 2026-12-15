import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { reportLines, SOURCES_MANIFEST, sourceFileNames, warnings } from './trace-output.mjs';
import { declares, embeddedSources, parseTrace, ROWS, reportTrace } from './trace-profile.mjs';

/**
 * @import { EventData, TraceEvent } from './trace-profile.mjs'
 */

const PID = 7;
const FRAME_US = 20_000;
const PROFILER_TID = 99;
const SEVERAL = /several/;
const NO_SAMPLES = /no CPU samples/;
const SPACES = /\s+/;
const UNRESOLVED = /several threads/;
const NO_MAIN_FRAMES = /main thread drew no frames/;

/**
 * @param {string} name
 * @param {number} ts
 * @param {Partial<TraceEvent>} [rest]
 * @returns {TraceEvent}
 */
const event = (name, ts, rest = {}) => ({ name, ph: 'X', pid: PID, tid: 1, ts, ...rest });
/** @param {number} ts */
const drawn = (ts) => event('FireAnimationFrame', ts, { dur: 10_000 });

/**
 * A profile whose sample i runs `stack` for the time to the next sample.
 * @param {readonly (readonly string[])[]} stacks from root to leaf
 * @param {readonly number[]} times
 * @param {readonly number[]} [order] the order the samples are recorded in
 * @param {{ id?: string; tid?: number; pid?: number }} [owner] the profile's id and the thread that started it
 */
function profile(stacks, times, order = times.map((_, index) => index), { id = 'p', tid = 1, pid = PID } = {}) {
  /** @type {{ id: number; parent?: number; callFrame: { functionName: string; url: string } }[]} */
  const nodes = [{ id: 1, callFrame: { functionName: '(root)', url: '' } }];
  const leaves = stacks.map((stack) => {
    let parent = 1;
    for (const functionName of stack) {
      const node = nodes.length + 1;
      nodes.push({ id: node, parent, callFrame: { functionName, url: functionName } });
      parent = node;
    }
    return parent;
  });
  let at = 0;
  const timeDeltas = order.map((index) => {
    const delta = (times[index] ?? 0) - at;
    at = times[index] ?? 0;
    return delta;
  });
  return [
    event('Profile', 0, { ph: 'P', id, pid, tid, args: { data: { startTime: 0 } } }),
    // The profiler writes chunks from a thread of its own.
    event('ProfileChunk', 1, {
      ph: 'P',
      id,
      pid,
      tid: PROFILER_TID,
      args: { data: { cpuProfile: { nodes, samples: order.map((index) => leaves[index] ?? 1) }, timeDeltas } },
    }),
  ];
}

/**
 * @param {ReturnType<typeof reportTrace>} report
 * @param {string} name
 */
const rowOf = (report, name) => {
  const label = ROWS.find((row) => row.name === name)?.label;
  return report.rows.find((row) => row.label === label)?.ms;
};

test('every row names a method its owner defines, so a rename cannot empty a row', async () => {
  const owned = ROWS.flatMap(({ name, owner }) => (owner ? [{ name, owner }] : []));
  assert.ok(owned.length > 0);
  await Promise.all(
    owned.map(async ({ name, owner }) => {
      const source = await readFile(new URL(`../../../${owner}`, import.meta.url), 'utf8');
      assert.ok(declares(source, name), `${owner} no longer defines ${name}`);
    }),
  );
});

test('a call, a comment or a longer identifier is not a declaration of a method', () => {
  const misleading = [
    'this.drawMaps(light);',
    '// drawMaps(light) {',
    '/* drawMaps = function () {} */',
    'redrawMaps(light) {}',
    'drawMapsNow(light) {}',
    'const shown = ok ? drawMaps(light) : other;',
    'const x = 1; // drawMaps(light) {',
    'const y = "drawMaps(light) {"; const z = `a drawMaps = function () {}`;',
    "const w = 'it\\'s drawMaps(light) {';",
    'const v = /["]/; const u = a / 2; /* x */ drawMaps(light);',
  ].join('\n');
  assert.equal(declares(misleading, 'drawMaps'), false);
  for (const declaration of [
    'drawMaps(light) {\n}',
    '  private drawMaps(light: Light, flag: (a: number) => void): void {\n}',
    'class X{constructor(){}drawMaps(e,t){return 1}}',
    'this.drawMaps = function (light) {};',
    'drawMaps = (light: Light): void => {};',
    'X.prototype.drawMaps=function(e){}',
    // What follows a regular expression after a keyword, and a template nested in a template, is still code.
    'function f(){return /["]/.test(a)}\ndrawMaps(light) {}',
    `const k = typeof /'/; const m = \`a \${\`b \${c}\`} d "\`;\ndrawMaps(light) {}`,
    'switch (a) { case /`/.test(b): break }\ndrawMaps(light) {}',
  ]) {
    assert.ok(declares(declaration, 'drawMaps'), declaration);
  }
});

test('a trace that carries scripts is checked against them, and one without is said to be unchecked', () => {
  /** @param {readonly TraceEvent[]} extra */
  const reportWith = (extra) =>
    reportTrace([drawn(0), drawn(FRAME_US), ...profile([['idle'], ['idle']], [0, FRAME_US]), ...extra]);
  const unchecked = reportWith([]);
  assert.equal(unchecked.rowsChecked, false);
  assert.ok(warnings(unchecked, undefined).some((line) => line.includes('not checked')));
  const mention = event('ScriptCatchup', 0, {
    args: { data: { scriptId: 1, url: 'https://game.example/a.js', sourceText: 'this.drawMaps(light);' } },
  });
  const checked = reportWith([mention]);
  assert.equal(checked.rowsChecked, true);
  assert.ok(checked.unknownRows.includes(ROWS.find(({ name }) => name === 'drawMaps')?.label ?? ''));
});

test('frames spent starting the profiler are left out of the report', () => {
  const report = reportTrace([
    event('CpuProfiler::StartProfiling', 0, { dur: FRAME_US / 2 }),
    drawn(0),
    drawn(FRAME_US),
    drawn(2 * FRAME_US),
    ...profile([['idle'], ['idle'], ['idle']], [0, FRAME_US, 2 * FRAME_US]),
  ]);
  assert.equal(report.frames, 2);
  assert.equal(report.framesPerSecond, 50);
});

test('a callback too short to draw is not a frame', () => {
  const report = reportTrace([
    drawn(0),
    event('FireAnimationFrame', FRAME_US / 2, { dur: 100 }),
    drawn(FRAME_US),
    ...profile([['idle'], ['idle']], [0, FRAME_US]),
  ]);
  assert.equal(report.frames, 2);
});

test('time goes to the sample that ran it even when samples are recorded out of order', () => {
  const times = [0, 4000, 8000, FRAME_US, FRAME_US + 4000];
  const stacks = [['drawMaps'], ['tickActive'], ['idle'], ['idle'], ['idle']];
  const frames = [drawn(0), drawn(FRAME_US)];
  const straight = reportTrace([...frames, ...profile(stacks, times)]);
  const shuffled = reportTrace([...frames, ...profile(stacks, times, [1, 0, 2, 4, 3])]);
  assert.equal(rowOf(straight, 'drawMaps'), 2);
  assert.equal(rowOf(straight, 'tickActive'), 2);
  assert.deepEqual(shuffled.rows, straight.rows);
});

test('a method counts under any minified owner, and draws split by whether a shadow map made them', () => {
  const report = reportTrace([
    drawn(0),
    drawn(FRAME_US),
    ...profile(
      [['Xy.renderBufferDirect'], ['drawMaps', 'Q.renderBufferDirect'], ['idle'], ['idle']],
      [0, 2000, 8000, FRAME_US],
    ),
  ]);
  /** @param {(row: typeof ROWS[number]) => boolean} pick */
  const ms = (pick) => report.rows.find(({ label }) => label === ROWS.find(pick)?.label)?.ms;
  assert.equal(
    ms((row) => row.notUnder === 'drawMaps'),
    1,
  );
  assert.equal(
    ms((row) => row.under === 'drawMaps'),
    3,
  );
});

test('a minified uniform setter is named by its WebGL call, time in its helpers included', () => {
  const report = reportTrace([
    drawn(0),
    drawn(FRAME_US),
    ...profile([['upload', 'q', 'uniform4fv'], ['upload', 'q', 'flat'], ['idle'], ['idle']], [0, 2000, 8000, FRAME_US]),
  ]);
  assert.deepEqual(report.uniformSetters, [{ label: 'uniform4fv', ms: 4 }]);
});

test('a row the traced build cannot have is reported as unknown, not as zero', () => {
  /** @type {EventData} */
  const script = { scriptId: 3, url: 'https://game.example/a.js' };
  const body = ROWS.filter(({ name }) => name !== 'drawMaps')
    .map(({ name }) => `${name}(a) {}`)
    .join(' ');
  const events = [
    drawn(0),
    drawn(FRAME_US),
    ...profile([['idle'], ['idle']], [0, FRAME_US]),
    event('ScriptCatchup', 0, { args: { data: script } }),
    event('LargeScriptCatchup', 0, { args: { data: { scriptId: 3, splitIndex: 1, sourceText: body.slice(5) } } }),
    event('LargeScriptCatchup', 0, { args: { data: { scriptId: 3, splitIndex: 0, sourceText: body.slice(0, 5) } } }),
  ];
  assert.equal(embeddedSources(events).get('https://game.example/a.js'), body);
  const report = reportTrace(events);
  const label = ROWS.find(({ name }) => name === 'drawMaps')?.label;
  assert.deepEqual(report.unknownRows, [label]);
  assert.equal(report.rows.find((row) => row.label === label)?.ms, null);
});

test('a trace without drawn frames or CPU samples is refused', () => {
  assert.throws(() => reportTrace([event('RunTask', 0)]));
  assert.throws(() => reportTrace([drawn(0), drawn(FRAME_US)]));
});

test('plain and gzipped traces read the same', () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ traceEvents: [drawn(0)] }));
  assert.deepEqual(parseTrace(gzipSync(bytes)), parseTrace(bytes));
  assert.throws(() => parseTrace(new TextEncoder().encode('{}')));
});

test('sample time outside the frame callbacks is not attributed to them', () => {
  // The sample at 8 ms runs until 20 ms, but the callback ends at 10 ms.
  const report = reportTrace([
    drawn(0),
    drawn(FRAME_US),
    ...profile([['idle'], ['idle'], ['idle'], ['idle']], [0, 8000, FRAME_US, FRAME_US + 8000]),
  ]);
  const idle = report.rows.find(({ label }) => label === 'in no row')?.ms ?? 0;
  // Frame one holds the sample's 8 ms and 2 ms, frame two holds 8 ms.
  assert.equal(idle, 9);
  assert.ok(idle <= report.callbackMs.mean, `${idle} ms attributed in a ${report.callbackMs.mean} ms callback`);
});

test('a profile counts only with positive time inside a callback, not at its edge or between callbacks', () => {
  const frames = [drawn(0), drawn(FRAME_US)];
  const touching = profile([['idle'], ['idle']], [-FRAME_US, 0], undefined, { id: 'touching' });
  const sampling = profile([['drawMaps'], ['drawMaps']], [0, FRAME_US], undefined, { id: 'sampling' });
  assert.equal(rowOf(reportTrace([...frames, ...touching, ...sampling]), 'drawMaps'), 5);
  const between = profile([['idle'], ['idle'], ['idle']], [11_000, 15_000, 19_000]);
  assert.throws(() => reportTrace([...frames, ...between]), NO_SAMPLES);
});

test('threads that cannot be told apart are refused, and a known frame id picks the page without thread names', () => {
  const second = (/** @type {number} */ pid, /** @type {number} */ tid) => [
    event('FireAnimationFrame', 0, { pid, tid, dur: 10_000 }),
    ...profile([['idle'], ['idle']], [0, FRAME_US], undefined, { id: `p${pid}-${tid}`, tid, pid }),
  ];
  const own = [drawn(0), drawn(FRAME_US), ...profile([['idle'], ['idle']], [0, FRAME_US])];
  assert.throws(() => reportTrace([...own, ...second(8, 1)]), UNRESOLVED);
  assert.throws(() => reportTrace([...own, ...second(PID, 2)]), UNRESOLVED);
  const primary = event('TracingStartedInBrowser', 0, {
    args: {
      data: { frames: [{ url: 'https://game.example/', frame: 'main', processId: PID, isInPrimaryMainFrame: true }] },
    },
  });
  const subframe = event('FireAnimationFrame', 0, { tid: 2, dur: 10_000, args: { data: { frame: 'sub' } } });
  const callback = event('FireAnimationFrame', 0, { dur: 10_000, args: { data: { frame: 'main' } } });
  const report = reportTrace([
    primary,
    subframe,
    callback,
    drawn(FRAME_US),
    ...profile([['idle'], ['idle']], [0, FRAME_US]),
    // The subframe's thread is profiled too, so only its frame id keeps it from being the page.
    ...profile([['drawMaps'], ['drawMaps']], [0, FRAME_US], undefined, { id: 'sub', tid: 2 }),
  ]);
  assert.equal(report.frames, 2);
  assert.equal(rowOf(report, 'drawMaps'), 0);
});

test('a page whose main thread drew nothing is refused rather than reported as its worker', () => {
  const named = event('thread_name', 0, { ph: 'M', args: { name: 'CrRendererMain' } });
  const worker = (/** @type {number} */ ts) => event('FireAnimationFrame', ts, { tid: 2, dur: 10_000 });
  assert.throws(
    () =>
      reportTrace([
        named,
        worker(0),
        worker(FRAME_US),
        ...profile([['drawMaps'], ['drawMaps']], [0, FRAME_US], undefined, { id: 'worker', tid: 2 }),
      ]),
    NO_MAIN_FRAMES,
  );
});

/** @param {readonly TraceEvent[]} events the primary page's, put among those of other threads and processes */
const amongOthers = (events) => [
  event('TracingStartedInBrowser', 0, {
    args: {
      data: { frames: [{ url: 'https://game.example/', frame: 'main', processId: PID, isInPrimaryMainFrame: true }] },
    },
  }),
  event('thread_name', 0, { ph: 'M', args: { name: 'CrRendererMain' } }),
  // A frame of another process, and a worker's profile with more samples than the page's own.
  event('FireAnimationFrame', 0, { pid: 8, dur: 10_000 }),
  event('FireAnimationFrame', 0, { tid: 2, dur: 10_000, args: { data: { frame: 'subframe' } } }),
  ...profile([['drawMaps'], ['drawMaps'], ['drawMaps'], ['drawMaps']], [0, 4000, 8000, 12_000], undefined, {
    id: 'worker',
    tid: 2,
  }),
  ...events,
];

test('the primary page main thread supplies the frames and the profile, whatever else is traced', () => {
  const report = reportTrace(amongOthers([drawn(0), drawn(FRAME_US), ...profile([['idle'], ['idle']], [0, FRAME_US])]));
  assert.equal(report.frames, 2);
  assert.equal(rowOf(report, 'drawMaps'), 0);
});

test('a profiler started on another thread does not discard the page frames', () => {
  const report = reportTrace([
    event('CpuProfiler::StartProfiling', 0, { tid: 2, dur: FRAME_US }),
    drawn(0),
    drawn(FRAME_US),
    ...profile([['idle'], ['idle']], [0, FRAME_US]),
  ]);
  assert.equal(report.frames, 2);
});

test('several profiles of the main thread, or none sampling the frames, are refused', () => {
  const frames = [drawn(FRAME_US), drawn(2 * FRAME_US)];
  const sampling = (/** @type {string} */ id) =>
    profile([['idle'], ['idle']], [FRAME_US, 2 * FRAME_US], undefined, { id });
  assert.throws(() => reportTrace([...frames, ...sampling('a'), ...sampling('b')]), SEVERAL);
  assert.throws(() => reportTrace([...frames, ...profile([['idle'], ['idle']], [0, 1000])]), NO_SAMPLES);
});

test('a phase window stops with its frames and counts from the profiler start-up', () => {
  const frames = [0, 1, 2, 3].map((index) => drawn(index * FRAME_US));
  // Frames 1 and 2 are chosen, so the window ends at 50 ms; a key at 45 ms is in it and one at 55 ms is not.
  const keys = [45_000, 55_000].map((ts) => event('EventDispatch', ts, { args: { data: { type: 'keydown' } } }));
  const report = reportTrace([...frames, ...keys, ...profile([['idle'], ['idle']], [0, 4 * FRAME_US])], {
    fromMs: 20,
    untilMs: 60,
  });
  assert.deepEqual(
    report.slices.map(({ fromMs, frames: count, keydowns }) => ({ fromMs, count, keydowns })),
    [{ fromMs: 20, count: 2, keydowns: 1 }],
  );
});

test('a cost a report cannot know shows as unavailable in both columns, and a baseline-only label stays', () => {
  const profileReport = reportTrace([drawn(0), drawn(FRAME_US), ...profile([['idle'], ['idle']], [0, FRAME_US])]);
  const label = ROWS[0]?.label ?? '';
  const unknown = {
    ...profileReport,
    rows: profileReport.rows.map((row) => (row.label === label ? { ...row, ms: null } : row)),
    unknownRows: [label],
  };
  const before = { ...profileReport, uniformSetters: [{ label: 'uniform4fv', ms: 3 }] };
  const shown = reportLines(unknown, before);
  const unknownLine = shown.find((line) => line.endsWith(`  ${label}`)) ?? '';
  assert.equal(unknownLine.trim().split(SPACES)[0], '-');
  assert.ok(shown.some((line) => line.endsWith('  uniform4fv') && line.includes('3.0')));
  assert.ok(warnings(profileReport, unknown).some((line) => line.includes('baseline build')));
});

test('scripts that share a file name are written under different names, found again by URL', () => {
  const sources = new Map([
    ['https://a.example/index.js', 'a'],
    ['https://b.example/index.js', 'b'],
    ['https://a.example/ui.js', 'c'],
  ]);
  const names = sourceFileNames(sources);
  assert.equal(new Set(names.values()).size, sources.size);
  assert.equal(names.get('https://a.example/ui.js'), 'ui.js');
  assert.deepEqual(sourceFileNames(new Map([...sources].reverse())), names);
});

test('an ancestor named by a row must be above its method, not merely on the same stack', () => {
  const report = reportTrace([
    drawn(0),
    drawn(FRAME_US),
    // A draw that a shadow map's own work runs below is not inside the shadow map.
    ...profile([['renderBufferDirect', 'drawMaps'], ['idle'], ['idle']], [0, 8000, FRAME_US]),
  ]);
  const ms = (/** @type {(row: typeof ROWS[number]) => boolean} */ pick) =>
    report.rows.find(({ label }) => label === ROWS.find(pick)?.label)?.ms;
  assert.equal(
    ms((row) => row.name === 'renderBufferDirect' && row.under === 'drawMaps'),
    0,
  );
  assert.equal(
    ms((row) => row.notUnder === 'drawMaps'),
    4,
  );
});

test('a baseline recorded without scripts is flagged even when the traced build was checked', () => {
  const base = reportTrace([drawn(0), drawn(FRAME_US), ...profile([['idle'], ['idle']], [0, FRAME_US])]);
  const checked = { ...base, rowsChecked: true };
  const unchecked = { ...base, rowsChecked: false };
  assert.ok(warnings(checked, unchecked).some((line) => line.includes('baseline trace carries no scripts')));
  assert.equal(warnings(checked, checked).length, 0);
});

test('no script takes the manifest name or the name another script was given', () => {
  const twins = ['https://a.example/index.js', 'https://b.example/index.js'];
  const hashed = [...sourceFileNames(new Map(twins.map((url) => [url, '']))).values()];
  const urls = [...twins, 'https://c.example/urls.json', ...hashed.map((name) => `https://d.example/${name}`)];
  const names = sourceFileNames(new Map(urls.map((url) => [url, ''])));
  assert.equal(new Set(names.values()).size, urls.length);
  assert.ok(![...names.values()].includes(SOURCES_MANIFEST));
  for (const name of hashed) {
    assert.equal(names.get(`https://d.example/${name}`), name);
  }
});

test('naming terminates when every hash prefix of a script is already a file name', () => {
  const twins = ['https://a.example/index.js', 'https://b.example/index.js'];
  const prefixes = twins.flatMap((url) => {
    const digest = createHash('sha256').update(url).digest('hex');
    return Array.from({ length: digest.length - 7 }, (_, extra) => `${digest.slice(0, 8 + extra)}-index.js`);
  });
  const urls = [...twins, ...prefixes.map((name) => `https://c.example/${name}`)];
  const names = sourceFileNames(new Map(urls.map((url) => [url, ''])));
  assert.equal(new Set(names.values()).size, urls.length);
  for (const name of prefixes) {
    assert.equal(names.get(`https://c.example/${name}`), name);
  }
});
