import { IDLE } from '@skelly/engine/session';
import { Chunk, type Vec3, World } from '@skelly/engine/world';
import { CableMeshes } from '@skelly/presentation/internal/render/cables.ts';
import { FLAT_GROUND } from '@skelly/presentation/internal/render/piles.ts';
import { Group, type Mesh, type Object3D, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { fixtureReentry } from './fixtures/debugStarts.ts';
import {
  arrange,
  blockSize,
  CABLE,
  devices,
  fixture,
  generator,
  plantLamp,
  registry,
  SHORT_CABLE,
  shedLamp,
} from './powerCableFixture.ts';

const FLOOR = registry.blockIds.get('concrete')!;
const FRAME = 1 / 60;
const NONE = new Set<number>();
/** The floor at the spawn, where a case lets a coil go. */
const BY_SPAWN = { kind: 'pile', pos: [5, 1, 5] as Vec3 } as const;

/** The drawn cables of a session, over a flat floor the case can edit. */
const drawing = (f: ReturnType<typeof fixture>) => {
  const world = new World();
  const chunk = new Chunk(0, 0, 0);
  for (let x = 0; x < 16; x += 1) {
    for (let z = 0; z < 16; z += 1) {
      chunk.set(x, 0, z, FLOOR);
    }
  }
  world.addChunk(chunk);
  const { inventory } = f.session;
  const cables = new CableMeshes({
    registry,
    world,
    inventory,
    blockSize,
    gravityMetresPerSimSecondSquared: 10,
    ground: FLAT_GROUND,
    models: { groundLook: () => undefined, version: 0 },
  });
  const hand = new Vector3(2.5, 1.2, 2.5);
  const named = (name: string): Object3D[] =>
    cables.group.children.filter((child) => child.visible && child.name === name);
  return {
    world,
    cables,
    hand,
    frame: (dt = FRAME) => {
      cables.sync(dt, NONE);
      cables.syncHeld((item) => (Object.values(inventory.hands).includes(item) ? hand : undefined));
    },
    lines: () => named('cable-line') as Mesh[],
    plugs: () => named('cable-plug'),
    coils: () => named('cable-coil'),
  };
};

/** The highest the drawn line runs over one cell, in metres. */
const heightOver = (line: Mesh, [cx, , cz]: Vec3): number => {
  const position = line.geometry.getAttribute('position');
  let highest = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < position.count; index += 1) {
    if (Math.floor(position.getX(index) / blockSize) === cx && Math.floor(position.getZ(index) / blockSize) === cz) {
      highest = Math.max(highest, position.getY(index));
    }
  }
  return highest;
};

/** The highest the drawn line runs anywhere, in metres. */
const highest = (line: Mesh): number => {
  const position = line.geometry.getAttribute('position');
  return Math.max(...Array.from({ length: position.count }, (_, index) => position.getY(index)));
};

const laid = () => {
  const f = fixture();
  arrange(f.lay(generator, shedLamp).refusal, 'lay the cable');
  const d = drawing(f);
  d.frame();
  return { f, d };
};

describe('drawn cables', () => {
  it('draws no span while an end is carried, and that end keeps its plug on the carried piece', () => {
    const { f, d } = laid();
    expect(d.lines()).toHaveLength(1);
    expect(d.plugs()).toHaveLength(2);
    const lamp = f.piece(shedLamp);

    expect(f.session.liftFurniture(lamp.uid)).toBeUndefined();
    d.frame();

    expect(d.lines()).toHaveLength(0);
    expect(d.plugs()).toHaveLength(1);
    const piece = new Group();
    const carried = d.cables.withPlugs(piece, lamp, f.session.entities.defOf(lamp));
    expect(carried.children.filter(({ name }) => name === 'cable-plug')).toHaveLength(1);

    expect(f.session.placeFurniture([7, 1, 5])).toBeUndefined();
    d.frame();
    expect(d.lines()).toHaveLength(1);
    expect(d.plugs()).toHaveLength(2);
  });

  it('lifts a laid cable onto a block put under it, and leaves it alone for an edit elsewhere', () => {
    const { d } = laid();
    const [line] = d.lines();
    const under: Vec3 = [5, 1, 5];
    expect(heightOver(line!, under)).toBeLessThan(2 * blockSize);
    const version = () => (line!.geometry.getAttribute('position') as { version?: number }).version;

    const before = version();
    d.world.setBlock(12, 1, 14, FLOOR);
    d.frame();
    expect(version()).toBe(before);

    d.world.setBlock(...under, FLOOR);
    d.frame();
    expect(heightOver(line!, under)).toBeGreaterThan(2 * blockSize);
  });

  it('drops an end that was pulled out and then clears it, but not one unplugged by hand', () => {
    const f = fixture();
    f.holdCable(SHORT_CABLE);
    expect(f.plug(f.piece(plantLamp))).toBeUndefined();
    const d = drawing(f);
    d.frame();
    expect(d.lines()).toHaveLength(1);
    const seated = d.plugs()[0]!.position.y;

    f.walkHome(f.piece(plantLamp), 6);
    expect(f.session.entities.leadPiece()).toBeUndefined();
    d.frame();
    d.frame(0.1);
    expect(d.lines()).toHaveLength(1);
    expect(d.plugs()[0]!.position.y).toBeLessThan(seated);
    for (let second = 0; second < 5; second += 1) {
      d.frame(1);
    }
    expect([...d.lines(), ...d.plugs()]).toHaveLength(0);

    const g = fixture();
    g.holdCable(CABLE);
    expect(g.plug(g.piece(plantLamp))).toBeUndefined();
    const e = drawing(g);
    e.frame();
    expect(e.lines()).toHaveLength(1);
    expect(g.unplug(g.piece(plantLamp), 0)).toBeUndefined();
    e.frame();
    expect([...e.lines(), ...e.plugs()]).toHaveLength(0);
  });

  it("lets a dead character's lead fall and pays out the next character's from their own hand", () => {
    const f = fixture();
    f.holdCable();
    expect(f.plug(f.piece(plantLamp))).toBeUndefined();
    const d = drawing(f);
    d.frame();
    f.session.sim.hurt(f.session.sim.body.health, 'fixture');
    f.session.replaceControlledCharacter({ handedness: 'right', spawn: [5, 1, 5], start: fixtureReentry() });
    for (let second = 0; second < 5; second += 1) {
      d.frame(1);
    }
    expect([...d.lines(), ...d.plugs()]).toHaveLength(0);

    f.holdCable();
    expect(f.plug(f.piece(plantLamp))).toBeUndefined();
    d.hand.set(3.5, 1.4, 1.5);
    d.frame();
    expect(d.plugs()).toHaveLength(1);
    expect(heightOver(d.lines()[0]!, [7, 2, 3])).toBeCloseTo(d.hand.y, 1);
  });

  /** Walks away with the lead on the plant lamp until the plug has just pulled out, the coil still in hand. */
  const pulledOut = () => {
    let east = 0;
    const f = fixture(undefined, undefined, devices, {
      input: {
        active: () => true,
        intent: () => ({ ...IDLE, right: east, walk: true }),
        yaw: () => 0,
        pitch: () => 0,
        walking: () => true,
        descending: () => false,
      },
    });
    const walk = (to: number, done: () => boolean) => {
      east = to;
      for (let frame = 0; frame < 600 && !done(); frame += 1) {
        f.session.frame(1 / 60);
      }
      east = 0;
      arrange(done() ? undefined : 'never there', 'walk');
    };
    const lamp = f.piece(plantLamp);
    const coil = f.holdCable(SHORT_CABLE);
    arrange(f.plug(lamp), 'plug the lamp');
    const d = drawing(f);
    d.frame();
    walk(-1, () => !f.session.entities.leadPiece());
    d.frame();
    return {
      f,
      d,
      coil,
      lamp,
      walkBack: () =>
        walk(1, () => f.session.inventory.canReachEntity(lamp) && f.session.inventory.canReach(BY_SPAWN.pos)),
    };
  };

  it('lets the end still held fall once its coil leaves the hand', () => {
    const { f, d, coil, walkBack } = pulledOut();
    walkBack();
    expect(d.lines()).toHaveLength(1);
    expect(highest(d.lines()[0]!)).toBeGreaterThan(d.hand.y - 0.1);

    expect(f.session.inventory.move(coil, BY_SPAWN)).toMatchObject({ ok: true });
    d.frame(0.5);
    d.frame(0.5);

    expect(d.lines()).toHaveLength(1);
    expect(highest(d.lines()[0]!)).toBeLessThan(d.hand.y - 0.3);
  });

  it('takes away what fell as soon as the same coil is plugged in again', () => {
    const { f, d, coil, lamp, walkBack } = pulledOut();
    expect(d.lines()).toHaveLength(1);
    walkBack();
    arrange(f.plug(lamp), 'plug the coil in again');
    expect(f.session.entities.leadPiece()?.lead.itemUid).toBe(coil.uid);
    d.frame();

    expect(d.lines()).toHaveLength(1);
    expect(d.plugs()).toHaveLength(1);
  });

  it('lets one cable fall once when a plug is pulled by hand and the coil let go before the next frame', () => {
    const f = fixture();
    const { cable, refusal } = f.lay(generator, shedLamp);
    arrange(refusal, 'lay the cable');
    const d = drawing(f);
    d.frame();
    const host = f.endOf(cable.uid, 'host');
    arrange(f.unplug(host.entity, host.socket), 'unplug the host');
    expect(f.session.inventory.move(cable, BY_SPAWN)).toMatchObject({ ok: true });
    d.frame();

    expect(d.lines()).toHaveLength(1);
    expect(d.plugs()).toHaveLength(2);
  });
});
