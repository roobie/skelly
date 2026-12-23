import type { SoundHearing, WorldNoise } from './actorSense.ts';
import type { Vec3 } from './coords.ts';

/** The noises still running, oldest id first. */
export const liveNoises = (noises: readonly WorldNoise[], nowSimSeconds: number): WorldNoise[] =>
  noises.filter((noise) => nowSimSeconds <= noise.expiresAt);

/**
 * Lists a new noise. An older one at the very same place that carries no farther is dropped, since no listener could
 * hear it more surely than the new one; so automatic fire from one spot holds one entry, not one a shot.
 */
export const addNoise = (noises: readonly WorldNoise[], added: WorldNoise, nowSimSeconds: number): WorldNoise[] => [
  ...liveNoises(noises, nowSimSeconds).filter(
    ({ pos, radiusMetres }) =>
      radiusMetres > added.radiusMetres || pos.some((value, axis) => value !== added.pos[axis]),
  ),
  added,
];

/** What a listener has yet to deal with; each noise is offered to it once. */
export const newNoises = (noises: readonly WorldNoise[] | undefined, dealtWithId = 0): readonly WorldNoise[] =>
  noises?.filter(({ id }) => id > dealtWithId) ?? [];

/**
 * The noise a listener perceives most surely: heard near before far, then the nearer source, then the one that carries
 * farther, then the later one. Sources are asked in that order within a tier, so the first near one ends the search and
 * the walls between are looked at no further.
 */
export const surestNoise = (
  noises: readonly WorldNoise[],
  { from, nowSimSeconds }: { from: Vec3; nowSimSeconds: number },
  hears: (noise: WorldNoise) => SoundHearing | undefined,
): { source: WorldNoise; hearing: SoundHearing } | undefined => {
  const distance = ({ pos }: WorldNoise) => Math.hypot(pos[0] - from[0], pos[1] - from[1], pos[2] - from[2]);
  const preferred = liveNoises(noises, nowSimSeconds).sort(
    (a, b) => distance(a) - distance(b) || b.radiusMetres - a.radiusMetres || b.id - a.id,
  );
  let far: { source: WorldNoise; hearing: SoundHearing } | undefined;
  for (const source of preferred) {
    const hearing = hears(source);
    if (hearing?.tier === 'near') {
      return { source, hearing };
    }
    if (hearing) {
      far ??= { source, hearing };
    }
  }
  return far;
};
