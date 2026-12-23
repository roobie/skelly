import { type PlacedPowerDevice, placedPowerDevices } from '@skelly/engine/internal/core/sitePower.ts';
import { selectBundledMods } from '@skelly/engine/packs';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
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
import { contentLookup as lookup } from '@skelly/presentation/ui';
import { expect, it, vi } from 'vitest';
import { productModIntake } from '../src/product/mods.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

vi.mock('@skelly/engine/internal/game/streamer.ts', () => {
  class Streamer {}
  // biome-ignore lint/style/useNamingConvention: the mocked module exports this class name.
  return { Streamer };
});

/** The test's floor in the world, where a set-down looks for ground; a save carries its own. */
const layFloor = (world: World, under: number, block: number) => {
  for (let x = -CHUNK; x < CHUNK; x++) {
    for (let z = -2 * CHUNK; z < 3 * CHUNK; z++) {
      const at: Vec3 = [Math.floor(x / CHUNK), Math.floor(under / CHUNK), Math.floor(z / CHUNK)];
      if (!world.getChunk(...at)) {
        world.addChunk(new Chunk(...at));
      }
      world.setBlock(x, under, z, block);
    }
  }
};

/**
 * The look's start as a session on a flat floor, with its pieces furnished and its group placed. `generator` stands one
 * in the player's reach; `restore` continues a save of such a session.
 */
const lookSession = ({
  generator = false,
  lamp = false,
  restore,
}: {
  generator?: boolean;
  /** At night, a floodlight a few metres beside the siren, and a generator beside the spawn to power both. */
  lamp?: boolean;
  restore?: SaveSnapshot;
} = {}) => {
  const selected = withReusedBuilds(() => selectBundledMods(productModIntake, ['skelly.deadvox.scenario.siren-look']));
  if (selected.issues.length > 0) {
    throw new Error(JSON.stringify(selected.issues));
  }
  const { registry } = selected.content;
  const start = registry.starts.get('siren_look')!;
  const layout = registry.layouts.get(start.site)!;
  const scale = makeScale(0.5);
  const site = new AuthoredSite(start.seed!, registry, scale, layout);
  const spawn = site.spawn.pos.map((v) => v / scale.blockSize) as Vec3;
  const pos: Vec3 = [Math.floor(spawn[0]) + 2, spawn[1], Math.floor(spawn[2]) - 1];
  const size = [...registry.furniture.get('fuel_generator')!.size] as Vec3;
  const added: PlacedPowerDevice = {
    type: 'fuel_generator',
    pos,
    grid: 'fixture',
    entitySpec: { type: 'fuel_generator', pos, size, facing: 'n', fixed: true },
  };
  const placed = placedPowerDevices(registry, site.authoredPlacements);
  const extra = (type: string, at: Vec3): PlacedPowerDevice => ({
    type,
    pos: at,
    // The site's own grid: its panel gives nothing at night, so the generator feeds the siren as well as the lamp.
    grid: placed.find((entry) => entry.type === 'main_breaker')!.grid,
    entitySpec: { type, pos: at, size: [...registry.furniture.get(type)!.size] as Vec3, facing: 'n', fixed: true },
  });
  const [sx, sy, sz] = placed.find(({ type }) => type === 'siren')!.pos;
  const night = lamp ? [extra('floodlight', [sx + 16, sy, sz]), extra('fuel_generator', pos)] : [];
  const devices = [...placed, ...(generator ? [added] : []), ...night];
  const floor = (_x: number, y: number) => y < spawn[1];
  const world = new World();
  if (!restore) {
    layFloor(world, spawn[1] - 1, registry.blockIds.get('concrete')!);
  }
  const steer = { forward: 0, right: 0 };
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: start.seed!,
    // Calendar zero is midnight.
    start: lamp ? 0 : start.startTimeGameTimeOfDay!,
    spawn: [...spawn],
    startState: { def: start },
    powerDevices: devices,
    ...(restore ? { restore } : {}),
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
  if (!restore) {
    for (const device of devices) {
      session.inventory.furnishSpawn({ spec: device.entitySpec!, loot: [] });
    }
    const [x, , z] = layout.hordes![0]!.position;
    const [group] = site.hordesIn(toChunk(x / scale.blockSize), toChunk(z / scale.blockSize));
    if (!(group && group.members > 0)) {
      throw new Error('The look placed no group');
    }
    session.actors.addHorde(group!.id, registry.actors.get(group!.type)!, group!.pos, group!.members);
  }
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
  /** Plays until `done`, or for `seconds` when it never is. */
  const play = (seconds: number, done: () => boolean = () => false) => {
    for (let frame = 0; frame < seconds * 30 && !done(); frame++) {
      session.frame(1 / 30);
    }
    return done();
  };
  const must = (refusal: string | undefined) => {
    if (refusal !== undefined) {
      throw new Error(refusal);
    }
  };
  /** By the siren: switches it on and leaves the remote's closed box as all that feeds it. */
  const sound = () => {
    must(session.powerControl(siren.uid, true));
    must(session.powerControl(box.uid, false));
    must(plug('right', siren));
    must(plug('right', box));
    inventory.move(remote, { kind: 'hand', side: 'right' });
    must(press(box));
    must(plug('left', box));
    walk({ forward: 1 }, () => inventory.canReachEntity(home));
    must(plug('left', home));
    must(press());
    if (!session.power!.sounds().some(({ attack }) => attack)) {
      throw new Error('The siren never sounded');
    }
  };
  const standing = () => session.entities.byUid(siren.uid);
  return {
    registry,
    session,
    horde,
    siren,
    box,
    home,
    inventory,
    right,
    left,
    remote,
    plug,
    press,
    walk,
    play,
    sound,
    standing,
  };
};

const saveAndContinue = async ({ registry, session }: ReturnType<typeof lookSession>, generator: boolean) => {
  const saved = session.snapshot({ worldId: 'siren-fixture', characterId: 'survivor' });
  const bytes = await encodeFixture(saved);
  const decoded = await decodeSave(bytes, {
    version: formatVersion,
    contentLookup: (...query) => lookup(registry, ...query),
  });
  return lookSession({ generator, restore: decoded.snapshot });
};

it('has the group that reaches the wailing siren smash it, though the map fixed it in place', () => {
  const { session, horde, siren, box, standing, play, sound } = lookSession();
  expect(siren.fixed).toBe(true);
  sound();
  expect(play(600, () => session.power!.sounds().length === 0)).toBe(true);
  expect(standing()?.type).not.toBe(siren.type);
  expect(box.cables?.some(({ to }) => to?.piece === siren.uid) ?? false).toBe(false);
  play(5);
  expect(horde().mode).not.toBe('noise');
});

it('has the group smash the siren at night though a lit floodlight stands a few metres from it', () => {
  const { session, siren, standing, play, sound } = lookSession({ lamp: true });
  const generator = [...session.entities.records].find(({ type }) => type === 'fuel_generator')!;
  expect(session.powerControl(generator.uid, true)).toBeUndefined();
  sound();
  expect(session.power!.lights()).toHaveLength(1);
  expect(play(600, () => standing()?.type !== siren.type)).toBe(true);
});

it('has the group smash the siren with the player too far off to see it done', () => {
  const { session, siren, horde, standing, play, sound, walk } = lookSession();
  sound();
  // Clear of the breaker, then on until the group is past the radius within which actors are fully simulated.
  walk({ right: 1 }, () => session.body.pos[0] < -4);
  walk({ forward: 1 }, () => session.body.pos[2] > 64);
  const tiers = [...session.actors.store.entries()].map(([, actor]) => actor.tier);
  expect(tiers.length).toBeGreaterThan(0);
  expect(new Set(tiers)).toEqual(new Set(['background']));
  expect(standing()?.type).toBe(siren.type);
  expect(play(600, () => standing()?.type !== siren.type)).toBe(true);
  play(5);
  expect(horde().mode).not.toBe('noise');
});

it('stops striking a silenced siren, and is drawn again by one switched off and straight back on', () => {
  const { session, horde, standing, play, sound, press } = lookSession();
  sound();
  const source = session.power!.sounds()[0]!.key;
  expect(play(300, () => (standing()?.damage ?? 0) > 0)).toBe(true);

  // No time passes between the two presses, so no look of the group's hears the silence.
  expect(press()).toBeUndefined();
  expect(press()).toBeUndefined();
  play(2);
  expect(horde()).toMatchObject({ mode: 'noise', followed: { source } });

  expect(press()).toBeUndefined();
  play(2);
  expect(horde().mode).not.toBe('noise');
  const { damage } = standing()!;
  play(10);
  expect(standing()!.damage).toBe(damage);
});

it('draws a group used to a generator again once it restarts, and not merely because the game was reloaded', async () => {
  const first = lookSession({ generator: true });
  const generator = [...first.session.entities.records].find(({ type }) => type === 'fuel_generator')!;
  expect(first.session.powerControl(generator.uid, true)).toBeUndefined();
  const source = first.session.power!.sounds()[0]!.key;
  expect(first.play(300, () => first.horde().habituated.length > 0)).toBe(true);
  expect(first.horde().followed).toBeUndefined();
  expect(generator.damage).toBeUndefined();

  const loaded = await saveAndContinue(first, true);
  loaded.play(3);
  // The same run as before the save, so loading did not count as a restart.
  expect(loaded.horde().habituated).toEqual(first.horde().habituated);
  expect(loaded.horde().habituated.map((used) => used.source)).toEqual([source]);

  const { start } = loaded.horde().habituated[0]!;
  const same = [...loaded.session.entities.records].find(({ type }) => type === 'fuel_generator')!;
  expect(loaded.session.powerControl(same.uid, false)).toBeUndefined();
  expect(loaded.session.powerControl(same.uid, true)).toBeUndefined();
  // Standing beside it the group arrives again on the same look, so what shows it listened is the newer run it is used to.
  loaded.play(2);
  expect(loaded.horde().habituated).toEqual([{ source, start: expect.any(Number) }]);
  expect(loaded.horde().habituated[0]!.start).not.toBe(start);
});

it('carries on smashing the siren after a save is continued part-way through', async () => {
  const first = lookSession();
  first.sound();
  expect(first.play(300, () => (first.standing()?.damage ?? 0) > 0)).toBe(true);
  const { damage } = first.standing()!;

  const loaded = await saveAndContinue(first, false);
  expect(loaded.standing()?.damage).toBe(damage);
  expect(loaded.play(600, () => loaded.session.power!.sounds().length === 0)).toBe(true);
  expect(loaded.standing()?.type).not.toBe(first.siren.type);
});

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
