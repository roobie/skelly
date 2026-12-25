import { SCHEDULER_TIME_EPSILON } from '../core/scheduler.ts';
import { PHYSICS_RATE } from '../core/time.ts';
import type { ReplayAdvanceStep, ReplayColumnChange, ReplayControlSample } from './inputReplay.ts';
import type { InputReplayPlayer } from './inputReplayPlayer.ts';
import { applyReplayLook } from './inputReplayPlayer.ts';

export interface InputReplayDriverPorts {
  readonly player: Pick<
    InputReplayPlayer,
    'dispatchEndActions' | 'finished' | 'inputs' | 'peek' | 'takePreparedAdvanceSteps' | 'takePreparedColumnChanges'
  >;
  readonly terrain: {
    publishReplayColumn: (cx: number, cz: number) => boolean;
    unloadForReplay: (cx: number, cz: number) => void;
    isReady: (x: number, z: number) => boolean;
  };
  readonly onColumnLoad: (cx: number, cz: number) => void;
  readonly onColumnUnload: (cx: number, cz: number) => void;
  readonly simulation: {
    readonly currentSimSeconds: () => number;
    readonly nextPlayerTickEnd: () => number;
    readonly playerTicks: () => number;
    readonly compression: { c: number; limits: { maxSimPerFrame: number } };
  };
  readonly frameReplay: (realSeconds: number) => void;
  readonly playerPosition: () => readonly [number, number, number];
}

export type InputReplayFrameResult =
  | { readonly kind: 'advanced' | 'finished'; readonly simSeconds: number }
  | { readonly kind: 'unavailable'; readonly simSeconds: number };

const PLAYER_TICK_SECONDS = 1 / PHYSICS_RATE;
const MAX_SUB_TICK_STEPS = 8;
const SUB_TICK_PROGRESS_EPSILON = 1e-12;

export const nextReplayInputSample = (
  player: Pick<InputReplayPlayer, 'next'>,
  compression: { c: number },
  look: { yaw: number; pitch: number },
  preserveCompression = false,
): { readonly input: ReplayControlSample; readonly recordedSample: ReplayControlSample | undefined } => {
  const recordedSample = player.next();
  if (recordedSample) {
    if (!preserveCompression) {
      compression.c = recordedSample.compression;
    }
    applyReplayLook(look, recordedSample);
    return { input: recordedSample, recordedSample };
  }
  return {
    input: {
      active: false,
      inputLocked: true,
      intent: {
        forward: 0,
        right: 0,
        jump: false,
        sprint: false,
        walk: false,
        useDominant: false,
        useDominantHeld: false,
        useOff: false,
        useOffHeld: false,
      },
      yaw: look.yaw,
      pitch: look.pitch,
      walking: false,
      descending: false,
      worldReady: false,
      compression: compression.c,
    },
    recordedSample: undefined,
  };
};

type ReplayTickResult = InputReplayFrameResult & { readonly progressed: boolean };

export class InputReplayDriver {
  private readonly ports: InputReplayDriverPorts;
  private initializedColumns = false;
  private unavailable = false;
  private tickRemainder = 0;

  constructor(ports: InputReplayDriverPorts) {
    this.ports = ports;
  }

  initializeColumns(): boolean {
    if (this.initializedColumns) {
      return true;
    }
    const { player, terrain, onColumnLoad } = this.ports;
    const columns = [...player.inputs.generatedColumns].sort(([ax, az], [bx, bz]) => ax - bx || az - bz);
    for (const [cx, cz] of columns) {
      if (!terrain.publishReplayColumn(cx, cz)) {
        this.unavailable = true;
        return false;
      }
    }
    for (const [cx, cz] of columns) {
      onColumnLoad(cx, cz);
    }
    this.initializedColumns = true;
    return true;
  }

  advanceFrame(realSeconds: number): InputReplayFrameResult {
    const { player, simulation } = this.ports;
    if (player.finished) {
      return { kind: 'finished', simSeconds: 0 };
    }
    if (this.unavailable || !this.initializeColumns()) {
      return { kind: 'unavailable', simSeconds: 0 };
    }

    const frameCompression = player.peek()?.compression ?? 1;
    this.tickRemainder += Math.min(realSeconds * frameCompression, simulation.compression.limits.maxSimPerFrame);
    let advancedSeconds = 0;
    while (this.tickRemainder >= PLAYER_TICK_SECONDS && !player.finished) {
      const tick = this.advanceTick();
      if (tick.kind === 'unavailable') {
        return { kind: 'unavailable', simSeconds: advancedSeconds };
      }
      if (tick.kind === 'finished' || !tick.progressed) {
        break;
      }
      this.tickRemainder -= tick.simSeconds > 0 ? tick.simSeconds : PLAYER_TICK_SECONDS;
      advancedSeconds += tick.simSeconds;
    }
    return { kind: player.finished ? 'finished' : 'advanced', simSeconds: advancedSeconds };
  }

  advanceEndRemainder(endSimTimestamp: number, endCompression?: number): boolean {
    const { player, simulation } = this.ports;
    if (this.unavailable) {
      return false;
    }
    if (!player.finished) {
      return true;
    }
    const timeBefore = simulation.currentSimSeconds();
    const tickEnd = simulation.nextPlayerTickEnd();
    if (
      !Number.isFinite(endSimTimestamp) ||
      endSimTimestamp < timeBefore - SCHEDULER_TIME_EPSILON ||
      endSimTimestamp > tickEnd + SCHEDULER_TIME_EPSILON
    ) {
      this.unavailable = true;
      return false;
    }
    const ticksBefore = simulation.playerTicks();
    if (
      !this.applySubTickEvents(
        player.takePreparedColumnChanges(),
        player.takePreparedAdvanceSteps(),
        endSimTimestamp,
        ticksBefore,
      )
    ) {
      return false;
    }
    if (
      simulation.playerTicks() !== ticksBefore ||
      !this.advanceTo(endSimTimestamp, endCompression, false) ||
      simulation.playerTicks() !== ticksBefore
    ) {
      this.unavailable = true;
      return false;
    }
    player.dispatchEndActions();
    return true;
  }

  private advanceTo(targetSimSeconds: number, compression?: number, allowZeroDuration = false): boolean {
    const { simulation, frameReplay } = this.ports;
    const maxStep = simulation.compression.limits.maxSimPerFrame;
    let remaining = targetSimSeconds - simulation.currentSimSeconds();
    if (remaining <= SUB_TICK_PROGRESS_EPSILON) {
      if (allowZeroDuration && compression !== undefined && remaining >= -SCHEDULER_TIME_EPSILON) {
        simulation.compression.c = compression;
        frameReplay(0);
      }
      return true;
    }
    if (compression !== undefined) {
      simulation.compression.c = compression;
    }
    for (let step = 0; step < MAX_SUB_TICK_STEPS && remaining > SUB_TICK_PROGRESS_EPSILON; step += 1) {
      const before = simulation.currentSimSeconds();
      frameReplay(Math.min(remaining, maxStep) / simulation.compression.c);
      if (simulation.currentSimSeconds() - before <= 0) {
        break;
      }
      remaining = targetSimSeconds - simulation.currentSimSeconds();
    }
    return targetSimSeconds - simulation.currentSimSeconds() <= SCHEDULER_TIME_EPSILON;
  }

  private advanceTick(): ReplayTickResult {
    const { player, terrain, simulation, frameReplay, playerPosition } = this.ports;
    const timeBefore = simulation.currentSimSeconds();
    const tickEnd = simulation.nextPlayerTickEnd();
    const ticksBefore = simulation.playerTicks();
    if (
      !this.applySubTickEvents(
        player.takePreparedColumnChanges(),
        player.takePreparedAdvanceSteps(),
        tickEnd,
        ticksBefore,
      )
    ) {
      return { kind: 'unavailable', simSeconds: 0, progressed: false };
    }
    if (simulation.playerTicks() !== ticksBefore) {
      this.unavailable = true;
      return { kind: 'unavailable', simSeconds: 0, progressed: false };
    }
    const sample: ReplayControlSample | undefined = player.peek();
    if (!sample) {
      return { kind: 'finished', simSeconds: 0, progressed: false };
    }
    const [x, , z] = playerPosition();
    if (sample.worldReady && !terrain.isReady(x, z)) {
      return { kind: 'unavailable', simSeconds: 0, progressed: false };
    }
    simulation.compression.c = sample.compression;
    const afterChanges = simulation.currentSimSeconds();
    frameReplay(Math.max(0, tickEnd - afterChanges) / sample.compression);
    const simSeconds = simulation.currentSimSeconds() - timeBefore;
    return { kind: 'advanced', simSeconds, progressed: simSeconds > 0 || simulation.playerTicks() > ticksBefore };
  }

  private applyColumnChange(change: ReplayColumnChange, maxSimSeconds: number, ticksBefore: number): boolean {
    const { simulation, terrain, onColumnLoad, onColumnUnload } = this.ports;
    const [, cx, cz, generated, simTimestamp, simCompression] = change;
    if (
      simTimestamp !== null &&
      (simTimestamp > maxSimSeconds + SCHEDULER_TIME_EPSILON ||
        !this.advanceTo(simTimestamp, simCompression ?? undefined, false) ||
        simulation.playerTicks() !== ticksBefore)
    ) {
      this.unavailable = true;
      return false;
    }
    if (generated) {
      if (!terrain.publishReplayColumn(cx, cz)) {
        this.unavailable = true;
        return false;
      }
      onColumnLoad(cx, cz);
    } else {
      terrain.unloadForReplay(cx, cz);
      onColumnUnload(cx, cz);
    }
    return true;
  }

  private applyAdvanceStep(step: ReplayAdvanceStep, maxSimSeconds: number, ticksBefore: number): boolean {
    if (
      step[1] > maxSimSeconds + SCHEDULER_TIME_EPSILON ||
      !this.advanceTo(step[1], step[2], true) ||
      this.ports.simulation.playerTicks() !== ticksBefore
    ) {
      this.unavailable = true;
      return false;
    }
    return true;
  }

  private applySubTickEvents(
    changes: readonly ReplayColumnChange[],
    advanceSteps: readonly ReplayAdvanceStep[],
    maxSimSeconds: number,
    ticksBefore: number,
  ): boolean {
    let changeIndex = 0;
    let timedChangeIndex = 0;
    let stepIndex = 0;
    while (changeIndex < changes.length || stepIndex < advanceSteps.length) {
      const change = changes[changeIndex];
      const step = advanceSteps[stepIndex];
      if (shouldRunAdvanceStepFirst(step, change, timedChangeIndex)) {
        stepIndex += 1;
        if (!this.applyAdvanceStep(step!, maxSimSeconds, ticksBefore)) {
          return false;
        }
        continue;
      }
      changeIndex += 1;
      if (!this.applyColumnChange(change!, maxSimSeconds, ticksBefore)) {
        return false;
      }
      if (change![4] !== null) {
        timedChangeIndex += 1;
      }
    }
    return true;
  }
}

const shouldRunAdvanceStepFirst = (
  step: ReplayAdvanceStep | undefined,
  change: ReplayColumnChange | undefined,
  timedChangeIndex: number,
): boolean => {
  if (step === undefined) {
    return false;
  }
  if (change === undefined) {
    return true;
  }
  const [, , , , changeTime] = change;
  if (changeTime === null) {
    return false;
  }
  return step[1] < changeTime || (step[1] === changeTime && step[3] <= timedChangeIndex);
};
