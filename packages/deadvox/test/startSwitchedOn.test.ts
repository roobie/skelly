import { layoutPieces } from '@skelly/engine/internal/core/siteGround.ts';
import { type PlacedPowerDevice, placedPowerDevices } from '@skelly/engine/internal/core/sitePower.ts';
import { startIssues } from '@skelly/engine/internal/core/startIssues.ts';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { Chunk, makeScale, type Vec3, World } from '@skelly/engine/world';
import { describe, expect, it, vi } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { startupContent } from './baseRegistry.ts';
import { switchingStart } from './fixtures/debugStarts.ts';
import { contentLookup, encodeFixture, formatVersion } from './snapshotTestSupport.ts';

vi.mock('@skelly/engine/internal/game/streamer.ts', () => {
  class Streamer {}
  // biome-ignore lint/style/useNamingConvention: the mocked module exports this class name.
  return { Streamer };
});

const { registry } = startupContent();

const device = (type: string, pos: Vec3): PlacedPowerDevice => ({
  type,
  pos,
  grid: 'fixture',
  entitySpec: { type, pos, size: [...registry.furniture.get(type)!.size] as Vec3, facing: 'n', fixed: true },
});
// Far from the spawn, so only the start can reach the switch.
const generator = device('fuel_generator', [40, 1, 40]);
const lamp = device('electric_lamp', [44, 1, 40]);

/** A generator and a lamp on one grid at midnight; `switched` names the start's pieces, `restore` continues a save. */
const session = ({
  switched = [],
  restore,
  devices = [generator, lamp],
}: {
  switched?: PlacedPowerDevice[];
  restore?: SaveSnapshot;
  devices?: PlacedPowerDevice[];
} = {}) => {
  const world = new World();
  world.addChunk(new Chunk(0, 0, 0));
  const run = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale: makeScale(0.5),
    seed: 7,
    start: 0,
    spawn: [0, 1, 0],
    ready: () => true,
    isSolid: (_x, y) => y === 0,
    isOpaque: () => false,
    powerDevices: devices,
    startState: { def: switchingStart(switched) },
    ...(restore ? { restore } : {}),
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
  return {
    run,
    switchedOn: () => run.power!.placedControl(generator)!.enabled,
    lit: () => run.power!.isPowered(lamp),
  };
};

describe("a start's switched-on pieces", () => {
  it('runs a named generator from a fresh start, out of the player reach, and leaves an unnamed one as found', () => {
    const named = session({ switched: [generator] });
    expect(named.switchedOn()).toBe(true);
    expect(named.lit()).toBe(true);
    const found = session();
    expect(found.switchedOn()).toBe(false);
    expect(found.lit()).toBe(false);
  });

  it('keeps the saved switch on Continue instead of switching the piece on again', async () => {
    const saved = session().run.snapshot({ worldId: 'switched-on-fixture', characterId: 'survivor' });
    const decoded = await decodeSave(await encodeFixture(saved), { version: formatVersion, contentLookup });
    const restored = session({ switched: [generator], restore: decoded.snapshot });
    expect(restored.switchedOn()).toBe(false);
  });
});

describe('found stored energy and wiring', () => {
  const battery = (stored?: number): PlacedPowerDevice => ({
    ...device('storage_battery', [42, 1, 40]),
    ...(stored === undefined ? {} : { stored }),
  });

  it('carries a lamp from a storage battery authored holding energy, and leaves one authored empty dark', () => {
    expect(session({ devices: [battery(0.5), lamp] }).lit()).toBe(true);
    expect(session({ devices: [battery(), lamp] }).lit()).toBe(false);
  });

  it('restores a battery as the save left it discharged, not as its content authored it', async () => {
    const devices = [battery(0.5), lamp];
    const stored = (run: ReturnType<typeof session>['run']) =>
      run.power!.network.snapshot().devices.find(({ id }) => id.startsWith('storage_battery'))!.storedMicrojoules;
    const first = session({ devices });
    const authored = stored(first.run);
    expect(authored).toBeGreaterThan(0);
    for (let frame = 0; frame < 600; frame += 1) {
      first.run.frame(1 / 60);
    }
    const discharged = stored(first.run);
    expect(discharged, 'the lamp must have drawn the battery down').toBeLessThan(authored);
    const saved = first.run.snapshot({ worldId: 'switched-on-fixture', characterId: 'survivor' });
    const decoded = await decodeSave(await encodeFixture(saved), { version: formatVersion, contentLookup });
    expect(stored(session({ devices, restore: decoded.snapshot }).run)).toBe(discharged);
  });

  it('keeps an unwired piece dark while it stands as placed, though its grid has a running source', () => {
    const unwired = { ...lamp, unwired: true as const };
    expect(session({ switched: [generator], devices: [generator, unwired] }).run.power!.isPowered(unwired)).toBe(false);
    expect(session({ switched: [generator], devices: [generator, lamp] }).lit()).toBe(true);
  });

  it('does not let an unwired breaker open the wiring of a powered building that shares its grid key', () => {
    const breaker = { ...device('main_breaker', [46, 1, 40]), unwired: true as const };
    expect(session({ switched: [generator], devices: [generator, lamp, breaker] }).lit()).toBe(true);
  });
});

describe("a start's switched-on admission", () => {
  const start = registry.starts.get('testhouse')!;
  const layout = registry.layouts.get(start.site)!;
  const pieces = layoutPieces(registry, 0, layout);
  const placed = placedPowerDevices(registry, pieces.buildings);
  const at = (type: string): Vec3 => [...placed.find((entry) => entry.type === type)!.pos];
  const issues = (switches: NonNullable<typeof start.switches>) =>
    startIssues({ ...registry, starts: new Map([[start.id, { ...start, switches }]]) }).filter(({ path }) =>
      String(path).startsWith('.switches'),
    );

  it('admits a placed generator named at its origin', () => {
    expect(issues([{ furniture: 'fuel_generator', at: at('fuel_generator'), enabled: true }])).toEqual([]);
  });

  it.each<[string, () => { furniture: string; at: Vec3; enabled: boolean }, string]>([
    [
      'an unknown furniture',
      () => ({ furniture: 'fixture_missing_piece', at: at('fuel_generator'), enabled: true }),
      '.furniture',
    ],
    [
      'a piece without a switch',
      () => ({ furniture: 'storage_battery', at: at('storage_battery'), enabled: true }),
      '.furniture',
    ],
    [
      'a cell where no such piece stands',
      () => {
        const [x, y, z] = at('fuel_generator');
        return { furniture: 'fuel_generator', at: [x + 1, y, z], enabled: true };
      },
      '.at',
    ],
  ])('refuses %s', (_, row, field) => {
    expect(issues([row()])).toEqual([expect.objectContaining({ path: `.switches[0]${field}` })]);
  });
});
