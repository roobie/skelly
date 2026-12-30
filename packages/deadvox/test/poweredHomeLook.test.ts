import { placedPowerDevices } from '@skelly/engine/internal/core/sitePower.ts';
import { selectBundledMods } from '@skelly/engine/packs';
import { createSession, IDLE } from '@skelly/engine/session';
import { AuthoredSite, type BlockEntity, makeScale, type Vec3, World } from '@skelly/engine/world';
import { expect, it, vi } from 'vitest';
import { productModIntake } from '../src/product/mods.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';

vi.mock('@skelly/engine/internal/game/streamer.ts', () => {
  class Streamer {}
  // biome-ignore lint/style/useNamingConvention: the mocked module exports this class name.
  return { Streamer };
});

/** The look's start as a session on a flat floor, with its pieces furnished. */
const lookSession = () => {
  const selected = withReusedBuilds(() =>
    selectBundledMods(productModIntake, ['skelly.deadvox.scenario.powered-home-look']),
  );
  if (selected.issues.length > 0) {
    throw new Error(JSON.stringify(selected.issues));
  }
  const { registry } = selected.content;
  const start = registry.starts.get('powered_home_look')!;
  const layout = registry.layouts.get(start.site)!;
  const scale = makeScale(0.5);
  const site = new AuthoredSite(start.seed!, registry, scale, layout);
  const spawn = site.spawn.pos.map((v) => v / scale.blockSize) as Vec3;
  const devices = placedPowerDevices(registry, site.authoredPlacements);
  const floor = (_x: number, y: number) => y < spawn[1];
  const steer = { forward: 0, right: 0 };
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
      intent: () => ({ ...IDLE, ...steer }),
      // North, so forward is -Z and right is +X.
      yaw: () => 0,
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
  /** Walks in front of the row to `target`'s column, then up to it, until it is within reach. */
  const walkTo = (target: BlockEntity) => {
    const { size } = registry.furniture.get(target.type)!;
    const aisle = spawn[2] - 5;
    const to = [target.pos[0] + size[0] / 2, target.pos[2] + size[2] / 2] as const;
    const sign = (d: number) => (Math.abs(d) < 0.25 ? 0 : Math.sign(d));
    const go = (x: number, z: number, done: () => boolean) => {
      for (let frame = 0; frame < 900 && !done(); frame++) {
        const [px, , pz] = session.body.pos;
        Object.assign(steer, { forward: sign(pz - z), right: sign(x - px) });
        session.frame(1 / 30);
      }
      Object.assign(steer, { forward: 0, right: 0 });
    };
    const at = (x: number, z: number) =>
      Math.abs(session.body.pos[0] - x) < 0.5 && Math.abs(session.body.pos[2] - z) < 0.5;
    go(session.body.pos[0], aisle, () => at(session.body.pos[0], aisle));
    go(to[0], aisle, () => at(to[0], aisle));
    go(to[0], to[1], () => session.inventory.canReachEntity(target));
    if (!session.inventory.canReachEntity(target)) {
      throw new Error(`The walk never reached the ${target.type}`);
    }
  };
  return { registry, session, walkTo };
};

it('lets the player power and unpower every consumer of the powered home look', () => {
  const { registry, session, walkTo } = lookSession();
  const consumers = [...session.entities.records].filter((entity) => {
    const { power } = registry.furniture.get(entity.type)!;
    return power && registry.powerDevices.get(power.device)!.kind === 'consumer';
  });
  // The loops below prove only what stands in the yard, so every kind the look is for has to be there.
  expect(consumers.map(({ type }) => type)).toEqual(
    expect.arrayContaining([
      'floodlight',
      'siren',
      'fence_energiser',
      'site_saw_bench',
      'site_furnace',
      'fridge',
      'laser_turret',
    ]),
  );
  const supply = (entity: BlockEntity) => session.power!.control(entity)!.supply;
  const flip = (entity: BlockEntity, on: boolean) =>
    expect(session.powerControl(entity.uid, on), `switches ${entity.type}`).toBeUndefined();

  // One at a time, so that no consumer is measured against what the others draw.
  for (const entity of consumers) {
    walkTo(entity);
    flip(entity, false);
  }
  for (const entity of consumers) {
    walkTo(entity);
    flip(entity, true);
    const { workstation } = registry.furniture.get(entity.type)!;
    if (workstation) {
      // A machine draws only while its job runs.
      expect(supply(entity), entity.type).toBe('idle');
      const recipe = [...registry.recipes.values()].find(
        (made) => made.workstation === workstation.id && session.crafting.start(made.id) === undefined,
      );
      expect(recipe, `the kit feeds ${entity.type}`).toBeDefined();
      expect(supply(entity), entity.type).toBe('powered');
      session.sim.actions.cancel();
      expect(supply(entity), entity.type).toBe('idle');
    } else {
      expect(supply(entity), entity.type).toBe('powered');
    }
    flip(entity, false);
    expect(supply(entity), entity.type).toBe('off');
  }
});
