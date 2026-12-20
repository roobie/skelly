import fs from 'node:fs';
import process from 'node:process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { boundedTeardown } from './browser/teardown.mjs';

describe('bounded stage teardown', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('runs every step past one that throws or hangs, and returns the hung ones', async () => {
    vi.useFakeTimers();
    const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const ran: string[] = [];
    const teardown = boundedTeardown(
      [
        [
          'throws',
          () => {
            ran.push('throws');
            throw new Error('close failed');
          },
        ],
        [
          'hangs',
          () => {
            ran.push('hangs');
            return new Promise(() => undefined);
          },
        ],
        ['closes', () => ran.push('closes')],
      ],
      1000,
    );
    await vi.advanceTimersByTimeAsync(1000);
    await expect(teardown).resolves.toEqual(['hangs']);
    expect(ran).toEqual(['throws', 'hangs', 'closes']);
    expect(written.mock.calls.map(([line]) => String(line))).toEqual([
      expect.stringContaining('throws'),
      expect.stringContaining('hangs'),
    ]);
  });

  // The report of a failed step must not become the stage's failure, even when no output can be written.
  it('still resolves when stderr throws and the step throws a value that cannot be printed', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => {
      throw new Error('stderr is gone');
    });
    vi.spyOn(fs, 'writeSync').mockImplementation(() => {
      throw new Error('descriptor is gone');
    });
    const unprintable = {
      [Symbol.for('nodejs.util.inspect.custom')]: () => {
        throw new Error('cannot inspect');
      },
    };
    const ran: string[] = [];
    await expect(
      boundedTeardown([
        [
          'throws',
          () => {
            throw unprintable;
          },
        ],
        ['closes', () => ran.push('closes')],
      ]),
    ).resolves.toEqual([]);
    expect(ran).toEqual(['closes']);
  });
});
