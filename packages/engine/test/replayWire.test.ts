import { describe, expect, it } from 'vitest';
import { DEFAULT_REPLAY_START_STATE, INPUT_REPLAY_SCHEMA_VERSION } from '../src/game/inputReplay.ts';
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
      [
        [1, 0.2, 1, 0],
        [0, 0.3, 1, 0],
      ],
      [
        [0, 0.3, 1, 0],
        [1, 0.2, 1, 0],
      ],
      [
        [0, 0.2, 1, 2],
        [0, 0.2, 1, 1],
      ],
    ]) {
      expect(() => parseReplayWire({ ...structuredClone(wire), endSimTimestamp: 0.5, advanceSteps: badSteps })).toThrow(
        'Invalid or out-of-order replay advance step',
      );
    }
    for (const badCompression of [0, 0.99, Number.NaN, Number.POSITIVE_INFINITY, 1_000_001]) {
      expect(() => parseReplayWire({ ...structuredClone(wire), endCompression: badCompression })).toThrow(
        'Replay is missing its starting save or input sequence',
      );
    }
  });
});
