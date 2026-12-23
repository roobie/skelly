import type { PlayerStance, StanceToggle } from '@skelly/engine/internal/core/playerStance.ts';
import { playerTuning } from '@skelly/engine/internal/core/playerTuning.ts';
import { pileDistance, reachTuning, stanceChests } from '@skelly/engine/internal/core/reach.ts';
import { createSession, IDLE } from '@skelly/engine/session';
import { makeScale, type Vec3, World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistryWith } from './baseRegistry.ts';

const registry = baseRegistryWith([
  {
    source: 'stance-chest-fixture',
    data: {
      items: [
        { id: 'stance_chest_token', name: 'Token', category: 'tool', workInProgress: false, weight: 1, size: [1, 1] },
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
/** Look pitches from far down to far up, in radians, as the mouse can hold them. */
const PITCHES = [-1.4, -1.2, -0.9, -0.6, -0.3, 0, 0.3, 0.6, 0.9, 1.2, 1.4];

type Obstruction = (x: number, y: number, z: number) => boolean;

const chestSession = (obstruction: Obstruction, pilePos: Vec3 = PILE) => {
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
  let toggle: StanceToggle | undefined;
  let pitch = 0;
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
      pitch: () => pitch,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  const token = session.inventory.create('stance_chest_token');
  if (!session.inventory.add(token, { kind: 'pile', pos: [...pilePos] })) {
    throw new Error('Fixture token did not land in its pile');
  }
  const pile = session.inventory.pileAt(pilePos)!;
  const settle = () => {
    for (let frame = 0; frame < SETTLE_FRAMES; frame++) {
      session.frame(1 / 60);
    }
  };
  settle();
  const reading = () => ({
    chest: session.chest()[1],
    reaches: session.inventory.canReach(pilePos),
    listed: session.reach().piles.includes(pile),
  });
  /** One reading per frame from the press until the body holds the stance still. */
  const changeStance = (press: StanceToggle, to: PlayerStance) => {
    toggle = press;
    const frames: (ReturnType<typeof reading> & { moving: boolean })[] = [];
    for (let frame = 0; frame < SETTLE_FRAMES; frame++) {
      session.frame(1 / 60);
      frames.push({ ...reading(), moving: session.stanceTransition !== null });
    }
    if (session.stance !== to || session.stanceTransition !== null) {
      throw new Error(`The fixture body did not settle ${to}: it is ${session.stance}`);
    }
    return frames;
  };
  const lieDown = () => changeStance('prone', 'prone');
  /** One reading per look pitch, each after a frame held at it. */
  const lookThrough = () =>
    PITCHES.map((next) => {
      pitch = next;
      session.frame(1 / 60);
      return { pitch: next, eyeMetres: session.playerEyeHeightMetres, ...reading() };
    });
  /** Where the body's content puts the settled stance's chest, read apart from the session's reach. */
  const bodyChest = () => session.body.pos[1] + stanceChests(registry)[session.stance] / scale.blockSize;
  return { session, changeStance, lieDown, lookThrough, reading, bodyChest };
};

/**
 * The chest heights the body's content gives, standing and lying, and a cell boundary between them: the top of a low
 * obstruction, so the test never pins an anatomy number.
 */
const chests = (() => {
  const open = chestSession(() => false);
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
    const cover = chestSession((x, y) => x === OBSTRUCTION_X && y < chests.top);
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
    const opening = chestSession((x, y) => (x === OBSTRUCTION_X || x === PILE[0]) && y >= chests.top);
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

  it('keeps loot on a counter in reach whatever the look pitch', () => {
    // A counter whose front lip stands just under the standing chest, with the loot on it behind the lip: the arm
    // passes over the lip only from a chest above it. Lowering the chest with the posed eye as the look pitches would
    // drop it under the lip, which the open sweep checks first, or the case proves nothing.
    const lip = Math.floor(chests.standing);
    const loot: Vec3 = [PILE[0], lip - 1, PILE[2]];
    const posedChest = (eyeMetres: number) =>
      FEET[1] + (eyeMetres * playerTuning(registry).chestEyeFraction) / scale.blockSize;
    const open = chestSession(() => false);
    const lowest = Math.min(...open.lookThrough().map(({ eyeMetres }) => posedChest(eyeMetres)));
    open.session.dispose();
    if (!(FEET[1] + 1 < lip && lowest < lip)) {
      throw new Error(`No pitch takes the posed eye's chest ${lowest} under the counter's lip ${lip}`);
    }

    const counter = chestSession((x, y) => (x === OBSTRUCTION_X && y < lip) || (x === loot[0] && y < loot[1]), loot);
    const readings = counter.lookThrough();
    expect(readings.every(({ chest }) => chest === counter.bodyChest())).toBe(true);
    expect(readings.filter(({ reaches, listed }) => !(reaches && listed)).map(({ pitch }) => pitch)).toEqual([]);
    counter.session.dispose();
  });
});

describe('one pose places every stance eye', () => {
  it('holds each settled chest and the knocked-out eye to the eye the session poses at a level look', () => {
    const open = chestSession(() => false);
    const { chestEyeFraction } = playerTuning(registry);
    const posedEye = () => open.session.playerEyeHeightMetres;
    const chestOverEye = () => ((open.reading().chest - open.session.body.pos[1]) * scale.blockSize) / posedEye();
    expect(chestOverEye(), 'standing').toBeCloseTo(chestEyeFraction, 9);
    open.changeStance('crouch', 'crouching');
    expect(chestOverEye(), 'crouching').toBeCloseTo(chestEyeFraction, 9);
    open.lieDown();
    expect(chestOverEye(), 'prone').toBeCloseTo(chestEyeFraction, 9);
    const proneEye = posedEye();
    open.session.sim.body.impact(30, 'torso', { kind: 'blunt' });
    open.session.sim.body.impact(30, 'torso', { kind: 'blunt' });
    if (!open.session.sim.body.unconscious) {
      throw new Error('The fixture blows did not knock the body out');
    }
    expect(posedEye(), 'knocked out, the body sees from the prone eye').toBeCloseTo(proneEye, 9);
    open.session.dispose();
  });
});

describe('the player sounds from the stance-aware chest', () => {
  it('starts its noise from the chest the stance holds, lower lying than standing', () => {
    const open = chestSession(() => false);
    const noisy = [...registry.sounds.values()].find((sound) => sound.noise.enabled);
    if (!noisy) {
      throw new Error('The base content holds no sound that makes noise');
    }
    const noiseHeight = () => {
      if (!open.session.playPlayerSound(noisy.id)) {
        throw new Error(`The fixture sound ${noisy.id} was not admitted`);
      }
      return open.session.playerAudio.noises.at(-1)!.pos[1];
    };
    const standing = noiseHeight();
    expect(standing).toBe(open.bodyChest());
    open.lieDown();
    const prone = noiseHeight();
    expect(prone).toBe(open.bodyChest());
    expect(prone).toBeLessThan(standing);
    open.session.dispose();
  });
});
