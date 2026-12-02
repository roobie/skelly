import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { embeddedSources, parseTrace, ROWS, reportTrace } from './trace-profile.mjs';

/**
 * @import { EventData, TraceEvent } from './trace-profile.mjs'
 */

const PID = 7;
const FRAME_US = 20_000;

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
 */
function profile(stacks, times, order = times.map((_, index) => index)) {
  /** @type {{ id: number; parent?: number; callFrame: { functionName: string; url: string } }[]} */
  const nodes = [{ id: 1, callFrame: { functionName: '(root)', url: '' } }];
  const leaves = stacks.map((stack) => {
    let parent = 1;
    for (const functionName of stack) {
      const id = nodes.length + 1;
      nodes.push({ id, parent, callFrame: { functionName, url: functionName } });
      parent = id;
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
    event('Profile', 0, { ph: 'P', id: 'p', args: { data: { startTime: 0 } } }),
    event('ProfileChunk', 1, {
      ph: 'P',
      id: 'p',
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
      const defines = [`${name}(`, `${name} =`, `${name}: (`].some((form) => source.includes(form));
      assert.ok(defines, `${owner} no longer defines ${name}`);
    }),
  );
});

test('frames spent starting the profiler are left out of the report', () => {
  const report = reportTrace([
    event('CpuProfiler::StartProfiling', 0, { dur: FRAME_US / 2 }),
    drawn(0),
    drawn(FRAME_US),
    drawn(2 * FRAME_US),
    ...profile([['idle'], ['idle']], [0, FRAME_US]),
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
    .map(({ name }) => name)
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
  assert.deepEqual(reportTrace(events).unknownRows, [ROWS.find(({ name }) => name === 'drawMaps')?.label]);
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
