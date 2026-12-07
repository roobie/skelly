import { describe, expect, it, vi } from 'vitest';
import { CONTENT_COMPILE_EVENT } from '../src/contentCompileEvent.ts';
import {
  type CompiledOutputs,
  type CompileOutcome,
  createCompileQueue,
  settleCompile,
} from '../tools/contentRecompilePlugin.ts';

/** A compile the test finishes by hand, so ordering is driven by the test rather than by time. */
const manualCompiles = () => {
  const pending: { resolve: (value: number) => void; reject: (error: Error) => void }[] = [];
  const compile = () =>
    new Promise<number>((resolve, reject) => {
      pending.push({ resolve, reject });
    });
  return { compile, pending };
};

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('content compile queue', () => {
  it('compiles once more after a burst of edits saved mid-compile, never in parallel', async () => {
    const { compile, pending } = manualCompiles();
    const outcomes: CompileOutcome<number>[] = [];
    const queue = createCompileQueue(compile, (outcome) => {
      outcomes.push(outcome);
    });

    const done = queue.request();
    await flush();
    void queue.request();
    void queue.request();
    expect(pending).toHaveLength(1);

    pending[0]!.resolve(1);
    await flush();
    expect(pending).toHaveLength(2);
    pending[1]!.resolve(2);
    await done;

    expect(pending).toHaveLength(2);
    expect(outcomes.filter(({ phase }) => phase === 'compiled')).toEqual([
      { phase: 'compiled', value: 1 },
      { phase: 'compiled', value: 2 },
    ]);
  });

  it('reports a failed compile and compiles again on the next edit', async () => {
    const { compile, pending } = manualCompiles();
    const outcomes: CompileOutcome<number>[] = [];
    const queue = createCompileQueue(compile, (outcome) => {
      outcomes.push(outcome);
    });

    const failed = queue.request();
    await flush();
    pending[0]!.reject(new Error('syntax error'));
    await failed;
    const recovered = queue.request();
    await flush();
    pending[1]!.resolve(3);
    await recovered;

    expect(outcomes.map(({ phase }) => phase)).toEqual(['started', 'failed', 'started', 'compiled']);
    expect(outcomes[1]).toMatchObject({ error: new Error('syntax error') });
  });
});

describe('content compile outcome', () => {
  const server = () => {
    const sent: unknown[] = [];
    const restart = vi.fn(() => Promise.resolve());
    const logger = { info: vi.fn(), error: vi.fn() };
    return {
      sent,
      restart,
      server: {
        hot: { send: (payload: unknown) => sent.push(payload) },
        config: { logger },
        restart,
      } as unknown as Parameters<typeof settleCompile>[0],
    };
  };
  const compiled = (value: CompiledOutputs): CompileOutcome<CompiledOutputs> => ({ phase: 'compiled', value });

  it('restarts the server only when a compile rewrote a pack manifest', async () => {
    const plain = server();
    await settleCompile(
      plain.server,
      compiled([
        { target: '/repo/packages/mods/skelly.ui/ui.json', reused: false },
        { target: '/repo/packages/mods/skelly.ui/pack/manifest.json', reused: true },
      ]),
    );
    expect(plain.restart).not.toHaveBeenCalled();
    expect(plain.sent).toEqual([
      { type: 'custom', event: CONTENT_COMPILE_EVENT, data: { phase: 'compiled', changed: 1 } },
    ]);

    const manifest = server();
    await settleCompile(
      manifest.server,
      compiled([{ target: '/repo/packages/mods/skelly.ui/pack/manifest.json', reused: false }]),
    );
    expect(manifest.restart).toHaveBeenCalledOnce();
  });

  it('tells open pages why a compile failed, leaving the server running', async () => {
    const failed = server();
    await settleCompile(failed.server, { phase: 'failed', error: new Error('syntax error') });

    expect(failed.restart).not.toHaveBeenCalled();
    expect(failed.sent).toEqual([
      { type: 'custom', event: CONTENT_COMPILE_EVENT, data: { phase: 'failed', message: 'syntax error' } },
    ]);
  });
});
