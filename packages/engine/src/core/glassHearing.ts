import type { SoundHearing, SoundSource, WorldNoise } from './actorSense.ts';
import type { Vec3 } from './coords.ts';
import type { EntityId } from './entities.ts';

export interface GlassOrigin {
  pos: Vec3;
  emitter: EntityId | null;
  group: string | null;
  quietUntilSimSeconds: number;
}
export interface GlassPulse extends GlassOrigin, WorldNoise {}
export interface GlassMemory {
  cursor: number;
  places: { pos: Vec3; quietUntilSimSeconds: number }[];
  interest: GlassOrigin | null;
}
export const emptyGlassMemory = (): GlassMemory => ({ cursor: 0, places: [], interest: null });
export const copyGlassMemory = (memory: GlassMemory): GlassMemory => structuredClone(memory);
const validPlace = ({ pos, quietUntilSimSeconds }: Pick<GlassOrigin, 'pos' | 'quietUntilSimSeconds'>) =>
  Array.isArray(pos) && pos.length === 3 && pos.every(Number.isFinite) && Number.isFinite(quietUntilSimSeconds);
export const validGlassOrigin = (origin: GlassOrigin) =>
  validPlace(origin) &&
  (origin.emitter === null || (Number.isSafeInteger(origin.emitter) && origin.emitter >= 0)) &&
  (origin.group === null || (typeof origin.group === 'string' && origin.group.length > 0));
export const validGlassMemory = (memory: GlassMemory) =>
  Number.isSafeInteger(memory?.cursor) &&
  memory.cursor >= 0 &&
  Array.isArray(memory.places) &&
  memory.places.every(validPlace) &&
  (memory.interest === null || validGlassOrigin(memory.interest));

export const suppressGlass = (memory: GlassMemory, origin: GlassOrigin, nowSimSeconds: number): boolean => {
  if (origin.emitter === null) {
    return false;
  }
  const [x, y, z] = origin.pos;
  const places = memory.places.filter(
    ({ pos, quietUntilSimSeconds }) =>
      quietUntilSimSeconds > nowSimSeconds && pos[1] === y && Math.abs(x - pos[0]) <= 1 && Math.abs(z - pos[2]) <= 1,
  );
  // Traffic between remembered crossings keeps them all quiet, or the one it stopped refreshing starts a search.
  for (const place of places) {
    place.quietUntilSimSeconds = Math.max(place.quietUntilSimSeconds, origin.quietUntilSimSeconds);
  }
  return places.length > 0;
};

export const acceptGlass = (memory: GlassMemory, origin: GlassOrigin | undefined): void => {
  memory.interest = origin
    ? {
        emitter: origin.emitter,
        group: origin.group,
        pos: [...origin.pos],
        quietUntilSimSeconds: origin.quietUntilSimSeconds,
      }
    : null;
  if (origin && origin.emitter !== null) {
    memory.places.push({ pos: [...origin.pos], quietUntilSimSeconds: origin.quietUntilSimSeconds });
  }
};

/** Consume each pulse once, even an inaudible one. Only the winning target gets a bearing roll. */
export const heardGlass = (
  memory: GlassMemory,
  pulses: readonly GlassPulse[] | undefined,
  { nowSimSeconds, listener }: { nowSimSeconds: number; listener: EntityId | string },
  hears: (source: SoundSource) => SoundHearing | undefined,
) => {
  const candidates: { source: GlassPulse; hearing: SoundHearing }[] = [];
  if (memory.places.length > 0) {
    memory.places = memory.places.filter((place) => place.quietUntilSimSeconds > nowSimSeconds);
  }
  for (const source of pulses ?? []) {
    if (source.id <= memory.cursor) {
      continue;
    }
    memory.cursor = source.id;
    if (nowSimSeconds > source.expiresAt || source.emitter === listener || source.group === listener) {
      continue;
    }
    const hearing = hears(source);
    if (hearing && !suppressGlass(memory, source, nowSimSeconds)) {
      candidates.push({ source, hearing });
    }
  }
  return candidates;
};
