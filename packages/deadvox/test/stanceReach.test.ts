import { chestHeightMetres, pileDistance, reachTuning } from '@skelly/engine/internal/core/reach.ts';
import { playerSenseTuning } from '@skelly/engine/internal/game/player.ts';
import { createSession, IDLE } from '@skelly/engine/session';
import { makeScale, type Vec3, World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistryWith } from './baseRegistry.ts';

const registry = baseRegistryWith([
  {
    source: 'stance-reach-fixture',
    data: {
      items: [
        { id: 'stance_reach_token', name: 'Token', category: 'tool', workInProgress: false, weight: 1, size: [1, 1] },
      ],
    },
  },
]);
const scale = makeScale(0.5);
const FEET: Vec3 = [0.5, 1, 0.5];
/** Two columns ahead of the body's box, so the obstruction never touches the lying body. */
const OBSTRUCTION_X = 2;
const PILE: Vec3 = [OBSTRUCTION_X + 1, 1, 0];
const FLOOR = 6;
const SETTLE_FRAMES = 240;

type Obstruction = (x: number, y: number, z: number) => boolean;

const reachSession = (obstruction: Obstruction) => {
  const world = new World();
  const stone = registry.blockIds.get('stone')!;
  for (let x = -FLOOR; x <= FLOOR; x++) {
    for (let z = -FLOOR; z <= FLOOR; z++) {
      world.setBlock(x, 0, z, stone);
      for (let y = 1; y <= FLOOR; y++) {
        if (obstruction(x, y, z)) {
          world.setBlock(x, y, z, stone);
        }
      }
    }
  }
  let toggle: 'prone' | undefined;
  const isSolid = (x: number, y: number, z: number) => registry.blocks[world.getBlock(x, y, z)]?.solid === true;
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    isSolid,
    isOpaque: isSolid,
    scale,
    seed: 5,
    start: 43_200,
    spawn: [...FEET],
    ready: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      consumeStanceToggle: () => {
        const pressed = toggle;
        toggle = undefined;
        return pressed;
      },
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  const token = session.inventory.create('stance_reach_token');
  if (!session.inventory.add(token, { kind: 'pile', pos: [...PILE] })) {
    throw new Error('Fixture token did not land in its pile');
  }
  const pile = session.inventory.pileAt(PILE)!;
  const settle = () => {
    for (let frame = 0; frame < SETTLE_FRAMES; frame++) {
      session.frame(1 / 60);
    }
  };
  settle();
  /** One reading per frame from the press until the body lies still. */
  const lieDown = () => {
    toggle = 'prone';
    const frames: { chest: number; moving: boolean; reaches: boolean; listed: boolean }[] = [];
    for (let frame = 0; frame < SETTLE_FRAMES; frame++) {
      session.frame(1 / 60);
      frames.push({
        chest: session.chest()[1],
        moving: session.stanceTransition !== null,
        reaches: session.inventory.canReach(PILE),
        listed: session.reach().piles.includes(pile),
      });
    }
    if (session.stance !== 'prone') {
      throw new Error(`The fixture body did not lie down: it is ${session.stance}`);
    }
    return frames;
  };
  const reading = () => ({
    chest: session.chest()[1],
    reaches: session.inventory.canReach(PILE),
    listed: session.reach().piles.includes(pile),
  });
  /** Where the body's content puts the chest: the chest rule at the posed eye, read apart from reach. */
  const bodyChest = () =>
    session.body.pos[1] +
    chestHeightMetres(session.playerEyeHeightMetres, playerSenseTuning(registry)) / scale.blockSize;
  return { session, lieDown, reading, bodyChest };
};

/**
 * The chest heights the body's content gives, standing and lying, and a cell boundary between them: the top of a low
 * obstruction, so the test never pins an anatomy number.
 */
const chests = (() => {
  const open = reachSession(() => false);
  const standing = open.bodyChest();
  open.lieDown();
  const prone = open.bodyChest();
  open.session.dispose();
  const top = Math.floor((standing + prone) / 2);
  // Otherwise no cell boundary parts the two chests, or the pile is out of reach either way, and the cases prove nothing.
  if (!(FEET[1] < top && prone < top && top < standing)) {
    throw new Error(`No obstruction top parts the lying chest ${prone} from the standing chest ${standing}`);
  }
  if (pileDistance(FEET, PILE, scale.blockSize) > reachTuning(registry).reachMetres) {
    throw new Error('The fixture pile lies beyond the reach limit');
  }
  return { standing, prone, top };
})();

describe('reach starts at the stance-aware chest', () => {
  it('reaches over low cover standing, loses it partway down, and cannot lying behind it', () => {
    const cover = reachSession((x, y) => x === OBSTRUCTION_X && y < chests.top);
    expect(cover.reading(), 'standing, the arm passes over the cover').toMatchObject({ reaches: true, listed: true });
    const frames = cover.lieDown();
    const lost = frames.findIndex((frame) => !frame.reaches);
    expect(lost, 'the cover cuts the line before the body lies still').toBeGreaterThanOrEqual(0);
    expect(frames[lost]!.moving, 'the line is lost while the body is still going down').toBe(true);
    expect(frames[lost]!.chest).toBeGreaterThan(chests.prone);
    expect(frames[lost]!.chest).toBeLessThan(chests.standing);
    expect(frames.slice(lost).every((frame) => !(frame.reaches || frame.listed))).toBe(true);
    expect(frames.slice(0, lost).every((frame) => frame.reaches === frame.listed)).toBe(true);
    expect(cover.reading(), 'lying, the cover stands above the chest').toMatchObject({ reaches: false, listed: false });
    cover.session.dispose();
  });

  it('refuses a low opening standing and reaches through it lying', () => {
    const opening = reachSession((x, y) => (x === OBSTRUCTION_X || x === PILE[0]) && y >= chests.top);
    expect(opening.reading(), 'standing, the overhang is in the way').toMatchObject({ reaches: false, listed: false });
    const frames = opening.lieDown();
    const gained = frames.findIndex((frame) => frame.reaches);
    expect(gained, 'the opening admits the arm before the body lies still').toBeGreaterThanOrEqual(0);
    expect(frames[gained]!.moving).toBe(true);
    expect(frames.slice(gained).every((frame) => frame.reaches && frame.listed)).toBe(true);
    expect(opening.reading(), 'lying, the arm passes under the overhang').toMatchObject({
      reaches: true,
      listed: true,
    });
    opening.session.dispose();
  });
});
