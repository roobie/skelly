import { describe, expect, it } from 'vitest';
import type { SaveSnapshot } from '../src/core/saveState.ts';
import {
  DEFAULT_REPLAY_START_STATE,
  INPUT_REPLAY_SCHEMA_VERSION,
  InputReplayRecorder,
  joinInputReplayWindows,
  rolloverInputReplayRecorder,
} from '../src/game/inputReplay.ts';
import { parseReplayWire, type ReplayWire } from '../src/input.ts';

const wire: ReplayWire = {
  magic: 'SKELLY_REPLAY',
  schemaVersion: INPUT_REPLAY_SCHEMA_VERSION,
  startSave: '',
  startState: DEFAULT_REPLAY_START_STATE,
  frames: [[0, 0, 0, 0, 0, 1, 0, 0]],
  actions: [],
  generatedColumns: [],
  columnChanges: [],
  advanceSteps: [],
  endStateFingerprint: '0'.repeat(64),
  endSimTimestamp: 0,
  endCompression: 1,
};

const sample = {
  active: true,
  inputLocked: false,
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
  yaw: 0,
  pitch: 0,
  walking: false,
  descending: false,
  worldReady: true,
};

const snapshotAt = (time: number): Readonly<SaveSnapshot> =>
  ({ character: { simulation: { time } } }) as unknown as Readonly<SaveSnapshot>;

describe('replay wire', () => {
  it('rejects a field outside the wire format without decoding the starting save', () => {
    expect(parseReplayWire(structuredClone(wire))).toEqual(wire);
    expect(() => parseReplayWire({ ...structuredClone(wire), endSimTime: 0 })).toThrow(
      'Replay is missing its starting save or input sequence',
    );
  });

  it('validates column-change arrival timestamps, advanceSteps, compressions, and endCompression', () => {
    const valid = {
      ...structuredClone(wire),
      endSimTimestamp: 0.5,
      endCompression: 2.5,
      columnChanges: [
        [0, 1, 2, true, 0.1, 1.25],
        [0, 1, 2, false, null, null],
        [1, 3, 4, true, 0.5, 2.5],
      ],
      advanceSteps: [
        [0, 0.05, 1.5, 0],
        [0, 0.05, 1.0, 0],
        [0, 0.1, 1.25, 1],
        [1, 0.4, 2.0, 0],
      ],
    };
    expect(parseReplayWire(valid)).toEqual(valid);
    for (const badChanges of [
      [[0, 1, 2, true]],
      [[0, 1, 2, true, 0.1]],
      [[0, 1, 2, true, -0.1, 1]],
      [[0, 1, 2, true, 0.6, 1]],
      [[0, 1, 2, true, 0.1, null]],
      [[0, 1, 2, true, null, 1]],
      [[0, 1, 2, true, 0.1, 0.5]],
      [[0, 1, 2, true, 0.1, 1_000_001]],
      [
        [0, 1, 2, true, 0.3, 1],
        [0, 3, 4, true, 0.2, 1],
      ],
    ]) {
      expect(() =>
        parseReplayWire({ ...structuredClone(wire), endSimTimestamp: 0.5, columnChanges: badChanges }),
      ).toThrow('Invalid or out-of-order replay column change');
    }
    for (const badSteps of [
      [[0, 0.1, 1]],
      [[-1, 0.1, 1, 0]],
      [[2, 0.1, 1, 0]],
      [[0, -0.1, 1, 0]],
      [[0, 0.6, 1, 0]],
      [[0, 0.1, 0.5, 0]],
      [[0, 0.1, 1_000_001, 0]],
      [[0, 0.1, 1, -1]],
      [[0, 0.1, 1, 0.5]],
      // Claiming a preceding timed change when tick 0 has none.
      [[0, 0.1, 1, 1]],
      [
        [1, 0.2, 1, 0],
        [0, 0.3, 1, 0],
      ],
      [
        [0, 0.3, 1, 0],
        [1, 0.2, 1, 0],
      ],
    ]) {
      expect(() => parseReplayWire({ ...structuredClone(wire), endSimTimestamp: 0.5, advanceSteps: badSteps })).toThrow(
        'Invalid or out-of-order replay advance step',
      );
    }
    // Synthetic seam column changes (null timestamp) do not count toward afterColumnChanges.
    expect(() =>
      parseReplayWire({
        ...structuredClone(wire),
        endSimTimestamp: 0.5,
        columnChanges: [[0, 1, 2, false, null, null]],
        advanceSteps: [[0, 0.1, 1, 1]],
      }),
    ).toThrow('Invalid or out-of-order replay advance step');
    // Ordering and timestamp consistency against actual timed column changes at the same tick.
    for (const badTimedSteps of [
      // Exceeds timed change count at tick 0 (1 timed + 1 synthetic seam).
      [[0, 0.3, 1, 2]],
      // Claims step at 0.1 ran AFTER a timed change at 0.2.
      [[0, 0.1, 1, 1]],
      // Claims step at 0.3 ran BEFORE a timed change at 0.2.
      [[0, 0.3, 1, 0]],
      // Decreasing afterColumnChanges within the same tick.
      [
        [0, 0.2, 1, 1],
        [0, 0.2, 1, 0],
      ],
    ]) {
      expect(() =>
        parseReplayWire({
          ...structuredClone(wire),
          endSimTimestamp: 0.5,
          columnChanges: [
            [0, 1, 2, false, null, null],
            [0, 3, 4, true, 0.2, 1],
          ],
          advanceSteps: badTimedSteps,
        }),
      ).toThrow('Invalid or out-of-order replay advance step');
    }
    // Cross-tick timestamp inversions in both directions between advanceSteps and timed columnChanges.
    expect(() =>
      parseReplayWire({
        ...structuredClone(wire),
        endSimTimestamp: 0.5,
        columnChanges: [[1, 3, 4, true, 0.005, 1]],
        advanceSteps: [[0, 0.01, 1, 0]],
      }),
    ).toThrow('Invalid or out-of-order replay advance step');
    expect(() =>
      parseReplayWire({
        ...structuredClone(wire),
        endSimTimestamp: 0.5,
        columnChanges: [[0, 3, 4, true, 0.01, 1]],
        advanceSteps: [[1, 0.005, 1, 0]],
      }),
    ).toThrow('Invalid or out-of-order replay advance step');
    // Synthetic seam entries at later ticks do not affect cross-tick chronological validation.
    expect(
      parseReplayWire({
        ...structuredClone(wire),
        endSimTimestamp: 0.5,
        columnChanges: [
          [0, 3, 4, true, 0.01, 1],
          [1, 1, 2, false, null, null],
        ],
        advanceSteps: [[1, 0.01, 1, 0]],
      }).advanceSteps,
    ).toEqual([[1, 0.01, 1, 0]]);
    for (const badCompression of [0, 0.99, Number.NaN, Number.POSITIVE_INFINITY, 1_000_001]) {
      expect(() => parseReplayWire({ ...structuredClone(wire), endCompression: badCompression })).toThrow(
        'Replay is missing its starting save or input sequence',
      );
    }
  });

  it('preserves and validates nonzero equal-timestamp afterColumnChanges across window rollover', () => {
    const first = new InputReplayRecorder(snapshotAt(0), 2, [[0, 0]]);
    first.recordTick(sample, 1, 0.1);
    // Timed column change followed by an equal-timestamp zero-duration step before rollover.
    first.queueColumnChange({ cx: 1, cz: 0, generated: true, simTimestamp: 0.25, simCompression: 1 });
    first.noteFrameAdvanceStart(0.25, 1);
    first.noteFrameAdvanceEnd(0.25, 1, true);

    // Rollover drops [0, 0] (synthetic seam change) while carrying the pending timed [1, 0] change into `second`.
    const second = rolloverInputReplayRecorder(first, snapshotAt(0.25), [[1, 0]]);
    // A second equal-timestamp timed change and zero-duration step occur in the new window before its first tick.
    second.queueColumnChange({ cx: 2, cz: 0, generated: true, simTimestamp: 0.25, simCompression: 1.5 });
    second.noteFrameAdvanceStart(0.25, 1.5);
    second.noteFrameAdvanceEnd(0.25, 1.5, true);
    second.recordTick(sample, 1.5, 0.3);

    const joined = joinInputReplayWindows(first.copyInputs(), second.copyInputs());
    expect(joined.columnChanges).toEqual([
      [1, 0, 0, false, null, null],
      [1, 1, 0, true, 0.25, 1],
      [1, 2, 0, true, 0.25, 1.5],
    ]);
    expect(joined.advanceSteps).toEqual([
      [1, 0.25, 1, 1],
      [1, 0.25, 1.5, 2],
    ]);
    const parsed = parseReplayWire({
      ...structuredClone(wire),
      frames: joined.frames,
      generatedColumns: joined.generatedColumns,
      columnChanges: joined.columnChanges,
      advanceSteps: joined.advanceSteps,
      endSimTimestamp: 0.3,
      endCompression: 1.5,
    });
    expect(parsed.advanceSteps).toEqual(joined.advanceSteps);
  });
});
