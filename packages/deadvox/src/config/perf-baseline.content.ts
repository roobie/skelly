import { day, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import gauntlet from '../../mods/skelly.deadvox.scenario.gauntlet.start/starts.json' with { type: 'json' };
import playtest from '../../mods/skelly.deadvox.scenario.playtest/starts.content.ts';
import stairs from '../../mods/skelly.deadvox.scenario.stairs/starts.content.ts';

function start(source: typeof playtest | typeof gauntlet | typeof stairs, id: string, startTimeGameTimeOfDay: string) {
  const [row] = source.starts;
  if (!row) {
    throw new Error(`No scenario start for ${id}`);
  }
  return { ...notSiteDefault(row), id, startTimeGameTimeOfDay };
}

export default {
  viewport: { width: 1672, height: 832 },
  deviceScaleFactor: 1.5,
  repeats: 3,
  warmFrames: 300,
  sampleFrames: 240,
  timeoutMs: 240_000,
  queryDrainMs: 30_000,
  modes: ['whole', 'passes'],
  traceCategories: [
    '-*',
    'toplevel',
    'benchmark',
    'cc',
    'gpu',
    'viz',
    'blink',
    'blink.user_timing',
    'devtools.timeline',
    'renderer.scheduler',
    'disabled-by-default-devtools.timeline',
    'disabled-by-default-gpu.service',
    'disabled-by-default-gpu.device',
    'disabled-by-default-viz.gpu_composite',
    'disabled-by-default-cc.debug.scheduler.frames',
  ],
  routes: [
    {
      id: 'sky',
      start: start(playtest, 'perf_baseline_sky_start', '13:00'),
      harness: { skyRoute: 1 },
      hash: { debug: true, seed: 1, radius: 48, at: [430, 523, -90], cam: [430, 21.5, 523, -90, 0, 0] },
      driver: 'sky',
    },
    {
      id: 'gauntlet-default-start',
      start: start(gauntlet, 'perf_baseline_gauntlet_dusk_start', '19:30'),
      hash: { debug: true, seed: 1, radius: 96 },
      driver: 'orbit',
      yawAmplitudeDegrees: 0,
      yawCycles: 1,
      cpuProfile: true,
    },
    {
      id: 'gauntlet-horde',
      start: start(gauntlet, 'perf_baseline_gauntlet_noon_start', day.noonGameTimeOfDay),
      hash: { debug: true, seed: 73, radius: 96 },
      driver: 'orbit',
      spawnCount: 40,
      liftMetres: 3,
      yawAmplitudeDegrees: 35,
      yawCycles: 1,
      cpuProfile: true,
    },
    {
      id: 'interior',
      start: start(stairs, 'perf_baseline_interior_start', day.noonGameTimeOfDay),
      hash: { debug: true, seed: 1, radius: 32, cam: [56, 21.5, 57.5, -90, 0, 0] },
      driver: 'orbit',
      yawAmplitudeDegrees: 35,
      yawCycles: 1,
    },
  ],
};
