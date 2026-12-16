import { placedPowerDevices } from '@skelly/engine/internal/core/sitePower.ts';
import { selectBundledMods } from '@skelly/engine/packs';
import { createSession, IDLE } from '@skelly/engine/session';
import { AuthoredSite, makeScale, toChunk, type Vec3, World } from '@skelly/engine/world';
import { expect, it, vi } from 'vitest';
import { productModIntake } from '../src/product/mods.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';

vi.mock('@skelly/engine/internal/game/streamer.ts', () => {
  class Streamer {}
  // biome-ignore lint/style/useNamingConvention: the mocked module exports this class name.
  return { Streamer };
});

it('draws the look group to the distant siren only on supply, then leaves it the last heard target', () => {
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
  let walking = true;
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
  const home = piece('main_breaker');
  const cable = [...session.inventory.carriedTree()].find(({ item }) => registry.items.get(item.type)?.cable)!.item;
  expect(session.cableControl({ operation: 'payOut', entityUid: siren.uid, itemUid: cable.uid })).toBeUndefined();
  for (let frame = 0; frame < 300 && !session.inventory.canReachEntity(home); frame++) {
    session.frame(1 / 30);
  }
  walking = false;
  expect(session.cableControl({ operation: 'connect', entityUid: home.uid })).toBeUndefined();
  expect(session.inventory.canReachEntity(siren)).toBe(false);
  const set = (enabled: boolean) =>
    session.cableControl({ operation: 'set', entityUid: home.uid, itemUid: cable.uid, farUid: siren.uid, enabled });
  expect(session.powerControl(home.uid, false)).toBeUndefined();
  expect(set(true)).toBeUndefined();
  session.sim.scheduler.advance(1);
  expect(session.power!.sounds()).toEqual([]);
  expect(horde().followed).toBeUndefined();
  expect(session.powerControl(home.uid, true)).toBeUndefined();
  session.sim.scheduler.advance(1);
  const [sound] = session.power!.sounds();
  expect(sound?.key).toBe(session.power!.control(siren)!.id);
  expect(horde()).toMatchObject({ mode: 'noise', target: sound!.pos, followed: { tier: 'near', source: sound!.key } });
  expect(set(false)).toBeUndefined();
  session.sim.scheduler.advance(1);
  expect(session.power!.sounds()).toEqual([]);
  expect(horde().target).toEqual(sound!.pos);
});
