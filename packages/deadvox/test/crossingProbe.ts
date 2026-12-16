import { SOLVER_PENETRATION_BLOCKS } from '@skelly/engine/vehicles';
import { BENCH_BLOCK, type ImpactBench } from '../src/debug/driveSpike/impactBench.ts';
import type { Build } from '../src/vehicleImpact/impactBuilds.ts';
import { centreMetres } from '../src/vehicleImpact/impactProxies.ts';
import { endPoseDepth, type Mover, type Pose, sweptPenetration } from './sweptPenetration.ts';

export const ALLOWANCE_METRES = SOLVER_PENETRATION_BLOCKS * BENCH_BLOCK;

type Vec3 = readonly [number, number, number];

const buildPose = (build: Build): Pose => {
  const { x, y, z } = build.body.translation();
  const { x: qx, y: qy, z: qz, w } = build.body.rotation();
  return { position: [x, y, z], rotation: [qx, qy, qz, w] };
};

const turn = ([qx, qy, qz, qw]: Pose['rotation'], [x, y, z]: Vec3): Vec3 => {
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx)];
};

const worldCentre = ({ position, rotation }: Pose, centre: Vec3): Vec3 => {
  const [x, y, z] = turn(rotation, centre);
  return [position[0] + x, position[1] + y, position[2] + z];
};

/**
 * The two independent probes of the no-crossing envelope, neither using the solver's CCD: they read where a build and each
 * person stood before a step and after it, and check every pair at the end poses and at every instant between. A speed,
 * a size, a mass or a turn the envelope misses shows as penetration beyond the solver's allowance.
 *
 * The probe keeps its own record of where each collider of the build stood when the last step ended, so a fitting the host
 * placed before a step is seen to travel from there, whatever the layer thinks of it.
 */
export class CrossingProbe {
  /** The deepest any pair overlapped at an end pose, in metres, over every step so far. */
  endDepth = 0;
  /** Whether every pair stayed within the allowance at every instant of every step so far. */
  swept = true;
  private readonly bench: ImpactBench;
  private readonly buildId: number;
  private readonly ids: readonly string[];
  private centres: Vec3[];

  constructor(bench: ImpactBench, buildId: number, ids: readonly string[]) {
    this.bench = bench;
    this.buildId = buildId;
    this.ids = ids;
    this.centres = this.centresNow();
  }

  /** One bench step, probed. */
  step(): void {
    const build = this.bench.layer.builds.get(this.buildId)!;
    const [buildFrom, personsFrom, centresFrom] = [buildPose(build), this.people(), this.centres];
    this.bench.step();
    this.centres = this.centresNow();
    const [buildTo, personsTo] = [buildPose(build), this.people()];
    const movers = this.movers(buildFrom, buildTo, centresFrom).filter(({ boxes }) => boxes.length > 0);
    for (const [index, { half, position }] of personsFrom.entries()) {
      const person: Mover = {
        boxes: [{ centre: [0, 0, 0], half }],
        from: { position, rotation: [0, 0, 0, 1] },
        to: { position: personsTo[index]!.position, rotation: [0, 0, 0, 1] },
      };
      for (const mover of movers) {
        this.endDepth = Math.max(this.endDepth, endPoseDepth(mover, person));
        this.swept = this.swept && sweptPenetration(mover, person, ALLOWANCE_METRES).ok;
      }
    }
  }

  private centresNow(): Vec3[] {
    return this.bench.layer.builds.get(this.buildId)!.colliders.map(({ centre }) => centre);
  }

  /** The colliders that kept their place in the build's frame move as one body; each that moved is a mover of its own. */
  private movers(from: Pose, to: Pose, centresFrom: readonly Vec3[]): Mover[] {
    const { colliders } = this.bench.layer.builds.get(this.buildId)!;
    const stays = colliders.map(({ centre }, index) =>
      centre.every((value, axis) => value === centresFrom[index]![axis]),
    );
    return [
      { boxes: colliders.filter((_, index) => stays[index]).map(({ centre, half }) => ({ centre, half })), from, to },
      ...colliders.flatMap(({ centre, half }, index): Mover[] =>
        stays[index]
          ? []
          : [
              {
                boxes: [{ centre: [0, 0, 0], half }],
                from: { position: worldCentre(from, centresFrom[index]!), rotation: from.rotation },
                to: { position: worldCentre(to, centre), rotation: to.rotation },
              },
            ],
      ),
    ];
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
