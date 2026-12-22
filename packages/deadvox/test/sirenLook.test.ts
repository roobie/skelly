import { placedPowerDevices } from '@skelly/engine/internal/core/sitePower.ts';
import { selectBundledMods } from '@skelly/engine/packs';
import { createSession, IDLE } from '@skelly/engine/session';
import { AuthoredSite, type BlockEntity, makeScale, toChunk, type Vec3, World } from '@skelly/engine/world';
import { expect, it, vi } from 'vitest';
import { productModIntake } from '../src/product/mods.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';

vi.mock('@skelly/engine/internal/game/streamer.ts', () => {
  class Streamer {}
  // biome-ignore lint/style/useNamingConvention: the mocked module exports this class name.
  return { Streamer };
});

it('draws the look group to the distant siren only once the remote closes its box, then leaves it the last target', () => {
  const selected = withReusedBuilds(() => selectBundledMods(productModIntake, ['skelly.deadvox.scenario.siren-look']));
  expect(selected.issues).toEqual([]);
  const { registry } = selected.content;
  const start = registry.starts.get('siren_look')!;
  const layout = registry.layouts.get(start.site)!;
  const scale = makeScale(0.5);
  const site = new AuthoredSite(start.seed!, registry, scale, layout);
  const devices = placedPowerDevices(registry, site.authoredPlacements);
  const spawn = site.spawn.pos.map((v) => v / scale.blockSize) as Vec3;
  const floor = (_x: number, y: number) => y < spawn[1];
  let walking = false;
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world: new World(),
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
      intent: () => (walking ? { ...IDLE, forward: 1 } : IDLE),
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
  expect(group!.members).toBeGreaterThan(0);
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
  walking = true;
  for (let frame = 0; frame < 300 && !inventory.canReachEntity(home); frame++) {
    session.frame(1 / 30);
  }
  walking = false;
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
