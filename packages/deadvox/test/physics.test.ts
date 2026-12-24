import { separateBodies, separateBodyPair } from '@skelly/engine/internal/core/physics.ts';
import {
  type Body,
  bodyOverlapsBlock,
  bodyOverlapsTerrain,
  CONTACT_SKIN,
  makeScale,
  raycast,
  stepBody,
} from '@skelly/engine/world';
import { StepOffset } from '@skelly/presentation/internal/render/stepOffset.ts';
import { describe, expect, it } from 'vitest';
import { createPlayerBody, movementPace, PLAYER, physicsFor, steer } from './playerFixture.ts';

const metre = makeScale(1);
const half = makeScale(0.5);
const floor = (x: number, y: number, _z: number) => y < 10 || (x === 3 && y < 12);
const run = (steps: number, fn: () => void) => {
  for (let i = 0; i < steps; i++) {
    fn();
  }
};

describe('terrain bounds', () => {
  it('matches plain block intersection at faces and fractional extents and sees block edits', () => {
    const cells: [number, number, number][] = [
      [-2, 0, 1],
      [0, 0, 0],
      [1, 2, -1],
    ];
    const solid = (x: number, y: number, z: number) => cells.some(([bx, by, bz]) => x === bx && y === by && z === bz);
    const body: Body = {
      pos: [0, 1, 0],
      vel: [0, 0, 0],
      halfWidth: 0.5,
      halfDepth: 0.25,
      height: 1.5,
      onGround: false,
    };
    for (const pos of [
      [0, 1, 0],
      [0, 1 - 1e-4, 0],
      [-1.5, 0.5, 1],
      [0.75, 0.5, 0.5],
      [0.5, 2, -1],
      [1, 2, -1],
    ] as const) {
      body.pos = [...pos];
      expect(bodyOverlapsTerrain(body, solid)).toBe(cells.some((cell) => bodyOverlapsBlock(body, cell)));
    }
    body.pos = [0, 1, 0];
    expect(bodyOverlapsTerrain(body, solid)).toBe(false);
    cells.push([0, 1, 0]);
    expect(bodyOverlapsTerrain(body, solid)).toBe(true);
    cells.pop();
    expect(bodyOverlapsTerrain(body, solid)).toBe(false);
  });
});

describe('separateBodies', () => {
  it('moves a crowd packed in a pen exactly as separating each pair alone does, and never into the walls', () => {
    const pen = (x: number, y: number, z: number) => y < 10 || (y < 12 && (x < 1 || x >= 4 || z < 0 || z >= 2));
    const crowd = (): Body[] =>
      Array.from({ length: 12 }, (_, i) => ({
        pos: [1.4 + (i % 4) * 0.4 + (i % 3) * 0.05, 10, 0.4 + Math.floor(i / 4) * 0.45 + (i % 2) * 0.04],
        vel: [0, 0, 0],
        halfWidth: 0.3,
        height: 1.6,
        onGround: true,
      }));
    const together = crowd();
    const pairwise = crowd();
    for (let pass = 0; pass < 4; pass++) {
      separateBodies({ bodies: together, dt: 0.5, isSolid: pen, blockSize: 1 });
      for (let i = 0; i < pairwise.length; i++) {
        for (let j = i + 1; j < pairwise.length; j++) {
          separateBodyPair({ first: pairwise[i]!, second: pairwise[j]!, dt: 0.5, isSolid: pen, blockSize: 1 });
        }
      }
      expect(together).toEqual(pairwise);
      for (const body of together) {
        expect(bodyOverlapsTerrain(body, pen)).toBe(false);
      }
    }
  });
});

describe('stepBody', () => {
  it('terrain-only moves match the generic obstacle path through landing, steps and edits', () => {
    const body: Body = {
      pos: [0.5, 3, 0.5],
      vel: [0, 0, 0],
      halfWidth: 0.3,
      halfDepth: 0.2,
      height: 1.6,
      onGround: false,
    };
    const plain = structuredClone(body);
    const distant = { ...structuredClone(body), pos: [100, 100, 100] as [number, number, number] };
    let ledge = true;
    const terrain = (x: number, y: number) => y < 0 || (ledge && x === 2 && y === 0);
    for (let frame = 0; frame < 120; frame++) {
      if (frame === 60) {
        ledge = false;
      }
      body.vel[0] = frame < 90 ? 2 : -2;
      body.vel[2] = 0.2;
      plain.vel[0] = body.vel[0];
      plain.vel[2] = body.vel[2];
      const params = { gravity: 10, stepHeight: 1 };
      expect(stepBody(body, 1 / 30, terrain, params)).toBe(
        stepBody(plain, 1 / 30, terrain, { ...params, obstacles: [distant] }),
      );
      expect(body).toEqual(plain);
    }
  });
  it('falls and comes to rest on top of the ground', () => {
    const body = createPlayerBody(metre, 0.5, 20, 0.5);
    run(180, () => stepBody(body, 1 / 60, floor, physicsFor(metre)));
    expect(body.onGround).toBe(true);
    expect(body.pos[1]).toBeCloseTo(10, 3);
    expect(body.vel[1]).toBe(0);
  });

  it('uses the fixture gravity for player fall speed', () => {
    const body = createPlayerBody(metre, 0.5, 20, 0.5);
    const gravity = PLAYER.gravityMetresPerSimSecondSquared * 2;
    stepBody(body, 0.25, () => false, physicsFor(metre, { ...PLAYER, gravityMetresPerSimSecondSquared: gravity }));
    expect(body.vel[1]).toBeCloseTo(-gravity * 0.25);
  });

  it('reports impact speed even when the body walks off the landing within the same step', () => {
    const body = createPlayerBody(metre, 0.5, 1.1, 0.5);
    body.vel = [8, -10, 0];
    const downwardSpeed = -body.vel[1];
    const impact = stepBody(body, 0.2, (x, y) => x === 0 && y === 0, { gravity: 0, stepHeight: 0 });
    expect(body.onGround).toBe(false);
    expect(impact).toBe(downwardSpeed);
    expect(body.vel[1]).toBe(0);
  });

  it('is stopped by a wall', () => {
    const body = createPlayerBody(metre, 0.5, 10.001, 0.5);
    run(60, () => {
      body.vel[0] = 6;
      stepBody(body, 1 / 60, floor, physicsFor(metre));
    });
    expect(body.pos[0] + body.halfWidth).toBeLessThanOrEqual(3);
    expect(body.pos[0] + body.halfWidth).toBeGreaterThan(2.99);
  });

  it('stops at a body face when moving from either side', () => {
    const obstacle = createPlayerBody(metre, 0, 10.001, 0.5);
    obstacle.onGround = true;
    const body = createPlayerBody(metre, 2, 10.001, 0.5);
    body.onGround = true;
    run(60, () => {
      body.vel[0] = -6;
      stepBody(body, 1 / 60, floor, { ...physicsFor(metre), obstacles: [obstacle] });
    });
    expect(body.pos[0] - body.halfWidth).toBeGreaterThanOrEqual(obstacle.pos[0] + obstacle.halfWidth - 0.001);
    expect(body.pos[0]).toBeCloseTo(0.6, 3);
  });

  it('does not land a jumping player on a shambler instead of terrain', () => {
    const shambler: Body = {
      pos: [0, 10, 0],
      vel: [0, 0, 0],
      halfWidth: 0.56,
      height: 3.4,
      onGround: true,
    };
    const body = createPlayerBody(metre, 0, 14, 0);
    body.vel[1] = PLAYER.jump;
    let [, highest] = body.pos;
    run(120, () => {
      stepBody(body, 1 / 60, floor, { ...physicsFor(metre), obstacles: [shambler] });
      highest = Math.max(highest, body.pos[1]);
    });
    expect(highest).toBeGreaterThan(14);
    expect(body.onGround).toBe(true);
    expect(body.pos[1]).toBeCloseTo(10, 3);
    expect(body.pos[1]).toBeLessThan(shambler.pos[1] + shambler.height);
  });

  describe('step-up (0.5 m)', () => {
    const ledge = (height: number) => (x: number, y: number, _z: number) => y < 10 || (x >= 3 && y < 10 + height);
    const walkEast = (scale: typeof half, height: number) => {
      const body = createPlayerBody(scale, 0.5, 10.001, 0.5);
      body.onGround = true;
      run(60, () => {
        body.vel[0] = 8;
        stepBody(body, 1 / 60, ledge(height), physicsFor(scale));
      });
      return body;
    };

    it('walks up a one-block ledge when blocks are 0.5 m', () => {
      const body = walkEast(half, 1);
      expect(body.pos[0]).toBeGreaterThan(4);
      expect(body.pos[1]).toBeCloseTo(11, 2);
    });

    it('does not climb two 0.5 m blocks without jumping', () => {
      const body = walkEast(half, 2);
      expect(body.pos[0] + body.halfWidth).toBeLessThanOrEqual(3);
    });

    it('does not climb a 1 m block without jumping', () => {
      const body = walkEast(metre, 1);
      expect(body.pos[0] + body.halfWidth).toBeLessThanOrEqual(3);
    });

    it('leaves a shaped body exactly where it stood after a ledge too tall to step', () => {
      // Standing a skin above the ground at 0, where raising by a step and lowering again rounds the height.
      const isSolid = (x: number, y: number, _z: number) => y < 0 || (x >= 3 && y < 2);
      const body = createPlayerBody(half, 2, CONTACT_SKIN, 0.5);
      body.onGround = true;
      const shape = {
        overlapsTerrain: (pos: Body['pos']) => bodyOverlapsTerrain({ ...body, pos: [...pos] }, isSolid),
        overlapsTerrainBelow: (pos: Body['pos'], height: number) =>
          bodyOverlapsTerrain({ ...body, pos: [...pos], height }, isSolid),
        overlapsBox: () => false,
      };
      run(10, () => {
        body.vel[0] = 8;
        stepBody(body, 1 / 60, isSolid, { ...physicsFor(half), terrainShapeOf: () => shape });
      });
      expect(body.pos[0] + body.halfWidth).toBeLessThanOrEqual(3);
      expect(body.pos[0] + body.halfWidth).toBeGreaterThan(2.97);
      expect(body.pos[1]).toBe(CONTACT_SKIN);
    });
  });

  describe('walking down', () => {
    const tick = 1 / 60;
    const physics = physicsFor(half);
    // What a body at rest registers: one step of gravity, met again by the ground.
    const resting = physics.gravity * tick;
    const jog = PLAYER.jog / half.blockSize;
    // A landing at `top`, then one-block treads down to the floor.
    const flight = (top: number) => (x: number, y: number) => y < Math.min(top, Math.max(0, top + 3 - x));
    const jogEast = (body: Body, solid: (x: number, y: number) => boolean) => {
      const grounded: boolean[] = [];
      let impact = 0;
      run(90, () => {
        body.vel[0] = jog;
        impact = Math.max(impact, stepBody(body, tick, solid, physics));
        grounded.push(body.onGround);
      });
      return { grounded, impact };
    };
    const onLanding = (height: number) => {
      const body = createPlayerBody(half, 1, height + CONTACT_SKIN, 0.5);
      body.onGround = true;
      return body;
    };

    it('stays on the treads of a flight taken at a jog, with no fall speed', () => {
      const body = onLanding(8);
      const { grounded, impact } = jogEast(body, flight(8));
      expect(body.pos[1]).toBeLessThan(1);
      expect(grounded).not.toContain(false);
      expect(impact).toBeLessThanOrEqual(resting + CONTACT_SKIN);
    });

    it('draws a flight taken at a jog as one descent, never rising or dropping faster than the body walks', () => {
      const body = onLanding(8);
      const visual = new StepOffset(PLAYER.stepHeight);
      const eye = () => {
        const position = body.pos.map((value) => value * half.blockSize) as [number, number, number];
        return position[1] + visual.update(position, body.onGround, tick);
      };
      const drawn = [eye()];
      run(90, () => {
        body.vel[0] = jog;
        stepBody(body, tick, flight(8), physics);
        drawn.push(eye());
      });
      const moves = drawn.slice(1).map((y, i) => y - drawn[i]!);
      expect(body.pos[1]).toBeLessThan(1);
      expect(Math.max(...moves)).toBeLessThanOrEqual(CONTACT_SKIN);
      expect(-Math.min(...moves)).toBeLessThanOrEqual(PLAYER.jog * tick + CONTACT_SKIN);
    });

    it('falls from a ledge deeper than the step height', () => {
      const depth = 2;
      const body = onLanding(depth);
      const { grounded, impact } = jogEast(body, (x, y) => y < 0 || (x < 3 && y < depth));
      expect(grounded).toContain(false);
      expect(impact).toBeGreaterThan(Math.sqrt(physics.gravity * depth));
    });

    it('jumps off the top tread', () => {
      const body = onLanding(8);
      // The top tread ends at x = 4, so the footprint is over it at takeoff and clear of it two ticks on.
      const edge = 4;
      body.pos[0] = edge + body.halfWidth - 1.5 * jog * tick;
      const [, takeoff] = body.pos;
      body.vel[1] = PLAYER.jump / half.blockSize;
      let height = takeoff;
      for (let i = 0; i < 2; i++) {
        body.vel[0] = jog;
        stepBody(body, tick, flight(8), physics);
        expect(body.onGround).toBe(false);
        expect(body.pos[1]).toBeGreaterThan(height);
        [, height] = body.pos;
      }
      expect(body.pos[0] - body.halfWidth).toBeGreaterThan(edge);
      expect(body.vel[1]).toBeGreaterThan(0);
    });

    /** The drawn eye's height, tick by tick, of a body jogging east that jumps once `jumpsAfter` says so. */
    const eyeThroughJump = (
      body: Body,
      solid: (x: number, y: number) => boolean,
      jumpsAfter: (rose: number) => boolean,
    ) => {
      const visual = new StepOffset(PLAYER.stepHeight);
      const eye = () => {
        const position = body.pos.map((value) => value * half.blockSize) as [number, number, number];
        return position[1] + visual.update(position, body.onGround, tick);
      };
      let previousEye = eye();
      let jumped = false;
      const risingMoves: number[] = [];
      for (let i = 0; i < 90; i++) {
        const [, before] = body.pos;
        body.vel[0] = jog;
        stepBody(body, tick, solid, physics);
        const drawn = eye();
        if (jumped && body.vel[1] > 0) {
          risingMoves.push(drawn - previousEye);
        }
        previousEye = drawn;
        if (!jumped && jumpsAfter(body.pos[1] - before)) {
          body.vel[1] = PLAYER.jump / half.blockSize;
          jumped = true;
        }
      }
      return risingMoves;
    };
    const fastestRise = (PLAYER.jump + PLAYER.stepHeight / 0.25) * tick;

    it('never draws the eye going down as the body jumps off a tread it has just stepped down to', () => {
      const moves = eyeThroughJump(onLanding(8), flight(8), (rose) => rose < -0.5);
      expect(moves.length).toBeGreaterThan(0);
      expect(Math.min(...moves)).toBeGreaterThanOrEqual(0);
    });

    it('keeps the eye smooth as the body jumps off a ledge it has just stepped up onto', () => {
      const moves = eyeThroughJump(
        onLanding(1),
        (x, y) => y < (x < 3 ? 1 : 2),
        (rose) => rose > 0.5,
      );
      expect(moves.length).toBeGreaterThan(0);
      expect(Math.min(...moves)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...moves)).toBeLessThanOrEqual(fastestRise);
    });
  });

  it('smooths the player camera over grounded step snaps but not a jump', () => {
    const ledge = (x: number, y: number) => y === 0 || (x === 3 && y === 1);
    const body = createPlayerBody(half, 2.4, 1, 0.5);
    body.onGround = true;
    body.vel[0] = PLAYER.walk / half.blockSize;
    const visual = new StepOffset(PLAYER.stepHeight);
    const position = () =>
      [body.pos[0] * half.blockSize, body.pos[1] * half.blockSize, body.pos[2] * half.blockSize] as [
        number,
        number,
        number,
      ];
    const cameraY = (verticalOffset: number) => body.pos[1] * half.blockSize + PLAYER.eye + verticalOffset;
    visual.update(position(), body.onGround, 0);

    const beforeStep = cameraY(0);
    stepBody(body, 1 / 60, ledge, physicsFor(half));
    expect(body.pos[1]).toBeCloseTo(2, 3);
    let offset = visual.update(position(), body.onGround, 1 / 60);
    let previousDrawnY = cameraY(offset);
    expect(Math.abs(previousDrawnY - beforeStep)).toBeLessThanOrEqual(0.06);
    expect(Math.abs(offset)).toBeLessThanOrEqual(PLAYER.stepHeight);
    expect(body.pos[0] * half.blockSize).toBeCloseTo(1.23, 3);
    for (let frame = 1; frame < 15; frame++) {
      offset = visual.update(position(), body.onGround, 1 / 60);
      const drawnY = cameraY(offset);
      expect(Math.abs(drawnY - previousDrawnY)).toBeLessThanOrEqual(0.06);
      expect(Math.abs(offset)).toBeLessThanOrEqual(PLAYER.stepHeight);
      expect(body.pos[0] * half.blockSize).toBeCloseTo(1.23, 3);
      previousDrawnY = drawnY;
    }
    expect(offset).toBe(0);
    expect(cameraY(offset)).toBeCloseTo(body.pos[1] * half.blockSize + PLAYER.eye);

    // A grounded snap down one block gets the opposite compensation.
    const beforeDescent = cameraY(0);
    body.pos[1] -= 1;
    offset = visual.update(position(), body.onGround, 1 / 60);
    previousDrawnY = cameraY(offset);
    expect(Math.abs(previousDrawnY - beforeDescent)).toBeLessThanOrEqual(0.06);
    for (let frame = 1; frame < 15; frame++) {
      offset = visual.update(position(), body.onGround, 1 / 60);
      const drawnY = cameraY(offset);
      expect(Math.abs(drawnY - previousDrawnY)).toBeLessThanOrEqual(0.06);
      previousDrawnY = drawnY;
    }
    expect(offset).toBe(0);

    body.pos[1] += 1;
    offset = visual.update(position(), true, 1 / 60);
    expect(Math.abs(offset)).toBeGreaterThan(0);
    expect(visual.update(position(), true, 1 / 60, true)).toBe(0);
    body.pos[1] -= 1;

    body.onGround = true;
    body.vel[1] = PLAYER.jump / half.blockSize;
    stepBody(body, 1 / 60, ledge, physicsFor(half));
    expect(body.onGround).toBe(false);
    offset = visual.update(position(), body.onGround, 1 / 60);
    expect(offset).toBe(0);
    expect(cameraY(offset)).toBeCloseTo(body.pos[1] * half.blockSize + PLAYER.eye);
  });

  it('detects blocks inside the body', () => {
    const body = createPlayerBody(metre, 0.5, 10, 0.5);
    expect(bodyOverlapsBlock(body, [0, 11, 0])).toBe(true);
    expect(bodyOverlapsBlock(body, [0, 12, 0])).toBe(false);
    expect(bodyOverlapsBlock(body, [1, 10, 0])).toBe(false);
  });
});

describe('steer', () => {
  const groundedBody = () => ({ ...createPlayerBody(half, 0, 0, 0), onGround: true });

  it('keeps the horizontal velocity a body left the ground with while a movement key is held in the air', () => {
    const body = groundedBody();
    steer(body, half, 0, { forward: 1, right: 0, jump: true, sprint: true, walk: false });
    body.onGround = false;
    const takeoff = [body.vel[0], body.vel[2]];
    for (const intent of [
      { forward: -1, right: 0 },
      { forward: 0, right: 1 },
      { forward: 0, right: 0 },
    ]) {
      steer(body, half, 1, { ...intent, jump: true, sprint: false, walk: true });
      expect([body.vel[0], body.vel[2]]).toEqual(takeoff);
    }
  });

  it('walks, jogs and sprints at the speeds in metres per second', () => {
    const speed = (intent: { sprint: boolean; walk: boolean }) => {
      const body = groundedBody();
      steer(body, half, 0, { forward: 1, right: 0, jump: false, ...intent });
      return Math.hypot(body.vel[0], body.vel[2]) * half.blockSize;
    };
    expect(speed({ sprint: false, walk: true })).toBeCloseTo(PLAYER.walk);
    expect(speed({ sprint: false, walk: false })).toBeCloseTo(PLAYER.jog);
    expect(speed({ sprint: true, walk: true })).toBeCloseTo(PLAYER.sprint);
  });

  it('scales sideways and backward speeds by their factors and blends diagonals', () => {
    const factors = { sideways: 0.8, backward: 0.4 };
    const measureSpeed = (forward: number, right: number) => {
      const body = groundedBody();
      const paced = movementPace(
        { forward, right, jump: false, sprint: false, walk: false },
        {
          grams: 0,
          handling: false,
          readyMovementFactor: 1,
          movementSpeed: 1,
          stanceSpeed: undefined,
          directionalSpeed: factors,
        },
      );
      steer(body, half, 0, paced);
      return Math.hypot(body.vel[0], body.vel[2]) * half.blockSize;
    };
    const forwardSpeed = measureSpeed(1, 0);
    const sidewaysSpeed = measureSpeed(0, 1);
    const backwardSpeed = measureSpeed(-1, 0);
    const diagonalSpeed = measureSpeed(1, 1);
    const backDiagonalSpeed = measureSpeed(-1, 1);
    expect(sidewaysSpeed / forwardSpeed).toBeCloseTo(factors.sideways);
    expect(backwardSpeed / forwardSpeed).toBeCloseTo(factors.backward);
    expect(sidewaysSpeed).toBeLessThan(forwardSpeed);
    expect(diagonalSpeed).toBeGreaterThan(sidewaysSpeed);
    expect(diagonalSpeed).toBeLessThan(forwardSpeed);
    expect(backDiagonalSpeed).toBeGreaterThan(Math.min(backwardSpeed, sidewaysSpeed));
    expect(backDiagonalSpeed).toBeLessThan(Math.max(backwardSpeed, sidewaysSpeed));
  });

  it('composes directional speed with crouch pace multiplicatively', () => {
    const directionalSpeed = { sideways: 0.73, backward: 0.41 };
    const crouchSpeed = PLAYER.jog * 0.8;
    const speeds = (crouch: boolean) => {
      const body = groundedBody();
      const intent = movementPace(
        { forward: 0, right: 1, jump: false, sprint: false, walk: false },
        {
          grams: 0,
          handling: false,
          readyMovementFactor: 1,
          movementSpeed: 1,
          stanceSpeed: crouch ? crouchSpeed : undefined,
          directionalSpeed,
        },
      );
      steer(body, half, 0, intent);
      return Math.hypot(body.vel[0], body.vel[2]) * half.blockSize;
    };
    const standingSpeed = speeds(false);
    const crouchedSpeed = speeds(true);
    expect(standingSpeed).toBeCloseTo(PLAYER.jog * directionalSpeed.sideways);
    expect(crouchedSpeed).toBeCloseTo(crouchSpeed * directionalSpeed.sideways);
    expect(crouchedSpeed / standingSpeed).toBeCloseTo(crouchSpeed / PLAYER.jog);
  });

  it('stacks crouch, injury and ready movement factors', () => {
    const readyFactor = 0.6;
    const crouchSpeed = 0.8;
    const intent = { forward: 1, right: 0, jump: false, sprint: false, walk: false };
    const paceOptions = {
      grams: 0,
      handling: false,
      movementSpeed: 1,
      stanceSpeed: crouchSpeed,
      directionalSpeed: { sideways: 0.73, backward: 0.41 },
    };
    const standing = { ...paceOptions, stanceSpeed: undefined };
    const speeds = [
      movementPace(intent, { ...standing, readyMovementFactor: 1 }),
      movementPace(intent, { ...standing, readyMovementFactor: readyFactor }),
      movementPace(intent, { ...paceOptions, readyMovementFactor: 1 }),
      movementPace(intent, { ...paceOptions, readyMovementFactor: readyFactor }),
      movementPace(intent, { ...paceOptions, movementSpeed: 0.5, readyMovementFactor: readyFactor }),
    ].map((paced) => {
      const body = groundedBody();
      steer(body, half, 0, paced);
      return Math.hypot(body.vel[0], body.vel[2]) * half.blockSize;
    });
    expect(speeds[3]).toBeCloseTo(crouchSpeed * readyFactor);
    expect(speeds[3]).toBeLessThan(speeds[1]!);
    expect(speeds[3]).toBeLessThan(speeds[2]!);
    expect(speeds[4]).toBeCloseTo(speeds[3]! * 0.5);
  });

  it('slows the same sprint intent while crouching', () => {
    const intent = { forward: 1, right: 0, jump: false, sprint: true, walk: false };
    const crouched = groundedBody();
    steer(crouched, half, 0, { ...intent, stanceSpeed: 0.8 });
    const crouchSpeed = Math.hypot(crouched.vel[0], crouched.vel[2]) * half.blockSize;
    const standing = groundedBody();
    steer(standing, half, 0, intent);
    const standingSpeed = Math.hypot(standing.vel[0], standing.vel[2]) * half.blockSize;
    expect(crouchSpeed).toBeLessThan(standingSpeed);
  });
});

describe('raycast', () => {
  it('hits the first solid block and reports the face it entered', () => {
    const hit = raycast([0.5, 15.5, 0.5], [0, -1, 0], 10, floor);
    expect(hit).toEqual({ block: [0, 9, 0], normal: [0, 1, 0], distance: 5.5 });
    const side = raycast([0.5, 11.5, 0.5], [1, 0, 0], 10, floor);
    expect(side?.block).toEqual([3, 11, 0]);
    expect(side?.normal).toEqual([-1, 0, 0]);
  });

  it('gives up beyond max distance', () => {
    expect(raycast([0.5, 15.5, 0.5], [0, -1, 0], 5, floor)).toBeUndefined();
  });
});
