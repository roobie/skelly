import { scenarioCertificate } from '@skelly/engine/internal/core/scenarioCertificate.ts';
import { ScenarioCitySite } from '@skelly/engine/internal/core/scenarioCity.ts';
import { parkedBoxes } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { BLOCK_SIZE, makeScale } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';
import { authoredCityScenarios, defaultStartOf } from './fixtures/scenario.ts';

// Play doesn't prove the route before Go, so these tests stand in for that proof: the certificate's issues cover
// every entrance, crossing, resource and the lab terminal. See `packages/deadvox/DESIGN.md`, "Gauntlet".
const { registry } = startupContent();
const scale = makeScale(BLOCK_SIZE);
const gauntlets = authoredCityScenarios(registry);
if (gauntlets.length === 0) {
  throw new Error('No bundled gauntlet to certify');
}
// Seed 1 is the launcher's default; 73 is the seed the city plan tests build.
const FIXED_SEEDS = [1, 73];
const SWEEP_SEEDS = Array.from({ length: 24 }, (_, index) => 1000 + index * 7919);

const issuesOf = (seed: number) =>
  gauntlets.flatMap((scenario) =>
    scenarioCertificate(
      new ScenarioCitySite({ seed, registry, scale, scenario, start: defaultStartOf(registry, scenario) }),
    ).issues.map(([path, message]) => `${scenario.id} seed ${seed} ${path}: ${message}`),
  );

describe('gauntlet route certificate', () => {
  it.each(FIXED_SEEDS)('certifies every bundled gauntlet finishable at seed %i', (seed) => {
    expect(issuesOf(seed)).toEqual([]);
  });

  // A certificate passes a street whose cars its space does not hold, so this holds the space to the cars.
  it.each(gauntlets.map((scenario) => [scenario.id, scenario] as const))(
    "%s's route space is blocked where each of its vehicles stands",
    (_id, scenario) => {
      const site = new ScenarioCitySite({
        seed: FIXED_SEEDS[0]!,
        registry,
        scale,
        scenario,
        start: defaultStartOf(registry, scenario),
      });
      const { space } = scenarioCertificate(site, ['vehicles']);
      expect(site.vehicles).not.toEqual([]);
      const clear = site.vehicles.filter(
        (vehicle) =>
          !parkedBoxes(registry, vehicle).some(({ min, max }) =>
            space.blocked(
              ...(min.map((value, axis) => Math.floor((value + max[axis]!) / 2 / BLOCK_SIZE)) as [
                number,
                number,
                number,
              ]),
            ),
          ),
      );
      expect(clear.map(({ placementKey }) => placementKey)).toEqual([]);
    },
  );

  it('certifies every bundled gauntlet finishable across a seed sweep', () => {
    expect(SWEEP_SEEDS.flatMap(issuesOf)).toEqual([]);
  });
});
