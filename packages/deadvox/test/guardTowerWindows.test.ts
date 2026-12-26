// The player leaving the real guard tower's cab by a window: the sill under it is one step high.
import type { Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { furnishedTower } from './fixtures/furnishedTower.ts';

/** The player in the cab, walked for three seconds at one of the windows in its north wall. */
const walkAtWindow = ({ stance, open }: { stance: 'standing' | 'crouching'; open: boolean }) => {
  const inside: Vec3 = [2.5, 7, 2.5];
  const standing = furnishedTower({ spawn: inside });
  const { session, step } = standing;
  const { entities } = session.inventory;
  const window = [...entities.records].find((piece) => piece.window && piece.pos[2] === 0 && piece.pos[0] === 1)!;
  if (open) {
    entities.operateWindow(window, 'unlatch', inside, []);
    entities.operateWindow(window, 'open', inside, []);
  }
  step(1);
  if (stance === 'crouching') {
    standing.press('crouch');
    step(1);
  }
  const before = { stance: session.stance, floor: session.body.pos[1], open: window.window!.open };
  // North, the way an unturned player faces.
  standing.drive({ forward: 1 }, 0);
  step(3);
  return { ...before, from: inside[2], midplane: window.pos[2] + window.size[2] / 2, pos: session.body.pos };
};

it('lets the crouched player walk out of the cab by an open window, and fall', () => {
  const walked = walkAtWindow({ stance: 'crouching', open: true });
  expect(walked).toMatchObject({ stance: 'crouching', open: true });
  expect(walked.pos[2]).toBeLessThan(0);
  expect(walked.pos[1]).toBeLessThan(walked.floor - 1);
});

it.each([
  ['the player standing, who does not fit the opening', { stance: 'standing', open: true }],
  ['the crouched player at a shut window', { stance: 'crouching', open: false }],
] as const)('keeps %s in the cab', (_who, at) => {
  const walked = walkAtWindow(at);
  expect(walked).toMatchObject(at);
  // Up to the window and no further than its own side of it.
  expect(walked.pos[2]).toBeLessThan(walked.from);
  expect(walked.pos[2]).toBeGreaterThan(walked.midplane);
  expect(walked.pos[1]).toBeGreaterThanOrEqual(walked.floor - 0.01);
});
