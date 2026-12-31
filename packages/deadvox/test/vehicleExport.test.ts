import {
  buildRegistry,
  type ContentSource,
  loadVehicleBlueprint,
  type PlacedFitting,
  type Registry,
} from '@skelly/engine/content';
import { posePoint } from '@skelly/motion/motion';
import { modelMassKg } from '@skelly/thing-core/mass';
import { describe, expect, it } from 'vitest';
import { baseSources } from '../src/product/content.ts';
import battery from './fixtures/vehicle-part.model.json' with { type: 'json' };
import { vehicleContent } from './fixtures/vehicleContent.ts';
import { PLAYER } from './playerFixture.ts';

const HOSTS = ['hatchback', 'pickup', 'hoist'];
const MOD = 'mods/vehicle-fixture.json';
const NAMES_CART_WHEEL = /fixture_cart.*wheel/;

const fixtureSources = vehicleContent(baseSources);

const withMod = (data: object) => buildRegistry([...fixtureSources, { source: MOD, data } satisfies ContentSource]);

const modPart = (
  id: string,
  capabilities: readonly string[],
  model: object = { ...battery, id },
  vehicle: object = {},
) => ({
  models: [model],
  items: [
    {
      id,
      name: 'Fixture part',
      workInProgress: false,
      category: 'misc',
      model: id,
      size: [3, 2],
      vehicle: {
        drops: { default: 'item_drop_wood' },
        capabilities,
        obstruction: { sight: true, light: 1, sound: true, combat: true },
        ...vehicle,
      },
    },
  ],
});

const engineVoice = {
  cylinders: 4,
  level: 0.5,
  unevenness: { timing: 0.05, gain: 0.05 },
  wobble: { timing: 0.03, gain: 0.05, hz: 20 },
  pulse: {
    attackDegrees: { idle: 5, redline: 15 },
    decayDegrees: { idle: 30, redline: 70 },
    gain: { off: 0.3, full: 1 },
    lowCutHz: 40,
  },
  turbulence: { depth: 0.4, surge: 2, surgeRealSeconds: 0.3, hz: 2000, max: 1.5 },
  intake: { gain: { off: 0.05, full: 0.2 }, hz: 900, valveDepth: 0.6 },
  mechanical: { gain: { off: 0.1, full: 0.03 }, hz: 2500, q: 1 },
  overrun: { closedThrottle: 0.1, airflow: 0.1, airflowHz: 700, tone: 0.05, toneOrder: 1.5 },
  pipe: { lengthsMetres: [2], feedback: 0.5, dampingHz: 600, bankLengthMetres: 0.4, mix: 0.7 },
  openExhaust: { gainDb: 6, mixScale: 0.5 },
  body: [{ hz: 150, q: 2, gainDb: 6 }],
  virtualBass: { hz: 120, gain: 0.5, drive: 4, reach: 4 },
  subCutHz: 28,
  noiseMakeup: 3,
  loadExponent: 0.7,
  cabin: { lowpassHz: 1500, gain: 0.5 },
  whines: [],
  inertiaRealSeconds: 0.1,
};
const groundVoice = { gain: 0.3, bandHz: 500, q: 1, riseHz: 100, squeal: 0 };
const tyreVoice = (ground?: string) => ({
  fullSpeedMetresPerSimSecond: 20,
  ground: groundVoice,
  ...(ground ? { grounds: { [ground]: groundVoice } } : {}),
  squeal: { hz: 1000, q: 10, gain: 0.5, onsetSlip: 0.2, fullSlip: 0.8 },
});

const fitting = (id: string, part: string, supportedBy: string[] = []) => ({ id, part, at: [0, 0, 0], supportedBy });
const blueprint = (...fittings: object[]) => ({ vehicleBlueprints: [{ id: 'fixture_cart', name: 'Cart', fittings }] });

/** A part model whose collision reaches below its origin, so it may spin as a wheel about it. */
const hubModel = (id: string) => ({
  ...battery,
  id,
  parts: { body: { ...battery.parts.body, collision: [{ min: [-0.1, -0.1, -0.1], max: [0.1, 0.1, 0.1] }] } },
});

/** A structure axle with an anti-roll bar, carrying a wheel at each of `wheelsX` across the vehicle. */
const barredAxle = (...wheelsX: number[]) => {
  const axle = modPart('fixture_cell', ['structure'], undefined, {
    antiRoll: { stiffnessNewtonsPerMetre: 1, dampingNewtonSimSecondsPerMetre: 1 },
    sites: { wheel: Object.fromEntries(wheelsX.map((_, index) => [`p${index}`, `Wheel ${index}`])) },
  });
  // A wheel on a whole blueprint comes off, as content validation asks.
  const wheel = modPart('fixture_wheel', ['structure', 'wheel'], hubModel('fixture_wheel'), {
    mount: fixtureMount.id,
    tyre,
  });
  return {
    vehicleMounts: [fixtureMount],
    models: [...axle.models, ...wheel.models],
    items: [...axle.items, ...wheel.items.map((item) => ({ ...item, name: 'Fixture wheel' }))],
    ...blueprint(
      fitting('axle', 'fixture_cell'),
      ...wheelsX.map((x, index) => ({
        ...fitting(`wheel_${index}`, 'fixture_wheel', ['axle']),
        at: [x, 0, 0],
        spin: true,
        site: { provider: 'fixture_cell', key: 'wheel', position: `p${index}` },
        service: fixtureService,
      })),
    ),
  };
};

/** A wheel, with its work written where `on` says, and the axle's other parts as they are. */
const itemServiceOnly = () => {
  const data = barredAxle(0.5, -0.5);
  const [axle, worked, ...rest] = data.vehicleBlueprints[0]!.fittings;
  const { service: _service, ...unworked } = worked as { service?: object };
  return {
    ...data,
    items: data.items.map((item) =>
      item.id === 'fixture_wheel' ? { ...item, vehicle: { ...item.vehicle, service: fixtureService } } : item,
    ),
    ...blueprint(axle!, unworked, ...rest),
  };
};

/** Two wheels with their work written, each resting on the other. */
const wheelLoop = () => {
  const data = barredAxle(0.5, -0.5);
  return {
    vehicleMounts: data.vehicleMounts,
    models: data.models,
    items: data.items,
    ...blueprint(
      { ...fitting('a', 'fixture_wheel', ['b']), service: fixtureService },
      { ...fitting('b', 'fixture_wheel', ['a']), service: fixtureService },
    ),
  };
};

/** A wheel under a part whose work only its item names. */
const wheelUnderUnworked = () => {
  const data = barredAxle(0.5, -0.5);
  const cap = modPart('fixture_cap', ['structure'], undefined, {
    mount: fixtureMount.id,
    service: fixtureService,
  });
  const { fittings } = data.vehicleBlueprints[0]!;
  return {
    ...data,
    models: [...data.models, ...cap.models],
    items: [...data.items, ...cap.items],
    ...blueprint(...fittings, fitting('cap', 'fixture_cap', ['wheel_0'])),
  };
};

const tyre = {
  longitudinal: { friction: 1, peakSlip: 0.1, relaxationMetres: 0.3 },
  lateral: { friction: 1, peakSlip: 0.1, relaxationMetres: 0.3 },
};
const fixtureMount = { id: 'fixture_hub', name: 'fixture hub', capability: 'wheel' };
const fixtureService = { mount: fixtureMount.id, timeGameMinutes: 1, qualities: {} };

/** Two wheels of one mount: the second takes the room of `box`, and may grip as it likes. */
const wheelPair = (box: { min: number[]; max: number[] }, grip = tyre) => {
  const wheel = (id: string, shape: object, its: object) =>
    modPart(id, ['wheel'], shape, { mount: fixtureMount.id, tyre: its });
  const first = wheel('fixture_cell', hubModel('fixture_cell'), tyre);
  const model = hubModel('fixture_wheel');
  const second = wheel('fixture_wheel', { ...model, parts: { body: { ...model.parts.body, collision: [box] } } }, grip);
  return {
    vehicleMounts: [fixtureMount],
    models: [...first.models, ...second.models],
    items: [...first.items, ...second.items.map((item) => ({ ...item, name: 'Fixture wheel' }))],
  };
};
const hubBox = { min: [-0.1, -0.1, -0.1], max: [0.1, 0.1, 0.1] };

/** A fixture engine burning `fuel`. */
const fixtureEngine = (fuel: string) =>
  modPart('fixture_engine', ['power'], undefined, {
    engine: {
      idleRevs: 800,
      redlineRevs: 6000,
      torqueCurve: [
        [800, 100],
        [6000, 120],
      ],
      brakingNm: 40,
      startSimSeconds: 0.5,
      fuel,
      idleLitresPerSimHour: 1,
      litresPerKilowattHour: 0.3,
      startWattHours: 1,
      chargingWatts: 100,
    },
  });

const engineMount = { id: 'fixture_engine_mount', name: 'fixture engine mount', capability: 'power' };
/** A fixture engine burning `burns`, with an independently fitted tank that takes `takes`. */
const fuelled = (burns: string, takes: string) => {
  const engine = fixtureEngine(burns);
  const tank = modPart('fixture_tank', ['fuel']);
  return {
    models: [...engine.models, ...tank.models],
    items: [
      ...engine.items.map((item) => ({ ...item, vehicle: { ...item.vehicle, mount: engineMount.id } })),
      ...tank.items.map((item) => ({
        ...item,
        name: 'Fixture tank',
        vessel: { capacityMicrolitres: 1_000_000, accepts: [takes], initialContents: { kind: 'empty' } },
      })),
    ],
    vehicleMounts: [engineMount],
    ...blueprint(
      { ...fitting('engine', 'fixture_engine'), service: { ...fixtureService, mount: engineMount.id } },
      fitting('tank', 'fixture_tank'),
    ),
  };
};

const fittingOf = (registry: Registry, host: string, id: string): PlacedFitting =>
  loadVehicleBlueprint(registry, host).fittings.find((placed) => placed.id === id)!;

describe('vehicle export contract', () => {
  const base = buildRegistry(baseSources);

  it('loads each host from exported parts, with each part mass and collision from its export', () => {
    expect(base.issues).toEqual([]);
    const parts = HOSTS.map((host) => {
      const vehicle = loadVehicleBlueprint(base.registry, host);
      for (const placed of vehicle.fittings) {
        const model = base.registry.models.get(base.registry.items.get(placed.part)!.model!)!;
        expect(placed.massKg).toBe(modelMassKg({ parts: model.parts! }));
        // A reservation is room with nothing to meet; see `packages/engine/src/core/cargoSpace.ts`, `roomBoxes`.
        expect(placed.collision.length > 0 || placed.reserved !== undefined).toBe(true);
      }
      return new Set(vehicle.fittings.map(({ part }) => part));
    });
    expect([...parts[0]!].some((part) => parts[1]!.has(part))).toBe(true);
  });

  it('loads a mod-authored finish with a sheen with no code edit', () => {
    const finish = {
      id: 'fixture-coated',
      colour: [0.2, 0.3, 0.4],
      finish: { metallic: 0.1, roughness: 0.7, sheen: { colour: [0.9, 0.8, 0.7], roughness: 0.3 } },
    };
    const { issues, registry } = withMod({ finishes: [finish] });
    expect(issues).toEqual([]);
    expect(registry.finishes.get(finish.id)).toEqual(finish);
  });

  it('loads a mod-authored part and blueprint with no code edit', () => {
    const { issues, registry } = withMod({
      ...modPart('fixture_cell', ['light']),
      ...blueprint(fitting('tray', 'battery_tray'), fitting('cell', 'fixture_cell', ['tray'])),
    });
    expect(issues).toEqual([]);
    expect(fittingOf(registry, 'fixture_cart', 'cell').capabilities).toEqual(['light']);
  });

  it('opens a mirrored fitting to the reflection of its unmirrored open pose', () => {
    const door = {
      ...battery,
      id: 'fixture_door',
      motion: {
        stages: [
          { kind: 'hinge', axis: { from: [0.25, 0, 0.5], to: [0.25, 1, 0.5] }, angle: 70, share: 0.5 },
          { kind: 'slide', direction: [1, 0, 0], travel: 0.3, share: 0.5 },
        ],
        stops: [
          { name: 'rest', clock: 0 },
          { name: 'open', clock: 1 },
        ],
      },
    };
    const at = [2, 0.5, -1];
    const { issues, registry } = withMod({
      ...modPart('fixture_door', [], door, {
        opening: { handlingSimSeconds: 1, verbs: { open: 'Open', close: 'Shut' } },
      }),
      ...blueprint({ ...fitting('near', 'fixture_door'), at }, { ...fitting('far', 'fixture_door'), at, mirror: true }),
    });
    expect(issues).toEqual([]);
    const near = fittingOf(registry, 'fixture_cart', 'near').motion!;
    const far = fittingOf(registry, 'fixture_cart', 'far').motion!;
    const reflect = ([x, y, z]: readonly number[]): [number, number, number] => [2 * at[0]! - x!, y!, z!];
    for (const point of [
      [2.4, 1, -0.7],
      [1.6, 0.2, -1.4],
    ] as const) {
      const unmirrored = posePoint(near, point);
      expect(unmirrored).not.toEqual(point);
      expect(posePoint(far, reflect(point))).toEqual(reflect(unmirrored).map((value) => expect.closeTo(value, 9)));
    }
  });

  const bare = { ...battery, id: 'fixture_cell', parts: { body: { massKg: 1, centreOfMass: [0, 0, 0] } } };
  const solidAxle = { kind: 'solid', articulationMetres: 0.3, springTrackMetres: 1 };
  const antiRoll = { stiffnessNewtonsPerMetre: 1, dampingNewtonSimSecondsPerMetre: 1 };
  const cargoSpace = { handlingSimSeconds: 1, loadedSize: [1, 1], handLimitKg: 1 };
  // Each row names the path its issue must point at, so a refusal can't pass for another reason.
  const refusals: [string, object, string][] = [
    ['an unsupported capability', modPart('fixture_cell', ['teleport']), '.vehicle.capabilities[0]'],
    [
      'cargo without an add-on face requirement',
      modPart('fixture_cell', ['storage'], undefined, { cargoSpace }),
      '.vehicle.addon',
    ],
    [
      'cargo with a pocket of its own',
      (() => {
        const space = modPart('fixture_cell', ['storage'], undefined, {
          cargoSpace,
          addon: { requires: 'load_floor' },
        });
        const container = { pockets: [{ grid: [2, 2], handlingSimSeconds: 1 }] };
        return { ...space, items: space.items.map((item) => ({ ...item, container })) };
      })(),
      'items[0].container',
    ],
    [
      'cargo that is a vessel',
      (() => {
        // A part is a vessel exactly when it has the fuel capability, so without it another rule would refuse this.
        const space = modPart('fixture_cell', ['storage', 'fuel'], undefined, {
          cargoSpace,
          addon: { requires: 'load_floor' },
        });
        const vessel = { capacityMicrolitres: 1, accepts: 'any', initialContents: { kind: 'empty' } };
        return { ...space, items: space.items.map((item) => ({ ...item, vessel })) };
      })(),
      'items[0].vessel',
    ],
    [
      'work requirements with a different mount',
      modPart('fixture_cell', [], undefined, {
        mount: 'fixture_mount',
        service: { mount: 'other_mount', timeGameMinutes: 1, qualities: {} },
      }),
      '.vehicle.service.mount',
    ],
    ['a mount no pack names', modPart('fixture_cell', [], undefined, { mount: 'fixture_no_mount' }), '.vehicle.mount'],
    [
      'a site asking for a mount no pack names',
      blueprint({
        ...fitting('cell', 'car_battery'),
        service: { mount: 'fixture_no_mount', timeGameMinutes: 1, qualities: {} },
      }),
      '.fittings[0].service.mount',
    ],
    [
      'a site asking for another mount than that of the part parked there',
      {
        vehicleMounts: [fixtureMount],
        ...blueprint({
          ...fitting('cell', 'wheel_205_55r16'),
          service: { mount: fixtureMount.id, timeGameMinutes: 1, qualities: {} },
        }),
      },
      '.fittings[0].service.mount',
    ],
    [
      'a part without the capability its mount takes',
      {
        vehicleMounts: [fixtureMount],
        ...modPart('fixture_cell', ['structure'], undefined, { mount: fixtureMount.id }),
      },
      '.vehicle.capabilities',
    ],
    [
      'a mounted wheel with no tyre',
      { vehicleMounts: [fixtureMount], ...modPart('fixture_cell', ['wheel'], undefined, { mount: fixtureMount.id }) },
      '.vehicle.tyre',
    ],
    [
      'an unsupported add-on face word',
      modPart('fixture_cell', [], undefined, { addon: { requires: 'structure' } }),
      '.vehicle.addon.requires',
    ],
    [
      'an authored zero open clearance',
      modPart('fixture_cell', [], undefined, { addon: { requires: 'load_floor', openClearanceCells: 0 } }),
      '.vehicle.addon.openClearanceCells',
    ],
    ['a part without baked collision', modPart('fixture_cell', [], bare), 'items[0].model'],
    ['a fitting naming no item', blueprint(fitting('cell', 'fixture_missing')), '.fittings[0].part'],
    [
      'a fitting naming an item that is not a vehicle part',
      {
        models: [{ ...battery, id: 'fixture_plain' }],
        items: [
          {
            id: 'fixture_plain',
            workInProgress: false,
            name: 'Fixture plain item',
            category: 'misc',
            model: 'fixture_plain',
            size: [1, 1],
          },
        ],
        ...blueprint(fitting('cell', 'fixture_plain')),
      },
      '.fittings[0].part',
    ],
    [
      'a fitting resting on an absent support',
      blueprint(fitting('cell', 'car_battery', ['tray'])),
      'vehicleBlueprints[0].fittings',
    ],
    [
      'a support cycle',
      blueprint(fitting('a', 'car_battery', ['b']), fitting('b', 'battery_tray', ['a'])),
      'vehicleBlueprints[0].fittings',
    ],
    [
      'a fitting naming a finish no pack provides',
      blueprint({ ...fitting('cell', 'car_battery'), finish: 'fixture-no-such-paint' }),
      'vehicleBlueprints[0].fittings[0].finish',
    ],
    [
      'a way in to a fitting that is no seat',
      blueprint({ ...fitting('cell', 'car_battery'), wayIn: [[{ owner: 'cell', opening: 'fixture_door' }]] }),
      '.fittings[0].wayIn',
    ],
    [
      'a way in through an opening the build lacks',
      {
        ...modPart('fixture_cell', ['seat']),
        ...blueprint({ ...fitting('seat', 'fixture_cell'), wayIn: [[{ owner: 'seat', opening: 'fixture_door' }]] }),
      },
      '.fittings[0].wayIn[0][0]',
    ],
    ['a lifting part without a rated load', modPart('fixture_cell', ['lift']), 'items[0].vehicle'],
    [
      'an engine voice on a part that is no power part',
      modPart('fixture_cell', ['structure'], undefined, { engineVoice }),
      'items[0].vehicle.engineVoice',
    ],
    [
      'an engine voice on a power part with no engine data to read its range from',
      modPart('fixture_cell', ['power'], undefined, { engineVoice }),
      'items[0].vehicle.engine',
    ],
    [
      'a tyre voice on a part that is no wheel',
      modPart('fixture_cell', ['structure'], undefined, { tyreVoice: tyreVoice() }),
      'items[0].vehicle.tyreVoice',
    ],
    [
      'a tyre voice ground that names no sound event',
      modPart('fixture_cell', ['wheel'], undefined, { tyreVoice: tyreVoice('footstep_no_such_ground') }),
      'items[0].vehicle.tyreVoice.grounds.footstep_no_such_ground',
    ],
    [
      'a rated load on a part that does not lift',
      modPart('fixture_cell', ['structure'], undefined, { ratedLoadKg: 500 }),
      'items[0].vehicle',
    ],
    [
      'a lifting vehicle without stabilisers',
      {
        ...modPart('fixture_cell', ['lift'], undefined, { ratedLoadKg: 500 }),
        ...blueprint(fitting('crane', 'fixture_cell')),
      },
      'vehicleBlueprints[0].fittings',
    ],
    [
      'a suspension on a part that is no structure',
      modPart('fixture_cell', [], undefined, { suspension: solidAxle }),
      'items[0].vehicle.suspension',
    ],
    [
      'a solid axle carrying no wheels',
      {
        ...modPart('fixture_cell', ['structure'], undefined, { suspension: solidAxle }),
        ...blueprint(fitting('axle', 'fixture_cell')),
      },
      'vehicleBlueprints[0].fittings',
    ],
    [
      'an anti-roll bar on a part that is no structure',
      modPart('fixture_cell', [], undefined, { antiRoll }),
      'items[0].vehicle.antiRoll',
    ],
    [
      'an anti-roll bar carrying no wheels',
      {
        ...modPart('fixture_cell', ['structure'], undefined, { antiRoll }),
        ...blueprint(fitting('axle', 'fixture_cell')),
      },
      'vehicleBlueprints[0].fittings',
    ],
    ['an anti-roll bar with both its wheels on one side', barredAxle(0.5, 1), 'vehicleBlueprints[0].fittings'],
    ['a wheel whose work only its item names', itemServiceOnly(), '.fittings[1].service'],
    ['a wheel under a part whose work only its item names', wheelUnderUnworked(), '.fittings[1]'],
    ['two serviced wheels resting on each other', wheelLoop(), 'vehicleBlueprints[0].fittings'],
    [
      'an engine burning a liquid no pack registers',
      fixtureEngine('fixture_no_such_fuel'),
      'items[0].vehicle.engine.fuel',
    ],
  ];
  it('refuses a fuel tank that does not take what its engine burns, and takes one that does', () => {
    expect(withMod(fuelled('diesel', 'diesel')).issues).toEqual([]);
    const { issues } = withMod(fuelled('diesel', 'gasoline'));
    expect(issues.map(({ path, message }) => [path, message])).toContainEqual([
      'vehicleBlueprints[0].fittings[1]',
      'fuel tank "fixture_tank" does not take "diesel", which engine "fixture_engine" burns',
    ]);
  });
  it.each([
    ['rolling radius', { ...hubBox, min: [-0.1, -0.12, -0.1] }],
    ['outer side', { ...hubBox, min: [-0.12, -0.1, -0.1] }],
    ['inner side', { ...hubBox, max: [0.12, 0.1, 0.1] }],
  ])('refuses two wheels of one mount that differ in %s', (what, box) => {
    const { issues } = withMod(wheelPair(box));
    expect(issues.map(({ message }) => message)).toEqual([expect.stringContaining(what)]);
  });

  it('takes two wheels of one mount that differ only in grip', () => {
    const slick = { ...tyre, lateral: { ...tyre.lateral, friction: 0.5 } };
    expect(withMod(wheelPair(hubBox, slick)).issues).toEqual([]);
  });

  it('takes an anti-roll bar with a wheel on each side', () => {
    expect(withMod(barredAxle(0.5, -0.5)).issues).toEqual([]);
  });

  it('refuses a spinning fitting whose collision does not reach below its axle, naming vehicle and fitting', () => {
    const wheel = (model: object) => ({
      ...modPart('fixture_cell', ['structure'], model),
      ...blueprint({ ...fitting('wheel', 'fixture_cell'), spin: true }),
    });
    expect(withMod(wheel(hubModel('fixture_cell'))).issues).toEqual([]);
    const { issues } = withMod(wheel({ ...battery, id: 'fixture_cell' }));
    expect(issues.find(({ path }) => path.endsWith('.fittings[0].spin'))?.message).toMatch(NAMES_CART_WHEEL);
  });

  it.each(refusals)('refuses %s and drops the file that authors it', (_, data, path) => {
    const { issues, registry } = withMod(data);
    expect(issues.map((issue) => issue.path).some((at) => at.endsWith(path))).toBe(true);
    expect(issues.every(({ source }) => source === MOD)).toBe(true);
    // Every item and blueprint the row authors is dropped with its file, so each row proves its own drop.
    const { items = [], vehicleBlueprints = [] } = data as {
      items?: { id: string }[];
      vehicleBlueprints?: { id: string }[];
    };
    expect(items.length + vehicleBlueprints.length).toBeGreaterThan(0);
    expect(items.filter(({ id }) => registry.items.has(id))).toEqual([]);
    expect(vehicleBlueprints.filter(({ id }) => registry.vehicleBlueprints.has(id))).toEqual([]);
  });

  it('gives every vehicle with a seat a way in at least as wide as the player', () => {
    const seated = [...base.registry.vehicleBlueprints.keys()]
      .map((id) => loadVehicleBlueprint(base.registry, id))
      .filter(({ fittings }) => fittings.some(({ capabilities }) => capabilities.includes('seat')));
    expect(seated.map(({ id }) => id)).toContain(HOSTS[0]);
    for (const { fittings } of seated) {
      const entries = fittings.filter(({ capabilities }) => capabilities.includes('entry'));
      expect(entries.length).toBeGreaterThan(0);
      for (const { collision } of entries) {
        const span = (axis: 0 | 2) =>
          Math.max(...collision.map(({ max }) => max[axis])) - Math.min(...collision.map(({ min }) => min[axis]));
        expect(Math.max(span(0), span(2))).toBeGreaterThanOrEqual(2 * PLAYER.halfWidth);
      }
    }
  });

  it('reflects a mirrored fitting’s datums, collision and centre of mass with its geometry', () => {
    const near = fittingOf(base.registry, 'hatchback', 'headlamp_near');
    const far = fittingOf(base.registry, 'hatchback', 'headlamp_far');
    const reflect = ([x, y, z]: readonly number[]) => [-x!, y, z];
    const datums = Object.keys(near.datums);
    expect(datums.some((id) => near.datums[id]![0] !== -near.datums[id]![0])).toBe(true);
    for (const id of datums) {
      expect(far.datums[id]).toEqual(reflect(near.datums[id]!));
    }
    expect(far.centreOfMass).toEqual(reflect(near.centreOfMass));
    expect(far.collision).toEqual(
      near.collision.map(({ min, max }) => ({
        min: reflect([max[0], min[1], min[2]]),
        max: reflect([min[0], max[1], max[2]]),
      })),
    );
    for (const placed of [near, far]) {
      for (const point of Object.values(placed.datums)) {
        const inside = placed.collision.some(({ min, max }) =>
          point.every((v, axis) => v >= min[axis]! - 1e-9 && v <= max[axis]! + 1e-9),
        );
        expect(inside).toBe(true);
      }
    }
  });
});
