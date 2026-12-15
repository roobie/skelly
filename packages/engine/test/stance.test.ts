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
  it('moves every numeric stance value between authored endpoints with body progress', () => {
    const { controller: c } = fixture();
    const values = { standing: 2, crouching: 8, prone: 5 };
    const read = () => c.value((stance) => values[stance]);
    c.request('crouch', false);
    c.advance(0.25, false);
    const first = read();
    expect(first).toBeGreaterThan(values.standing);
    expect(first).toBeLessThan(values.crouching);
    c.advance(0.25, false);
    const second = read();
    expect(second).toBeGreaterThan(first);
    expect(second).toBeLessThan(values.crouching);
    c.advance(0.5, false);
    expect(read()).toBe(values.crouching);
  });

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

  it('remembers only the latest new press during return and acts after reaching safety', () => {
    const f = fixture('crouching');
    const c = f.controller;
    c.request('crouch', false);
    c.advance(0.4, false);
    f.ceiling();
    c.request('crouch', false);
    c.advance(0.2, false);
    expect(c.transition?.phase).toBe('returning');
    expect(c.transition?.pending).toBeNull();
    c.request('crouch', false);
    c.request('prone', false);
    expect(c.transition?.pending).toBe('prone');
    c.advance(2, false);
    expect(c.settled).toBe('prone');
    expect(c.transition).toBeNull();
  });

  it('can lower out of an overlap rather than denying a shrinking collider', () => {
    const f = fixture();
    f.ceiling();
    expect(bodyOverlapsTerrain(f.body, f.solid)).toBe(true);
    f.controller.request('prone', false);
    f.controller.advance(1, false);
    expect(bodyOverlapsTerrain(f.body, f.solid)).toBe(false);
    expect(f.controller.settled).toBe('prone');
    expect(f.controller.transition).toBeNull();
    expect(f.notices).toEqual([]);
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
