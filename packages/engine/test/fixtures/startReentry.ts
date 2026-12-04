import type { ReentryDef } from '../../src/content.ts';

/** An empty reentry baseline for fixture starts whose tests never admit a new character. */
export const FIXTURE_START_REENTRY: ReentryDef = {
  id: 'fixture_reentry',
  kit: [],
  wounds: [],
  skills: {},
  recipes: [],
  abilities: [],
  pools: [],
  blockedSpawnRadiusMetres: 5,
  spawnAttemptsPerFrame: 3,
};
