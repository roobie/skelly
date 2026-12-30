/**
 * The world sounds a listener or a horde got used to. A familiar source draws it no more until that run of it ends; one
 * that can drive also draws it again from somewhere else, or much louder. See `packages/deadvox/DESIGN.md`, "Senses and
 * AI".
 */
import type { ContinuousSound } from './actorSense.ts';
import { copy, validVec3State } from './actorState.ts';
import type { Vec3 } from './coords.ts';
import type { SenseDef } from './schema.ts';
import { isEngineSource } from './vehicleNoise.ts';

export interface Familiar {
  source: string;
  /** The run of it, so one that stops is new when it starts again. */
  start: number;
  /** Where an engine was last heard and how far it carried then. */
  heard?: { pos: Vec3; radiusMetres: number } | undefined;
}
/** What tells one run of a source from another, which world lights have too. */
type Run = Pick<ContinuousSound, 'key' | 'start'> & Partial<Pick<ContinuousSound, 'pos' | 'radiusMetres'>>;

export const validFamiliar = (familiar: readonly Familiar[]): boolean =>
  Array.isArray(familiar) &&
  familiar.every(
    ({ source, start, heard }) =>
      source.length > 0 &&
      Number.isSafeInteger(start) &&
      start >= 0 &&
      (!heard || (validVec3State(heard.pos) && heard.radiusMetres > 0)),
  ) &&
  new Set(familiar.map(({ source }) => source)).size === familiar.length;

export const copyFamiliar = (familiar: readonly Familiar[]): Familiar[] =>
  familiar.map(({ source, start, heard }) => ({
    source,
    start,
    ...(heard ? { heard: { pos: copy(heard.pos), radiusMetres: heard.radiusMetres } } : {}),
  }));

/** The records that still hold, against what sounds now. */
export const stillFamiliar = (
  familiar: Familiar[],
  sources: readonly Run[],
  { engine }: SenseDef,
  blockSize: number,
): Familiar[] =>
  // Most listeners are used to nothing, and ask on every listen.
  familiar.length === 0
    ? familiar
    : familiar.filter((used) =>
        sources.some(({ key, start, pos, radiusMetres }) => {
          if (key !== used.source || start !== used.start) {
            return false;
          }
          const { heard } = used;
          return (
            !(heard && pos && radiusMetres !== undefined) ||
            (Math.hypot(pos[0] - heard.pos[0], pos[1] - heard.pos[1], pos[2] - heard.pos[2]) * blockSize <
              engine.renewMetres &&
              radiusMetres < heard.radiusMetres * engine.renewRadiusFactor)
          );
        }),
      );

/**
 * The records with the run of `source` that sounds now added, `at` being where it was last heard. One that no longer
 * sounds leaves nothing to get used to.
 */
export const familiarise = (familiar: Familiar[], sources: readonly Run[], source: string, at?: Vec3): Familiar[] => {
  const present = sources.find(({ key }) => key === source);
  if (!present) {
    return familiar;
  }
  const { start, pos, radiusMetres } = present;
  const heard =
    isEngineSource(source) && pos && radiusMetres !== undefined ? { pos: copy(at ?? pos), radiusMetres } : undefined;
  return [...familiar.filter((used) => used.source !== source), { source, start, ...(heard ? { heard } : {}) }];
};

/**
 * Whether the listener `id` listens for engines in the step ending at `time`. Listeners are spread over the interval by
 * their ids, so their wall rays don't all fall in one step.
 */
export const listensNow = (id: number, time: number, dt: number, { engine }: SenseDef): boolean => {
  const phase = ((id * 0.618_034) % 1) * engine.listenSimSeconds;
  return (
    Math.floor((time + phase) / engine.listenSimSeconds) !== Math.floor((time - dt + phase) / engine.listenSimSeconds)
  );
};
