import fs from 'node:fs';
import process from 'node:process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectEvidence } from './browser/stage-evidence.mjs';

describe('stage failure evidence', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs every producer when one throws and stderr throws too', () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => {
      throw new Error('stderr is gone');
    });
    const fallback = vi.spyOn(fs, 'writeSync').mockReturnValue(0);
    const ran: string[] = [];
    expect(() =>
      collectEvidence([
        [
          'first',
          () => {
            ran.push('first');
            throw new Error('evidence failed');
          },
        ],
        ['second', () => ran.push('second')],
      ]),
    ).not.toThrow();
    expect(ran).toEqual(['first', 'second']);
    // The failed producer is still reported, through the file descriptor.
    expect(fallback).toHaveBeenCalledWith(2, expect.stringContaining('first'));
  });
});
