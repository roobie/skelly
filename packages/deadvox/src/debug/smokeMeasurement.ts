import { getBuildRevision } from '@skelly/engine/packs';
import type { Vec3 } from '@skelly/engine/world';
import type { DebugHooks } from '@skelly/presentation/debug';

const summarize = (values: number[]) => {
  const sorted = values.sort((a, b) => a - b);
  return sorted.length > 0
    ? {
        samples: sorted.length,
        median: sorted[Math.floor((sorted.length - 1) / 2)],
        p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
      }
    : undefined;
};

export function smokeMeasurement(
  hooks: DebugHooks,
  frozen: { get: () => boolean; set: (value: boolean) => void },
  download: (name: string, json: string) => void,
) {
  const smoke = hooks.engine.mood!.smoke!;
  type Timings = ReturnType<typeof smoke.timings>;
  const phases = [
    { path: 'billboards', enabled: false },
    { path: 'billboards', enabled: true },
    { path: 'march', enabled: false },
    { path: 'march', enabled: true },
  ] as const;
  let progress = '';
  let run:
    | {
        measurement: ReturnType<DebugHooks['measureSmoke']>;
        restore: () => void;
        phase: number;
        frame: number;
        samples: number;
        warmup: boolean;
        captures: { phase: string; path: string; enabled: boolean; raw: Timings }[];
      }
    | undefined;
  const eligible = hooks.engine.config.site === 'testHouseSmokeLook';
  const baseline = eligible ? hooks.measureSmoke() : undefined;
  const label = () => {
    const phase = phases[run!.phase]!;
    return `${phase.path}-${phase.enabled ? 'on' : 'off'}`;
  };
  const place = () => {
    // The fixture's doorway-to-room and open-air lanes; this is a debug camera, not avatar travel.
    const t = run!.frame / Math.max(1, run!.samples - 1);
    const eye: Vec3 = t < 0.5 ? [2.5, 21, 17.25 - t * 2 * 1.15] : [-4, 21, 18 - (t - 0.5) * 2 * 2];
    const s = hooks.engine.config.scale.blockSize;
    hooks.body.pos = [eye[0] / s, (eye[1] - hooks.playerEyeHeightMetres) / s, eye[2] / s];
    hooks.input.yaw = 0;
    hooks.input.pitch = 0;
  };
  const beginPhase = () => {
    const current = run!;
    current.measurement.reset();
    current.frame = 0;
    current.warmup = true;
    smoke.setPath(phases[current.phase]!.path);
    smoke.enabled = phases[current.phase]!.enabled;
    smoke.phase = `${label()}-warmup`;
    smoke.clearTimings();
    place();
  };
  const fail = () => finish('error');
  const cancelKey = (event: KeyboardEvent) => {
    if (event.code === 'Escape') {
      finish('cancelled');
    }
  };
  const finish = (status: string) => {
    const current = run;
    if (!current) {
      return;
    }
    run = undefined;
    globalThis.removeEventListener('keydown', cancelKey, true);
    globalThis.removeEventListener('error', fail);
    hooks.engine.renderer?.domElement.removeEventListener('webglcontextlost', fail);
    try {
      if (status !== 'complete') {
        current.captures.push({
          phase: smoke.phase,
          path: smoke.path,
          enabled: smoke.enabled,
          raw: smoke.timings(),
        });
      }
    } finally {
      current.restore();
    }
    progress = `Smoke comparison: ${status}`;
    const comparisons = current.captures.map(({ phase, raw }) => ({
      phase,
      frameRealMs: summarize(raw.frames.flatMap((row) => (row.frameRealMs === null ? [] : [row.frameRealMs]))),
      cpuRealMs: summarize(raw.frames.map((row) => row.cpuRealMs)),
      gpuRealMs: summarize(raw.frames.flatMap((row) => (row.gpuRealMs === undefined ? [] : [row.gpuRealMs]))),
      stepRealMs: summarize(raw.steps.map((row) => row.sample.stepRealMs)),
      finalTotalAmount: raw.steps.at(-1)?.sample.totalAmount,
      finalEyeHeightOpticalDepth: raw.frames.at(-1)?.eyeHeightOpticalDepth,
      peakBufferBytes: Math.max(0, ...raw.steps.map((row) => row.sample.peakBufferBytes)),
    }));
    download(
      'skelly-smoke-comparison.json',
      JSON.stringify(
        {
          build: getBuildRevision(),
          status,
          fixture: hooks.engine.config.startId,
          site: hooks.engine.config.site,
          page: location.pathname + location.search + location.hash,
          tuning: current.measurement.tuning,
          stepsPerPhase: current.samples,
          route: 'doorway-inside-open-air',
          routeEyeMetres: [
            [2.5, 21, 17.25],
            [2.5, 21, 16.1],
            [-4, 21, 18],
            [-4, 21, 16],
          ],
          opticalRayMetres: 6,
          gpuQueryAvailable: current.captures.some((phase) => phase.raw.frames.some((row) => row.gpuQueryAvailable)),
          comparisons,
          phases: current.captures,
          scope:
            'Smoke-only fixed game steps with other simulation frozen. Each phase restores the same saved smoke and fire-source interval. CPU is draw submission; GPU covers the whole draw. Each start measures its own immutable tuning; run the other start for the other vertical rate. No hardware verdict.',
        },
        null,
        2,
      ),
    );
  };
  return {
    eligible,
    get running() {
      return run !== undefined;
    },
    get progress() {
      return progress;
    },
    stop: () => finish('cancelled'),
    start: () => {
      if (run || !eligible) {
        return;
      }
      const previous = {
        debug: smoke.debug,
        enabled: smoke.enabled,
        path: smoke.path,
        phase: smoke.phase,
        depth: smoke.eyeHeightOpticalDepth,
        frozen: frozen.get(),
        paused: hooks.sim.paused,
        pos: [...hooks.body.pos] as Vec3,
        yaw: hooks.input.yaw,
        pitch: hooks.input.pitch,
      };
      const measurement = hooks.measureSmoke();
      run = {
        measurement: baseline!,
        phase: 0,
        frame: 0,
        warmup: true,
        captures: [],
        samples: smoke.sampleCapacity,
        restore: () => {
          try {
            measurement.restore();
          } finally {
            smoke.debug = previous.debug;
            smoke.enabled = previous.enabled;
            smoke.setPath(previous.path);
            smoke.phase = previous.phase;
            smoke.eyeHeightOpticalDepth = previous.depth;
            frozen.set(previous.frozen);
            hooks.sim.paused = previous.paused;
            hooks.body.pos = previous.pos;
            hooks.input.yaw = previous.yaw;
            hooks.input.pitch = previous.pitch;
          }
        },
      };
      try {
        frozen.set(true);
        hooks.sim.paused = true;
        smoke.debug = true;
        globalThis.addEventListener('keydown', cancelKey, true);
        globalThis.addEventListener('error', fail);
        hooks.engine.renderer?.domElement.addEventListener('webglcontextlost', fail);
        beginPhase();
        progress = 'Smoke comparison: warmup · Stop or Escape cancels';
      } catch (error) {
        finish(`error: ${String(error)}`);
      }
    },
    frameDrawn: () => {
      if (!run) {
        return;
      }
      try {
        if (!frozen.get()) {
          finish('interrupted');
          return;
        }
        if (run.warmup) {
          run.warmup = false;
          smoke.clearTimings();
          smoke.phase = label();
        } else {
          run.frame += 1;
          if (run.frame === run.samples) {
            run.captures.push({ phase: label(), ...phases[run.phase]!, raw: smoke.timings() });
            run.phase += 1;
            if (run.phase === phases.length) {
              finish('complete');
              return;
            }
            beginPhase();
            return;
          }
        }
        run.measurement.step();
        place();
        progress = `Smoke comparison: ${label()} · ${run.frame + 1}/${run.samples} · Stop or Escape cancels`;
      } catch (error) {
        finish(`error: ${String(error)}`);
      }
    },
  };
}
