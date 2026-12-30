import { INDICATION_STOPS } from '@skelly/motion/indication';
import { describe, expect, it } from 'vitest';
import { buildRegistry, type ContentIssue } from '../src/content.ts';

/** A part model with one body that has baked collision, so a build of it is placed and checked whole. */
const MODEL = {
  id: 'fixture_part',
  file: 'assets/models/fixture_part.glb',
  parts: {
    body: {
      node: 'body:fixture',
      massKg: 10,
      centreOfMass: [0, 0, 0],
      collision: [{ min: [-0.1, -0.1, -0.1], max: [0.1, 0.1, 0.1] }],
      voxelGrain: 0.031_25,
    },
  },
  anchors: {},
  // Every part's model chooses its wear recipes; this one draws no materials.
  itemPresentation: { materials: [], recipes: [], wear: 'fixture_wear', supply: { kind: 'none' } },
};
const WEAR = {
  source: 'wear.json',
  data: { itemWear: [{ id: 'fixture_wear', bands: [{ from: 0, tints: {} }], recipes: {}, strengths: [] }] },
};

const TYRE = {
  longitudinal: { friction: 1, peakSlip: 0.1, relaxationMetres: 0.3 },
  lateral: { friction: 1, peakSlip: 0.1, relaxationMetres: 0.3 },
};
const BRAKE = { torqueNewtonMetres: 1000 };
const HANDBRAKE = { ...BRAKE, handbrakeNewtonMetres: 500 };

const BRAKE_PATH = /\.vehicle\.brake$/;
const BUILD_PATH = /^vehicleBlueprints\[0\]/;
const ABOUT_BRAKES = /brake/;
const LOCKABLE_PATH = /\.vehicle\.lockable$/;

const part = (id: string, capabilities: readonly string[], vehicle: object = {}) => ({
  id,
  name: `Fixture ${id}`,
  workInProgress: false,
  category: 'misc',
  model: MODEL.id,
  size: [1, 1],
  vehicle: {
    drops: {},
    capabilities,
    obstruction: { sight: true, light: 1, sound: true, combat: true },
    ...vehicle,
  },
});

/** The issues content with `items` and `vehicleBlueprints` reports at `path` under `section`. */
const issuesAt = (data: { items: object[]; vehicleBlueprints?: object[] }, path: RegExp): ContentIssue[] =>
  buildRegistry([WEAR, { source: 'fixture.json', data: { models: [MODEL], ...data } }]).issues.filter((issue) =>
    path.test(issue.path),
  );

describe('a brake on a part', () => {
  it('is refused on a wheel, which nothing rests on, and taken on the axle the wheels rest on', () => {
    const issues = issuesAt(
      {
        items: [
          part('fixture_braked_wheel', ['wheel'], { tyre: TYRE, brake: BRAKE }),
          part('fixture_braked_axle', ['structure'], { brake: BRAKE }),
        ],
      },
      BRAKE_PATH,
    );
    expect(issues.map(({ path }) => path)).toEqual(['items[0].vehicle.brake']);
  });
});

describe('a differential a driver locks', () => {
  const split = { front: 0.5, rear: 0.5 };
  const lock = (role: string) => ({ lockable: { role } });

  it('is taken only on a part that has that differential', () => {
    const issues = issuesAt(
      {
        items: [
          part('fixture_case', ['transmission'], { split, ...lock('centre') }),
          part('fixture_axle', ['axle'], { finalDrive: 4, ...lock('rear') }),
          part('fixture_fixed_case', ['transmission'], { split, coupled: true, ...lock('centre') }),
          part('fixture_splitless_case', ['transmission'], lock('centre')),
          part('fixture_case_without_axle', ['transmission'], { split, ...lock('front') }),
          part('fixture_axle_without_drive', ['axle'], lock('rear')),
        ],
      },
      LOCKABLE_PATH,
    );
    expect(issues.map(({ path }) => path)).toEqual([2, 3, 4, 5].map((at) => `items[${at}].vehicle.lockable`));
  });
});

describe('the brakes of a build', () => {
  /** A motor driving an axle with `axleBrake`, and a wheel on each end of the axle; or, not driven, a trailer's. */
  const build = (axleBrake: object | undefined, driven = true) => ({
    items: [
      part('fixture_motor', ['structure']),
      part('fixture_axle', ['structure'], { finalDrive: 4, ...(axleBrake ? { brake: axleBrake } : {}) }),
      part('fixture_wheel', ['wheel'], { tyre: TYRE }),
    ],
    vehicleBlueprints: [
      {
        id: 'fixture_build',
        name: 'Fixture build',
        fittings: [
          { id: 'motor', part: 'fixture_motor', at: [0, 0.5, 0], supportedBy: [] },
          {
            id: 'axle',
            part: 'fixture_axle',
            at: [0, 0.3, 0],
            supportedBy: ['motor'],
            ...(driven ? { drive: { from: 'motor' } } : {}),
          },
          { id: 'left', part: 'fixture_wheel', at: [0.6, 0.3, 0], spin: true, supportedBy: ['axle'] },
          { id: 'right', part: 'fixture_wheel', at: [-0.6, 0.3, 0], spin: true, supportedBy: ['axle'] },
        ],
      },
    ],
  });
  const brakeIssues = (data: ReturnType<typeof build>) =>
    issuesAt(data, BUILD_PATH).filter(({ message }) => ABOUT_BRAKES.test(message));

  it('asks a build that drives for a pedal brake and a handbrake where its wheels rest', () => {
    expect(brakeIssues(build(HANDBRAKE))).toEqual([]);
    expect(brakeIssues(build(BRAKE)).map(({ message }) => message)).toEqual([expect.stringContaining('handbrake')]);
    expect(brakeIssues(build(undefined))).toHaveLength(2);
  });

  it('asks nothing of a build that does not drive', () => {
    expect(brakeIssues(build(undefined, false))).toEqual([]);
  });

  /** The same build with a track run round its wheels and a sprocket with `sprocketBrake`, which the track rests on. */
  const tracked = (sprocketBrake: object | undefined) => {
    const base = build(HANDBRAKE);
    return {
      items: [
        ...base.items,
        part('fixture_sprocket', ['structure'], sprocketBrake ? { brake: sprocketBrake } : {}),
        part('fixture_track', ['track'], { tyre: TYRE }),
      ],
      vehicleBlueprints: [
        {
          ...base.vehicleBlueprints[0]!,
          fittings: [
            ...base.vehicleBlueprints[0]!.fittings,
            { id: 'sprocket', part: 'fixture_sprocket', at: [0, 0.3, 0.6], supportedBy: ['motor'] },
            { id: 'track', part: 'fixture_track', at: [0, 0.1, 0], supportedBy: ['left', 'right', 'sprocket'] },
          ],
        },
      ],
    };
  };

  it('counts no brake behind the wheels a track runs round, which turn with the band', () => {
    expect(brakeIssues(tracked(undefined))).toHaveLength(2);
    expect(brakeIssues(tracked(HANDBRAKE))).toEqual([]);
  });
});

describe('a pedal part', () => {
  const hinge = { kind: 'hinge', axis: { from: [0, 0, 0], to: [1, 0, 0] }, angle: 20, share: 1 };
  const moving = (id: string, stops: readonly string[]) => ({
    ...MODEL,
    id,
    motion: { stages: [hinge], stops: stops.map((name, index) => ({ name, clock: index })) },
  });
  /** Every issue of a pedal part with `capabilities` drawn from `model`, bar the drop sounds the fixture has no pack for. */
  const issues = (capabilities: readonly string[], model: { readonly id: string }) =>
    buildRegistry([
      WEAR,
      {
        source: 'fixture.json',
        data: { models: [MODEL, model], items: [{ ...part('fixture_pedal', capabilities), model: model.id }] },
      },
    ]).issues.filter(({ path }) => !path.endsWith('.vehicle.drops.default'));
  const pedalIssues = (...args: Parameters<typeof issues>) =>
    issues(...args).filter(({ path }) => path === 'items[0].vehicle.capabilities');

  it('is taken when its model moves from rest to pressed, and refused when it cannot be pressed', () => {
    expect(issues(['brake_control'], moving('fixture_pressed', ['rest', 'pressed']))).toEqual([]);
    expect(pedalIssues(['brake_control'], { ...MODEL, id: 'fixture_still' })).toHaveLength(1);
    expect(pedalIssues(['throttle_control'], moving('fixture_flap', ['rest', 'full_scale']))).toHaveLength(1);
  });

  it('works one control', () => {
    expect(
      pedalIssues(['brake_control', 'clutch_control'], moving('fixture_pressed', ['rest', 'pressed'])),
    ).toHaveLength(1);
  });
});

describe('a gauge model', () => {
  const indicates = {
    quantity: 'speed',
    unit: 'km/h',
    scale: [
      { value: 0, clock: 0 },
      { value: 120, clock: 1 },
    ],
  };
  const dial = (stage: object) => ({
    ...MODEL,
    id: 'fixture_dial',
    indicates,
    motion: { stages: [{ ...stage, share: 1 }], stops: [...INDICATION_STOPS] },
  });
  const axis = { from: [0, 0, 0], to: [0, 0, 1] };
  /** Every issue of a part drawn from `model`, bar the drop sounds the fixture has no pack for. */
  const issues = (model: { readonly id: string }) =>
    buildRegistry([
      WEAR,
      {
        source: 'fixture.json',
        data: { models: [MODEL, model], items: [{ ...part('fixture_gauge', ['structure']), model: model.id }] },
      },
    ]).issues.filter(({ path }) => !path.endsWith('.vehicle.drops.default'));

  it('is taken when it turns about one pivot, and refused on its motion when it slides', () => {
    expect(issues(dial({ kind: 'hinge', axis, angle: 160 }))).toEqual([]);
    const slid = issues(dial({ kind: 'slide', direction: [0, 0, 1], travel: 0.1 }));
    expect(slid.map(({ path }) => path)).toEqual(['models[1].motion']);
  });
});

const OPENING_PATH = /^vehicleBlueprints\[0\]\.fittings\[\d+\]\.openings/;

const doorway = (id: string) => ({
  id,
  frame: { position: [0.1, 0, 0], normal: [1, 0, 0], up: [0, 1, 0] },
  envelope: { min: [-0.05, -0.1, -0.1], max: [0, 0.1, 0.1] },
});

describe('the openings of a build', () => {
  const Shell = { ...MODEL, id: 'fixture_shell', openings: [doorway('front'), doorway('rear')] };
  const Door = {
    ...MODEL,
    id: 'fixture_door',
    motion: {
      stages: [{ kind: 'hinge', share: 1, angle: -65, axis: { from: [0, 0.1, 0], to: [0, -0.1, 0] } }],
      stops: [
        { name: 'rest', clock: 0 },
        { name: 'open', clock: 1 },
      ],
    },
  };

  /**
   * A shell with two doorways and doors that open, the shell binding `openings` as given; `shellModel` is the model the
   * shell is drawn from, and `closure` the part the fittings bound to it are.
   */
  const build = (
    openings: Record<string, string[] | null>,
    shellModel: { readonly id: string } = Shell,
    closure = 'fixture_door',
  ) => ({
    models: [shellModel, Door],
    items: [
      { ...part('fixture_shell', ['structure']), model: shellModel.id },
      {
        ...part('fixture_door', ['structure'], {
          opening: { handlingSimSeconds: 1, verbs: { open: 'Open', close: 'Close' } },
        }),
        model: Door.id,
      },
      part('fixture_plate', ['structure']),
    ],
    vehicleBlueprints: [
      {
        id: 'fixture_build',
        name: 'Fixture build',
        fittings: [
          { id: 'shell', part: 'fixture_shell', at: [0, 0.5, 0], supportedBy: [], openings },
          { id: 'door_a', part: closure, at: [0, 0.5, 0], supportedBy: ['shell'] },
          { id: 'door_b', part: closure, at: [0, 0.5, 0], supportedBy: ['shell'] },
        ],
      },
    ],
  });
  /** Every issue of the build, bar the drop sounds the fixture has no sound pack for. */
  const issues = (...args: Parameters<typeof build>) => {
    const { models, ...data } = build(...args);
    const content = { models: [...new Set([...models, MODEL])], ...data };
    return buildRegistry([WEAR, { source: 'fixture.json', data: content }]).issues.filter(
      ({ path }) => !path.endsWith('.vehicle.drops.default'),
    );
  };
  const messages = (...args: Parameters<typeof build>) =>
    issues(...args)
      .filter(({ path }) => OPENING_PATH.test(path))
      .map(({ message }) => message);

  it('takes a binding for every doorway, to a closure or to null for a side open by design', () => {
    expect(issues({ front: ['door_a'], rear: null })).toEqual([]);
  });

  it('takes a doorway shut by several closures moving together', () => {
    expect(issues({ front: ['door_a', 'door_b'], rear: null })).toEqual([]);
  });

  it('refuses a binding on a part whose model declares no opening', () => {
    expect(messages({ front: ['door_a'] }, MODEL)).toEqual([expect.stringContaining('has no opening "front"')]);
  });

  it('refuses a binding to a closure that cannot open', () => {
    expect(messages({ front: ['door_a'], rear: null }, Shell, 'fixture_plate')).toEqual([
      expect.stringContaining('that opens'),
    ]);
  });

  it('refuses a doorway the shell leaves unbound', () => {
    expect(messages({ front: ['door_a'] })).toEqual([expect.stringContaining('"rear"')]);
  });

  it('refuses a binding for a doorway the part does not have', () => {
    expect(messages({ front: ['door_a'], rear: null, boot: ['door_b'] })).toEqual([expect.stringContaining('"boot"')]);
  });

  it('refuses one closure shut over two doorways', () => {
    expect(messages({ front: ['door_a'], rear: ['door_a'] })).toEqual([expect.stringContaining('already shuts')]);
  });

  it('refuses a closure listed twice for one doorway as a repeat', () => {
    expect(messages({ front: ['door_a', 'door_a'], rear: null })).toEqual([expect.stringContaining('listed twice')]);
  });

  it('lets two doorways stay open by design', () => {
    expect(issues({ front: null, rear: null })).toEqual([]);
  });
});

describe('the fuel caps of a build', () => {
  const Shell = {
    ...MODEL,
    id: 'fixture_capped_shell',
    fillers: [{ ...doorway('filler'), envelope: { min: [0, -0.1, -0.1], max: [0.25, 0.1, 0.1] } }],
  };

  /** The fuel cap issues of a shell that draws one cap, bound as `fillers` says, beside a plate and maybe a tank. */
  const issues = (fillers: Record<string, string | null>, { tank = true } = {}) =>
    buildRegistry([
      WEAR,
      {
        source: 'fixture.json',
        data: {
          models: [MODEL, Shell],
          items: [
            { ...part('fixture_capped_shell', ['structure']), model: Shell.id },
            part('fixture_tank', ['fuel']),
            part('fixture_plate', ['structure']),
          ],
          vehicleBlueprints: [
            {
              id: 'fixture_build',
              name: 'Fixture build',
              fittings: [
                { id: 'shell', part: 'fixture_capped_shell', at: [0, 0.5, 0], supportedBy: [], fillers },
                ...(tank ? [{ id: 'tank', part: 'fixture_tank', at: [0, 0.5, 0], supportedBy: ['shell'] }] : []),
                { id: 'plate', part: 'fixture_plate', at: [0, 0.5, 0], supportedBy: ['shell'] },
              ],
            },
          ],
        },
      },
    ])
      .issues.filter(({ path, message }) => path.includes('.fillers') || message.includes('filler'))
      .map(({ message }) => message);

  it('takes a cap bound to a fuel tank, or to null where there is none to lead to', () => {
    expect(issues({ filler: 'tank' })).toEqual([]);
    expect(issues({ filler: null }, { tank: false })).toEqual([]);
  });

  it('refuses a fuel tank that no cap fills, in a build that draws one', () => {
    expect(issues({ filler: null })).toEqual([expect.stringContaining('"tank"')]);
  });

  it('refuses a cap that is left unbound', () => {
    expect(issues({}, { tank: false })).toEqual([expect.stringContaining('bound to no tank')]);
  });

  it.each(['plate', 'missing'])('refuses a cap bound to "%s", which is no tank of the build', (tank) => {
    expect(issues({ filler: tank }, { tank: false })).toEqual([expect.stringContaining('no fuel tank fitting')]);
  });
});
