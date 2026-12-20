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
});
