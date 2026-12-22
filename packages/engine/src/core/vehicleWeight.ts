/**
 * How a build's weight rests on its wheels when it stands still: each wheel's share, by the lever rule about its centre
 * of mass. A contact model sizes each wheel's spring by it, and the drive's grip is read from it
 * (`vehicleTraction.ts`, `tractionOf`). It is free of Rapier and uses only exactly rounded arithmetic
 * (`packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision").
 */

type Vec3 = readonly [number, number, number];

/** No wheel carries less than this fraction of the weight, so a lever rule never unloads a wheel entirely. */
const MIN_LOAD_SHARE = 0.02;

/**
 * Wheels whose places off one line add up to less than this, squared, stand in line. The mean of three equal places can
 * round off them, and a lever over that remainder would be past all bounds.
 */
const IN_LINE_SQUARE_METRES = 1e-6;

const dot = (a: readonly number[], b: readonly number[]): number => a.reduce((sum, each, at) => sum + each * b[at]!, 0);

/**
 * Each wheel's share of the weight before the floor: even, then tilted by the centre of mass across and along at once,
 * so a footprint that is no rectangle, such as one short of a wheel, balances too. Wheels in line hold nothing up
 * across their line, so they balance on the nearest point of it.
 */
const leverShares = (axles: readonly Vec3[], centreOfMass: Vec3): number[] => {
  const count = axles.length;
  const meanOf = (axis: 0 | 2): number => axles.reduce((sum, axle) => sum + axle[axis], 0) / count;
  const [meanX, meanZ] = [meanOf(0), meanOf(2)];
  const x = axles.map((axle) => axle[0] - meanX);
  const z = axles.map((axle) => axle[2] - meanZ);
  const [centreX, centreZ] = [centreOfMass[0] - meanX, centreOfMass[2] - meanZ];
  const [spreadX, spreadZ, slant] = [dot(x, x), dot(z, z), dot(x, z)];
  const spread = spreadX + spreadZ;
  if (spread === 0) {
    return axles.map(() => 1 / count);
  }
  const area = spreadX * spreadZ - slant * slant;
  // For wheels nearly in line, `area / spread` is the sum of their squared places off it.
  const [leverX, leverZ] =
    area > IN_LINE_SQUARE_METRES * spread
      ? [(centreX * spreadZ - centreZ * slant) / area, (centreZ * spreadX - centreX * slant) / area]
      : [centreX / spread, centreZ / spread];
  return axles.map((_, index) => 1 / count + leverX * x[index]! + leverZ * z[index]!);
};

/**
 * A share of the weight each wheel does not exceed with the centre of mass anywhere between `from` and `to`, and the
 * share it takes where they are one point. Before the floor a share is straight in the centre of mass, so it is most
 * and least at an end; a wheel's share is at most its most over the least the floored shares add up to.
 */
export const mostLoadShares = (axles: readonly Vec3[], from: Vec3, to: Vec3): number[] => {
  const [atFrom, atTo] = [leverShares(axles, from), leverShares(axles, to)];
  const least = atFrom.reduce((sum, share, index) => sum + Math.max(MIN_LOAD_SHARE, Math.min(share, atTo[index]!)), 0);
  return atFrom.map((share, index) => Math.max(MIN_LOAD_SHARE, Math.max(share, atTo[index]!)) / least);
};

/**
 * Each wheel's share of the weight, spread evenly and then tilted along each ground axis until the shares balance on the
 * centre of mass, so a spring is as stiff as the load it carries and the springs do not pitch or roll a lopsided car.
 */
export const staticLoadShares = (axles: readonly Vec3[], centreOfMass: Vec3): number[] =>
  mostLoadShares(axles, centreOfMass, centreOfMass);

/** A wheel as its weight reads it: its axle in the vehicle frame, and how far below the axle it meets the ground. */
export interface RestingWheel {
  readonly axle: Vec3;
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
export const restingLoadShares = (wheels: readonly RestingWheel[], centreOfMass: Vec3): number[] => {
  const standing = standingAtRest(wheels).flatMap((stands, index) => (stands ? [index] : []));
  const shares = staticLoadShares(
    standing.map((index) => wheels[index]!.axle),
    centreOfMass,
  );
  return wheels.map((_, index) => shares[standing.indexOf(index)] ?? 1 / shares.length);
};
