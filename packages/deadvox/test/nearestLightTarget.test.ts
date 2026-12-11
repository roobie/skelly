import type { SensedLightSource } from '@skelly/engine/internal/core/actorSense.ts';
import { visibleLightTarget } from '@skelly/engine/internal/core/agentPerception.ts';
import type { Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';

const base = baseRegistry().actors.get('shambler')!;
const source = (x: number, z = 0.5, over: Partial<SensedLightSource> = {}): SensedLightSource => ({
  pos: [x, 1, z],
  seenFrom: 100,
  heightMetres: 1,
  carried: false,
  sunlit: false,
  ...over,
});

it('chooses the exhaustive nearest visible light across ordering, ties, cones, blockers and range exclusions', () => {
  const near = source(3.5);
  const closer = source(3);
  const far = source(8.5);
  const tie = source(0.5, 3.5);
  const behind = source(-2.5);
  const outOfRange = source(2.5, 0.5, { seenFrom: 0 });
  const elevated = source(3.5, 0.5, { heightMetres: 3 });
  const wall = (x: number, _y: number, z: number) => x === 2 && z === 0;
  const body = source(3.5, 0.5, { body: { min: [2, 0, 0], max: [4, 8, 1] } });
  const layouts = [
    { sources: [near, far, closer], cone: 180 },
    { sources: [far, near, closer], cone: 180 },
    { sources: [near, tie, far], cone: 180 },
    { sources: [tie, near, far], cone: 180 },
    { sources: [behind, far, near], cone: 60 },
    { sources: [outOfRange, far, near], cone: 60 },
    { sources: [near, tie, far], cone: 180, blocked: true },
    { sources: [near, body, tie], cone: 180, blocked: true },
    { sources: [elevated, near, tie], cone: 180 },
    { sources: [near, far, closer], cone: 60, skipNear: true },
    { sources: [near, behind], cone: 60, blocked: true },
    { sources: [], cone: 180 },
  ];
  let visibleLayouts = 0;
  let hiddenLayouts = 0;
  for (const layout of layouts) {
    const view = {
      def: { ...base, agent: { ...base.agent!, sightCone: layout.cone, lightSightScale: 1 } },
      from: [0.5, 1, 0.5] as Vec3,
      facing: [1, 0, 0] as Vec3,
      dayPhase: 'night' as const,
      blockSize: 1,
      tuning: TEST_SENSE_TUNING,
      isOpaque: layout.blocked ? wall : () => false,
    };
    const skips = (pos: Vec3) => layout.skipNear === true && pos === near.pos;
    // Singleton queries cannot prune against another source: this is the exhaustive source-order choice.
    let expected: ReturnType<typeof visibleLightTarget>;
    let nearest = Number.POSITIVE_INFINITY;
    for (const light of layout.sources) {
      const visible = visibleLightTarget(view, [light], skips);
      if (!visible) {
        continue;
      }
      const distance = Math.hypot(light.pos[0] - view.from[0], light.pos[2] - view.from[2]) * view.blockSize;
      if (distance < nearest) {
        nearest = distance;
        expected = visible;
      }
    }
    expect(visibleLightTarget(view, layout.sources, skips), JSON.stringify(layout)).toEqual(expected);
    if (expected) {
      visibleLayouts += 1;
    } else {
      hiddenLayouts += 1;
    }
  }
  expect(visibleLayouts).toBeGreaterThan(0);
  expect(hiddenLayouts).toBeGreaterThan(0);
});
