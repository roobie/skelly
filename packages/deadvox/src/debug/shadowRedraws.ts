import type { StartDef } from '@skelly/engine/content';
import type { SunShadowTuning } from '@skelly/engine/look';
import type { RealTimestamp } from '@skelly/engine/sim';
import type { MeshSource, Vec3 } from '@skelly/engine/world';
import type { Engine } from '@skelly/presentation/play';
import {
  type MeshChange,
  SUN_CASTER_CLASSES,
  type SunShadowDecision,
  type SunShadowDraw,
} from '@skelly/presentation/render';
import { html, type TemplateResult } from 'lit-html';

const PHASES = ['still', 'walking', 'paused'] as const;
type ShadowPhase = (typeof PHASES)[number];

/** Every condition that can make a lit sun's map due, read apart from the others. */
const REASONS = {
  stale: ({ stale }) => stale,
  position: ({ box }) => box?.position.changed ?? false,
  direction: ({ box }) => box?.direction.changed ?? false,
  mesh: ({ mesh }) => mesh.due,
  idle: ({ idle }) => idle.due,
  mapMissing: ({ mapMissing }) => mapMissing,
} as const satisfies Record<string, (decision: SunShadowDecision) => boolean>;
type Reason = keyof typeof REASONS;
type CasterClass = keyof typeof SUN_CASTER_CLASSES;

/** `MeshChange` with its box copied, since the meshes reuse the live one. */
interface RecordedMeshChange extends Omit<MeshChange, 'chunk'> {
  readonly chunk?: { readonly key: string; readonly min: Vec3; readonly max: Vec3 };
}

type FixtureMeasurementPlan = NonNullable<StartDef['fixtureShadowMeasurement']>;
interface MeasurementLabel {
  readonly pose: string;
  readonly crowd: FixtureMeasurementPlan['poses'][number]['crowd'];
  readonly fixtures: boolean;
}

interface PointLightRow {
  readonly liveFixtureLights: number;
  readonly liveFixtureCapsules: number;
  readonly capsuleCpuRealMs: number;
  readonly fixtures: boolean;
  readonly capsules: readonly number[];
  readonly redraws: readonly number[];
  readonly redrawCount: number;
  readonly items: readonly {
    readonly carried: boolean;
    readonly intensity: number;
    readonly position: readonly number[];
  }[];
  readonly faces: number;
  readonly cpuRealMs: number;
  /** Latest completed asynchronous query, not a blocking measurement of this row. */
  readonly gpuFrameRealMs: number | null;
}

interface FrameRow {
  readonly measurement: MeasurementLabel | null;
  readonly pointLights: PointLightRow | null;
  readonly frame: number;
  readonly measureScratch: boolean;
  /** Null on the first recorded frame, which has none before it. */
  readonly elapsedRealMs: number | null;
  readonly phase: ShadowPhase | null;
  readonly paused: boolean;
  readonly simSpeed: number;
  /** Null when the frame drew without asking the shadows for a decision. */
  readonly decision: SunShadowDecision | null;
  readonly drew: boolean;
  readonly draws: readonly SunShadowDraw[];
  readonly meshChanges: readonly RecordedMeshChange[];
}

interface ShadowRedrawCounts {
  readonly frames: number;
  readonly due: number;
  /** Frames whose box was not placed, so no reason is judged. */
  readonly lightOff: number;
  readonly reasons: Readonly<Record<Reason, number>>;
  readonly draws: Readonly<Record<SunShadowDraw['kind'], number>>;
  readonly refreshCpuRealMs: { readonly total: number; readonly mean: number | null };
  readonly scratchCpuRealMs: Readonly<
    Record<CasterClass, { readonly samples: number; readonly total: number; readonly mean: number | null }>
  >;
  readonly meshOperations: Readonly<Partial<Record<MeshChange['operation'], number>>>;
  readonly meshSources: Readonly<Partial<Record<MeshSource, number>>>;
}

interface ShadowRedrawHooks {
  readonly engine: Pick<Engine, 'shadows' | 'meshes'> & {
    readonly config: Pick<Engine['config'], 'debug' | 'startId' | 'seed'>;
  };
  readonly sim: { readonly paused: boolean; readonly compression: { readonly c: number } };
  readonly tuning: Pick<SunShadowTuning, 'redraw' | 'redrawTrace'>;
  readonly pointLights?: () => PointLightRow;
}

const increment = <K extends string>(counts: Partial<Record<K, number>>, key: K): void => {
  counts[key] = (counts[key] ?? 0) + 1;
};

/** Counts over `rows`, an operation or source appearing once it has happened. */
const countRows = (rows: readonly FrameRow[]): ShadowRedrawCounts => {
  const judged = rows.flatMap(({ decision }) => (decision?.box ? [decision] : []));
  const draws = rows.flatMap((row) => row.draws);
  const refreshTimes = draws.filter(({ kind }) => kind === 'refresh').map(({ cpuRealMs }) => cpuRealMs);
  const totalCpuRealMs = refreshTimes.reduce((sum, time) => sum + time, 0);
  const changes = rows.flatMap((row) => row.meshChanges);
  const meshOperations: Partial<Record<MeshChange['operation'], number>> = {};
  const meshSources: Partial<Record<MeshSource, number>> = {};
  for (const { operation, sources } of changes) {
    increment(meshOperations, operation);
    for (const source of sources) {
      increment(meshSources, source);
    }
  }
  const holding = (reason: Reason): number => judged.filter((decision) => REASONS[reason](decision)).length;
  return {
    frames: rows.length,
    due: judged.filter(({ due }) => due).length,
    lightOff: rows.filter(({ decision }) => decision && !decision.box).length,
    reasons: {
      stale: holding('stale'),
      position: holding('position'),
      direction: holding('direction'),
      mesh: holding('mesh'),
      idle: holding('idle'),
      mapMissing: holding('mapMissing'),
    },
    draws: {
      allocation: draws.filter(({ kind }) => kind === 'allocation').length,
      refresh: draws.filter(({ kind }) => kind === 'refresh').length,
    },
    refreshCpuRealMs: {
      total: totalCpuRealMs,
      mean: refreshTimes.length > 0 ? totalCpuRealMs / refreshTimes.length : null,
    },
    scratchCpuRealMs: Object.fromEntries(
      (Object.keys(SUN_CASTER_CLASSES) as CasterClass[]).map((kind) => {
        const times = draws.flatMap((draw) => {
          const time = draw.scratchCpuRealMs?.[kind];
          return time === undefined ? [] : [time];
        });
        const total = times.reduce((sum, time) => sum + time, 0);
        return [kind, { samples: times.length, total, mean: times.length > 0 ? total / times.length : null }];
      }),
    ) as ShadowRedrawCounts['scratchCpuRealMs'],
    meshOperations,
    meshSources,
  };
};

const distribution = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return {
    samples: sorted.length,
    median: sorted.length > 0 ? (sorted[middle]! + sorted[Math.floor((sorted.length - 1) / 2)]!) / 2 : null,
    p95: sorted.length > 0 ? sorted[Math.ceil(sorted.length * 0.95) - 1]! : null,
  };
};

const measurementSummary = (rows: readonly FrameRow[]) => {
  const groups = new Map<string, FrameRow[]>();
  for (const row of rows) {
    if (!row.measurement) {
      continue;
    }
    const key = JSON.stringify(row.measurement);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => ({
    ...group[0]!.measurement!,
    frames: group.length,
    frameRealMs: distribution(group.flatMap((row) => (row.elapsedRealMs === null ? [] : [row.elapsedRealMs]))),
    cpuRealMs: distribution(group.flatMap((row) => (row.pointLights ? [row.pointLights.cpuRealMs] : []))),
    capsuleCpuRealMs: distribution(group.flatMap((row) => (row.pointLights ? [row.pointLights.capsuleCpuRealMs] : []))),
    gpuFrameRealMs: distribution(
      group.flatMap((row) =>
        row.pointLights && row.pointLights.gpuFrameRealMs !== null ? [row.pointLights.gpuFrameRealMs] : [],
      ),
    ),
    liveFixtureLights: distribution(
      group.flatMap((row) => (row.pointLights ? [row.pointLights.liveFixtureLights] : [])),
    ),
    liveFixtureCapsules: distribution(
      group.flatMap((row) => (row.pointLights ? [row.pointLights.liveFixtureCapsules] : [])),
    ),
  }));
};

/** Keeps one row per drawn frame: why the sun's shadow map was due, what was drawn, and what changed the meshes. */
export class ShadowRedrawRecorder {
  measureScratch = false;

  toggleScratch(): void {
    this.measureScratch = !this.measureScratch;
  }

  private readonly hooks: ShadowRedrawHooks;
  private readonly rows: FrameRow[] = [];
  private frame = 0;
  private lastDrawnAt: RealTimestamp | undefined;
  private markedPhase: ShadowPhase | undefined;
  private readonly marks: { frame: number; phase: ShadowPhase }[] = [];
  private decision: SunShadowDecision | undefined;
  private draws: SunShadowDraw[] = [];
  private meshChanges: RecordedMeshChange[] = [];
  private measurementPlan: FixtureMeasurementPlan | undefined;
  private measurementRun:
    | {
        cases: { pose: FixtureMeasurementPlan['poses'][number]; fixtures: boolean }[];
        index: number;
        drawn: number;
        prepare: (pose: FixtureMeasurementPlan['poses'][number], fixtures: boolean) => void;
        finished: () => void;
      }
    | undefined;

  get measuringFixtures(): boolean {
    return this.measurementRun !== undefined;
  }

  startFixtureMeasurement(
    plan: FixtureMeasurementPlan,
    prepare: (pose: FixtureMeasurementPlan['poses'][number], fixtures: boolean) => void,
    finished: () => void,
  ): boolean {
    if (this.measurementRun) {
      return false;
    }
    const cases = plan.poses.flatMap((pose) => [false, true].map((fixtures) => ({ pose, fixtures })));
    if ((plan.warmupFrames + plan.sampleFrames) * cases.length > this.hooks.tuning.redrawTrace.rowCap) {
      throw new RangeError('Fixture measurement exceeds shadow recording ring capacity');
    }
    this.rows.length = 0;
    this.marks.length = 0;
    this.frame = 0;
    this.lastDrawnAt = undefined;
    this.markedPhase = undefined;
    this.measurementPlan = plan;
    this.measurementRun = { cases, index: 0, drawn: 0, prepare, finished };
    try {
      prepare(cases[0]!.pose, cases[0]!.fixtures);
    } catch (error) {
      this.measurementRun = undefined;
      this.measurementPlan = undefined;
      throw error;
    }
    return true;
  }

  constructor(hooks: ShadowRedrawHooks) {
    this.hooks = hooks;
  }

  get phase(): ShadowPhase | undefined {
    return this.markedPhase;
  }

  /** Starts the next phase, which the next drawn frame is the first of. */
  cyclePhase(): void {
    const next = this.markedPhase === undefined ? 0 : (PHASES.indexOf(this.markedPhase) + 1) % PHASES.length;
    const phase = PHASES[next]!;
    this.markedPhase = phase;
    this.marks.push({ frame: this.frame, phase });
  }

  readonly decided = (decision: SunShadowDecision): void => {
    this.decision = decision;
  };

  readonly drew = (draw: SunShadowDraw): void => {
    this.draws.push(draw);
  };

  readonly meshChanged = ({ chunk, ...change }: MeshChange): void => {
    this.meshChanges.push({
      ...change,
      ...(chunk ? { chunk: { key: chunk.key, min: chunk.box.min.toArray(), max: chunk.box.max.toArray() } } : {}),
    });
  };

  frameDrawn(now: RealTimestamp): void {
    const { sim, tuning } = this.hooks;
    const run = this.measurementRun;
    const current = run?.cases[run.index];
    this.rows[this.frame % tuning.redrawTrace.rowCap] = {
      measurement:
        current && run!.drawn >= this.measurementPlan!.warmupFrames
          ? { pose: current.pose.id, crowd: current.pose.crowd, fixtures: current.fixtures }
          : null,
      frame: this.frame,
      measureScratch: this.measureScratch,
      pointLights: this.hooks.pointLights?.() ?? null,
      elapsedRealMs: this.lastDrawnAt === undefined ? null : now - this.lastDrawnAt,
      phase: this.markedPhase ?? null,
      paused: sim.paused,
      simSpeed: sim.compression.c,
      decision: this.decision ?? null,
      drew: this.draws.length > 0,
      draws: this.draws,
      meshChanges: this.meshChanges,
    };
    this.frame += 1;
    this.lastDrawnAt = now;
    this.decision = undefined;
    this.draws = [];
    this.meshChanges = [];
    if (run) {
      run.drawn += 1;
      if (run.drawn === this.measurementPlan!.warmupFrames + this.measurementPlan!.sampleFrames) {
        run.index += 1;
        run.drawn = 0;
        const next = run.cases[run.index];
        try {
          if (next) {
            run.prepare(next.pose, next.fixtures);
          } else {
            this.measurementRun = undefined;
            // The completion callback exports the measured rows before ordinary recording resumes.
            run.finished();
            this.measurementPlan = undefined;
          }
        } catch (error) {
          this.measurementRun = undefined;
          this.measurementPlan = undefined;
          throw error;
        }
      }
    }
  }

  /** The last `count` rows still held, oldest first. */
  private lastRows(count: number): FrameRow[] {
    const held = Math.min(count, this.rows.length);
    return Array.from(
      { length: held },
      (_, index) => this.rows[(this.frame - held + index) % this.hooks.tuning.redrawTrace.rowCap]!,
    );
  }

  counts(): ShadowRedrawCounts {
    return countRows(this.lastRows(this.hooks.tuning.redrawTrace.windowFrames));
  }

  export({ build, url }: { build: string; url: string }) {
    const { engine, sim, tuning } = this.hooks;
    const held = this.lastRows(this.rows.length);
    const rows = this.measurementPlan ? held.filter((row) => row.measurement !== null) : held;
    return {
      fixtureMeasurement: this.measurementPlan
        ? {
            plan: this.measurementPlan,
            complete: !this.measuringFixtures,
            expectedSamples: this.measurementPlan.sampleFrames * this.measurementPlan.poses.length * 2,
            retainedSamples: rows.length,
            summary: measurementSummary(rows),
          }
        : null,
      build,
      url,
      start: engine.config.startId,
      seed: engine.config.seed,
      measureScratch: this.measureScratch,
      simSpeed: sim.compression.c,
      paused: sim.paused,
      lightVector: rows.at(-1)?.decision?.toSun ?? null,
      thresholds: tuning.redraw,
      trace: tuning.redrawTrace,
      counts: this.measurementPlan ? countRows(rows) : this.counts(),
      marks: this.marks,
      rows,
    };
  }
}

/** Nothing is attached outside a debug run, so the shadows and meshes report to nobody. */
export const attachShadowRedraws = (hooks: ShadowRedrawHooks): ShadowRedrawRecorder | undefined => {
  const { config, shadows, meshes } = hooks.engine;
  if (!(config.debug && shadows)) {
    return undefined;
  }
  const recorder = new ShadowRedrawRecorder(hooks);
  shadows.observer = recorder;
  meshes.onVersion = recorder.meshChanged;
  return recorder;
};

const countsText = (counts: Readonly<Partial<Record<string, number>>>): string =>
  Object.entries(counts)
    .map(([label, count]) => `${label} ${count}`)
    .join(' · ') || '–';

interface ShadowRedrawsView {
  readonly measureScratch: boolean;
  readonly toggleScratch: () => void;
  readonly counts: ShadowRedrawCounts;
  readonly thresholds: SunShadowTuning['redraw'];
  readonly phase: ShadowPhase | undefined;
  readonly phaseKey: string;
  readonly status: string;
  readonly cyclePhase: () => void;
  readonly copy: () => void;
  readonly download: () => void;
}

export const shadowRedrawsTemplate = (view: ShadowRedrawsView): TemplateResult => {
  const { counts, thresholds } = view;
  return html`
    <section class="debug-shadow-redraws" data-debug-controls aria-label="Shadow redraws">
      <strong>Shadow redraws · ${counts.frames} frames</strong>
      <span>draws · ${countsText(counts.draws)}</span>
      <span>sun draw CPU · ${counts.refreshCpuRealMs.mean?.toFixed(2) ?? '–'} ms mean · ${counts.refreshCpuRealMs.total.toFixed(2)} ms total</span>
      ${
        view.measureScratch
          ? (Object.keys(SUN_CASTER_CLASSES) as CasterClass[]).map((kind) => {
              const timing = counts.scratchCpuRealMs[kind];
              return html`<span>scratch ${SUN_CASTER_CLASSES[kind]} · ${timing.mean?.toFixed(2) ?? '–'} ms mean · ${timing.total.toFixed(2)} ms total</span>`;
            })
          : html`<span>scratch measurement · off</span>`
      }
      <span>due ${counts.due} · light off ${counts.lightOff}</span>
      <span>reasons · ${countsText(counts.reasons)}</span>
      <span>mesh changes · ${countsText(counts.meshOperations)}</span>
      <span>mesh sources · ${countsText(counts.meshSources)}</span>
      <span>thresholds · position ${thresholds.positionTexels} texels · direction² ${thresholds.directionChordSquared} · idle ${thresholds.idleFrames} frames · mesh window ${thresholds.meshFrames} frames</span>
      <div class="debug-shadow-redraws-actions">
        <button class="debug-shadow-redraws-button" type="button" @click=${view.cyclePhase}>Phase: ${view.phase ?? 'none'} (${view.phaseKey})</button>
        <button class="debug-shadow-redraws-button" type="button" aria-pressed=${view.measureScratch} @click=${view.toggleScratch}>Scratch measurement: ${view.measureScratch ? 'on' : 'off'}</button>
        <button class="debug-shadow-redraws-button" type="button" @click=${view.copy}>Copy JSON</button>
        <button class="debug-shadow-redraws-button" type="button" @click=${view.download}>Download JSON</button>
        <output aria-live="polite">${view.status}</output>
        <textarea class="debug-copy-fallback" aria-label="Copy text manually; press Ctrl+C" hidden></textarea>
      </div>
    </section>
  `;
};
