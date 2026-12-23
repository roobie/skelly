import { placedPowerDevices } from '@skelly/engine/internal/core/sitePower.ts';
import { selectBundledMods } from '@skelly/engine/packs';
import { createSession, IDLE } from '@skelly/engine/session';
import {
  AuthoredSite,
  type BlockEntity,
  CHUNK,
  Chunk,
  makeScale,
  toChunk,
  type Vec3,
  World,
} from '@skelly/engine/world';
import { expect, it, vi } from 'vitest';
import { productModIntake } from '../src/product/mods.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';

vi.mock('@skelly/engine/internal/game/streamer.ts', () => {
  class Streamer {}
  // biome-ignore lint/style/useNamingConvention: the mocked module exports this class name.
  return { Streamer };
});

/** The look's start as a session on a flat floor, with its pieces furnished and its group placed. */
const lookSession = () => {
  const selected = withReusedBuilds(() => selectBundledMods(productModIntake, ['skelly.deadvox.scenario.siren-look']));
  if (selected.issues.length > 0) {
    throw new Error(JSON.stringify(selected.issues));
  }
  const { registry } = selected.content;
  const start = registry.starts.get('siren_look')!;
  const layout = registry.layouts.get(start.site)!;
  const scale = makeScale(0.5);
  const site = new AuthoredSite(start.seed!, registry, scale, layout);
  const devices = placedPowerDevices(registry, site.authoredPlacements);
  const spawn = site.spawn.pos.map((v) => v / scale.blockSize) as Vec3;
  const floor = (_x: number, y: number) => y < spawn[1];
  // The same floor in the world, where a set-down looks for ground.
  const world = new World();
  const under = spawn[1] - 1;
  for (let x = -CHUNK; x < CHUNK; x++) {
    for (let z = -2 * CHUNK; z < CHUNK; z++) {
      const at: Vec3 = [Math.floor(x / CHUNK), Math.floor(under / CHUNK), Math.floor(z / CHUNK)];
      if (!world.getChunk(...at)) {
        world.addChunk(new Chunk(...at));
      }
      world.setBlock(x, under, z, registry.blockIds.get('concrete')!);
    }
  }
  const steer = { forward: 0, right: 0 };
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: start.seed!,
    start: start.startTimeGameTimeOfDay!,
    spawn: [...spawn],
    startState: { def: start },
    powerDevices: devices,
    ready: () => true,
    isSolid: floor,
    isOpaque: floor,
    controls: {
      active: () => true,
      intent: () => ({ ...IDLE, ...steer }),
      yaw: () => Math.PI,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  session.sim.paused = false;
  for (const device of devices) {
    session.inventory.furnishSpawn({ spec: device.entitySpec!, loot: [] });
  }
  const [x, , z] = layout.hordes![0]!.position;
  const [group] = site.hordesIn(toChunk(x / scale.blockSize), toChunk(z / scale.blockSize));
  if (!(group && group.members > 0)) {
    throw new Error('The look placed no group');
  }
  session.actors.addHorde(group!.id, registry.actors.get(group!.type)!, group!.pos, group!.members);
  const horde = () => session.actors.snapshotState().hordes[0]!;
  const piece = (type: string) => [...session.entities.records].find((entity) => entity.type === type)!;
  const siren = piece('siren');
  const box = piece('switch_box');
  const home = piece('main_breaker');
  const { inventory } = session;
  const { right, left } = inventory.hands;
  const remote = [...inventory.carriedTree()].find(({ item }) => registry.items.get(item.type)?.remote)!.item;
  /** A held use run to its one-second job's end; the refusal at the press. */
  const held = (refusal: string | undefined) => {
    session.sim.scheduler.advance(2);
    return refusal;
  };
  const plug = (hand: 'left' | 'right', into: BlockEntity) =>
    held(session.cables.pressCable(hand, inventory.hands[hand]!, into, undefined));
  const press = (aimed?: BlockEntity) => held(session.cables.pressRemote('right', remote, aimed));
  /** Holds a movement key, +Z being home and +right toward -X, until `done`. */
  const walk = (direction: { forward?: number; right?: number }, done: () => boolean) => {
    Object.assign(steer, { forward: 0, right: 0 }, direction);
    for (let frame = 0; frame < 600 && !done(); frame++) {
      session.frame(1 / 30);
    }
    Object.assign(steer, { forward: 0, right: 0 });
    if (!done()) {
      throw new Error('The walk never got there');
    }
  };
  return { registry, session, horde, siren, box, home, inventory, right, left, remote, plug, press, walk };
};

it('draws the look group to the distant siren only once the remote closes its box, then leaves it the last target', () => {
  const { session, horde, siren, box, home, inventory, right, left, remote, plug, press, walk } = lookSession();
  // By the siren: switch it on, leave the box open, join the two, pair the remote and take the other cable home.
  expect(session.powerControl(siren.uid, true)).toBeUndefined();
  expect(session.powerControl(box.uid, false)).toBeUndefined();
  expect(plug('right', siren)).toBeUndefined();
  expect(plug('right', box)).toBeUndefined();
  expect(inventory.hands.right?.uid).not.toBe(right!.uid);
  inventory.move(remote, { kind: 'hand', side: 'right' });
  expect(press(box)).toBeUndefined();
  expect(box.pairedRemote).toBe(remote.uid);
  expect(plug('left', box)).toBeUndefined();
  expect(session.entities.leadPiece()?.lead.itemUid).toBe(left!.uid);
  walk({ forward: 1 }, () => inventory.canReachEntity(home));
  expect(plug('left', home)).toBeUndefined();
  expect(session.entities.leadPiece()).toBeUndefined();
  expect(inventory.canReachEntity(siren)).toBe(false);

  expect(session.power!.sounds()).toEqual([]);
  expect(horde().followed).toBeUndefined();
  expect(press()).toBeUndefined();
  const [sound] = session.power!.sounds();
  expect(sound?.key).toBe(session.power!.control(siren)!.id);
  expect(horde()).toMatchObject({ mode: 'noise', target: sound!.pos, followed: { tier: 'near', source: sound!.key } });
  expect(press()).toBeUndefined();
  session.sim.scheduler.advance(1);
  expect(session.power!.sounds()).toEqual([]);
  expect(horde().target).toEqual(sound!.pos);
});

it('gives cables that just reach the look’s spans, and a breaker that can be carried off the end of one', () => {
  const { registry, session, siren, box, home, inventory, remote, plug, press, walk } = lookSession();
  const jeans = inventory.worn.legs!;
  const lead = () => session.entities.leadPiece();
  const homeCable = () => box.cables?.find(({ item }) => item.uid === coil.uid);
  const coil = inventory.hands.left!;
  const { lengthMetres } = registry.items.get(coil.type)!.cable!;
  const unplugHome = () => {
    const socket = [0, 1].find((index) => session.entities.plugAt(home, index))!;
    const refusal = session.cableControl({ operation: 'unplug', entityUid: home.uid, itemUid: coil.uid, socket });
    session.sim.scheduler.advance(2);
    return refusal;
  };
  /** Both ends of the home cable, from the box's side of the walk. */
  const layHome = () => {
    expect(plug('left', box)).toBeUndefined();
    walk({ forward: 1 }, () => inventory.canReachEntity(home));
    // The lead span from the box to the hand that plugs in at the breaker fits, or it would have pulled out.
    expect(lead()?.lead.itemUid).toBe(coil.uid);
    expect(plug('left', home)).toBeUndefined();
    expect(homeCable()?.to).toBeDefined();
  };

  expect(session.powerControl(siren.uid, true)).toBeUndefined();
  expect(session.power!.control(siren)?.enabled).toBe(true);
  expect(plug('right', siren)).toBeUndefined();
  expect(plug('right', box)).toBeUndefined();
  expect(inventory.move(remote, { kind: 'hand', side: 'right' }).ok).toBe(true);
  expect(press(box)).toBeUndefined();
  expect(session.powerControl(box.uid, false)).toBeUndefined();
  layHome();

  // In range from home: the press closes the box.
  expect(press()).toBeUndefined();
  expect(session.power!.sounds()).toHaveLength(1);

  // Unplugged at the breaker, the span still fits; a step on past the breaker pulls it out, the breaker still in reach.
  expect(unplugHome()).toBeUndefined();
  expect(lead()?.entity).toBe(box);
  walk({ right: 1 }, () => session.cables.anchor()[0] < -2);
  walk({ forward: 1 }, () => !lead());
  expect(inventory.canReachEntity(home)).toBe(true);

  walk({ forward: -1 }, () => inventory.canReachEntity(box));
  walk({ right: -1 }, () => session.cables.anchor()[0] > 0);
  layHome();
  expect(inventory.move(remote, { kind: 'pocket', owner: jeans, pocket: 0 }).ok).toBe(true);
  expect(session.power!.sounds()).toHaveLength(1);

  // Carried off past the length, the link is dead and the cable stays laid until the breaker stands again.
  expect(session.liftFurniture(home.uid)).toBeUndefined();
  expect(session.power!.sounds()).toEqual([]);
  walk({ right: 1 }, () => session.cables.anchor()[0] < -3);
  walk({ forward: 1 }, () => session.cables.anchor()[2] > 6);
  session.sim.scheduler.advance(1);
  expect(homeCable()?.to).toBeDefined();
  const [x, , z] = session.cables.anchor().map(Math.floor) as Vec3;
  expect(session.placeFurniture([x, home.pos[1], z + 2])).toBeUndefined();
  const [from, to] = [box, home].map(
    (piece, index) => session.entities.socketPoint(piece, index === 0 ? homeCable()!.socket : homeCable()!.to!.socket)!,
  );
  expect(Math.hypot(...from!.map((value, axis) => value - to![axis]!)) * 0.5).toBeGreaterThan(lengthMetres);
  expect(homeCable()?.to).toBeDefined();
  session.sim.scheduler.advance(0.1);
  expect(homeCable()?.to).toBeUndefined();
});
