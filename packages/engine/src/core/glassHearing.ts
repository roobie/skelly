import type { SoundHearing, SoundSource, VocalNoise } from './actorSense.ts';
import type { Vec3 } from './coords.ts';
import type { EntityId } from './entities.ts';

export interface GlassOrigin {
  pos: Vec3;
  emitter: EntityId | null;
  group: string | null;
  quietUntil: number;
}
export interface GlassPulse extends GlassOrigin, VocalNoise {}
export interface GlassMemory {
  cursor: number;
  places: { pos: Vec3; quietUntil: number }[];
  interest: GlassOrigin | null;
}
export const emptyGlassMemory = (): GlassMemory => ({ cursor: 0, places: [], interest: null });
export const copyGlassMemory = (memory: GlassMemory): GlassMemory => structuredClone(memory);
const validPlace = ({ pos, quietUntil }: Pick<GlassOrigin, 'pos' | 'quietUntil'>) =>
  Array.isArray(pos) && pos.length === 3 && pos.every(Number.isFinite) && Number.isFinite(quietUntil);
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

export const suppressGlass = (memory: GlassMemory, origin: GlassOrigin, time: number): boolean => {
  if (origin.emitter === null) {
    return false;
  }
  const [x, y, z] = origin.pos;
  const place = memory.places.find(
    ({ pos, quietUntil }) =>
      quietUntil > time && pos[1] === y && Math.abs(x - pos[0]) <= 1 && Math.abs(z - pos[2]) <= 1,
  );
  if (!place) {
    return false;
  }
  place.quietUntil = Math.max(place.quietUntil, origin.quietUntil);
  return true;
};

export const acceptGlass = (memory: GlassMemory, origin: GlassOrigin | undefined): void => {
  memory.interest = origin
    ? { emitter: origin.emitter, group: origin.group, pos: [...origin.pos], quietUntil: origin.quietUntil }
    : null;
  if (origin && origin.emitter !== null) {
    memory.places.push({ pos: [...origin.pos], quietUntil: origin.quietUntil });
  }
};

/** Consume each pulse once, even an inaudible one. Only the winning target gets a bearing roll. */
export const heardGlass = (
  memory: GlassMemory,
  pulses: readonly GlassPulse[] | undefined,
  { time, listener }: { time: number; listener: EntityId | string },
  hears: (source: SoundSource) => SoundHearing | undefined,
) => {
  const candidates: { source: GlassPulse; hearing: SoundHearing }[] = [];
  if (memory.places.length > 0) {
    memory.places = memory.places.filter((place) => place.quietUntil > time);
  }
  for (const source of pulses ?? []) {
    if (source.id <= memory.cursor) {
      continue;
    }
    memory.cursor = source.id;
    if (time > source.expiresAt || source.emitter === listener || source.group === listener) {
      continue;
    }
    const hearing = hears(source);
    if (hearing && !suppressGlass(memory, source, time)) {
      candidates.push({ source, hearing });
    }
  }
  return candidates;
};
