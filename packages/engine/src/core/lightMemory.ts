import type { SensedLightSource } from './actorSense.ts';
import type { AgentState } from './actorState.ts';
import type { Vec3 } from './coords.ts';

/**
 * A lamp as an agent last saw it lit. The sun at the place and the body standing there are read when it is looked at
 * again, because both can change while it is remembered.
 */
export type LightSpot = Pick<SensedLightSource, 'pos' | 'seenFrom' | 'heightMetres' | 'carried'>;

type LightMemory = Pick<AgentState, 'activeLight' | 'finishedLight'>;

export const lightSpotOf = ({ pos, seenFrom, heightMetres, carried }: LightSpot): LightSpot => ({
  pos: [...pos],
  seenFrom,
  heightMetres,
  carried,
});

export const sameLightPlace = (a: Readonly<Vec3>, b: Readonly<Vec3>): boolean =>
  a.every((coordinate, axis) => coordinate === b[axis]);

export const isSpentLight = (memory: LightMemory, pos: Readonly<Vec3>): boolean =>
  memory.finishedLight !== undefined && sameLightPlace(memory.finishedLight.pos, pos);

/** Ends light work, finished or given up: the lamp it was at is spent. */
export const spendActiveLight = (memory: LightMemory): void => {
  if (memory.activeLight) {
    memory.finishedLight = memory.activeLight;
    memory.activeLight = undefined;
  }
};

/** Drops each spent spot seen dark, and nothing else the agent remembers. */
export const renewSpentLights = (memory: LightMemory, seenDark: (spot: LightSpot) => boolean): void => {
  if (memory.finishedLight && seenDark(memory.finishedLight)) {
    memory.finishedLight = undefined;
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

/** A spent place is never picked as work, so one place cannot be both. */
export const validLightMemory = (memory: LightMemory): boolean =>
  (memory.finishedLight === undefined || validLightSpot(memory.finishedLight)) &&
  (memory.activeLight === undefined ||
    (validLightSpot(memory.activeLight) && !isSpentLight(memory, memory.activeLight.pos)));
