import { SOLVER_PENETRATION_BLOCKS } from '@skelly/engine/vehicles';
import { BENCH_BLOCK, type ImpactBench } from '../src/debug/driveSpike/impactBench.ts';
import type { Build } from '../src/vehicleImpact/impactBuilds.ts';
import { centreMetres } from '../src/vehicleImpact/impactProxies.ts';
import { endPoseDepth, type Mover, type Pose, sweptPenetration } from './sweptPenetration.ts';

export const ALLOWANCE_METRES = SOLVER_PENETRATION_BLOCKS * BENCH_BLOCK;

const buildPose = (build: Build): Pose => {
  const { x, y, z } = build.body.translation();
  const { x: qx, y: qy, z: qz, w } = build.body.rotation();
  return { position: [x, y, z], rotation: [qx, qy, qz, w] };
};

/**
 * The two independent probes of the no-crossing envelope, neither using the solver's CCD: they read where a build and each
 * person stood before a step and after it, and check every pair at the end poses and at every instant between. A speed,
 * a size, a mass or a turn the envelope misses shows as penetration beyond the solver's allowance.
 */
export class CrossingProbe {
  /** The deepest any pair overlapped at an end pose, in metres, over every step so far. */
  endDepth = 0;
  /** Whether every pair stayed within the allowance at every instant of every step so far. */
  swept = true;
  private readonly bench: ImpactBench;
  private readonly buildId: number;
  private readonly ids: readonly string[];

  constructor(bench: ImpactBench, buildId: number, ids: readonly string[]) {
    this.bench = bench;
    this.buildId = buildId;
    this.ids = ids;
  }

  /** One bench step, probed. */
  step(): void {
    const build = this.bench.layer.builds.get(this.buildId)!;
    const [buildFrom, personsFrom] = [buildPose(build), this.people()];
    this.bench.step();
    const [buildTo, personsTo] = [buildPose(build), this.people()];
    const hull: Mover = {
      boxes: build.colliders.map(({ centre, half }) => ({ centre, half })),
      from: buildFrom,
      to: buildTo,
    };
    for (const [index, { half, position }] of personsFrom.entries()) {
      const person: Mover = {
        boxes: [{ centre: [0, 0, 0], half }],
        from: { position, rotation: [0, 0, 0, 1] },
        to: { position: personsTo[index]!.position, rotation: [0, 0, 0, 1] },
      };
      this.endDepth = Math.max(this.endDepth, endPoseDepth(hull, person));
      this.swept = this.swept && sweptPenetration(hull, person, ALLOWANCE_METRES).ok;
    }
  }

  private people() {
    return this.ids.map((id) => {
      const body = this.bench.layer.bodyOf(id)!;
      return {
        position: centreMetres(body, BENCH_BLOCK),
        half: [body.halfWidth * BENCH_BLOCK, (body.height / 2) * BENCH_BLOCK, body.halfWidth * BENCH_BLOCK] as const,
      };
    });
  }
}
