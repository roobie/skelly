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
  buildRegistry([{ source: 'fixture.json', data: { models: [MODEL], ...data } }]).issues.filter((issue) =>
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

const OPENING_PATH = /^vehicleBlueprints\[0\]\.fittings\[\d+\]\.openings/;

const doorway = (id: string) => ({
  id,
  frame: { position: [0.1, 0, 0], normal: [1, 0, 0], up: [0, 1, 0] },
  envelope: { min: [-0.05, -0.1, -0.1], max: [0, 0.1, 0.1] },
});

describe('the openings of a build', () => {
  const Shell = { ...MODEL, id: 'fixture_shell', openings: [doorway('front'), doorway('rear')] };

  /** A shell with two doorways and two doors, the shell binding `openings` as given. */
  const build = (openings: Record<string, string | null>) => ({
    models: [Shell],
    items: [
      { ...part('fixture_shell', ['structure']), model: Shell.id },
      part('fixture_door', ['structure'], {
        opening: { handlingSimSeconds: 1, verbs: { open: 'Open', close: 'Close' } },
      }),
    ],
    vehicleBlueprints: [
      {
        id: 'fixture_build',
        name: 'Fixture build',
        fittings: [
          { id: 'shell', part: 'fixture_shell', at: [0, 0.5, 0], supportedBy: [], openings },
          { id: 'door_a', part: 'fixture_door', at: [0, 0.5, 0], supportedBy: ['shell'] },
          { id: 'door_b', part: 'fixture_door', at: [0, 0.5, 0], supportedBy: ['shell'] },
        ],
      },
    ],
  });
  const messages = (openings: Record<string, string | null>) => {
    const { models, ...data } = build(openings);
    return buildRegistry([{ source: 'fixture.json', data: { models: [...models, MODEL], ...data } }])
      .issues.filter(({ path }) => OPENING_PATH.test(path))
      .map(({ message }) => message);
  };

  it('takes a binding for every doorway, to a closure or to null for a side open by design', () => {
    expect(messages({ front: 'door_a', rear: null })).toEqual([]);
  });

  it('refuses a doorway the shell leaves unbound', () => {
    expect(messages({ front: 'door_a' })).toEqual([expect.stringContaining('"rear"')]);
  });

  it('refuses a binding for a doorway the part does not have', () => {
    expect(messages({ front: 'door_a', rear: null, boot: 'door_b' })).toEqual([expect.stringContaining('"boot"')]);
  });

  it('refuses one closure shut over two doorways', () => {
    expect(messages({ front: 'door_a', rear: 'door_a' })).toEqual([expect.stringContaining('already shuts')]);
  });

  it('lets two doorways stay open by design', () => {
    expect(messages({ front: null, rear: null })).toEqual([]);
  });
});
