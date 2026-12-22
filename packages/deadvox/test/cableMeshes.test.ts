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
});
