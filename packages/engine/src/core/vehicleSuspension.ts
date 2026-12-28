/**
 * Suspension that couples wheels: a solid axle's beam, a bogie's walking beams and an axle's anti-roll bar, read from
 * the parts that carry `vehicle.suspension` or `vehicle.antiRoll` along the wheels' support chains. A contact model
 * measures where each wheel's ground is; this says where the wheels hang and what each spring presses on its ground. It is free of Rapier and uses only exactly
 * rounded arithmetic (`packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision").
 */
import type { VehicleAntiRoll, VehicleSuspension } from './schema.ts';
import type { PlacedFitting } from './vehicleBlueprint.ts';

type Vec3 = readonly [number, number, number];

/** A wheel as the suspension reads it: the fitting drawn at it, and its axle in the vehicle frame. */
export interface SuspendedWheel {
  readonly fittingId?: string;
  readonly axle: Vec3;
}

/** Two wheels that share a beam: a solid axle's near and far wheel, or one side of a bogie's front and back wheel. */
export interface SuspensionBeam {
  readonly kind: VehicleSuspension['kind'];
  /** The part that carries the suspension. */
  readonly fittingId: string;
  /** The wheels at its two ends, as indexes into the wheels it was read for. */
  readonly ends: readonly [number, number];
  /** The vehicle-frame axis it runs along: x across for a solid axle, z along for a bogie. */
  readonly along: 0 | 2;
  /** Where it turns, in the vehicle frame. */
  readonly pivot: Vec3;
  /** Each end's place along the beam from the pivot, signed. */
  readonly offsets: readonly [number, number];
  readonly articulationMetres: number;
  /**
   * The share of the roll stiffness its springs would give if they sat at the wheels: the square of their spacing
   * over the wheels', for a solid axle, and none for a bogie, which turns freely about its pivot. The beam heaves on
   * its springs together and turns on them as if each end's were as stiff as their mean, so springs at the wheels
   * match springs of their own only where the two are equally stiff.
   */
  readonly twistShare: number;
  /** The fittings that rest wholly on the part, wheels aside, so they move with the beam. */
  readonly riders: readonly string[];
}

/**
 * An anti-roll bar across an axle's two wheels. On wheels that hang on springs of their own it is what couples them; on
 * a solid axle it stiffens the beam's turn on its springs, since it twists as the beam rolls against the body.
 */
export interface AntiRollBar {
  /** The part that carries it. */
  readonly fittingId: string;
  /** Its two wheels, as indexes into the wheels it was read for, the far side's first. */
  readonly ends: readonly [number, number];
  /**
   * What it presses each end by per metre of difference in their springs' compression: newtons as its part states
   * them, which a contact model whose springs are in other units scales with them.
   */
  readonly stiffness: number;
  /** The same per metre per second that difference changes by. */
  readonly damping: number;
}

/** What a build's suspension parts couple, and why any of them couples nothing. */
export interface SuspensionReading {
  readonly beams: readonly SuspensionBeam[];
  readonly bars: readonly AntiRollBar[];
  /** A part that carries the wrong wheels, or a wheel on two such parts; those wheels hang on their own springs. */
  readonly issues: readonly string[];
}

/** Where one wheel hangs this step. */
export interface HungWheel {
  /** How far its spring is shorter than at rest, in metres; negative where the beam lets the hub hang lower. */
  readonly compression: number;
  readonly touching: boolean;
  /** What its spring presses it onto its ground with, in the stiffness's units times metres; 0 off the ground. */
  readonly press: number;
}

type Fitting = Pick<PlacedFitting, 'id' | 'supportedBy' | 'suspension' | 'antiRoll'>;

/**
 * The spring each wheel hangs on, in the wheels' order: what the nearest part down its support chain that states one
 * says, and none for a wheel on no such part.
 */
export const springsOf = (
  placed: readonly Pick<PlacedFitting, 'id' | 'supportedBy' | 'springCyclesPerSimSecond'>[],
  wheels: readonly Pick<SuspendedWheel, 'fittingId'>[],
): readonly (number | undefined)[] => {
  const byId = new Map(placed.map((fitting) => [fitting.id, fitting]));
  return wheels.map(({ fittingId }) => {
    // Nearest first: a set visits what is added to it as it is walked, each once.
    const chain = new Set(fittingId === undefined ? [] : [fittingId]);
    let spring: number | undefined;
    for (const id of chain) {
      const fitting = byId.get(id);
      spring = fitting?.springCyclesPerSimSecond;
      if (spring !== undefined) {
        break;
      }
      for (const support of fitting?.supportedBy ?? []) {
        chain.add(support);
      }
    }
    return spring;
  });
};

/** Every fitting resting on `root`, however far down its chain, and those resting on nothing else. */
export const restingOn = (placed: readonly Fitting[], root: string) => {
  const any = new Set([root]);
  const wholly = new Set([root]);
  for (let grown = true; grown; ) {
    grown = false;
    for (const { id, supportedBy } of placed) {
      if (!any.has(id) && supportedBy.some((support) => any.has(support))) {
        any.add(id);
        grown = true;
      }
      if (!wholly.has(id) && supportedBy.length > 0 && supportedBy.every((support) => wholly.has(support))) {
        wholly.add(id);
        grown = true;
      }
    }
  }
  any.delete(root);
  wholly.delete(root);
  return { any, wholly };
};

const byAxis = (wheels: readonly SuspendedWheel[], axis: 0 | 2) => (a: number, b: number) =>
  wheels[a]!.axle[axis] - wheels[b]!.axle[axis];

/** A part with a suspension and what rests on it: the wheels it alone carries, by index, and the fittings riding it. */
interface CouplingPart<Kind extends VehicleSuspension['kind']> {
  readonly fittingId: string;
  readonly suspension: Extract<VehicleSuspension, { kind: Kind }>;
  readonly carried: readonly number[];
  readonly riders: readonly string[];
}

/** Where a beam lies between two of a part's wheels. */
interface BeamLay {
  readonly along: SuspensionBeam['along'];
  readonly ends: SuspensionBeam['ends'];
  readonly pivot: Vec3;
  readonly twistShare: number;
}

/** The part's beam between two of its wheels, or why there is none. */
const beamOf = <Kind extends VehicleSuspension['kind']>(
  { fittingId, suspension, riders }: CouplingPart<Kind>,
  wheels: readonly SuspendedWheel[],
  { along, ends, pivot, twistShare }: BeamLay,
): SuspensionBeam | string => {
  const offsets = [wheels[ends[0]]!.axle[along] - pivot[along], wheels[ends[1]]!.axle[along] - pivot[along]] as const;
  // A wheel at the pivot or both on one side of it would leave the beam no lever to share by.
  return offsets[0] > 0 && offsets[1] < 0
    ? {
        kind: suspension.kind,
        fittingId,
        ends,
        along,
        pivot,
        offsets,
        articulationMetres: suspension.articulationMetres,
        twistShare,
        riders,
      }
    : `${fittingId} turns about a point that is not between its wheels`;
};

/** A part's two wheels across the vehicle, far side first, or why it carries no such pair. */
const acrossOf = (
  { fittingId, carried }: Pick<CouplingPart<VehicleSuspension['kind']>, 'fittingId' | 'carried'>,
  wheels: readonly SuspendedWheel[],
  what: string,
): readonly [number, number] | string => {
  if (carried.length !== 2) {
    return `${fittingId} is ${what} carrying ${carried.length} wheels, not one on each side`;
  }
  // Far side first: +x is the vehicle's left, and its centreline is x = 0.
  const [far, near] = [...carried].sort(byAxis(wheels, 0)).reverse() as [number, number];
  return wheels[far]!.axle[0] > 0 && wheels[near]!.axle[0] < 0
    ? [far, near]
    : `${fittingId} is ${what} carrying both its wheels on one side`;
};

const solidBeams = (part: CouplingPart<'solid'>, wheels: readonly SuspendedWheel[]): (SuspensionBeam | string)[] => {
  const { fittingId, suspension } = part;
  const across = acrossOf(part, wheels, 'a solid axle');
  if (typeof across === 'string') {
    return [across];
  }
  // The far end first, so it has the positive offset.
  const [far, near] = across;
  const [left, right] = [wheels[far]!.axle, wheels[near]!.axle];
  const pivot: Vec3 = [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2, (left[2] + right[2]) / 2];
  const track = left[0] - right[0];
  // Springs outboard of the wheels would stiffen the axle's twist past springs of the wheels' own.
  if (suspension.springTrackMetres > track) {
    return [`${fittingId} spaces its springs ${suspension.springTrackMetres} m apart, wider than its ${track} m track`];
  }
  const spacing = suspension.springTrackMetres / track;
  return [beamOf(part, wheels, { along: 0, ends: [far, near], pivot, twistShare: spacing * spacing })];
};

const bogieBeams = (part: CouplingPart<'bogie'>, wheels: readonly SuspendedWheel[]): (SuspensionBeam | string)[] => {
  const { fittingId, suspension, carried } = part;
  const { pivot } = suspension;
  const centred = carried.filter((index) => wheels[index]!.axle[0] === pivot[0]);
  if (centred.length > 0) {
    return [`${fittingId} is a bogie with a wheel on its pivot's line, on neither side`];
  }
  const sides = [
    carried.filter((index) => wheels[index]!.axle[0] > pivot[0]),
    carried.filter((index) => wheels[index]!.axle[0] < pivot[0]),
  ];
  return sides.map((side) => {
    if (side.length !== 2) {
      return `${fittingId} is a bogie carrying ${side.length} wheels on one side, not one ahead of its pivot and one behind`;
    }
    const [back, front] = [...side].sort(byAxis(wheels, 2)) as [number, number];
    return beamOf(part, wheels, { along: 2, ends: [front, back], pivot, twistShare: 0 });
  });
};

const barOf = (
  part: Pick<CouplingPart<VehicleSuspension['kind']>, 'fittingId' | 'carried'>,
  { stiffnessNewtonsPerMetre, dampingNewtonSimSecondsPerMetre }: VehicleAntiRoll,
  wheels: readonly SuspendedWheel[],
): AntiRollBar | string => {
  const ends = acrossOf(part, wheels, 'an anti-roll bar');
  return typeof ends === 'string'
    ? ends
    : {
        fittingId: part.fittingId,
        ends,
        stiffness: stiffnessNewtonsPerMetre,
        damping: dampingNewtonSimSecondsPerMetre,
      };
};

/**
 * The beams and anti-roll bars a build's suspension parts make of its wheels. A part couples the wheels on its support
 * chain; a wheel on no such part's chain, or on a part that carries the wrong wheels, hangs on its own spring. A
 * stripped build may leave a part short of a wheel, so that is no error here; content is held to it by
 * `vehicleContentIssues`.
 */
export const suspensionOf = (placed: readonly Fitting[], wheels: readonly SuspendedWheel[]): SuspensionReading => {
  const wheelIds = new Set(wheels.flatMap(({ fittingId }) => fittingId ?? []));
  const parts = placed.flatMap(({ id, suspension, antiRoll }) => {
    if (!(suspension || antiRoll)) {
      return [];
    }
    const { any, wholly } = restingOn(placed, id);
    const carried = wheels.flatMap(({ fittingId }, index) =>
      fittingId !== undefined && any.has(fittingId) ? [index] : [],
    );
    const riders = [...wholly].filter((rider) => !wheelIds.has(rider));
    return [{ fittingId: id, suspension, antiRoll, carried, riders }];
  });
  const claims = wheels.map((_, index) => parts.filter(({ carried }) => carried.includes(index)).length);
  const shared = claims.flatMap((count, index) =>
    count > 1 ? [`${wheels[index]!.fittingId} rests on ${count} suspension parts`] : [],
  );
  const read = parts.flatMap(({ suspension, antiRoll, ...part }) => {
    const coupled = { ...part, carried: part.carried.filter((index) => claims[index] === 1) };
    return [
      ...(suspension?.kind === 'solid' ? solidBeams({ ...coupled, suspension }, wheels) : []),
      ...(suspension?.kind === 'bogie' ? bogieBeams({ ...coupled, suspension }, wheels) : []),
      ...(antiRoll ? [barOf(coupled, antiRoll, wheels)] : []),
    ];
  });
  const coupling = read.filter((each) => typeof each !== 'string');
  return {
    beams: coupling.filter((beam): beam is SuspensionBeam => 'kind' in beam),
    bars: coupling.filter((bar): bar is AntiRollBar => !('kind' in bar)),
    issues: [...shared, ...read.filter((issue): issue is string => typeof issue === 'string')],
  };
};

const ON_ITS_OWN = { compression: 0, touching: false, press: 0 } as const;

/** A wheel on its own spring touches only ground within its spring's reach. */
const hangAlone = (ground: number | undefined, stiffness: number): HungWheel =>
  ground !== undefined && ground >= 0 ? { compression: ground, touching: true, press: stiffness * ground } : ON_ITS_OWN;

/**
 * Where a beam's two wheels hang, the beam quasi-static and massless. Its springs push down at the pivot with the
 * wheels' stiffness together, and resist its turn by `twistShare` of what springs at the wheels would, and by an
 * anti-roll bar's `bar` stiffness at its ends. Both wheels stand on their ground while their ends differ by no more than
 * the articulation and neither would have to pull; otherwise the beam rests on the end whose ground is higher, the other
 * end hangs as far as balance or the articulation lets it, and the end it rests on takes the whole push.
 */
const hangBeam = (
  { offsets: [u1, u2], articulationMetres: limit, twistShare }: SuspensionBeam,
  grounds: readonly [number | undefined, number | undefined],
  [k1, k2]: readonly [number, number],
  bar: number,
): [HungWheel, HungWheel] => {
  const [a, b] = [u1, -u2];
  const span = a + b;
  const heave = k1 + k2;
  // A bar pressing its ends apart by `bar` per metre they differ turns the beam as a twist of `bar` times its span.
  const twist = (twistShare * (k1 * a * a + k2 * b * b)) / span + bar * span;
  /** The push at the pivot when the ends stand at `x1` and `x2`, as the two ends' loads. */
  const loads = (x1: number, x2: number): [number, number] => {
    const pivot = heave * ((b * x1 + a * x2) / span);
    const turn = twist * (x1 - x2);
    return [(pivot * b + turn) / span, (pivot * a - turn) / span];
  };
  /** The beam on one end: the other drops until it would carry nothing, or as far as the articulation lets it. */
  const onOneEnd = (end: 0 | 1, x: number): [HungWheel, HungWheel] => {
    const lever = end === 0 ? a : b;
    const drop = Math.min(limit, (heave * lever * x) / (twist + (heave * lever * lever) / span));
    const pivot = x - (lever * drop) / span;
    if (!(pivot > 0)) {
      return [ON_ITS_OWN, ON_ITS_OWN];
    }
    const touching = { compression: x, touching: true, press: heave * pivot };
    const hanging = { compression: x - drop, touching: false, press: 0 };
    return end === 0 ? [touching, hanging] : [hanging, touching];
  };
  const [g1, g2] = grounds;
  if (g1 === undefined || g2 === undefined) {
    if (g1 !== undefined) {
      return onOneEnd(0, g1);
    }
    return g2 === undefined ? [ON_ITS_OWN, ON_ITS_OWN] : onOneEnd(1, g2);
  }
  if (g1 - g2 > limit) {
    return onOneEnd(0, g1);
  }
  if (g2 - g1 > limit) {
    return onOneEnd(1, g2);
  }
  const [f1, f2] = loads(g1, g2);
  if (f1 >= 0 && f2 >= 0) {
    return [
      { compression: g1, touching: true, press: f1 },
      { compression: g2, touching: true, press: f2 },
    ];
  }
  if (f1 < 0 && f2 < 0) {
    return [ON_ITS_OWN, ON_ITS_OWN];
  }
  return f2 < 0 ? onOneEnd(0, g1) : onOneEnd(1, g2);
};

/**
 * Where two wheels on springs of their own hang when an anti-roll bar of stiffness `bar` couples them. Each presses its
 * ground by its spring and by the bar's push for how far its compression exceeds the other's. A wheel the bar would have
 * to pull onto its ground leaves it instead, hanging where its spring and the bar balance, and its partner then takes
 * the bar's push against that hanging wheel.
 */
const hangBarred = (
  bar: number,
  [g1, g2]: readonly [number | undefined, number | undefined],
  [k1, k2]: readonly [number, number],
): [HungWheel, HungWheel] => {
  /** One wheel on its ground at `x`; the other hangs where it carries nothing. */
  const onOne = (end: 0 | 1, x: number): [HungWheel, HungWheel] => {
    const [own, other] = end === 0 ? [k1, k2] : [k2, k1];
    const hang = (bar * x) / (other + bar);
    const touching = { compression: x, touching: true, press: own * x + bar * (x - hang) };
    const hanging = { compression: hang, touching: false, press: 0 };
    return end === 0 ? [touching, hanging] : [hanging, touching];
  };
  const [on1, on2] = [g1 !== undefined && g1 >= 0, g2 !== undefined && g2 >= 0];
  if (!(on1 && on2)) {
    if (on1) {
      return onOne(0, g1!);
    }
    return on2 ? onOne(1, g2!) : [ON_ITS_OWN, ON_ITS_OWN];
  }
  const roll = bar * (g1! - g2!);
  const [f1, f2] = [k1 * g1! + roll, k2 * g2! - roll];
  // The two push no less than nothing together, so at most one of them would have to pull.
  if (f2 < 0) {
    return onOne(0, g1!);
  }
  if (f1 < 0) {
    return onOne(1, g2!);
  }
  return [
    { compression: g1!, touching: true, press: f1 },
    { compression: g2!, touching: true, press: f2 },
  ];
};

/** The beams and anti-roll bars that couple a build's wheels, the bars' stiffness in the springs' units. */
export type WheelCoupling = Pick<SuspensionReading, 'beams' | 'bars'>;

/**
 * Where each wheel hangs, given the compression at which it would meet its ground (`undefined` for no ground in reach)
 * and its spring's stiffness. A wheel on a beam may meet ground below its spring's rest length, as far as the
 * articulation, so a contact model casts those wheels that much further. A bar on a beam's part stiffens that beam's
 * turn; a bar on wheels that hang on their own springs couples those springs.
 */
export const hangWheels = (
  { beams, bars }: WheelCoupling,
  grounds: readonly (number | undefined)[],
  stiffness: readonly number[],
): HungWheel[] => {
  const hung = grounds.map((ground, index) => hangAlone(ground, stiffness[index]!));
  const barred = new Map(bars.map((bar) => [bar.fittingId, bar]));
  const pairOf = ([first, second]: readonly [number, number]) =>
    [
      [grounds[first], grounds[second]],
      [stiffness[first]!, stiffness[second]!],
    ] as const;
  for (const beam of beams) {
    const [first, second] = beam.ends;
    [hung[first], hung[second]] = hangBeam(beam, ...pairOf(beam.ends), barred.get(beam.fittingId)?.stiffness ?? 0);
    barred.delete(beam.fittingId);
  }
  for (const { ends, stiffness: bar } of barred.values()) {
    const [first, second] = ends;
    [hung[first], hung[second]] = hangBarred(bar, ...pairOf(ends));
  }
  return hung;
};

/** One wheel's state as an anti-roll bar's damping finds it. */
export interface BarDampedWheel {
  /** How fast its spring is compressing; `undefined` for a wheel off its ground. */
  readonly compressing: number | undefined;
  /** The force it already presses its ground with. */
  readonly force: number;
  /** The most force it may press its ground with. */
  readonly peak: number;
}

/**
 * What force each wheel gains from the anti-roll bars' damping. A bar only moves force from one of its wheels to the
 * other, so the pair's gains always sum to zero: it moves no more than the giving wheel has nor than the taking wheel
 * has room for, since a tyre cannot pull and a clamped push would leave the bar adding energy. A bar whose wheels are not
 * both on their ground damps nothing.
 */
export const barDamping = (bars: readonly AntiRollBar[], wheels: readonly BarDampedWheel[]): number[] => {
  const forces = wheels.map(({ force }) => force);
  const added = wheels.map(() => 0);
  for (const { ends, damping } of bars) {
    const [first, second] = ends;
    const [rate1, rate2] = [wheels[first]!.compressing, wheels[second]!.compressing];
    if (rate1 !== undefined && rate2 !== undefined) {
      const wanted = damping * (rate1 - rate2);
      const [giver, taker] = wanted < 0 ? [first, second] : [second, first];
      const moved = Math.min(Math.abs(wanted), forces[giver]!, wheels[taker]!.peak - forces[taker]!);
      for (const [end, gain] of [
        [giver, -moved],
        [taker, moved],
      ] as const) {
        forces[end]! += gain;
        added[end]! += gain;
      }
    }
  }
  return added;
};

/** How far a beam's pivot sits above where it rests, and how steeply the beam rises towards its first end. */
export interface BeamPose {
  readonly lift: number;
  /** Rise per metre along the beam's axis. */
  readonly slope: number;
}

/** A beam's pose from how high each wheel's hub stands, indexed like the wheels it was read for. */
export const beamPose = (
  { ends: [first, second], offsets: [u1, u2] }: SuspensionBeam,
  heights: readonly number[],
): BeamPose => {
  const [h1, h2] = [heights[first]!, heights[second]!];
  const slope = (h1 - h2) / (u1 - u2);
  return { lift: h1 - slope * u1, slope };
};
