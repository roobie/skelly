// The player climbing into the real guard tower's cab: from either face of its ladder, out through its hatch.
import { placedPieces } from '@skelly/engine/internal/core/templates.ts';
import { describe, expect, it } from 'vitest';
import { furnishedTower, registry, tower } from './fixtures/furnishedTower.ts';

const pieces = placedPieces({ template: tower, origin: [0, 0, 0], turn: 0 });
const ladderFoot = pieces
  .filter((piece) => registry.furniture.get(piece.furniture)!.climbable)
  .sort((a, b) => a.pos[1] - b.pos[1])[0]!;

describe("the guard tower's ladder", () => {
  // The tower's ladder faces along x, so its two faces are looked at walking east and west.
  it.each([
    { from: 'west', side: -1, yaw: -Math.PI / 2 },
    { from: 'east', side: 1, yaw: Math.PI / 2 },
  ])('is climbed from the $from and left onto the cab floor beyond it', ({ side, yaw }) => {
    const [x, y, z] = ladderFoot.pos;
    const middle = x + ladderFoot.size[0] / 2;
    const { session, step, drive } = furnishedTower({
      spawn: [middle + side * 3, y, z + ladderFoot.size[2] / 2],
    });
    const { entities } = session.inventory;
    const hatch = [...entities.records].find((piece) => entities.defOf(piece).door?.hatch)!;
    entities.setOpen(hatch, true);
    step(1);
    expect(session.grabLadder(entities.at(x, y, z)!)).toBeUndefined();
    drive({ forward: 1 }, yaw);
    const floor = hatch.pos[1] + hatch.size[1];
    const standing = () => !session.ladderHold.on && session.body.onGround && session.body.pos[1] >= floor - 1e-3;
    for (let tick = 0; tick < 600 && !standing(); tick++) {
      step(0.05);
    }
    expect(standing()).toBe(true);
    // Over the ladder to the side it was climbing toward.
    expect((session.body.pos[0] - middle) * side).toBeLessThan(0);
  });
});
