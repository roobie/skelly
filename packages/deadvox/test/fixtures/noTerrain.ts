// The terrain source of a pour fixture that stands beside no liquid.

import type { TerrainFillSource } from '@skelly/engine/internal/game/pourJobs.ts';

export const noTerrain: TerrainFillSource = { aim: () => undefined, refusal: () => undefined };
