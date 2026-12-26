import { describe, expect, it } from 'vitest';
import { boxSource, type ConvexSource, convexPiece } from '../src/core/convexQuery.ts';
import type { Vec3 } from '../src/core/coords.ts';
import { type GroundAt, groundOf, rampStandsIn, restingFrame } from '../src/core/vehicleLie.ts';
import { applyPose, type RigidPose } from '../src/core/vehiclePose.ts';

const BLOCK = 0.5;

/** A body from axle height down to `under` below it, between four hubs. */
const belly: ConvexSource = boxSource({ min: [-0.8, -0.1, -1.5], max: [0.8, 0.6, 1.5] });
const hubs: Vec3[] = [-1.2, 1.2].flatMap((z) => [-0.8, 0.8].map((x): Vec3 => [x, 0, z]));
const tyres = hubs.map(([x, y, z]) =>
  boxSource({ min: [x - 0.1, y - 0.3, z - 0.3], max: [x + 0.1, y + 0.3, z + 0.3] }),
);

const flat: GroundAt = () => 0;
/** Ground rising a sixth of a metre in each metre along +z. */
const RISE = 1 / 6;
const hill: GroundAt = (_x, z) => RISE * z;

const at = (height: number, pitch = 0): RigidPose => {
  const [sin, cos] = [Math.sin(pitch), Math.cos(pitch)];
  return { rotation: [1, 0, 0, 0, cos, -sin, 0, sin, cos], translation: [0, height, 0] };
};

/** Opposite hubs a metre up and on the floor, with ground halfway between under the middle of the car. */
const terraces: GroundAt = (x, z) => {
  if (Math.abs(x) < 0.7 || Math.abs(z) < 1.1) {
    return 0.5;
  }
  return x * z > 0 ? 1 : 0;
};

/** How high the lowest corner of `solid` stands above `ground`. */
const gapOf = (solid: ConvexSource, frame: RigidPose, ground: GroundAt): number =>
  Math.min(
    ...solid.vertices.map((vertex) => {
      const [x, y, z] = applyPose(frame, vertex);
      return y - ground(x, z, y + 1, y - 1)!;
    }),
  );

const upOf = ({ rotation }: RigidPose): Vec3 => [rotation[1], rotation[4], rotation[7]];

/** The pose of a case whose ground holds the car. */
const held = (pose: ReturnType<typeof restingFrame>): RigidPose => {
  if (typeof pose === 'string') {
    throw new Error(`The ground does not hold the car: ${pose}`);
  }
  return pose;
};

const lie = (frame: RigidPose, ground: GroundAt) =>
  restingFrame({ solid: [belly], hubs }, frame, { ground, blockSize: BLOCK });

describe('a car without wheels', () => {
  it('lies level on flat ground with its belly on it, however nose-down it stood', () => {
    const lying = held(lie(at(0.3, 0.2), flat));
    expect(gapOf(belly, lying, flat)).toBeCloseTo(0, 6);
    expect(upOf(lying)[1]).toBeCloseTo(1, 9);
  });

  it('lies along a slope, not level', () => {
    const lying = held(lie(at(0.5), hill));
    const up = upOf(lying);
    expect(-up[2] / up[1]).toBeCloseTo(RISE, 6);
    expect(gapOf(belly, lying, hill)).toBeCloseTo(0, 6);
  });

  it('rests on a crest that rises between its corners', () => {
    const crest: GroundAt = (_x, z) => (Math.abs(z) < BLOCK ? 0.2 : 0);
    const lying = held(lie(at(0.6), crest));
    const [, y] = applyPose(lying, [0, -0.1, 0]);
    expect(y).toBeCloseTo(0.2, 6);
  });

  it('does not take ground that is not there to read for a hole', () => {
    const unread: GroundAt = (_x, z) => (z > 0 ? undefined : 0);
    const loaded = (_x: number, z: number) => z <= 0;
    expect(restingFrame({ solid: tyres, hubs }, at(0.3), { ground: unread, loaded, blockSize: BLOCK })).toBe('noHold');
  });

  it('has nowhere to lie where a hub has no ground under it', () => {
    const edge: GroundAt = (_x, z) => (z > 0 ? undefined : 0);
    expect(lie(at(0.5), edge)).toBe('noGround');
  });

  it('is not held by ground too uneven under its hubs, whatever its belly would rest on', () => {
    expect(lie(at(1), terraces)).toBe('noHold');
  });

  it('takes each wheel wherever the ground holds it without any', () => {
    const grounds: GroundAt[] = [
      flat,
      hill,
      terraces,
      (x, z) => (x > 0 && z > 0 ? 0.6 : 0),
      (x, z) => 0.12 * x * z,
      (x, z) => (Math.abs(z) < BLOCK ? 0.4 : 0.05 * Math.sign(x)),
      (x) => (x > 0.7 ? 0.45 : 0),
      (x, z) => (Math.abs(x) > 0.7 && z > 1.1 ? -1.5 : 0),
    ];
    let lain = 0;
    for (const ground of grounds) {
      const lying = lie(at(1), ground);
      if (typeof lying !== 'string') {
        lain += 1;
        for (const tyre of tyres) {
          const wheeled = { solid: [tyre], hubs };
          expect(restingFrame(wheeled, lying, { ground, blockSize: BLOCK, onlyRaise: true })).not.toBeTypeOf('string');
        }
      }
    }
    expect(lain).toBeGreaterThan(1);
    expect(lain).toBeLessThan(grounds.length);
  });

  it('is never laid where it could not take a wheel again', () => {
    // Levelling a nose-down car carries its front hubs a little forward, past where the ground may end.
    for (const end of [1.19, 1.21]) {
      const edge: GroundAt = (_x, z) => (z > end ? undefined : 0);
      const lying = lie(at(0.6, 0.2), edge);
      if (typeof lying === 'string') {
        expect(end).toBe(1.19);
      } else {
        const wheeled = { solid: tyres, hubs };
        const stood = restingFrame(wheeled, lying, { ground: edge, blockSize: BLOCK, onlyRaise: true });
        expect(stood).not.toBeTypeOf('string');
      }
    }
  });
});

describe('a car taking a wheel', () => {
  const stand = (frame: RigidPose, ground: GroundAt) =>
    restingFrame({ solid: tyres, hubs }, frame, { ground, blockSize: BLOCK, onlyRaise: true });

  it('is raised until its tyres are clear of the ground', () => {
    const stood = held(stand(held(lie(at(0.5), flat)), flat));
    for (const tyre of tyres) {
      expect(gapOf(tyre, stood, flat)).toBeCloseTo(0, 6);
    }
  });

  it('is raised clear of ground that stands under a hub between the points its cells are read at', () => {
    const pins: GroundAt = (x, z) =>
      hubs.some(([hx, , hz]) => Math.abs(x - hx) < 0.02 && Math.abs(z - hz) < 0.02) ? 0.2 : 0;
    // Each tyre in two halves that meet over its hub, as the pieces of a real wheel do.
    const halves = hubs.flatMap(([x, y, z]) =>
      [-0.3, 0].map((back) =>
        boxSource({ min: [x - 0.1, y - 0.3, z + back], max: [x + 0.1, y + 0.3, z + back + 0.3] }),
      ),
    );
    const stood = held(
      restingFrame({ solid: halves, hubs }, at(0.3), { ground: pins, blockSize: BLOCK, onlyRaise: true }),
    );
    for (const [x, , z] of hubs) {
      expect(applyPose(stood, [x, -0.3, z])[1]).toBeGreaterThanOrEqual(0.2 - 1e-9);
    }
  });

  it('does not move where it already stands on them', () => {
    const standing = at(0.3);
    expect(stand(standing, flat)).toBe(standing);
  });

  it('is never lowered', () => {
    const high = at(0.8);
    expect(stand(high, flat)).toBe(high);
  });
});

describe('a part and a ramp', () => {
  const slope = { x: 0, y: 0, z: 0, rises: [0, 0, 1, 1], diagonal: 0, raised: 1 } as const;
  const stands = (min: Vec3, max: Vec3, of: Parameters<typeof rampStandsIn>[2] = slope) =>
    rampStandsIn(convexPiece(boxSource({ min, max })), [0, 0, 0], of, { blockSize: BLOCK, deeper: 0.01 });

  it('finds a part wholly inside it that no point of its cell is under', () => {
    expect(stands([0.35, 0.1, 0.1], [0.45, 0.3, 0.2])).toBe(true);
  });

  it('lets a part above its surface be', () => {
    expect(stands([0.1, 0.25, 0.1], [0.2, 0.35, 0.2])).toBe(false);
  });

  /** Each corner of every shape of ramp, the diagonal either way. */
  const corners = Array.from({ length: 15 }, (_, shape) =>
    [0, 1, 2, 3].map((corner) => ((shape + 1) >> corner) & 1),
  ).flatMap((rises) =>
    ([0, 1] as const).flatMap((diagonal) =>
      rises.map((rise, corner) => ({
        of: { ...slope, rises: rises as unknown as typeof slope.rises, diagonal },
        rise,
        x: corner >> 1 ? 0.46 : 0.02,
        z: corner & 1 ? 0.46 : 0.02,
      })),
    ),
  );

  it('stands under each raised corner of every shape of ramp', () => {
    for (const { of, rise, x, z } of corners) {
      expect(stands([x, 0.1, z], [x + 0.02, 0.2, z + 0.02], of)).toBe(rise === 1);
      expect(stands([x, 0.55, z], [x + 0.02, 0.6, z + 0.02], of)).toBe(false);
    }
  });
});

describe('the ground a car reads', () => {
  const slope = { x: 0, y: 0, z: 0, rises: [0, 0, 1, 1], diagonal: 0, raised: 1 } as const;

  it('is a ramp surface above its ground block, and not the top of a wall beside it', () => {
    const solid = (x: number, y: number) => y === 0 || (x === 2 && y < 8);
    const ground = groundOf(solid, (x, y) => (x === 0 && y === 1 ? slope : undefined), BLOCK);
    expect(ground(0.25, 0.25, 1, -1)).toBeCloseTo(0.75, 9);
    expect(ground(1.25, 0.25, 1, -1)).toBeUndefined();
  });
});
