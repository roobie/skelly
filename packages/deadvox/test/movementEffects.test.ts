import { type EffectActor, type EffectTrace, modified, resolve } from '@skelly/engine/internal/core/modifiers.ts';
import { simRate } from '@skelly/engine/internal/core/time.ts';
import { movementPace, steer } from '@skelly/engine/internal/game/player.ts';
import { IDLE } from '@skelly/engine/session';
import { makeScale } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { createPlayerBody, PLAYER } from './playerFixture.ts';

const scale = makeScale(0.5);
const attribute = 'fixture_agility';
const body = () => ({ ...createPlayerBody(scale, 0, 1, 0), onGround: true });
const boosted: EffectActor = {
  attributes: { [attribute]: 200 },
  skillLevel: () => 5,
  modifiers: [{ source: 'fixture gear', effect: 'movement.speed', multiply: 1.4, add: 0.3 }],
};
const feeds = {
  attributes: { [attribute]: { exponent: 1 } },
  skills: { inventoryManagement: { expert: 1.5, halfLifeLevels: 2 } },
};
const tuning = { ...PLAYER, movement: { ...PLAYER.movement, ...feeds } };

describe('movement effects', () => {
  it.each(['walk', 'jog', 'sprint', 'crouch', 'prone'] as const)(
    'resolves the selected %s base in the better direction',
    (gait) => {
      const intent = {
        ...IDLE,
        forward: 1,
        walk: gait === 'walk',
        sprint: gait === 'sprint',
        stanceSpeed: gait === 'crouch' ? PLAYER.crouch.speedMetresPerSimSecond : undefined,
      };
      if (gait === 'prone') {
        intent.stanceSpeed = PLAYER.prone.speedMetresPerSimSecond;
      }
      const normal = body();
      const fast = body();
      steer(normal, scale, { yaw: 0, intent }, tuning);
      steer(fast, scale, { yaw: 0, intent, actor: boosted }, tuning);
      expect(Math.hypot(normal.vel[0], normal.vel[2])).toBeGreaterThan(0);
      expect(Math.hypot(fast.vel[0], fast.vel[2])).toBeGreaterThan(Math.hypot(normal.vel[0], normal.vel[2]));
    },
  );

  it('applies load, handling, ready, injury, lean and direction once after resolving the base', () => {
    const fixture = { ...tuning, load: { light: 0, heavy: 100, slowest: 0.2, handlingScale: 0.6 } };
    const ready = 0.7;
    const injury = 0.8;
    const lean = 0.9;
    const direction = { sideways: 0.4, backward: 0.3 };
    const intent = movementPace(
      { ...IDLE, forward: -1, right: 1 },
      {
        grams: 50,
        handling: true,
        readyMovementFactor: ready,
        movementSpeed: injury * lean,
        stanceSpeed: undefined,
        directionalSpeed: direction,
      },
      fixture,
    );
    const moved = body();
    steer(moved, scale, { yaw: 0, intent, actor: boosted }, fixture);
    const resolved = modified('movement.speed', fixture.jog, boosted, fixture.movement);
    const load = (1 + fixture.load.slowest) / 2;
    const directional = (direction.sideways + direction.backward) / 2;
    const expected = resolved * load * fixture.load.handlingScale * ready * injury * lean * directional;
    expect(Math.hypot(moved.vel[0], moved.vel[2]) * scale.blockSize).toBeCloseTo(expected);
  });

  it('resolves jump only at launch and keeps airborne momentum despite changing feeds', () => {
    const trace = new Map();
    const attributes = { [attribute]: 120 };
    const actor = { attributes, trace };
    const jumpTuning = { ...tuning, jumpEffects: feeds };
    const moved = body();
    steer(moved, scale, { yaw: 0, intent: { ...IDLE, forward: 1, jump: true }, actor }, jumpTuning);
    const launch = [...moved.vel];
    expect(moved.vel[1] * scale.blockSize).toBe(
      modified('movement.jumpSpeed', jumpTuning.jump, actor, jumpTuning.jumpEffects),
    );
    const resolution = trace.get('movement.jumpSpeed');
    expect(resolution).toBeDefined();
    moved.onGround = false;
    attributes[attribute] *= 3;
    steer(moved, scale, { yaw: 1, intent: { ...IDLE, right: 1, jump: true }, actor }, jumpTuning);
    expect(moved.vel).toEqual(launch);
    expect(trace.get('movement.jumpSpeed')).toBe(resolution);
  });

  it('holds the authored launch-speed limit after extreme attributes, skills and gear', () => {
    const maximum = simRate(PLAYER.jump * 1.5);
    const trace: EffectTrace = new Map();
    const actor: EffectActor = {
      trace,
      attributes: { [attribute]: 1_000_000 },
      skillLevel: () => 10,
      modifiers: [{ source: 'fixture extreme gear', effect: 'movement.jumpSpeed', multiply: 100, add: 1000 }],
    };
    const moved = body();
    steer(
      moved,
      scale,
      { yaw: 0, intent: { ...IDLE, jump: true }, actor },
      {
        ...tuning,
        jumpEffects: { ...feeds, maximumMetresPerSimSecond: maximum },
      },
    );
    expect(moved.vel[1] * scale.blockSize).toBeGreaterThan(PLAYER.jump);
    expect(moved.vel[1] * scale.blockSize).toBeLessThanOrEqual(maximum);
    expect(trace.get('movement.jumpSpeed')?.value).toBe(moved.vel[1] * scale.blockSize);
  });

  it('does not feed ladder steering through the walking-speed effect', () => {
    const normal = body();
    const fast = body();
    const intent = { ...IDLE, forward: 1, onLadder: true };
    steer(normal, scale, { yaw: 0, intent }, tuning);
    steer(fast, scale, { yaw: 0, intent, actor: boosted }, tuning);
    expect(fast.vel).toEqual(normal.vel);
    expect(Math.hypot(fast.vel[0], fast.vel[2])).toBeGreaterThan(0);
  });

  it('keeps traced and allocation-free resolution on the same feed pipeline', () => {
    const boundedFeeds = { ...feeds, maximum: PLAYER.walk };
    const fast = modified('movement.speed', PLAYER.walk, boosted, boundedFeeds);
    const traced = resolve('movement.speed', PLAYER.walk, boosted, boundedFeeds);
    expect(fast).toBe(traced.value);
    expect(fast).toBeLessThanOrEqual(boundedFeeds.maximum);
    expect(traced.steps.some((step) => step.stage === 'attribute')).toBe(true);
    expect(traced.steps.some((step) => step.stage === 'skill')).toBe(true);
    expect(traced.steps.some((step) => step.stage === 'modifier')).toBe(true);
  });
});
