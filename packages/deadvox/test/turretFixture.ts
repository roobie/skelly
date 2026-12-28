// A turret as content: its consumer device, the sound of its beam, a one-cell piece that stands on a narrow post with
// the head above it, and one that hangs on a wall.

import type { Registry } from '@skelly/engine/content';
import { overlayContent } from './baseRegistry.ts';

export const TURRET = 'fixture_turret';
export const WALL_TURRET = 'fixture_wall_turret';
export const TURRET_SOUND = 'fixture_turret_beam';

export const turretDevice = { id: TURRET, kind: 'consumer', priority: 2, demandWatts: 100 } as const;

export const turretSound = {
  id: TURRET_SOUND,
  description: 'A turret fires its beam.',
  gain: 0.8,
  referenceMetres: 3,
  pitchJitter: [1, 1],
  gainJitter: [1, 1],
  minIntervalSimSeconds: 0,
  category: 'world',
  noise: { enabled: true, radiusMetres: 30 },
  variants: ['assets/audio/fixture_beam.ogg'],
};

/** How far ahead of the trunnion the lens is drawn and the beam leaves. */
export const MUZZLE = 0.6;

export const turretSpec = {
  pivot: [0.5, 2.5, 0.5],
  trunnionRightBlocks: 0,
  lensBlocks: MUZZLE,
  rangeMetres: 12,
  wedge: { widthDegrees: 90, downDegrees: 45, upDegrees: 30 },
  turnDegreesPerSimSecond: 90,
  lockSimSeconds: 0.5,
  lockSound: TURRET_SOUND,
  intervalSimSeconds: 1,
  holdFireClearanceMetres: 0.4,
  beam: { damage: 7, kind: 'heat', sound: TURRET_SOUND, color: '#ff2020' },
};

export const turretLook = {
  kind: 'turret',
  yoke: [{ position: [0, -0.3, 0], size: [0.4, 0.1, 0.2], color: '#555555' }],
  head: [{ position: [0, 0, 0], size: [0.4, 0.3, 0.5], color: '#777777' }],
  lens: { position: [0, 0, -MUZZLE], size: [0.2, 0.2, 0.1], color: '#220000', glow: '#ff0000', guard: 0.5, locked: 2 },
  beam: {
    widthMetres: 0.05,
    lifeRealSeconds: 0.2,
    flashRadiusMetres: 0.2,
    flashLifeRealSeconds: 0.1,
    light: { intensity: 2, radiusMetres: 3 },
  },
};

export const turretPiece = (extra: object = {}) => ({
  id: TURRET,
  name: TURRET,
  size: [1, 3, 1],
  color: '#777777',
  material: 'steel',
  massKg: 18,
  breach: { minimumStrength: 0.1, durability: 1000 },
  shape: [{ position: [0.25, 0, 0.25], size: [0.5, 2, 0.5], color: '#555555' }],
  solidFill: 0.1,
  power: { device: TURRET, fuelLitres: 0, enabled: true, instruments: turretLook },
  turret: turretSpec,
  ...extra,
});

const wallPiece = turretPiece({
  id: WALL_TURRET,
  name: WALL_TURRET,
  size: [1, 1, 1],
  solid: false,
  solidFill: undefined,
  mount: 'wall',
  shape: [{ position: [0, 0, 0.75], size: [1, 1, 0.25], color: '#555555' }],
  turret: { ...turretSpec, pivot: [0.5, 0.5, 0.5] },
});

/** `base` with the turrets, their device and their sound laid over it; `base` is left as it was. */
export const withTurret = (base: Registry): Registry =>
  overlayContent(
    {
      ...base,
      furniture: new Map(base.furniture),
      powerDevices: new Map(base.powerDevices),
      sounds: new Map(base.sounds),
      contentOrigins: new Map(base.contentOrigins),
    },
    [
      {
        source: 'turret-fixture',
        data: { sounds: [turretSound], powerDevices: [turretDevice], furniture: [turretPiece(), wallPiece] },
      },
    ],
  );
