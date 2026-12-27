import type { Vec3 } from '../../../tools/content/lib/map-types.ts';
import { mountSocket } from '../../../tools/content/lib/power-socket.ts';

// An armoured gunhouse with the laser slung beside it: the middle is taken up by the core systems a weapon of this power
// needs, so the gun hangs on a flank. The near-black gun against the olive armour tells which side it fires from.
const olive = '#50573b';
const oliveDark = '#373d2e';
const oliveLight = '#676c50';
const gunmetal = '#2b3036';
const steel = '#454b4d';
const black = '#14181b';
const copper = '#925829';
const amber = '#b47521';

const box = (position: Vec3, size: Vec3, color: string) => ({ position, size, color });
/** Mirrored on both sides of a middle. */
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

// The footprint is two blocks each way, and the gunhouse turns about its middle at the height of the gun's axis.
const width = 2;
const middle = width / 2;
const axisUp = 2.6;
/** How far right of the turn centre the gun's axis runs. */
const gunRight = 0.49;
/** From the trunnion to the lens. */
const muzzle = 0.63;

// The foot, which stays put.

/** A slab of the foot, set `inset` in from the footprint's edges. */
const slab = (inset: number, [from, to]: [number, number], color: string) =>
  box([inset, from, inset], [width - 2 * inset, to - from, width - 2 * inset], color);

const foot = [
  slab(0, [0, 0.13], gunmetal),
  slab(0.09, [0.13, 0.32], oliveDark),
  slab(0.19, [0.31, 0.72], olive),
  slab(0.23, [0.69, 0.77], gunmetal),
  // Armour rails down both flanks, with a bolt head near each end.
  ...[0.09, width - 0.33].flatMap((x) => [
    box([x, 0.13, 0.13], [0.24, 0.3, width - 0.26], oliveLight),
    ...[0.22, width - 0.34].map((z) => box([x + 0.06, 0.43, z], [0.12, 0.06, 0.12], black)),
  ]),
  // A service hatch and its handle in front.
  box([0.6, 0.33, 0.14], [0.8, 0.31, 0.1], gunmetal),
  box([0.68, 0.48, 0.04], [0.64, 0.07, 0.14], steel),
  // The plate behind that carries the power inlet.
  box([0.59, 0.33, 1.75], [0.82, 0.31, 0.09], steel),
];

// The gunhouse, which turns with the yaw. Heights are above the floor; x and z are from the turn centre, -z forward.

type Span = [from: number, to: number];
const plate = ([x0, x1]: Span, [y0, y1]: Span, [z0, z1]: Span, color: string) =>
  box([(x0 + x1) / 2, (y0 + y1) / 2 - axisUp, (z0 + z1) / 2], [x1 - x0, y1 - y0, z1 - z0], color);
/** A round part standing on a vertical axis; its outline gives heights above the floor. */
const standing = (x: number, points: Point[], finish: ReturnType<typeof round>) =>
  turned('y', [x, -axisUp, 0], points, finish);

const turntable = [
  standing(
    0,
    [
      [0.77, 0.74],
      [0.87, 0.74],
      [0.87, 0.86],
      [0.94, 0.86],
    ],
    round(black, 12),
  ),
  // The wide faceted skirt over the turning ring, and the lighter lip round its lower edge.
  standing(
    0,
    [
      [0.84, 0.93],
      [0.92, 0.99],
      [1.11, 0.95],
      [1.48, 0.72],
      [1.57, 0.67],
    ],
    round(olive),
  ),
  standing(
    0,
    [
      [0.92, 0.995],
      [0.99, 0.975],
    ],
    round(oliveLight),
  ),
];

/** The block that holds the core systems, left of the gun, stepped in toward its roof. */
const core = [
  standing(
    -0.26,
    [
      [1.14, 0.71],
      [1.27, 0.73],
      [1.76, 0.51],
      [2.13, 0.43],
    ],
    round(olive),
  ),
  plate([-0.78, 0.2], [1.29, 2.04], [-0.58, 0.58], oliveDark),
  plate([-0.75, 0.22], [1.58, 2.36], [-0.36, 0.57], olive),
  plate([-0.76, 0.19], [2, 2.81], [-0.31, 0.53], olive),
  plate([-0.73, 0.11], [2.73, 2.87], [-0.29, 0.52], oliveLight),
  plate([-0.66, 0.06], [2.86, 2.93], [-0.2, 0.45], olive),
  // Applied armour on the flank away from the gun.
  plate([-0.85, -0.71], [1.69, 2.66], [-0.25, 0.46], oliveLight),
  plate([-0.89, -0.84], [1.98, 2.54], [-0.17, 0.38], oliveDark),
  plate([-0.89, -0.58], [1.15, 2.02], [-0.4, 0.4], olive),
];

/** The sloped front armour, with the slit under the roof that shows two copper contacts. */
const glacis = [
  turned(
    'x',
    [-0.17, 1.65 - axisUp, -0.41],
    [
      [-0.51, 0.26],
      [-0.42, 0.35],
      [0.36, 0.35],
      [0.39, 0.29],
    ],
    round(olive),
  ),
  plate([-0.73, 0.17], [2.08, 2.67], [-0.38, -0.28], oliveDark),
  plate([-0.67, 0.17], [2.46, 2.69], [-0.43, -0.32], olive),
  plate([-0.67, 0.15], [2.67, 2.74], [-0.43, -0.31], oliveLight),
  plate([-0.66, 0.18], [2.1, 2.37], [-0.43, -0.34], olive),
  plate([-0.59, 0.08], [2.37, 2.47], [-0.41, -0.37], black),
  ...[-0.39, -0.27].map((x) => plate([x - 0.03, x + 0.03], [2.4, 2.44], [-0.42, -0.4], copper)),
  plate([-0.6, 0.19], [1.4, 1.69], [-0.74, -0.54], oliveDark),
  plate([-0.53, 0.13], [1.64, 1.7], [-0.78, -0.71], gunmetal),
  plate([-0.51, 0.23], [1.9, 2.04], [-0.59, -0.21], oliveLight),
  plate([-0.45, 0.19], [1.94, 2.02], [-0.62, -0.54], oliveDark),
];

/** The back: the service hatch, told from the front by its dark frame. */
const rear = [
  plate([-0.73, 0.2], [1.95, 2.66], [0.5, 0.61], gunmetal),
  plate([-0.62, 0.1], [2.14, 2.6], [0.58, 0.65], oliveDark),
  plate([-0.5, -0.03], [2.4, 2.48], [0.63, 0.71], black),
];

/** The block on the gun's flank that carries its outer bearing, and the trunnions on either side of the gun. */
const bearing = [
  plate([0.09, 0.68], [1.32, 1.72], [-0.34, 0.34], olive),
  plate([0.43, 0.8], [1.58, 1.81], [-0.19, 0.19], gunmetal),
  plate([0.2, 0.67], [1.66, 1.84], [-0.26, 0.31], oliveDark),
  plate([0.48, 0.84], [1.14, 1.6], [-0.32, 0.33], oliveDark),
  plate([0.53, 0.89], [1.18, 1.78], [-0.36, 0.36], olive),
  plate([0.6, 0.89], [1.53, 1.68], [-0.27, 0.27], olive),
  plate([0.77, 0.91], [1.77, 2.72], [-0.19, 0.19], oliveDark),
  plate([0.72, 0.9], [1.62, 1.91], [-0.23, 0.23], olive),
  plate([0.81, 0.94], [1.37, 2], [-0.26, 0.26], olive),
  plate([0.79, 0.93], [1.7, 2.45], [-0.34, 0.35], olive),
  plate([0.89, 0.96], [1.84, 2.29], [-0.25, 0.25], oliveLight),
  plate([0.83, 0.94], [1.72, 2.42], [-0.31, -0.16], oliveDark),
  ...[2.03, 2.09].map((y) => plate([0.95, 0.98], [y - 0.02, y + 0.02], [-0.15, 0.14], gunmetal)),
  drum('x', [0.85, 0, 0], [0.27, 0.17], round(olive)),
  drum('x', [0.93, 0, 0], [0.19, 0.07], round(gunmetal)),
  drum('x', [0.96, 0, 0], [0.105, 0.04], round(steel)),
  drum('x', [gunRight - 0.28, 0, 0], [0.17, 0.25], round(black, 12)),
  drum('x', [gunRight + 0.26, 0, 0], [0.17, 0.17], round(black, 12)),
];

const yoke = [...turntable, ...core, ...glacis, ...rear, ...bearing];

// The gun, which pitches about the trunnion. Everything on it is placed about its axis, looking out of -Z.

const onGun = ([x, y, z]: Vec3, size: Vec3, color: string) => box([gunRight + x, y, z], size, color);
const along = (points: Point[], finish: ReturnType<typeof round>) => turned('z', [gunRight, 0, 0], points, finish);

const head = [
  // The breech housing between the trunnions, the barrel casing through it and the blind end behind.
  drum('x', [gunRight, 0, 0], [0.38, 0.49], round(gunmetal, 10)),
  along(
    [
      [-0.62, 0.18],
      [-0.55, 0.26],
      [0.35, 0.26],
      [0.39, 0.2],
      [0.59, 0.195],
    ],
    round(black, 10),
  ),
  along(
    [
      [0.4, 0.22],
      [0.52, 0.23],
      [0.57, 0.21],
      [0.6, 0.18],
    ],
    round(gunmetal, 10),
  ),
  onGun([0, 0, 0.02], [0.49, 0.5, 0.95], gunmetal),
  onGun([0, 0.25, 0.06], [0.45, 0.1, 0.83], steel),
  onGun([0, 0.32, 0.12], [0.33, 0.06, 0.58], oliveDark),
  onGun([0, -0.23, 0.01], [0.43, 0.1, 0.89], gunmetal),
  onGun([0, 0.32, -0.26], [0.44, 0.04, 0.06], amber),
  onGun([0, 0, 0.51], [0.43, 0.41, 0.15], steel),
  // The shroud round the lens: a ring, two lips, two cheeks and their edges.
  drum('z', [gunRight, 0, -0.595], [0.185, 0.05], round(black, 12)),
  onGun([0, 0.14, -0.59], [0.36, 0.11, 0.23], gunmetal),
  onGun([0, -0.14, -0.58], [0.36, 0.11, 0.19], gunmetal),
  ...pair(0.17).map((x) => onGun([x, 0, -0.57], [0.06, 0.29, 0.18], gunmetal)),
  onGun([0, 0.2, -0.58], [0.26, 0.02, 0.19], steel),
  onGun([0, 0.14, -0.695], [0.33, 0.07, 0.03], black),
  onGun([0, -0.12, -0.68], [0.34, 0.06, 0.025], black),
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
      size: [width, 4, width],
      color: olive,
      material: 'steel',
      massKg: 36,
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
      // The inlet is on the back of the foot, away from what it watches.
      power: {
        device: 'laser_turret',
        fuelLitres: 0,
        enabled: false,
        sockets: [mountSocket([middle, 0.48, 1.84], '+z')],
        instruments: {
          kind: 'turret',
          yoke,
          head,
          lens: {
            position: [gunRight, 0, -muzzle],
            size: [0.26, 0.11, 0.04],
            color: '#331215',
            glow: '#ff321a',
            guard: 0.55,
            locked: 4,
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
        pivot: [middle, axisUp, middle],
        trunnionRightBlocks: gunRight,
        lensBlocks: muzzle,
        rangeMetres: 20,
        wedge: { widthDegrees: 120, downDegrees: 60, upDegrees: 45 },
        turnDegreesPerSimSecond: 120,
        lockSimSeconds: 0.7,
        lockSound: 'laser_turret_lock',
        intervalSimSeconds: 1 / 1.15,
        holdFireClearanceMetres: 0.5,
        beam: { damage: 30, kind: 'heat', sound: 'laser_turret_shot', color: '#ff2a1a' },
      },
      solidFill: 0.1,
      // The foot alone is drawn here; the gunhouse that turns over it also blocks, as it rests
      // (`packages/engine/src/core/blockEntities.ts`, `drawnBlocks`).
      shape: foot,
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
      pitchJitter: [1, 1],
      gainJitter: [1, 1],
      minIntervalSimSeconds: 0,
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
