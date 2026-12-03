import type { RealSeconds } from '@skelly/engine/sim';
import type { WebGLProgram, WebGLRenderer } from 'three';
import { frameAllowance, type RealClock } from './frameBudget.ts';

/** three's program, with the completion query its typings omit; it asks the driver without blocking. */
type CompilingProgram = WebGLProgram & { isReady: () => boolean };

/** The renderer's programs counted by name, so a debug load report shows which materials the program count comes from. */
export const programsByName = (renderer: WebGLRenderer): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const { name } of renderer.info.programs ?? []) {
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
};

/**
 * Without parallel compilation, compileAsync resolves before three's first-use link checks. With it, every
 * program the driver reports finished is checked in the same step, since none of those checks blocks; without
 * it, each step checks programs within a real-time budget, so a blocking link cannot hold the loading mask still.
 */
export class GpuPrograms {
  completed = 0;
  private readonly ready = new WeakSet<object>();
  private readonly budget: RealSeconds;
  private readonly now: RealClock;

  constructor(budget: RealSeconds, now: RealClock = () => performance.now()) {
    this.budget = budget;
    this.now = now;
  }

  step(renderer: WebGLRenderer): boolean {
    const pending = (renderer.info.programs ?? []).filter((program) => !this.ready.has(program)) as CompilingProgram[];
    const admit: (program: CompilingProgram) => boolean = renderer.extensions.has('KHR_parallel_shader_compile')
      ? (program) => program.isReady()
      : frameAllowance(this.budget, this.now);
    let unchecked = 0;
    for (const program of pending) {
      if (!admit(program)) {
        unchecked += 1;
        continue;
      }
      program.getUniforms();
      this.ready.add(program);
      this.completed += 1;
    }
    return unchecked === 0;
  }
}
