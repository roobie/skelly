// A turret as content: its consumer device and a one-cell piece that stands on a narrow post, the head above it.

import type { Registry } from '@skelly/engine/content';
import { overlayContent } from './baseRegistry.ts';

export const TURRET = 'fixture_turret';
export const TURRET_SOUND = 'siren_wail';

export const turretDevice = { id: TURRET, kind: 'consumer', priority: 2, demandWatts: 100 } as const;

export const turretSpec = {
  pivot: [0.5, 2.5, 0.5],
  lensBlocks: 0.6,
  rangeMetres: 12,
  wedge: { widthDegrees: 90, downDegrees: 45, upDegrees: 30 },
  turnDegreesPerSimSecond: 90,
  lockSimSeconds: 0.5,
  intervalSimSeconds: 1,
  holdFireClearanceMetres: 0.4,
  beam: { damage: 7, kind: 'heat', sound: TURRET_SOUND, color: '#ff2020' },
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
  power: { device: TURRET, fuelLitres: 0, enabled: true },
  turret: turretSpec,
  ...extra,
});

/** `base` with the turret and its device laid over it; `base` is left as it was. */
export const withTurret = (base: Registry): Registry =>
  overlayContent(
    {
      ...base,
      furniture: new Map(base.furniture),
      powerDevices: new Map(base.powerDevices),
      contentOrigins: new Map(base.contentOrigins),
    },
    [{ source: 'turret-fixture', data: { powerDevices: [turretDevice], furniture: [turretPiece()] } }],
  );
