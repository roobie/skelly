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

/** No wheel carries less than this fraction of the weight, so a lever rule never unloads a wheel entirely. */
const MIN_LOAD_SHARE = 0.02;

/**
 * Each wheel's share of the weight, spread evenly and then tilted along each ground axis until the shares balance on the
 * centre of mass, so a spring is as stiff as the load it carries and the springs do not pitch or roll a lopsided car.
 *
 * @internal Exported for tests, which weigh a build's wheels as the models do.
 */
export const staticLoadShares = (
  axles: readonly (readonly [number, number, number])[],
  centreOfMass: readonly [number, number, number],
): number[] => {
  const count = axles.length;
  const tilt = (axis: 0 | 2): number[] => {
    const mean = axles.reduce((sum, axle) => sum + axle[axis], 0) / count;
    const spread = axles.reduce((sum, axle) => sum + (axle[axis] - mean) * (axle[axis] - mean), 0);
    const lever = spread > 0 ? (centreOfMass[axis] - mean) / spread : 0;
    return axles.map((axle) => lever * (axle[axis] - mean));
  };
  const alongX = tilt(0);
  const alongZ = tilt(2);
  const shares = axles.map((_, index) => Math.max(MIN_LOAD_SHARE, 1 / count + alongX[index]! + alongZ[index]!));
  const total = shares.reduce((sum, share) => sum + share, 0);
  return shares.map((share) => share / total);
};

interface RestingWheel {
  readonly axle: readonly [number, number, number];
  readonly rollingRadiusMetres: number;
}

/** How far above the lowest wheel's foot a wheel's own may hang and still stand on level ground with it. */
const STANDING_SLACK_METRES = 0.05;

/** Which wheels stand on level ground when the build is parked: a track's rise to its sprocket and idler hangs clear. */
export const standingAtRest = (wheels: readonly RestingWheel[]): boolean[] => {
  const feet = wheels.map(({ axle, rollingRadiusMetres }) => axle[1] - rollingRadiusMetres);
  const lowest = Math.min(...feet);
  return feet.map((foot) => foot - lowest <= STANDING_SLACK_METRES);
};

/**
 * `staticLoadShares` among the wheels that stand at rest. A wheel that hangs clear carries nothing then, but it gets
 * a standing wheel's mean share, so its spring is as stiff as theirs when a step or a bank comes up under it.
 */
export const restingLoadShares = (
  wheels: readonly RestingWheel[],
  centreOfMass: readonly [number, number, number],
): number[] => {
  const standing = standingAtRest(wheels).flatMap((stands, index) => (stands ? [index] : []));
  const shares = staticLoadShares(
    standing.map((index) => wheels[index]!.axle),
    centreOfMass,
  );
  return wheels.map((_, index) => shares[standing.indexOf(index)] ?? 1 / shares.length);
};
