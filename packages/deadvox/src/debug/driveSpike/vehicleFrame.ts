import { Vector3 } from 'three';

/** The vehicle frame's axes: z forward, y up, and x to the left of a driver facing forward. */
export const FORWARD: Readonly<Vector3> = new Vector3(0, 0, 1);
export const UP: Readonly<Vector3> = new Vector3(0, 1, 0);
export const LEFT: Readonly<Vector3> = new Vector3(1, 0, 0);

export const GRAVITY = 9.81;

/** How far apart along the car two wheels' axle points may lie and still count as one axle, as twin tyres do. */
const SAME_AXLE_METRES = 0.05;

/** The car's wheels grouped into axles by where they sit along it, front axle first, each as indices into its wheels. */
export const axlesOf = ({
  wheels,
}: {
  readonly wheels: readonly { readonly axle: readonly number[] }[];
}): number[][] => {
  const axles: { z: number; wheels: number[] }[] = [];
  wheels.forEach(({ axle: [, , z = 0] }, index) => {
    const axle = axles.find((each) => Math.abs(each.z - z) <= SAME_AXLE_METRES);
    if (axle) {
      axle.wheels.push(index);
    } else {
      axles.push({ z, wheels: [index] });
    }
  });
  return axles.sort((a, b) => b.z - a.z).map((axle) => axle.wheels);
};

/**
 * The distance from the steered axles to the unsteered ones, each group at the mean of its stations, so a tandem rear
 * turns about its middle. A build with only steered or only unsteered wheels has no such pair, so it falls back to the
 * span of its end axles, which is zero for a build on one axle or none.
 */
export const wheelbaseOf = ({
  wheels,
}: {
  readonly wheels: readonly { readonly axle: readonly number[]; readonly steered: boolean }[];
}): number => {
  const stations = axlesOf({ wheels }).map((axle) => ({
    z: wheels[axle[0]!]!.axle[2] ?? 0,
    steered: axle.some((index) => wheels[index]!.steered),
  }));
  const meanOf = (group: readonly { z: number }[]): number => group.reduce((sum, { z }) => sum + z, 0) / group.length;
  const steered = stations.filter((station) => station.steered);
  const unsteered = stations.filter((station) => !station.steered);
  if (steered.length > 0 && unsteered.length > 0) {
    return Math.abs(meanOf(steered) - meanOf(unsteered));
  }
  return stations.length > 0 ? stations[0]!.z - stations.at(-1)!.z : 0;
};
