import { realSeconds } from '@skelly/engine/sim';
import type { WebGLRenderer } from 'three';
import { expect, it, vi } from 'vitest';
import { GpuPrograms } from '../src/render/gpuPrograms.ts';

const BUDGET = realSeconds(0.008);

/** A program whose first-use check costs `checkMs` on the fake clock. */
const program = (clock = { ms: 0 }, checkMs = 0, complete = true) => {
  const state = { complete };
  return {
    state,
    isReady: vi.fn(() => state.complete),
    getUniforms: vi.fn(() => {
      clock.ms += checkMs;
    }),
  };
};

const rendererWith = (programs: readonly object[], parallel: boolean) =>
  ({
    info: { programs },
    extensions: { has: (name: string) => parallel && name === 'KHR_parallel_shader_compile' },
  }) as unknown as WebGLRenderer;

it('without parallel compilation, checks programs until a frame spends its real-time budget, and at least one per frame', () => {
  const clock = { ms: 0 };
  const slow = program(clock, 20);
  const fast = [program(clock, 3), program(clock, 3), program(clock, 3), program(clock, 3)];
  const renderer = rendererWith([slow, ...fast], false);
  const programs = new GpuPrograms(BUDGET, () => clock.ms);
  const checked = () => [slow, ...fast].map((each) => each.getUniforms.mock.calls.length);
  expect(programs.step(renderer)).toBe(false);
  expect(checked()).toEqual([1, 0, 0, 0, 0]);
  expect(programs.step(renderer)).toBe(false);
  expect(checked()).toEqual([1, 1, 1, 1, 0]);
  expect(programs.step(renderer)).toBe(true);
  expect(programs.step(renderer)).toBe(true);
  expect(checked()).toEqual([1, 1, 1, 1, 1]);
});

it('with parallel compilation, checks every finished program in one step and waits only for those still compiling', () => {
  const clock = { ms: 0 };
  const finished = [program(clock, 20), program(clock, 20), program(clock, 20)];
  const compiling = program(clock, 20, false);
  const renderer = rendererWith([...finished, compiling], true);
  const programs = new GpuPrograms(BUDGET, () => clock.ms);
  expect(programs.step(renderer)).toBe(false);
  for (const each of finished) {
    expect(each.getUniforms).toHaveBeenCalledOnce();
  }
  expect(compiling.getUniforms).not.toHaveBeenCalled();
  expect(programs.completed).toBe(finished.length);
  expect(programs.step(renderer)).toBe(false);
  expect(programs.completed).toBe(finished.length);
  compiling.state.complete = true;
  expect(programs.step(renderer)).toBe(true);
  expect(compiling.getUniforms).toHaveBeenCalledOnce();
  expect(programs.completed).toBe(finished.length + 1);
});
