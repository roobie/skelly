import { createSession, IDLE } from '@skelly/engine/session';
import { type BlockEntities, Chunk, makeScale, raycast, type Vec3, World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';

const registry = baseRegistry();
const scale = makeScale(0.5);
const WINDOW_CELL: Vec3 = [3, 2, 4];
const OPENING = { x: [3, 6], y: [2, 5] } as const;

/**
 * A brick wall across z = 4 with a casement window in its opening, inside a real session, so every query below is the
 * one the player's shots, muzzle and eye take.
 */
const fixture = () => {
  const world = new World();
  world.addChunk(new Chunk(0, 0, 0));
  const brick = registry.blocks.findIndex((block) => block?.id === 'brick');
  for (let y = 0; y < 9; y++) {
    for (let x = 0; x < 9; x++) {
      const inOpening = x >= OPENING.x[0] && x < OPENING.x[1] && y >= OPENING.y[0] && y < OPENING.y[1];
      if (!inOpening) {
        world.setBlock(x, y, 4, brick);
      }
    }
  }
  let entities: BlockEntities | undefined;
  const solid = (x: number, y: number, z: number) =>
    registry.blocks[world.getBlock(x, y, z)]!.solid || entities?.isSolid(x, y, z) === true;
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 3,
    start: 43_200,
    spawn: [3.6, 2, 1.5],
    isSolid: solid,
    isOpaque: solid,
    ready: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  ({ entities } = session);
  const window = entities.add({
    type: 'clear_casement_window',
    pos: WINDOW_CELL,
    size: [3, 3, 1],
    facing: 'n',
    fixed: true,
  });
  if (!window) {
    throw new Error('Fixture window placement refused');
  }
  /** Puts a block in the middle of the opening, as something else that fills it. */
  const fillOpening = () => world.setBlock(4, 3, 4, brick);
  const from = [window.pos[0] + 1.5, window.pos[1] + 1.5, window.pos[2] + 3] as Vec3;
  const open = () => {
    for (const operation of ['unlatch', 'open'] as const) {
      const refusal = entities.operateWindow(window, operation, from, []);
      if (refusal) {
        throw new Error(`Fixture could not ${operation} the window: ${refusal}`);
      }
    }
  };
  /** First distance along a ray through the session's own shot query, or undefined past its whole length. */
  const shot = (origin: Vec3, direction: Vec3) => raycast(origin, direction, 12, session.rayCells)?.distance;
  /** How far the held point may reach along the body's way to a point beyond the wall, as a fraction of the way. */
  const reach = (point: Vec3, role: 'held' | 'eye') => {
    const cleared = session.clearPlayerPoint(point, role);
    return (cleared[2] - session.body.pos[2]) / (point[2] - session.body.pos[2]);
  };
  return { session, entities, open, fillOpening, shot, reach };
};

// The glass area of the window's bottom-left cell, clear of the frame and of the leaf that swings out of it.
const GLASS: Vec3 = [3.6, 2.55, 0];
const ALONG_Z: Vec3 = [0, 0, 1];

describe('a window not shut, through the session', () => {
  it('lets a shot pass through the glass area of its rim cells', () => {
    const { shot, open } = fixture();
    const through = shot([GLASS[0], GLASS[1], 1], ALONG_Z);
    expect(through).toBeLessThan(5);
    open();
    expect(shot([GLASS[0], GLASS[1], 1], ALONG_Z)).toBeUndefined();
  });

  it.each(['held', 'eye'] as const)('lets the %s point reach through the glass area of a rim cell', (role) => {
    const { reach, session, open } = fixture();
    const beyond = (): Vec3 => [GLASS[0], GLASS[1], session.body.pos[2] + 8];
    expect(reach(beyond(), role)).toBeLessThan(1);
    open();
    expect(reach(beyond(), role)).toBe(1);
  });

  it('still stops a shot at the frame rail where it stands', () => {
    const { shot, open } = fixture();
    open();
    expect(shot([WINDOW_CELL[0] + 0.05, 3.5, 1], ALONG_Z)).toBeLessThan(5);
  });

  it('still stops a shot at the swung leaf where it stands', () => {
    const { shot, open, entities } = fixture();
    open();
    // The leaf is the one box that reaches far out of the wall's plane.
    const leaf = entities.windowBoxesIn([0, 0, 0], [9, 9, 12]).find(({ min, max }) => max[2]! - min[2]! > 1.5)!;
    const centre = leaf.min.map((value, axis) => (value + leaf.max[axis]!) / 2) as Vec3;
    expect(shot([centre[0] - 2, centre[1], centre[2]], [1, 0, 0])).toBeLessThan(2);
  });

  it('still blocks a shot and the held point where something else fills the opening', () => {
    const { shot, reach, open, fillOpening, session } = fixture();
    const beyond: Vec3 = [4.5, 3.5, session.body.pos[2] + 8];
    open();
    expect(shot([4.5, 3.5, 1], ALONG_Z)).toBeUndefined();
    expect(reach(beyond, 'held')).toBe(1);
    fillOpening();
    expect(shot([4.5, 3.5, 1], ALONG_Z)).toBeLessThan(5);
    expect(reach(beyond, 'held')).toBeLessThan(1);
  });
});
