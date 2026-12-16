import { getBuildRevision } from '@skelly/engine/packs';
import { countText } from '@skelly/engine/text';
import type { DebugHooks, FrameObservation, GpuTimeResult } from '@skelly/presentation/debug';
import { skyRendererIdentity } from '../skyRouteObserver.ts';
import { type PlayPerfHeader, PlayPerfRecorder } from './recorder.ts';

const FILE_NAME = 'skelly-play-perf.json';

export interface PlayPerf {
  /** Whether a recording is running, which is when the game builds an observation of each frame. */
  readonly recording: boolean;
  /** What the panel shows beside the action. */
  readonly state: string;
  toggle: () => void;
  observeFrame: (frame: FrameObservation) => void;
  observeGpuResult: (result: GpuTimeResult) => void;
}

interface Files {
  /** Offers `json` to the player as a file download named `name`. */
  readonly offer: (name: string, json: string) => void;
}

interface Run {
  readonly recorder: PlayPerfRecorder;
  readonly unlisten: () => void;
}

/** The recorder of play frames the debug panel starts and stops; stopping offers the recording as a JSON file. */
export const createPlayPerf = (hooks: DebugHooks, files: Files, frameCap: number): PlayPerf => {
  let run: Run | undefined;
  const setShadowMeasuring = (on: boolean): void => {
    const { shadows } = hooks.engine;
    if (shadows) {
      shadows.measurePassCosts = on;
    }
  };

  const headerNow = (): PlayPerfHeader => {
    const { engine } = hooks;
    const { config, renderer } = engine;
    return {
      buildRevision: getBuildRevision(),
      site: config.site,
      seed: config.seed,
      calendarStart: config.start,
      viewRadiusM: config.radiusM,
      blockSize: config.scale.blockSize,
      hardware: renderer ? skyRendererIdentity(renderer) : null,
      graphics: engine.graphics.values,
      frameCap,
    };
  };

  /**
   * Listens to what the recording must hear between frames: the page's own interruptions, which stop frames or take
   * the player away from the game, and each graphics setting as it changes.
   */
  const listen = (recorder: PlayPerfRecorder): (() => void) => {
    const { graphics } = hooks.engine;
    const hiddenOrShown = () => recorder.setVisible(document.visibilityState === 'visible', performance.now());
    const lost = () => recorder.setFocused(false, performance.now());
    const regained = () => recorder.setFocused(true, performance.now());
    const earlierOnChange = graphics.onChange;
    graphics.onChange = (key, from, to) => {
      recorder.noteSetting(key, from, to, performance.now());
      earlierOnChange?.(key, from, to);
    };
    document.addEventListener('visibilitychange', hiddenOrShown);
    globalThis.addEventListener('blur', lost);
    globalThis.addEventListener('focus', regained);
    return () => {
      graphics.onChange = earlierOnChange;
      document.removeEventListener('visibilitychange', hiddenOrShown);
      globalThis.removeEventListener('blur', lost);
      globalThis.removeEventListener('focus', regained);
    };
  };

  const stop = (): void => {
    if (!run) {
      return;
    }
    const { recorder, unlisten } = run;
    run = undefined;
    unlisten();
    setShadowMeasuring(false);
    if (recorder.frames === 0) {
      hooks.showNotice('Play recording kept no frames');
      return;
    }
    files.offer(FILE_NAME, JSON.stringify(recorder.report()));
    hooks.showNotice(`Play recording of ${countText(recorder.frames)} frames offered`);
  };

  const start = (): void => {
    const recorder = new PlayPerfRecorder(headerNow(), performance.now(), {
      visible: document.visibilityState === 'visible',
      focused: document.hasFocus(),
    });
    setShadowMeasuring(true);
    run = { recorder, unlisten: listen(recorder) };
    hooks.showNotice('Recording play frames');
  };

  return {
    get recording() {
      return run !== undefined;
    },
    get state() {
      return run ? `${countText(run.recorder.frames)} frames` : 'off';
    },
    toggle: () => (run ? stop() : start()),
    observeFrame: (frame) => {
      if (!run) {
        return;
      }
      const { recorder } = run;
      recorder.observeFrame(frame);
      if (recorder.full) {
        hooks.showNotice('Play recording reached its frame cap');
        stop();
      }
    },
    observeGpuResult: (result) => run?.recorder.observeGpuResult(result),
  };
};
