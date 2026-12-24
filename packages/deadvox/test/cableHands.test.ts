import type { Item } from '@skelly/engine/inventory';
import { cableReach, createReachMotion } from '@skelly/presentation/internal/render/cableReach.ts';
import { createRemoteLamps } from '@skelly/presentation/internal/render/remoteLamp.ts';
import { describe, expect, it } from 'vitest';
import {
  arrange,
  authoredBox,
  blockSize,
  devices,
  fixture,
  generator,
  JOB_SECONDS,
  REMOTE,
} from './powerCableFixture.ts';

const FRAME = 1 / 60;

describe('the hand on a cable job', () => {
  it('goes out as the job runs and comes back over later frames when the use is let go of early', () => {
    const f = fixture();
    const cable = f.holdCable();
    const piece = f.piece(generator);
    const motion = createReachMotion();
    const frame = () => {
      const { queue, entities } = f.session;
      return motion(cableReach(queue.jobs[0], entities, blockSize), FRAME);
    };
    expect(frame()).toBeUndefined();

    arrange(f.session.cables.pressCable('right', cable, piece, 'socket:1'), 'press');
    const start = frame()!;
    expect(start.hand).toBe('right');
    expect(start.point).toEqual(f.session.entities.socketPoint(piece, 1)!.map((value) => value * blockSize));
    f.session.sim.scheduler.advance(JOB_SECONDS / 10);
    const out = frame()!;
    expect(out.amount).toBeGreaterThan(start.amount);

    f.session.cables.releaseUnheld(() => false);
    const back = frame()!;
    expect(back.point).toEqual(out.point);
    expect(back.amount).toBeLessThan(out.amount);
    for (let count = 0; count < 60; count += 1) {
      frame();
    }
    expect(frame()).toBeUndefined();
  });
});

describe("the held remote's lamp", () => {
  it('glows in range, blinks on a press that works, and stays dark for a press that reaches nothing', () => {
    const f = fixture(undefined, undefined, [...devices, authoredBox]);
    const remote: Item = f.holdCable(REMOTE);
    const box = f.piece(authoredBox);
    const lamps = createRemoteLamps(f.session.inventory, f.session.cables.remoteInRange);
    const glow = (dt = FRAME) => lamps(dt).get(remote.uid);
    const press = (aimed?: typeof box) => {
      arrange(f.session.cables.pressRemote('right', remote, aimed), 'press the remote');
      f.finish();
    };
    press();
    expect(glow()).toBe(0);

    press(box);
    const paired = glow()!;
    glow(5);
    const steady = glow()!;
    expect(steady).toBeGreaterThan(0);
    expect(paired).toBeGreaterThan(steady);

    press();
    expect(glow()).toBeGreaterThan(steady);
    glow(5);
    expect(glow()).toBe(steady);

    // The same press at the box unties it, so a later press has nothing to reach.
    press(box);
    glow();
    glow(5);
    press();
    expect(glow()).toBe(0);
  });
});
