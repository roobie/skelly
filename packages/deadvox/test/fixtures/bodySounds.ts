import type { BodyTuningDef } from '@skelly/engine/content';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';

export const bodySoundIds = (
  body: Pick<BodyTuningDef, 'sounds' | 'sharpGround'> & { heartbeat: Pick<BodyTuningDef['heartbeat'], 'sounds'> },
): string[] => [
  ...Object.values(body.heartbeat.sounds),
  body.sounds.hurt.light,
  body.sounds.hurt.heavy,
  body.sounds.continuousDamage.event,
  body.sounds.strain,
  body.sounds.landing,
  body.sharpGround.crunch,
  ...Object.values(body.sounds.block),
  ...Object.values(body.sounds.breath),
];

export const fixtureBodySounds = (body: BodyTuningDef) =>
  [...new Set(bodySoundIds(body))].map((id) => ({
    id,
    description: 'fixture body sound',
    variants: ['assets/audio/fixture-body.ogg'],
    gain: 1,
    pitchJitter: [1, 1],
    gainJitter: [1, 1],
    minIntervalSimSeconds: simSeconds(0),
    category: 'body',
    noise: { enabled: id === body.sharpGround.crunch, radiusMetres: 1 },
  }));
