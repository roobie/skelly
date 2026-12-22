import { simSeconds } from '@skelly/engine/sim';
import { faceAxes } from '@skelly/engine/world';
import { type Mesh, type MeshLambertMaterial, OrthographicCamera, type SphereGeometry, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { createChargerInstrument, createPlantInstrument } from '../src/render/powerInstruments.ts';

type Look = Parameters<typeof createPlantInstrument>[0];
type Anchors = NonNullable<Parameters<typeof createPlantInstrument>[2]>;

const band = { from: 0, word: 'fixture', color: '#ffffff' };
const fixtureLook = (): Look => ({
  kind: 'plant',
  offset: [0, 0, 0],
  panel: [{ position: [0, 0, 0], size: [2, 2, 0.1], color: '#ffffff' }],
  labels: [],
  run: { position: [0, 1, 0], size: [0.1, 0.1, 0.1], color: '#ffffff', emissive: 1, intensity: 1, radius: 1 },
  dial: {
    pivot: [0, 0, 0],
    steps: [-45, 45],
    stoppedStep: 0,
    stoppedColor: '#ffffff',
    bands: { fixture: 1 },
    tickBands: { '1': 'fixture' },
    tickRadius: 1,
    tickSize: [0.1, 0.1, 0.1],
    tickDepth: 0,
    pin: [{ position: [0, 0.5, 0], size: [0.1, 1, 0.1], color: '#ffffff' }],
    swayAmplitudeDegrees: 0,
    swayPeriodSimSeconds: simSeconds(1),
  },
  flags: [],
});

it('stands each slot flag on its anchor mount, so flags of anchored slots do not stack on the panel', () => {
  const box = [{ position: [0, 0, 0], size: [0.1, 0.1, 0.1], color: '#ffffff' }] satisfies Look['panel'];
  const look = {
    ...fixtureLook(),
    offset: [0.5, 1, 0],
    flags: ['a', 'b'].map((slot) => ({ slot, raised: box, dropped: box })),
  } satisfies Look;
  const anchors: Anchors = [
    { slot: 'a', position: [1, 0, 0], pickSize: [1, 1, 1], flagMount: { position: [0, 0.5, 0] } },
    {
      slot: 'b',
      position: [2, 0, 1],
      orientationDegrees: [0, 90, 0],
      pickSize: [1, 1, 1],
      flagMount: { position: [0.5, 0, 0], orientationDegrees: [0, 0, 30] },
    },
  ];
  const instrument = createPlantInstrument(look, [band], anchors);
  try {
    instrument.group.updateMatrixWorld(true);
    const stands = instrument.flags.map((flag) => flag.raised.getWorldPosition(new Vector3()));
    expect(stands[0]!.distanceTo(stands[1]!)).toBeGreaterThan(0);
    for (const [index, { position, flagMount }] of anchors.entries()) {
      const anchor = new Vector3(...position).sub(new Vector3(...look.offset));
      expect(stands[index]!.distanceTo(anchor)).toBeCloseTo(new Vector3(...flagMount!.position).length());
      expect(instrument.flags[index]!.dropped.getWorldPosition(new Vector3())).toEqual(stands[index]);
    }
  } finally {
    instrument.dispose();
  }
});

it.each(['-z', '+z', '+x', '-x', '+y', '-y'] as const)(
  'keeps an anchored flag on its housing mount when the face is %s',
  (face) => {
    const box = [{ position: [0, 0, 0], size: [0.1, 0.1, 0.1], color: '#ffffff' }] satisfies Look['panel'];
    const look = {
      ...fixtureLook(),
      face,
      offset: [0.5, 1, 0.25],
      flags: [{ slot: 'a', raised: box, dropped: box }],
    } satisfies Look;
    const anchors: Anchors = [
      { slot: 'a', position: [1, 0.5, 2], pickSize: [1, 1, 1], flagMount: { position: [0, 0.5, 0.25] } },
    ];
    const instrument = createPlantInstrument(look, [band], anchors);
    try {
      // The renderer stands the instrument at its offset, turned to its face.
      const [x, y, z] = faceAxes(look).map((axis) => new Vector3(...axis)) as [Vector3, Vector3, Vector3];
      instrument.group.matrixAutoUpdate = false;
      instrument.group.matrix.makeBasis(x, y, z).setPosition(...look.offset);
      instrument.group.updateMatrixWorld(true);
      const stands = instrument.flags[0]!.raised.getWorldPosition(new Vector3());
      expect(stands.distanceTo(new Vector3(1, 1, 2.25))).toBeCloseTo(0);
    } finally {
      instrument.dispose();
    }
  },
);

it('poses the switch by the switch intent, not by whether the source produces', () => {
  const box = [{ position: [0, 0, 0], size: [0.1, 0.1, 0.1], color: '#ffffff' }] satisfies Look['panel'];
  const instrument = createPlantInstrument({ ...fixtureLook(), switch: { on: box, off: box } }, [band]);
  const shown = () => ['on', 'off'].map((pose) => instrument.group.getObjectByName(`switch:${pose}`)?.visible);
  try {
    instrument.update({ kind: 'plant', enabled: true, producing: false, band: undefined, failures: [], load: 0 }, 0);
    expect(shown()).toEqual([true, false]);
    instrument.update({ kind: 'plant', enabled: false, producing: false, band: undefined, failures: [], load: 0 }, 0);
    expect(shown()).toEqual([false, true]);
  } finally {
    instrument.dispose();
  }
});

it('turns the load needle along its scale up to full load and rests it on the overload stop beyond', () => {
  const box = [{ position: [0, 0, 0], size: [0.1, 0.1, 0.1], color: '#ffffff' }] satisfies Look['panel'];
  const gauge = {
    plate: box,
    pivot: [0, 0, 0],
    emptyDegrees: -40,
    fullDegrees: 20,
    overloadDegrees: 50,
    markRadius: 0.2,
    marks: [],
    pin: box,
  } satisfies Look['gauge'];
  const instrument = createPlantInstrument({ ...fixtureLook(), gauge }, [band]);
  const needle = instrument.group.getObjectByName('gauge-needle')!;
  const degrees = (load: number) => {
    instrument.update({ kind: 'plant', enabled: true, producing: true, band, failures: [], load }, 0);
    return (needle.rotation.z * 180) / Math.PI;
  };
  try {
    expect(degrees(0)).toBeCloseTo(gauge.emptyDegrees);
    expect(degrees(0.5)).toBeCloseTo((gauge.emptyDegrees + gauge.fullDegrees) / 2);
    expect(degrees(1)).toBeCloseTo(gauge.fullDegrees);
    expect(degrees(Number.POSITIVE_INFINITY)).toBeCloseTo(gauge.overloadDegrees);
  } finally {
    instrument.dispose();
  }
});

it('reads dial angles clockwise from vertical when viewed from the panel front', () => {
  const instrument = createPlantInstrument(fixtureLook(), [band]);
  const camera = new OrthographicCamera(-2, 2, 2, -2, 0.1, 10);
  camera.position.set(0, 0, -5);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const pinX = () => {
    instrument.group.updateMatrixWorld(true);
    return instrument.pin.localToWorld(new Vector3(0, 1, 0)).project(camera).x;
  };
  const tickX = (index: number) =>
    instrument.group.getObjectByName(`tick:${index}`)!.getWorldPosition(new Vector3()).project(camera).x;
  try {
    instrument.update({ kind: 'plant', enabled: true, producing: false, band: undefined, failures: [], load: 0 }, 0);
    expect(pinX()).toBeLessThan(0);
    expect(tickX(0)).toBeCloseTo(pinX());
    instrument.update({ kind: 'plant', enabled: true, producing: true, band, failures: [], load: 0 }, 0);
    expect(pinX()).toBeGreaterThan(0);
    expect(tickX(1)).toBeCloseTo(pinX());
  } finally {
    instrument.dispose();
  }
});

it('poses each charger part by its own reading, so the lead follows wiring while the lamp follows charging', () => {
  const box = [{ position: [0, 0, 0], size: [0.1, 0.1, 0.1], color: '#ffffff' }] satisfies Look['panel'];
  const instrument = createChargerInstrument({
    kind: 'charger',
    offset: [0, 0, 0],
    panel: box,
    labels: [],
    lamp: { position: [0, 0, 0], size: [0.1, 0.1, 0.1], color: '#ffffff', emissive: 2, intensity: 1, radius: 1 },
    switch: { on: box, off: box },
    dial: { plate: box, pivot: [0, 0, 0], emptyDegrees: -50, fullDegrees: 50, markRadius: 0.2, marks: [], pin: box },
    lead: { plugged: box, loose: box },
    latch: { set: box, clear: box },
  });
  const shown = (...names: string[]) => names.map((name) => instrument.group.getObjectByName(name)?.visible);
  const lamp = () => (instrument.group.getObjectByName('lamp') as Mesh<SphereGeometry, MeshLambertMaterial>).material;
  const needle = () => (instrument.group.getObjectByName('dial-needle')!.rotation.z * 180) / Math.PI;
  const reading = {
    kind: 'charger',
    enabled: true,
    charging: false,
    wired: true,
    cell: undefined,
    job: false,
  } as const;
  try {
    instrument.update({ ...reading, enabled: false, job: true, cell: 0.5 }, 0);
    expect(shown('switch:on', 'switch:off', 'latch:set', 'latch:clear', 'lead:plugged', 'lead:loose')).toEqual([
      false,
      true,
      true,
      false,
      true,
      false,
    ]);
    expect(lamp().emissiveIntensity).toBe(0);
    expect(needle()).toBeCloseTo(0);
    instrument.update({ ...reading, charging: true, job: true, cell: 0.5 }, 0);
    expect(shown('lead:plugged', 'lead:loose')).toEqual([true, false]);
    expect(lamp().emissiveIntensity).toBeGreaterThan(0);
    instrument.update({ ...reading, wired: false, job: true, cell: 0.75 }, 0);
    expect(shown('lead:plugged', 'lead:loose')).toEqual([false, true]);
    expect(lamp().emissiveIntensity).toBe(0);
    expect(needle()).toBeCloseTo(25);
    instrument.update({ ...reading, cell: 1 }, 0);
    expect(needle()).toBeCloseTo(50);
    instrument.update(reading, 0);
    expect(needle()).toBeCloseTo(-50);
  } finally {
    instrument.dispose();
  }
});
