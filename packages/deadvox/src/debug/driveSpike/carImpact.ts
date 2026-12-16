import type { ImpactCollider } from '../../vehicleImpact/groups.ts';
import type { Build, BuildCollider, ImpactBuilds, LocalBox } from '../../vehicleImpact/impactBuilds.ts';
import type { CarModel } from './carModel.ts';
import type { SpikeBody } from './contactModel.ts';
import type { WheelPose } from './driveInput.ts';

/** The driven car's identity among the builds the impact layer knows. */
export const CAR_BUILD = 1;

type Vec3 = readonly [number, number, number];

/** The hull's colliders as the world made them, with the boxes they were made from, in the car's frame and metres. */
export interface HullCollider {
  readonly collider: ImpactCollider;
  readonly min: Vec3;
  readonly max: Vec3;
}

const partId = (prefix: string, index: number): string => `${prefix}-${String(index).padStart(3, '0')}`;

interface Gear {
  readonly axle: Vec3;
  readonly box: LocalBox;
  readonly fittingId: string;
  readonly partId: string;
  entry: BuildCollider | undefined;
}

/**
 * The driven car as the impact layer's build: its hull as the colliders the car already has, and each wheel as a box of
 * running gear that follows the wheel as its suspension moves it. The gear is in the solve only while a participant is
 * near, because any extra collider on the body reorders the solver's contacts and so changes how a car meets a step, so
 * a car with nobody near drives exactly as it does without the layer.
 */
export class CarImpact {
  private readonly builds: ImpactBuilds;
  private readonly build: Build;
  private readonly gear: Gear[];

  constructor(builds: ImpactBuilds, body: SpikeBody, car: CarModel, hull: readonly HullCollider[]) {
    this.builds = builds;
    this.gear = car.wheels.map(({ fittingId, axle, widthMetres, rollingRadiusMetres }, index) => ({
      axle,
      fittingId: fittingId ?? partId('wheel', index),
      partId: partId('gear', index),
      box: { half: [widthMetres / 2, rollingRadiusMetres, rollingRadiusMetres], centre: axle },
      entry: undefined,
    }));
    this.build = builds.add(
      CAR_BUILD,
      body,
      this.gear.map(({ box }) => box),
    );
    for (const [index, { collider, min, max }] of hull.entries()) {
      builds.attach(
        this.build,
        collider,
        { buildId: CAR_BUILD, fittingId: 'hull', partId: partId('hull', index), role: 'hull' },
        {
          half: [(max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2],
          centre: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
        },
      );
    }
  }

  /** Puts each wheel's box where its suspension holds the wheel, and the gear in the solve or out of it. */
  follow(poses: readonly WheelPose[], gearInSolve: boolean): void {
    for (const [index, gear] of this.gear.entries()) {
      const { axle, box } = gear;
      const centre: Vec3 = [axle[0], axle[1] + (poses[index]?.suspensionMetres ?? 0), axle[2]];
      if (!gearInSolve) {
        this.release(gear);
      } else if (gear.entry) {
        this.builds.place(gear.entry, centre);
      } else {
        gear.entry = this.builds.attachGear(
          this.build,
          { buildId: CAR_BUILD, fittingId: gear.fittingId, partId: gear.partId, role: 'gear' },
          { half: box.half, centre },
        );
      }
    }
  }

  private release(gear: Gear): void {
    if (gear.entry) {
      this.builds.detach(this.build, gear.entry);
      gear.entry = undefined;
    }
  }

  dispose(): void {
    this.builds.remove(CAR_BUILD);
  }
}
