import { type Body, stepBody, stepBodyHorizontal } from '@skelly/engine/internal/core/physics.ts';
import { expect, it } from 'vitest';

const flat = (_x: number, y: number) => y < 0;
const walker = (): Body => ({ pos: [0.9, 0, 0.5], vel: [0, 0, 0], halfWidth: 0.1, height: 1, onGround: true });
const track = () => {
  const cells: number[][] = [];
  return { cells, params: { gravity: 1, stepHeight: 0, onGroundEntry: (cell: number[]) => cells.push(cell) } };
};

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
