import type { Vec3 } from '../../../tools/content/lib/map-types.ts';
import { mountSocket } from '../../../tools/content/lib/power-socket.ts';

// A ship's close-in gun in miniature: the dome is by far its lightest part and the weapon under it the darkest, so the
// two tell it from afar and at dusk.
const white = '#f4f5f0';
const shipGrey = '#a9b2b8';
const trim = '#838d94';
const plate = '#9ba5ac';
const gunmetal = '#2b3036';
const fins = '#545d66';
const black = '#15171a';
const casing = '#77836a';
const warning = '#e5ad24';

const box = (position: Vec3, size: Vec3, color: string) => ({ position, size, color });
/** Mirrored on both sides of the head. */
const pair = (x: number) => [-x, x];
type Axis = 'x' | 'y' | 'z';
type Point = [at: number, radius: number];
const round = (color: string, sides = 8) => ({ color, sides });
/** A round part along `axis` through `position`, closed at both ends. */
const turned = (axis: Axis, position: Vec3, points: Point[], finish: ReturnType<typeof round>) => {
  const [first, last] = [points[0]!, points.at(-1)!];
  const outline = [[first[0], 0], ...points, ...(last[1] > 0 ? [[last[0], 0]] : [])];
  return { position, axis, outline: outline.map(([at, radius]) => ({ at, radius })), ...finish };
};
const drum = (axis: Axis, position: Vec3, [radius, length]: [number, number], finish: ReturnType<typeof round>) =>
  turned(
    axis,
    position,
    [-0.5, 0.5].map((end): Point => [end * length, radius]),
    finish,
  );

// Positions in the head are blocks from its pivot, looking out of -Z.
const muzzle = 0.95;
const head = [
  // The receiver, stepped down to the barrel, with the rail its scope stands on.
  box([0, -0.01, -0.02], [0.2, 0.22, 0.54], gunmetal),
  box([0, 0, -0.32], [0.14, 0.15, 0.08], gunmetal),
  box([0, 0.115, -0.02], [0.1, 0.03, 0.48], fins),
  box([0, 0.145, -0.03], [0.045, 0.05, 0.16], black),
  // A stock set low, so it clears the arms' crossbar and the bank at the ends of the pitch.
  box([0, -0.05, 0.31], [0.09, 0.08, 0.14], gunmetal),
  box([0, -0.06, 0.385], [0.1, 0.12, 0.03], black),
  turned(
    'z',
    [0, 0.2, 0],
    [
      [-0.08, 0.036],
      [-0.01, 0.036],
      [0.01, 0.028],
      [0.12, 0.028],
      [0.15, 0.044],
      [0.21, 0.044],
    ],
    round(black),
  ),
  // The power cell it draws on between the bank's charges.
  box([0, -0.19, -0.18], [0.12, 0.14, 0.14], fins),
  box([0, -0.2, -0.18], [0.126, 0.03, 0.146], warning),
  // Cooling fins over the barrel's root, and the long slim barrel with the lens in its muzzle.
  turned(
    'z',
    [0, 0, 0],
    [
      [0.36, 0.05],
      ...[0.38, 0.425, 0.47, 0.515].flatMap((at): Point[] => [
        [at, 0.05],
        [at, 0.08],
        [at + 0.022, 0.08],
        [at + 0.022, 0.05],
      ]),
      [0.57, 0.05],
    ],
    round(fins, 10),
  ),
  turned(
    'z',
    [0, 0, 0],
    [
      [0.55, 0.033],
      [muzzle - 0.09, 0.033],
      [muzzle - 0.09, 0.058],
      [muzzle, 0.066],
    ],
    round(gunmetal),
  ),
];

const dome = { z: 0.08, radius: 0.38, foot: 0.49, shoulder: 1 };
const yoke = [
  // The turning ring and the drum on it, low enough for the barrel to point down past them.
  drum('y', [0, -1.33, 0], [0.44, 0.1], round(black, 20)),
  drum('y', [0, -1.12, 0], [0.41, 0.32], round(plate, 20)),
  // The arms: broad at the foot, narrow behind the trunnions so the rifle shows from the side.
  ...pair(0.31).flatMap((x) => [
    box([x, -0.68, 0.02], [0.12, 0.6, 0.48], plate),
    box([x, 0, 0.1], [0.12, 0.8, 0.2], plate),
    drum('x', [x, 0, 0], [0.12, 0.15], round(trim, 12)),
  ]),
  box([0, 0.4, 0.1], [0.74, 0.08, 0.4], plate),
  // The capacitor bank between the arms, with a thick cable up one of them to the trunnion.
  box([0, -0.7, 0.16], [0.48, 0.54, 0.26], casing),
  box([0, -0.52, 0.16], [0.484, 0.05, 0.264], warning),
  ...pair(0.12).map((x) => drum('y', [x, -0.41, 0.17], [0.05, 0.06], round(black))),
  box([0.41, -0.36, 0.1], [0.07, 0.75, 0.07], black),
  box([0.41, 0, 0.05], [0.07, 0.07, 0.17], black),
  box([-0.375, -0.66, 0.02], [0.02, 0.32, 0.32], trim),
  // The radar's housing: a drum under half a ball. The dark hatch tells its back from its front in the hands, where the
  // dome is most of what shows.
  drum('y', [0, dome.foot - 0.025, dome.z], [dome.radius - 0.05, 0.05], round(black, 20)),
  turned(
    'y',
    [0, 0, dome.z],
    [
      [dome.foot, dome.radius],
      ...[0, 15, 30, 45, 60, 75].map((degrees): Point => {
        const angle = (degrees * Math.PI) / 180;
        return [dome.shoulder + dome.radius * Math.sin(angle), dome.radius * Math.cos(angle)];
      }),
      [dome.shoulder + dome.radius, 0],
    ],
    round(white, 20),
  ),
  box([0, dome.foot + 0.27, dome.z + dome.radius - 0.02], [0.3, 0.42, 0.06], gunmetal),
  box([0, dome.foot + 0.27, dome.z + dome.radius + 0.013], [0.18, 0.05, 0.015], warning),
  box([0, dome.foot + 0.01, dome.z + dome.radius - 0.02], [0.07, 0.2, 0.07], black),
];

const jfxr = (name: string, overrides: Record<string, number | string | boolean>) => ({
  _version: 1,
  _name: name,
  _locked: [],
  sampleRate: 44_100,
  attack: 0,
  sustain: 0.05,
  sustainPunch: 0,
  decay: 0.1,
  tremoloDepth: 0,
  tremoloFrequency: 10,
  frequency: 200,
  frequencySweep: 0,
  frequencyDeltaSweep: 0,
  repeatFrequency: 0,
  frequencyJump1Onset: 33,
  frequencyJump1Amount: 0,
  frequencyJump2Onset: 66,
  frequencyJump2Amount: 0,
  harmonics: 0,
  harmonicsFalloff: 0.5,
  waveform: 'sine',
  interpolateNoise: true,
  vibratoDepth: 0,
  vibratoFrequency: 10,
  squareDuty: 50,
  squareDutySweep: 0,
  flangerOffset: 0,
  flangerOffsetSweep: 0,
  bitCrush: 16,
  bitCrushSweep: 0,
  lowPassCutoff: 22_050,
  lowPassCutoffSweep: 0,
  highPassCutoff: 0,
  highPassCutoffSweep: 0,
  compression: 1,
  normalization: true,
  amplification: 100,
  ...overrides,
});

const parts = (counts: Record<string, number>) => Object.entries(counts).map(([item, count]) => [{ item, count }]);

// Any hand with some mechanical practice can mend one, as with the siren: the rare thing is the emitter, not a secret.
const work = (id: string, timeGameMinutes: number, components: Record<string, number>) => ({
  id,
  category: 'fixtures',
  tags: ['electrical', 'metal'],
  searchTerms: ['turret', 'laser'],
  timeGameMinutes,
  skillUnlock: { skill: 'mechanics', level: 1 },
  skills: { mechanics: 1 },
  qualities: { screwing: 1 },
  components: parts(components),
});

// The emitter always comes out whole; the rest is a skill-rolled share.
const recovered = (item: string, count: number) => ({
  item,
  count,
  fractions: [0.5, 0.6, 0.7, 0.8, 0.9, 1],
  rounding: 'floor',
});

export default {
  furniture: [
    {
      id: 'laser_turret',
      name: 'Laser turret',
      size: [1, 4, 1],
      color: shipGrey,
      material: 'steel',
      massKg: 18,
      breach: { durability: 1300, minimumStrength: 2 },
      upright: true,
      moveSounds: { drag: 'furniture_drag', lift: 'furniture_scrape' },
      ruin: { debris: [{ item: 'scrap_steel', count: 2 }] },
      takeApart: {
        yield: {
          timeGameMinutes: 15,
          skill: 'mechanics',
          yields: [
            // Rounded up, so the one emitter comes back at any skill.
            { item: 'laser_emitter', count: 1, fractions: [0.9, 1], rounding: 'ceil' },
            recovered('circuit_board', 2),
            recovered('glass_lens', 1),
            recovered('scrap_steel', 4),
            recovered('copper_wire', 3),
          ],
        },
      },
      // The inlet is on the back of the power box, away from what it watches.
      power: {
        device: 'laser_turret',
        fuelLitres: 0,
        enabled: false,
        sockets: [mountSocket([0.5, 0.55, 0.9], '+z')],
        instruments: {
          kind: 'turret',
          yoke,
          head,
          lens: {
            position: [0, 0, -muzzle],
            size: [0.11, 0.11, 0.06],
            color: '#2a0d0d',
            glow: '#ff2a1a',
            guard: 0.45,
            locked: 3,
          },
          beam: {
            widthMetres: 0.035,
            lifeRealSeconds: 0.12,
            flashRadiusMetres: 0.055,
            flashLifeRealSeconds: 0.06,
            light: { intensity: 4, radiusMetres: 5 },
          },
        },
      },
      turret: {
        pivot: [0.5, 2.5, 0.5],
        lensBlocks: muzzle,
        rangeMetres: 20,
        wedge: { widthDegrees: 120, downDegrees: 60, upDegrees: 45 },
        turnDegreesPerSimSecond: 120,
        lockSimSeconds: 0.7,
        lockSound: 'laser_turret_lock',
        intervalSimSeconds: 0.87,
        holdFireClearanceMetres: 0.5,
        beam: { damage: 30, kind: 'heat', sound: 'laser_turret_shot', color: '#ff2a1a' },
      },
      solidFill: 0.01,
      // Sight stops at whole blocks, and the one that holds the mount's top would hide the ground near by from the head.
      seeThrough: true,
      // The mount alone: what turns on it, the dome too, stops nothing.
      shape: [
        box([0.03, 0, 0.03], [0.94, 0.1, 0.94], trim),
        box([0.1, 0.1, 0.1], [0.8, 0.9, 0.74], shipGrey),
        box([0.05, 1, 0.05], [0.9, 0.12, 0.9], trim),
        ...[0.05, 0.86].flatMap((x) => [0.05, 0.86].map((z) => box([x, 0.1, z], [0.09, 0.05, 0.09], black))),
        // Warning stripes in front, a hatch and its handle on one side, the power box behind.
        ...[0.14, 0.3, 0.46, 0.62, 0.78].map((x) => box([x, 0.88, 0.085], [0.08, 0.1, 0.02], warning)),
        box([0.89, 0.25, 0.28], [0.03, 0.5, 0.4], plate),
        box([0.915, 0.45, 0.34], [0.02, 0.12, 0.04], black),
        box([0.25, 0.3, 0.83], [0.5, 0.5, 0.07], casing),
      ],
    },
  ],
  powerDevices: [
    {
      id: 'laser_turret',
      kind: 'consumer',
      priority: 2,
      demandWatts: 600,
      // For the player to tell a live turret from a dead one, without giving the home away.
      hum: { sound: 'laser_turret_hum', radiusMetres: null },
    },
  ],
  recipes: [
    {
      ...work('repair_laser_turret', 15, { circuit_board: 1, copper_wire: 1 }),
      category: 'repair_electrical',
      kind: 'repair',
      result: { item: 'scrap_steel', count: 1 },
      repair: { entity: 'laser_turret', skill: 'mechanics', amount: 20, perSkill: 10 },
    },
  ],
  sounds: [
    {
      id: 'laser_turret_shot',
      description:
        'A laser turret fires: its capacitor bank lets go in one hard, dry bang with an electric crack on its front, then a sizzle, a relay and the first of the recharge.',
      gain: 0.65,
      referenceMetres: 4,
      pitchJitter: [0.96, 1.04],
      gainJitter: [0.9, 1],
      minIntervalSimSeconds: 0,
      category: 'world',
      noise: { enabled: true, radiusMetres: 60 },
      variants: [1, 2, 3].map((take) => `assets/audio/laser-turret-shot-0${take}.ogg`),
    },
    {
      id: 'laser_turret_lock',
      description:
        'A laser turret locks on: a relay closes and its bank charges with a whine that climbs into the shot.',
      gain: 0.12,
      referenceMetres: 3,
      // The whine and the lock it ends with take the same time.
      pitchJitter: [1, 1],
      gainJitter: [0.9, 1],
      // A target that keeps slipping from view starts the lock over and over.
      minIntervalSimSeconds: 0.35,
      category: 'world',
      noise: { enabled: false, radiusMetres: 1 },
      variants: ['assets/audio/laser-turret-lock-01.ogg'],
    },
    {
      id: 'laser_turret_hum',
      // A mains hum whose overtones the lock's whine climbs from.
      description: 'A laser turret on guard hums faintly, its bank held at the ready.',
      gain: 0.08,
      referenceMetres: 1,
      pitchJitter: [1, 1],
      gainJitter: [1, 1],
      minIntervalSimSeconds: 0,
      category: 'world',
      noise: { enabled: false, radiusMetres: 1 },
      variants: [
        {
          recipe: 'hum',
          jfxr: jfxr('Laser hum', {
            sustain: 1,
            decay: 0,
            tremoloDepth: 15,
            tremoloFrequency: 2,
            frequency: 100,
            harmonics: 3,
            harmonicsFalloff: 0.8,
            waveform: 'triangle',
            lowPassCutoff: 1400,
          }),
        },
      ],
    },
  ],
};
