import {
  type Body,
  observeGroundEntries,
  separateBodies,
  stepBody,
  stepBodyHorizontal,
} from '@skelly/engine/internal/core/physics.ts';
import { expect, it } from 'vitest';

const flat = (_x: number, y: number) => y < 0;
const walker = (): Body => ({ pos: [0.9, 0, 0.5], vel: [0, 0, 0], halfWidth: 0.1, height: 1, onGround: true });
const track = () => {
  const cells: number[][] = [];
  return { cells, params: { gravity: 1, stepHeight: 0, onGroundEntry: (cell: number[]) => cells.push(cell) } };
};

it('visits the accepted X cell before a diagonal move finishes on the upper floor', () => {
  const body = walker();
  body.pos = [0.9, 3, 0.8];
  const { cells, params } = track();
  stepBodyHorizontal(body, { dx: 0.3, dz: 0.3, isSolid: (_x, y) => y === 2 || y === -1, params });
  expect(cells).toEqual([
    [1, 3, 0],
    [1, 3, 1],
  ]);
});

it('observes both crossings when opposing pair pushes leave a walker back in the original cell', () => {
  const body = walker();
  body.pos[0] = 0.99;
  const left = walker();
  left.pos[0] = 0.87;
  const right = walker();
  right.pos[0] = 1.1;
  const { cells, params } = track();
  const observe = observeGroundEntries(body, flat, params)!;
  separateBodies({
    bodies: [body, left, right],
    dt: 0.1,
    blockSize: 1,
    isSolid: flat,
    afterPush: (moved) => {
      if (moved === body) {
        observe();
      }
    },
  });
  expect(cells).toEqual([
    [1, 0, 0],
    [0, 0, 0],
  ]);
});

it('records a landing before walking off its cell in the same substep', () => {
  const body = walker();
  body.pos[1] = 0.01;
  body.onGround = false;
  body.vel = [2, -1, 0];
  const { cells, params } = track();
  stepBody(body, 0.1, flat, params);
  expect(cells).toEqual([
    [0, 0, 0],
    [1, 0, 0],
  ]);
  body.vel = [0, 0, 0];
  stepBody(body, 0.1, flat, params);
  expect(cells).toHaveLength(2);
});

it('counts intermediate grounded cells and re-entry but not overflight or blocked moves', () => {
  const body = walker();
  const { cells, params } = track();
  const move = (dx: number) =>
    stepBodyHorizontal(body, { dx, dz: 0, isSolid: (x, y) => flat(x, y) || x === 3, params });
  move(4);
  move(-1);
  expect(cells).toEqual([
    [1, 0, 0],
    [2, 0, 0],
    [1, 0, 0],
  ]);
  body.pos[1] = 1;
  body.onGround = false;
  body.vel = [-6, 0, 0];
  stepBody(body, 0.5, flat, params);
  expect(cells).toHaveLength(3);
});
