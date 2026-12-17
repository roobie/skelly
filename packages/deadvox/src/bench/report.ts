import type { BenchRecord, RunResult, ShamblerRunResult } from './plan.ts';

const MIB = 1024 * 1024;
const f = (n: number, digits = 1): string => (Number.isFinite(n) ? n.toFixed(digits) : '–');
const pct = (fraction: number): string => (Number.isFinite(fraction) ? `${Math.round(fraction * 100)}%` : '–');
const mib = (bytes: number): string => f(bytes / MIB);

/** @internal Exported for tests. */
export const SHAMBLER_HEADERS = [
  'N',
  'Active / background',
  'Seed',
  'Actors',
  'Frame ms p50 / p95 / slow fraction',
  'Active tick CPU ms p50 / p95',
  'Background tick CPU ms p50 / p95',
  'Actor sync CPU ms p50 / p95',
  'Render-submit ms p50 / p95',
  'Draws / k tris',
  'Holes max / fraction',
  'Interrupted',
] as const;

/** @internal Exported for tests. */
export const HEADERS = [
  'Block',
  'Radius',
  'Render scale',
  'Scene target px',
  'Buffer px / ratio / device ratio',
  'Load s',
  'Chunks',
  'MiB held / if full / palette',
  'Mesh ms p50 / p95',
  'Tris per chunk p50',
  'Look fps / p95 ms / slow',
  'Draws / k tris',
  'Jog p95 ms / slow / holes',
  'Sprint p95 ms / slow / holes',
  'Work ms p95 look / jog / sprint',
  'Render ms p50 / p95',
  'Slopes',
  'Terrain k tris',
] as const;

/** @internal Exported for tests. */
export const shamblerResultRow = (r: ShamblerRunResult): string[] => [
  String(r.n),
  r.active === undefined || r.background === undefined ? '–' : `${r.active} / ${r.background}`,
  String(r.seed),
  r.actors,
  `${f(r.frame.msMedian)} / ${f(r.frame.msP95)} / ${pct(r.frame.slowFraction)}`,
  `${f(r.actorTick.median)} / ${f(r.actorTick.p95)}`,
  r.backgroundTick ? `${f(r.backgroundTick.median)} / ${f(r.backgroundTick.p95)}` : '–',
  `${f(r.actorSync.median)} / ${f(r.actorSync.p95)}`,
  `${f(r.renderSubmit.median)} / ${f(r.renderSubmit.p95)}`,
  `${f(r.draws, 0)} / ${f(r.triangles / 1000, 0)}`,
  `${r.holesMax} / ${pct(r.holeFraction)}`,
  r.interrupted ? 'yes' : 'no',
];

/** @internal Exported for tests. */
export const shamblerSummary = (runs: readonly ShamblerRunResult[]): string =>
  runs
    .map(
      (r) =>
        `N=${r.n} active/background=${r.active ?? '–'}/${r.background ?? '–'} seed=${r.seed} actors=${r.actors}: frame ${f(r.frame.msMedian)}/${f(r.frame.msP95)} ms p50/p95, ${pct(r.frame.slowFraction)} >18 ms; active tick ${f(r.actorTick.median)}/${f(r.actorTick.p95)} ms p50/p95; background tick ${r.backgroundTick ? `${f(r.backgroundTick.median)}/${f(r.backgroundTick.p95)}` : '–'} ms p50/p95; actor sync ${f(r.actorSync.median)}/${f(r.actorSync.p95)} ms p50/p95; render-submit ${f(r.renderSubmit.median)}/${f(r.renderSubmit.p95)} ms p50/p95; holes ${r.holesMax} max (${pct(r.holeFraction)} frames)${r.interrupted ? ' [INTERRUPTED]' : ''}`,
    )
    .join(' | ');

const size = ({ width, height }: { width: number; height: number }): string => `${width}×${height}`;

/** @internal Exported for tests. */
export const resultRow = (r: RunResult): string[] => [
  `${r.blockSize} m`,
  `${r.radiusM} m`,
  r.renderScale === undefined ? '–' : String(r.renderScale),
  r.resolution.target ? size(r.resolution.target) : '–',
  `${size(r.resolution.buffer)} / ${r.resolution.rendererRatio} / ${r.resolution.devicePixelRatio}${r.resolution.changed ? ' ⚠ resized' : ''}`,
  `${f(r.load.realSeconds)}${r.load.timedOut ? ' (timed out)' : ''}`,
  String(r.memory.chunks),
  `${mib(r.memory.bytesStored)} / ${mib(r.memory.bytesFull)} / ${mib(r.memory.bytesPalette)}`,
  `${f(r.meshMs.median)} / ${f(r.meshMs.p95)}`,
  f(r.meshTriangles.median, 0),
  `${f(r.look.fpsMean, 0)} / ${f(r.look.msP95)} / ${pct(r.look.slowFraction)}`,
  `${f(r.look.drawCalls, 0)} / ${f(r.look.triangles / 1000, 0)}`,
  `${f(r.jog.msP95)} / ${pct(r.jog.slowFraction)} / ${r.jog.holesMax}`,
  `${f(r.sprint.msP95)} / ${pct(r.sprint.slowFraction)} / ${r.sprint.holesMax}${r.interrupted ? ' ⚠' : ''}`,
  `${f(r.look.work.p95)} / ${f(r.jog.work.p95)} / ${f(r.sprint.work.p95)}`,
  `${f(r.render.median)} / ${f(r.render.p95)}`,
  r.ramps ? 'on' : 'off',
  f(r.terrainTriangles / 1000, 0),
];

const markdownLines = (headers: readonly string[], rows: readonly (readonly string[])[]): string[] => {
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
  return [line(headers), line(headers.map(() => '---')), ...rows.map(line)];
};

/** @internal Exported for tests. */
export const markdownTable = (record: BenchRecord): string =>
  markdownLines(HEADERS, record.runs.map(resultRow)).join('\n');

/** One plan config measured with slopes off and with slopes on. */
interface RampCost {
  readonly off: RunResult;
  readonly on: RunResult;
}

/**
 * Each slopes-off run with the slopes-on run of its block size, radius and render scale; a config measured only one way has no
 * cost to show.
 * @internal Exported for tests.
 */
export const rampCosts = (runs: readonly RunResult[]): RampCost[] =>
  runs
    .filter((off) => !off.ramps)
    .flatMap((off) => {
      const on = runs.find(
        (run) =>
          run.ramps &&
          run.blockSize === off.blockSize &&
          run.radiusM === off.radiusM &&
          run.renderScale === off.renderScale,
      );
      return on ? [{ off, on }] : [];
    });

/** @internal Exported for tests. */
export const RAMP_COST_HEADERS = ['Measure', 'Slopes off', 'Slopes on', 'Change'] as const;

const signed = (n: number): string => (Number.isFinite(n) ? `${n > 0 ? '+' : ''}${n.toFixed(1)}` : '–');

/** A count or a time, whose change reads as a share of the slopes-off value. */
const amount = (label: string, value: (run: RunResult) => number, digits = 1) => ({
  label,
  cells: ({ off, on }: RampCost): string[] => [
    f(value(off), digits),
    f(value(on), digits),
    `${signed((100 * (value(on) - value(off))) / value(off))}%`,
  ],
});

/**
 * A share of frames, whose change reads in percentage points: the acceptance bar is itself a share, and a share of
 * a share would hide how near it a run is.
 */
const share = (label: string, value: (run: RunResult) => number) => ({
  label,
  cells: ({ off, on }: RampCost): string[] => [
    `${f(100 * value(off))}%`,
    `${f(100 * value(on))}%`,
    `${signed(100 * (value(on) - value(off)))} points`,
  ],
});

const PHASES = [
  ['Look', 'look'],
  ['Jog', 'jog'],
  ['Sprint', 'sprint'],
] as const;

const RAMP_COST_MEASURES = [
  amount('Terrain k tris', (run) => run.terrainTriangles / 1000, 0),
  amount('Look drawn k tris', (run) => run.look.triangles / 1000, 0),
  amount('Mesh ms p50', (run) => run.meshMs.median),
  amount('Mesh ms p95', (run) => run.meshMs.p95),
  ...PHASES.flatMap(([label, phase]) => [
    amount(`${label} frame ms p95`, (run) => run[phase].msP95),
    share(`${label} frames over 18 ms`, (run) => run[phase].slowFraction),
    amount(`${label} work ms p95`, (run) => run[phase].work.p95),
  ]),
  amount('Render ms p95', (run) => run.render.p95),
];

/** @internal Exported for tests. */
export const rampCostRows = (cost: RampCost): string[][] =>
  RAMP_COST_MEASURES.map(({ label, cells }) => [label, ...cells(cost)]);

/** A run that was hidden or stopped loading early measured other terrain than its pair, so their difference is no cost. */
const incomparable = (run: RunResult): boolean => run.interrupted || run.load.timedOut || run.resolution.changed;

const sameResolution = (a: RunResult, b: RunResult): boolean => {
  const { changed: _a, ...left } = a.resolution;
  const { changed: _b, ...right } = b.resolution;
  return JSON.stringify(left) === JSON.stringify(right);
};

const rampCostTitle = ({ off, on }: RampCost): string =>
  `Slope cost: ${off.blockSize} m blocks, ${off.radiusM} m radius${off.renderScale === undefined ? '' : `, render scale ${off.renderScale}`}${incomparable(off) || incomparable(on) || !sameResolution(off, on) ? ' ⚠ not comparable: a run timed out loading, its tab was hidden or its resolution changed' : ''}`;

const rampCostMarkdown = (runs: readonly RunResult[]): string[] =>
  rampCosts(runs).flatMap((cost) => [
    '',
    rampCostTitle(cost),
    '',
    ...markdownLines(RAMP_COST_HEADERS, rampCostRows(cost)),
  ]);

const environmentLines = (record: BenchRecord): string[] => {
  const { env } = record;
  const workload = [
    `Site: ${record.site}`,
    ...(record.forest ? [`Forest workload: ${JSON.stringify(record.forest)}`] : []),
    ...(record.lightWorkload ? [`Light workload: ${JSON.stringify(record.lightWorkload)}`] : []),
  ];
  if (!env) {
    return ['Environment: not recorded', ...workload];
  }
  return [
    ...(record.post
      ? ['Rendering: with post-processing and shadows (the default look), adaptive render scaling off']
      : []),
    `GPU: ${env.gpu}`,
    `CPU threads: ${env.cores}${env.deviceMemory === undefined ? '' : `, memory ≥ ${env.deviceMemory} GiB`}`,
    `Canvas: ${env.canvas} at pixel ratio ${env.pixelRatio}`,
    `Browser: ${env.userAgent}`,
    `Run: ${record.startedAt}${record.quick ? ' (quick mode: not valid results)' : ''}`,
    ...workload,
    `Time: ${record.time}`,
  ];
};

/**
 * What the render column times, since it is not the GPU's own time.
 * @internal Exported for tests.
 */
export const RENDER_COLUMN_NOTE =
  'Render ms times the whole call: CPU submission, with post-processing the full-resolution output pass, and a one-pixel readback that waits for the GPU. It is not isolated GPU time.';

/** @internal Exported for tests. */
export const markdownReport = (record: BenchRecord): string => {
  if (record.shamblers?.length) {
    const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
    const table = [
      line(SHAMBLER_HEADERS),
      line(SHAMBLER_HEADERS.map(() => '---')),
      ...record.shamblers.map((r) => line(shamblerResultRow(r))),
    ].join('\n');
    return [
      table,
      '',
      `Shambler summary: ${shamblerSummary(record.shamblers)}`,
      '',
      ...environmentLines(record).map((l) => `- ${l}`),
    ].join('\n');
  }
  return [
    markdownTable(record),
    ...rampCostMarkdown(record.runs),
    '',
    `- ${RENDER_COLUMN_NOTE}`,
    ...environmentLines(record).map((l) => `- ${l}`),
  ].join('\n');
};

const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
};

const copyButton = (label: string, text: string, status: HTMLElement): HTMLButtonElement => {
  const button = element('button', label);
  button.type = 'button';
  button.addEventListener('click', () => {
    navigator.clipboard.writeText(text).then(
      () => {
        status.textContent = `${label}: copied.`;
      },
      () => {
        status.textContent = 'Copying was blocked; select the text below instead.';
      },
    );
  });
  return button;
};

const showShamblerReport = (card: HTMLElement, record: BenchRecord, againHref: string): void => {
  const results = record.shamblers!;
  const table = element('table');
  const head = table.createTHead().insertRow();
  for (const h of SHAMBLER_HEADERS) {
    head.append(element('th', h));
  }
  const body = table.createTBody();
  for (const result of results) {
    const row = body.insertRow();
    for (const cell of shamblerResultRow(result)) {
      row.insertCell().textContent = cell;
    }
  }
  const markdown = markdownReport(record);
  const summaryText = shamblerSummary(results);
  const status = element('p');
  status.className = 'status';
  const text = element('textarea');
  text.readOnly = true;
  text.value = markdown;
  const again = element('a', 'Run shambler benchmark again');
  again.href = againHref;
  const play = element('a', 'Play');
  play.href = './';
  const env = element('ul');
  for (const line of environmentLines(record)) {
    env.append(element('li', line));
  }
  const buttons = element('div');
  buttons.className = 'buttons';
  buttons.append(
    copyButton('Copy summary', summaryText, status),
    copyButton('Copy Markdown', markdown, status),
    copyButton('Copy JSON', JSON.stringify(record, null, 2), status),
    again,
    play,
  );
  card.replaceChildren(
    element('h1', 'Shambler benchmark results'),
    element(
      'p',
      'Frame times are wall-clock intervals; slow frames are over 18 ms. ActorSystem tick and render-submit are CPU timings. Holes are nearby unmeshed columns.',
    ),
    table,
    element('h2', 'One-line summary'),
    element('pre', summaryText),
    env,
    buttons,
    status,
    text,
  );
};

const tableOf = (headers: readonly string[], rows: readonly (readonly string[])[]): HTMLTableElement => {
  const table = element('table');
  const head = table.createTHead().insertRow();
  for (const h of headers) {
    head.append(element('th', h));
  }
  const body = table.createTBody();
  for (const cells of rows) {
    const row = body.insertRow();
    for (const cell of cells) {
      row.insertCell().textContent = cell;
    }
  }
  return table;
};

const showWorldReport = (
  card: HTMLElement,
  record: BenchRecord,
  again: { readonly world: string; readonly rampCost: string },
): void => {
  const table = tableOf(HEADERS, record.runs.map(resultRow));
  const costs = rampCosts(record.runs);
  const markdown = markdownReport(record);
  const status = element('p');
  status.className = 'status';
  const text = element('textarea');
  text.readOnly = true;
  text.value = markdown;
  const rerun = element('a', 'Run again');
  rerun.href = costs.length > 0 ? again.rampCost : again.world;
  const play = element('a', 'Play');
  play.href = './';
  const env = element('ul');
  for (const line of environmentLines(record)) {
    env.append(element('li', line));
  }
  const buttons = element('div');
  buttons.className = 'buttons';
  buttons.append(
    copyButton('Copy Markdown', markdown, status),
    copyButton('Copy JSON', JSON.stringify(record, null, 2), status),
    rerun,
    play,
  );
  card.replaceChildren(
    element('h1', 'Benchmark results'),
    element(
      'p',
      `Paste the Markdown back. "Slow" is the share of frames over 18 ms; "holes" is the most nearby columns still unmeshed at once; "work" is CPU time per frame (streaming, simulation, submitting the render), out of the 16.7 ms a 60 fps frame has; "render" is the render call plus waiting for the GPU to draw it and a "render scale" is the share of the display's resolution the scene is drawn at before it is upscaled; "terrain tris" counts all the terrain held once the view radius had loaded, in and out of view. ${RENDER_COLUMN_NOTE}`,
    ),
    table,
    ...costs.flatMap((cost) => [element('h2', rampCostTitle(cost)), tableOf(RAMP_COST_HEADERS, rampCostRows(cost))]),
    env,
    buttons,
    status,
    text,
  );
};

/** The report page; `again` holds each benchmark's rerun link, which keeps that benchmark's own workload. */
export const showReport = (
  card: HTMLElement,
  record: BenchRecord | undefined,
  again: { readonly world: string; readonly rampCost: string; readonly shamblers: string },
): void => {
  card.classList.add('report');
  if (!record || (record.runs.length === 0 && !record.shamblers?.length)) {
    card.replaceChildren(element('h1', 'No benchmark results'), element('p', 'Run the benchmark first.'));
  } else if (record.shamblers?.length) {
    showShamblerReport(card, record, again.shamblers);
  } else {
    showWorldReport(card, record, again);
  }
};
