import { createAuthoredGround } from '@skelly/engine/internal/core/authoredTerrainEvaluator.ts';
import { createBaselineCover } from '@skelly/engine/internal/core/baselineCover.ts';
import { layoutGround, layoutPieces } from '@skelly/engine/internal/core/siteGround.ts';
import { siteGenerationOf } from '@skelly/engine/internal/core/sitePalette.ts';
import { expect, it } from 'vitest';
import { vehicleTrackRegistry } from './vehicleTestSupport.ts';

it('keeps the vehicle track treeless even when meadow and open ground grow trees', () => {
  const registry = vehicleTrackRegistry();
  const layout = registry.layouts.get('vehicleTrack')!;
  const vegetation = structuredClone(siteGenerationOf(registry).vegetation);
  vegetation.openDensity = 1;
  vegetation.regionProfiles.meadow = { density: 1, treeMix: ['young'] };
  vegetation.forestDensityField = { wavelengthMetres: 8, seedSalt: 0, floor: 1, gain: 0, ceiling: 1 };

  const ground = createAuthoredGround(layoutGround(registry, 0, layout, layoutPieces(registry, 0, layout)));
  const inputs = { ground, regions: layout.woodlands, vegetation };
  const control = createBaselineCover({ ...inputs, rules: undefined });
  const actual = createBaselineCover({ ...inputs, rules: layout.cover });
  const { x0, x1, z0, z1 } = layout.bounds;
  for (let x = x0 + 1; x < x1; x += 2) {
    for (let z = z0 + 1; z < z1; z += 2) {
      if (control.densityAt(x, z) > 0) {
        expect(actual.densityAt(x, z)).toBe(0);
        return;
      }
    }
  }
  throw new Error('No open ground could grow trees without the track’s cover');
});
