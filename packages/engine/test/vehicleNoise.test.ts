import { describe, expect, it } from 'vitest';
import type { Registry } from '../src/core/content.ts';
import { IDLE_EFFORT, type VehicleInstance } from '../src/core/vehicleInstances.ts';
import { engineRadiusMetres, runsOpen } from '../src/core/vehicleNoise.ts';

const loudness = { radiusMetres: 10, revRise: 1, loadRise: 1 };
const registry = {
  items: new Map([
    [
      'silenced',
      {
        vehicle: {
          engine: {
            needs: { silence: [{ key: 'downpipe' }, { key: 'silencer' }] },
            noise: { ...loudness, silencedScale: 0.5 },
          },
        },
      },
    ],
    ['unmodelled', { vehicle: { engine: { noise: loudness } } }],
    ['pipe', {}],
  ]),
} as unknown as Registry;

/** A build of the engine `engine` with an exhaust place each way, of which the `fitted` ones are filled. */
const build = (engine: string, fitted: readonly string[]): VehicleInstance =>
  ({
    sites: ['downpipe', 'silencer'].map((key) => ({ id: key, site: { key }, supportedBy: ['engine'] })),
    fittings: [{ id: 'engine', item: { type: engine } }, ...fitted.map((id) => ({ id, item: { type: 'pipe' } }))],
  }) as unknown as VehicleInstance;

const radius = (vehicle: VehicleInstance) => engineRadiusMetres(registry, vehicle, IDLE_EFFORT);

describe("an engine's silencing", () => {
  it('is broken by an empty place ahead of the silencer, the silencer still on', () => {
    expect(runsOpen(registry, build('silenced', ['downpipe', 'silencer']))).toBe(false);
    expect(runsOpen(registry, build('silenced', ['silencer']))).toBe(true);
    expect(radius(build('silenced', ['silencer']))).toBe(loudness.radiusMetres);
  });

  it('is never broken where the exhaust is not modelled', () => {
    expect(runsOpen(registry, build('unmodelled', []))).toBe(false);
    expect(radius(build('unmodelled', []))).toBe(loudness.radiusMetres);
  });
});
