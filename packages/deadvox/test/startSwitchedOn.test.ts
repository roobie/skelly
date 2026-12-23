import { ComposedSiteSchema } from '@skelly/engine/internal/core/schema/scenarios.ts';
import { StartSchema } from '@skelly/engine/internal/core/schema/starts.ts';
import type { MapAssemblyDef, MapPieceDef, MapPoolDef } from '@skelly/engine/internal/core/schema.ts';
import { layoutPieces } from '@skelly/engine/internal/core/siteGround.ts';
import { type PlacedPowerDevice, placedPowerDevices } from '@skelly/engine/internal/core/sitePower.ts';
import { startIssues } from '@skelly/engine/internal/core/startIssues.ts';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { AuthoredSite, Chunk, makeScale, type Vec3, World } from '@skelly/engine/world';
import { parse, safeParse } from 'valibot';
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
  site,
}: {
  switched?: PlacedPowerDevice[];
  restore?: SaveSnapshot;
  devices?: PlacedPowerDevice[];
  site?: AuthoredSite;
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
    powerDevices: site ? placedPowerDevices(registry, site.placements) : devices,
    startState: site ? { def: compoundStart, compoundChild: site.compoundChild } : { def: switchingStart(switched) },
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

const selector = { ask: 'yard', child: 'plant', furniture: 'fuel_generator', enabled: true };
const compoundStart = { ...switchingStart([]), site: 'fixture_site', switches: [selector, selector] };
const base = registry.layouts.get(registry.starts.get('testhouse')!.site)!;
const style = 'fixture_supply';
const kit = (choice: 'one' | 'none' | 'two' | 'variant' | 'excluded' = 'one') => {
  const size: Vec3 = [5, 5, 4];
  const air = ['.....', '.....', '.....', '.....'];
  const leaf = (id: string, row: string): MapPieceDef => {
    const layers = [
      air,
      [row, row, '....L', '.....'],
      [row, row, '....L', '.....'],
      ['.....', '.....', '....L', '.....'],
      air,
    ];
    return {
      id,
      style: 'unbound',
      size,
      lootContext: base.lootContext,
      palette: {
        '.': { role: 'opening', material: 'gap' },
        G: { furniture: 'fuel_generator', fixed: true },
        L: { furniture: 'electric_lamp', fixed: true },
      },
      layers,
      ownership: {
        layers: layers.map((layer) => layer.map((line) => line.replace(/[GL]/g, 'S').replaceAll('.', 'A'))),
      },
      ports: [],
      anchors: {},
    };
  };
  const rowOfGenerators = { two: 'GG.GG', none: '.....', one: 'GG...', variant: 'GG...', excluded: 'GG...' };
  const full = leaf('full', rowOfGenerators[choice]);
  const empty = leaf('empty', '.....');
  const assembly = (assemblyId: string, kind: 'piece' | 'assembly', ...ids: string[]): MapAssemblyDef => ({
    id: assemblyId,
    lootContext: base.lootContext,
    size,
    joins: [],
    ports: [],
    anchors: {},
    slots: [{ id: 'room', turn: 0, at: [0, 0, 0], size, choices: ids.map((id) => ({ ref: { kind, id }, weight: 1 })) }],
  });
  const inner = assembly('inner', 'piece', full.id, ...(choice === 'variant' ? [empty.id] : []));
  const other = { ...assembly('other', 'piece', full.id, empty.id), aftermath: ['ruin'] };
  const outer = assembly('plant', 'assembly', inner.id, ...(choice === 'excluded' ? [other.id] : []));
  const scenario = parse(ComposedSiteSchema, {
    id: compoundStart.site,
    kind: 'composedSite',
    outbreakAgeGameHours: 1,
    decalLimit: 1,
    body: 'player',
    compression: 'normal',
    lootContext: base.lootContext,
    bounds: { x0: -80, z0: -80, x1: 80, z1: 80 },
    ground: 0,
    settlementKind: 'city',
    start: { ask: 'home' },
    placement: { apronMetres: 2, attempts: 10 },
    guarantee: {},
    population: { authoredMarkers: false },
    aftermathOdds: { ruin: 0 },
    asks: [
      { kind: 'place', id: 'home', template: 'house', supplies: [] },
      {
        kind: 'compound',
        id: 'yard',
        cellMetres: 20,
        size: [12, 8],
        children: [{ id: 'plant', pool: 'plants', at: [2, 2], rotation: 0 }],
      },
    ],
  });
  return {
    ...registry,
    scenarios: new Map([[scenario.id, scenario]]),
    starts: new Map([[compoundStart.id, compoundStart]]),
    mapStyles: new Map([[style, { id: style, bindings: { gap: { role: 'opening' as const, block: 'air' } } }]]),
    mapPieces: new Map([
      [full.id, full],
      [empty.id, empty],
    ]),
    mapAssemblies: new Map([inner, outer, other].map((row) => [row.id, row])),
    mapPools: new Map<string, MapPoolDef>([
      [
        'plants',
        {
          id: 'plants',
          choices: [
            { ref: { kind: 'assembly', id: outer.id, style }, weight: 1 },
            { ref: { kind: 'assembly', id: other.id, style }, weight: 0 },
          ],
        },
      ],
    ]),
  };
};

it('switches only the named compound child before streaming and keeps a player switch off on Continue', async () => {
  const content = kit();
  const buildings = [20, 1].map((x) => ({
    template: 'plant',
    style,
    rotation: 0 as const,
    position: [x, 0, 0] as Vec3,
  }));
  const site = new AuthoredSite(
    7,
    content,
    makeScale(0.5),
    { ...base, buildings },
    {
      composition: {
        buildings: ['twin', 'plant'].map((child) => ({ role: 'compound', ask: 'yard', child, part: 'building' })),
        roads: [],
        anchors: [],
        compounds: [],
        absent: [],
        fills: [],
        relief: [],
      },
    },
  );
  const devices = placedPowerDevices(registry, site.placements);
  const [decoy, source] = devices.filter((piece) => piece.type === selector.furniture);
  const light = devices.find((piece) => piece.grid === source!.grid && piece.type === 'electric_lamp');
  const { run } = session({ site });
  expect(run.power!.placedControl(source!)!.enabled).toBe(true);
  expect(run.power!.placedControl(decoy!)!.enabled).toBe(false);
  expect(run.power!.isPowered(light!)).toBe(true);
  run.inventory.furnishSpawn({ spec: source!.entitySpec!, loot: [] });
  expect(run.powerControl(run.entities.atOrigin(source!.pos)!.uid, false)).toBeUndefined();
  const saved = run.snapshot({ worldId: 'compound', characterId: 'survivor' });
  const decoded = await decodeSave(await encodeFixture(saved), { version: formatVersion, contentLookup });
  const restored = session({ site, restore: decoded.snapshot }).run;
  expect(restored.power!.placedControl(source!)!.enabled).toBe(false);
  expect(restored.power!.isPowered(light!)).toBe(false);
});

it('admits only strict literal or compound switch selectors', () => {
  const accepts = (row: unknown) => safeParse(StartSchema, { ...compoundStart, switches: [row] }).success;
  expect(accepts(selector)).toBe(true);
  expect(accepts({ ...selector, at: [0, 0, 0] })).toBe(false);
  expect(accepts({ ask: 'yard', furniture: selector.furniture, enabled: true })).toBe(false);
});

it('checks every drawable styled pool and nested alternative, ignoring excluded branches', () => {
  const issues = (fixture: ReturnType<typeof kit>) =>
    startIssues(fixture).filter(({ path }) => String(path).startsWith('.switches'));
  expect(issues(kit('excluded'))).toEqual([]);
  const content = kit();
  content.mapPools.get('plants')!.choices[1]!.weight = 1;
  expect(issues(content)).toContainEqual(expect.objectContaining({ path: '.switches[0].furniture' }));
});

it('rejects a unique compound piece that has no switch', () => {
  const content = kit();
  const { power: _, ...unpowered } = content.furniture.get(selector.furniture)!;
  const furniture = new Map(content.furniture).set(selector.furniture, unpowered);
  expect(startIssues({ ...content, furniture })).toContainEqual(
    expect.objectContaining({ path: '.switches[0].furniture' }),
  );
});

it.each(['none', 'two', 'variant'] as const)('rejects a nonunique nested switch: %s', (choice) => {
  expect(startIssues(kit(choice))).toContainEqual(expect.objectContaining({ path: '.switches[0].furniture' }));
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

  it('refuses a generator with no fuel switched on, and admits it switched off', () => {
    const generator = registry.furniture.get('fuel_generator')!;
    const furniture = new Map(registry.furniture).set(generator.id, {
      ...generator,
      power: { ...generator.power!, fuelLitres: 0 },
    });
    const dry = (enabled: boolean) =>
      startIssues({
        ...registry,
        furniture,
        starts: new Map([
          [start.id, { ...start, switches: [{ furniture: generator.id, at: at(generator.id), enabled }] }],
        ]),
      }).filter(({ path }) => String(path).startsWith('.switches'));
    expect(dry(true)).toEqual([expect.objectContaining({ path: '.switches[0].furniture' })]);
    expect(dry(false)).toEqual([]);
  });
});
