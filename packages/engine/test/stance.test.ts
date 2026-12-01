import { describe, expect, it } from 'vitest';
import { type Body, bodyOverlapsTerrain } from '../src/core/physics.ts';
import type { PlayerStance } from '../src/core/playerStance.ts';
import { StanceController } from '../src/game/stance.ts';

const fixture = (settled: PlayerStance = 'standing') => {
  const heights = { standing: 4, crouching: 2, prone: 1 };
  const body: Body = { pos: [0.5, 1, 0.5], vel: [0, 0, 0], halfWidth: 0.2, height: heights[settled], onGround: true };
  let ceiling = false;
  const solid = (_x: number, y: number) => y === 0 || (ceiling && y === 4);
  const notices: PlayerStance[] = [];
  let duration = 1;
  const controller = new StanceController(settled, {
    heights,
    durationSimSeconds: () => duration,
    clear: (height) => !bodyOverlapsTerrain({ ...body, height }, solid),
    apply: (height) => {
      body.height = height;
    },
    blocked: (to) => notices.push(to),
  });
  return {
    controller,
    body,
    notices,
    solid,
    ceiling: () => {
      ceiling = true;
    },
    duration: (value: number) => {
      duration = value;
    },
  };
};

describe('stance commitment', () => {
  it('finishes first and resolves only the latest pending press from the arrival stance', () => {
    const { controller: c } = fixture('prone');
    c.request('crouch', false);
    c.advance(0.25, false);
    c.request('prone', false);
    c.request('crouch', false);
    expect(c.transition?.progress).toBe(0.25);
    c.advance(0.75, false);
    expect(c.settled).toBe('crouching');
    expect(c.transition?.to).toBe('standing');
    c.advance(1, false);
    expect(c.settled).toBe('standing');
    expect(c.transition).toBeNull();
  });

  it('sweeps each intermediate rise and returns once without embedding or retrying', () => {
    const f = fixture('crouching');
    f.controller.request('crouch', false);
    f.controller.advance(0.2, false);
    expect(f.body.height).toBeGreaterThan(2);
    // The obstacle arrives above the current body, before the next swept step.
    f.ceiling();
    f.controller.request('prone', false);
    for (let i = 0; i < 30; i += 1) {
      f.controller.advance(0.1, false);
      expect(bodyOverlapsTerrain(f.body, f.solid)).toBe(false);
    }
    expect(f.controller.settled).toBe('crouching');
    expect(f.controller.transition).toBeNull();
    expect(f.notices).toEqual(['standing']);
  });

  it('freezes a blocked return at the last clear pose and retries only on a fresh press', () => {
    let allowedHeight = 3;
    let height = 3;
    const c = new StanceController('standing', {
      heights: { standing: 3, crouching: 2, prone: 1 },
      durationSimSeconds: () => 1,
      clear: (swept) => swept <= allowedHeight,
      apply: (value) => {
        height = value;
      },
      blocked: () => undefined,
    });
    c.request('prone', false);
    c.advance(0.5, false);
    expect(height).toBe(2);
    allowedHeight = 1.9;
    c.advance(0.1, false);
    expect(c.transition?.phase).toBe('stuck');
    allowedHeight = 3;
    c.advance(10, false);
    expect(height).toBe(2);
    c.request('crouch', false);
    c.advance(1, false);
    expect(c.transition).toBeNull();
    expect(c.settled).toBe('standing');
  });

  it('samples duration at departure, allows zero, and lets an in-flight switch finish during a grab', () => {
    const f = fixture();
    f.controller.request('prone', true);
    expect(f.controller.transition).toBeNull();
    f.controller.request('prone', false);
    f.controller.advance(0.25, false);
    f.duration(0);
    f.controller.request('crouch', true);
    f.controller.advance(0.25, true);
    expect(f.controller.transition?.progress).toBe(0.5);
    f.controller.advance(0.5, true);
    expect(f.controller.settled).toBe('prone');
    f.controller.request('crouch', false);
    f.controller.advance(0, false);
    expect(f.controller.settled).toBe('crouching');
    expect(Number.isFinite(f.body.height)).toBe(true);
  });
});
