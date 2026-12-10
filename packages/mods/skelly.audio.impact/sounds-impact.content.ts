// The released takes play unpitched: a surface's ring holds one pitch from landing to landing, and the takes already
// vary by seed.
import * as landings from './landings.ts';

export default {
  soundFamilies: landings.families.map((family) => ({ id: family })),
  sounds: landings.takes().map((take) => ({
    id: take.id,
    description: `A spent case lands on ${take.surface}.`,
    variants: take.variants.map((variant) => variant.path),
    gain: 0.4,
    pitchJitter: [1, 1],
    gainJitter: [0.9, 1.1],
    minIntervalSimSeconds: 0,
    category: 'world',
    noise: { enabled: false, radiusMetres: 1 },
    // Automatic fire lands a case per shot; the oldest landing gives way.
    voiceCap: 8,
  })),
};
