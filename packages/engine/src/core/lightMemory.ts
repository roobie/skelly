import type { SensedLightSource } from './actorSense.ts';
import type { AgentState } from './actorState.ts';
import type { Vec3 } from './coords.ts';

/**
 * A lamp as an agent last saw it lit. The sun at the place and the body standing there are read when it is looked at
 * again, because both can change while it is remembered.
 */
export type LightSpot = Pick<SensedLightSource, 'pos' | 'seenFrom' | 'heightMetres' | 'carried'>;

/** A lamp an agent finished with, and the sim time it did so. */
export interface SpentLight extends LightSpot {
  finishedAt: number;
}

type LightMemory = Pick<AgentState, 'activeLight' | 'spentLights'>;

export const lightSpotOf = ({ pos, seenFrom, heightMetres, carried }: LightSpot): LightSpot => ({
  pos: [...pos],
  seenFrom,
  heightMetres,
  carried,
});

export const copySpentLights = (spots: readonly SpentLight[]): SpentLight[] =>
  spots.map((spot) => ({ ...lightSpotOf(spot), finishedAt: spot.finishedAt }));

export const sameLightPlace = (a: Readonly<Vec3>, b: Readonly<Vec3>): boolean =>
  a.every((coordinate, axis) => coordinate === b[axis]);

export const isSpentLight = (memory: LightMemory, pos: Readonly<Vec3>): boolean =>
  memory.spentLights.some((spot) => sameLightPlace(spot.pos, pos));

/** Ends light work, finished or given up: the lamp it was at is spent from `time` on, one entry per place. */
export const spendActiveLight = (memory: LightMemory, time: number): void => {
  const { activeLight } = memory;
  if (activeLight) {
    memory.spentLights = [
      ...memory.spentLights.filter(({ pos }) => !sameLightPlace(pos, activeLight.pos)),
      { ...activeLight, finishedAt: time },
    ];
    memory.activeLight = undefined;
  }
};

/** Drops each spent spot that is past its memory or seen dark, and nothing else the agent remembers. */
export const renewSpentLights = (
  memory: LightMemory,
  forgotten: (finishedAt: number) => boolean,
  seenDark: (spot: LightSpot) => boolean,
): void => {
  if (memory.spentLights.length > 0) {
    memory.spentLights = memory.spentLights.filter((spot) => !(forgotten(spot.finishedAt) || seenDark(spot)));
  }
};

const validLightSpot = ({ pos, seenFrom, heightMetres, carried }: LightSpot): boolean =>
  Array.isArray(pos) &&
  pos.length === 3 &&
  pos.every(Number.isFinite) &&
  Number.isFinite(seenFrom) &&
  seenFrom > 0 &&
  Number.isFinite(heightMetres) &&
  heightMetres >= 0 &&
  typeof carried === 'boolean';

/** A spent place is remembered once and never picked as work, so one place cannot be both. */
export const validLightMemory = (memory: LightMemory): boolean =>
  Array.isArray(memory.spentLights) &&
  memory.spentLights.every(
    (spot) => validLightSpot(spot) && Number.isFinite(spot.finishedAt) && spot.finishedAt >= 0,
  ) &&
  new Set(memory.spentLights.map(({ pos }) => pos.join())).size === memory.spentLights.length &&
  (memory.activeLight === undefined ||
    (validLightSpot(memory.activeLight) && !isSpentLight(memory, memory.activeLight.pos)));
