import fs from 'node:fs';
import process from 'node:process';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectEvidence, writeEvidence } from './browser/stage-evidence.mjs';

describe('stage failure evidence', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs every producer when one throws and no write succeeds', () => {
    const write = vi.spyOn(fs, 'writeSync').mockImplementation(() => {
      throw new Error('descriptor is gone');
    });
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
    // The failed producer was still reported.
    expect(write).toHaveBeenCalledWith(2, expect.anything(), 0);
  });

  // A full pipe refuses a write instead of blocking it, so evidence that gave up there broke off mid-line.
  it('waits out a full pipe and writes the rest, but not for ever', () => {
    const wait = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
    const full = () => Object.assign(new Error('resource temporarily unavailable'), { code: 'EAGAIN' });
    const written: string[] = [];
    let refusals = 0;
    const write = vi.spyOn(fs, 'writeSync').mockImplementation((_fd, buffer, offset) => {
      // Every other write finds the pipe full.
      refusals += 1;
      if (refusals % 2 === 0) {
        throw full();
      }
      const chunk = (buffer as unknown as Buffer).subarray(Number(offset), Number(offset) + 4);
      written.push(chunk.toString());
      return chunk.length;
    });
    writeEvidence('STAGE_EVIDENCE whole line\n');
    expect(written.join('')).toBe('STAGE_EVIDENCE whole line\n');

    write.mockImplementation(() => {
      throw full();
    });
    wait.mockClear();
    expect(() => writeEvidence('never read\n')).not.toThrow();
    // It waited, and the call came back.
    expect(wait).toHaveBeenCalled();
  });

  // A broken pipe fails a stream write later, as an `error` event that would end the stage before its failure is
  // reported; evidence must take a path whose failure is synchronous.
  it('writes all of its text without a stream write that can fail later', async () => {
    const streamErrors: unknown[] = [];
    const onError = (error: unknown) => streamErrors.push(error);
    process.stderr.on('error', onError);
    try {
      vi.spyOn(process.stderr, 'write').mockImplementation(() => {
        setImmediate(() => process.stderr.emit('error', new Error('EPIPE')));
        return true;
      });
      const written: string[] = [];
      // The descriptor takes a few bytes at a time, as a full pipe can.
      vi.spyOn(fs, 'writeSync').mockImplementation((_fd, buffer, offset) => {
        const chunk = (buffer as unknown as Buffer).subarray(Number(offset), Number(offset) + 4);
        written.push(chunk.toString());
        return chunk.length;
      });
      writeEvidence('STAGE_EVIDENCE whole line\n');
      await nextTurn();
      expect(streamErrors).toEqual([]);
      expect(written.join('')).toBe('STAGE_EVIDENCE whole line\n');
    } finally {
      process.stderr.off('error', onError);
    }
  });
});
