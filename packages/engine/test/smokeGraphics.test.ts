import { describe, expect, it } from 'vitest';
import graphics from '../../mods/skelly.graphics/graphics.json' with { type: 'json' };
import { validateContent } from '../src/core/content.ts';
import { SMOKE_RESOURCE_LIMITS } from '../src/core/schema/graphics.ts';

describe('smoke graphics admission', () => {
  it('refuses unsafe allocations and combined generation work before load', () => {
    const row = graphics.graphics[0]!;
    const { smoke } = row;
    const issues = (candidate: typeof smoke) =>
      validateContent({ source: 'smoke-graphics-fixture.json', data: { graphics: [{ ...row, smoke: candidate }] } });
    expect(issues(smoke)).toEqual([]);
    const unreasonable = Number.MAX_SAFE_INTEGER;
    const invalid = [
      { ...smoke, timingSamples: unreasonable },
      ...(['frameCount', 'frameSize', 'octaves'] as const).map((key) => ({
        ...smoke,
        frames: { ...smoke.frames, [key]: unreasonable },
      })),
      ...(['maxSprites', 'maxPerCell'] as const).map((key) => ({
        ...smoke,
        billboards: { ...smoke.billboards, [key]: unreasonable },
      })),
    ];
    const limits = SMOKE_RESOURCE_LIMITS;
    const frameSize = Math.floor(Math.sqrt(limits.generationSamples / (limits.frameCount * limits.octaves))) + 1;
    expect(frameSize).toBeLessThanOrEqual(limits.frameSize);
    const frames = { ...smoke.frames, frameCount: limits.frameCount, frameSize, octaves: 1 };
    expect(issues({ ...smoke, frames })).toEqual([]);
    invalid.push({ ...smoke, frames: { ...frames, octaves: limits.octaves } });
    for (const candidate of invalid) {
      expect(issues(candidate).some((issue) => issue.path.startsWith('graphics[0].smoke'))).toBe(true);
    }
  });
});
