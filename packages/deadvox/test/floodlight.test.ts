import { requireDayCycle } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { lightSenseRangeScale } from '@skelly/engine/internal/core/lights.ts';
import type { PlacedPowerDevice } from '@skelly/engine/internal/core/sitePower.ts';
import { createSession, IDLE } from '@skelly/engine/session';
import { Chunk, makeScale, type Vec3, World } from '@skelly/engine/world';
import { expect, it, vi } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { phaseMidpoint } from './dayPhaseFixture.ts';
import { switchingStart } from './fixtures/debugStarts.ts';

vi.mock('@skelly/engine/internal/game/streamer.ts', () => {
  class Streamer {}
  // biome-ignore lint/style/useNamingConvention: the mocked module exports this class name.
  return { Streamer };
});

const { registry } = startupContent();
const scale = makeScale(0.5);
const base = registry.actors.get('shambler')!;
// Members look all round, so whether the group sees the light does not hang on which way a member was spawned facing.
const shambler = { ...base, agent: { ...base.agent!, sightCone: 180 } };
const seenFrom = (furniture: string) => registry.furniture.get(furniture)!.power!.light!.seenFrom;
// Metres at which a member sees a lit world light of this reach at night.
const reach = (metres: number) =>
  metres *
  lightSenseRangeScale('world', false, claimed(registry.senses, 'player')!.light) *
  (shambler.agent.lightSightScale ?? 1);
const midday = phaseMidpoint('day', requireDayCycle(registry));

const device = (type: string, pos: Vec3): PlacedPowerDevice => ({
  type,
  pos,
  grid: 'fixture',
  entitySpec: { type, pos, size: [...registry.furniture.get(type)!.size] as Vec3, facing: 'n', fixed: true },
});

/**
 * A floodlight beside the spawn, on a grid with a generator unless `unpowered`, and one group out along −x: farther
 * than a household lamp is seen from, within the floodlight's reach.
 */
const fixture = ({ day = false, wall = false, unpowered = false } = {}) => {
  const at: Vec3 = [4, 1, 0];
  const devices = [device('floodlight', at), ...(unpowered ? [] : [device('fuel_generator', [8, 1, 4])])];
  const distance = (reach(seenFrom('electric_lamp')) + reach(seenFrom('floodlight'))) / 2 / scale.blockSize;
  const group: Vec3 = [at[0] - Math.round(distance), 1, 0.5];
  const wallX = Math.round((at[0] + group[0]) / 2);
  const world = new World();
  world.addChunk(new Chunk(0, 0, 0));
  let placed: ReturnType<typeof createSession>['entities'] | undefined;
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 7,
    // Calendar zero is midnight.
    start: day ? midday : 0,
    spawn: [0, 1, 0],
    ready: () => true,
    isSolid: (_x, y) => y === 0,
    isOpaque: (x, y, z) => y === 0 || placed?.obstructs(x, y, z, 'sight') === true || (wall && x === wallX && y >= 1),
    powerDevices: devices,
    startState: { def: switchingStart(devices.filter(({ type }) => type === 'fuel_generator')) },
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => true,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  placed = session.entities;
  for (const spec of devices) {
    session.inventory.furnishSpawn({ spec: spec.entitySpec!, loot: [] });
  }
  session.sim.paused = false;
  session.actors.addHorde('floodlight-group', shambler, group, 1);
  const floodlight = [...session.entities.records].find((entity) => entity.type === 'floodlight')!;
  return {
    session,
    floodlight,
    // The fixture's one light: the generator has none.
    emitter: () => session.power!.lights()[0]?.pos,
    horde: () => session.actors.snapshotState().hordes[0]!,
  };
};

it('draws a group at night from beyond where a household lamp is seen', () => {
  expect(seenFrom('floodlight')).toBeGreaterThan(seenFrom('electric_lamp'));
  const f = fixture();
  f.session.sim.scheduler.advance(1);
  expect(f.emitter()).toBeDefined();
  expect(f.horde()).toMatchObject({ mode: 'light', target: f.emitter(), followed: { tier: 'near' } });
});

it.each<[string, { day?: boolean; wall?: boolean; unpowered?: boolean; off?: boolean }]>([
  ['in sunlight', { day: true }],
  ['behind a wall', { wall: true }],
  ['without a source on its grid', { unpowered: true }],
  ['switched off at its control', { off: true }],
])('draws no group %s', (_, { off = false, ...condition }) => {
  const f = fixture(condition);
  if (off) {
    expect(f.session.powerControl(f.floodlight.uid, false)).toBeUndefined();
  }
  f.session.sim.scheduler.advance(1);
  expect(f.emitter() !== undefined, 'lit').toBe(!(off || condition.unpowered));
  expect(f.horde().followed).toBeUndefined();
  expect(f.horde().mode).not.toBe('light');
});
