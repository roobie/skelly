import { ShaderChunk } from 'three';
import { describe, expect, it } from 'vitest';
import { POINT_SLOT, rollPointLights, withPointSlotTerm } from '../src/render/pointLightLoop.ts';

describe('the rolled point-light loop', () => {
  it('refuses a three chunk whose point-light section differs from the one it owns', () => {
    const changed = ShaderChunk.lights_fragment_begin.replace('getPointLightInfo(', 'getPointLightInfoV2(');
    expect(() => rollPointLights(ShaderChunk.lights_fragment_begin)).not.toThrow();
    expect(() => rollPointLights(changed)).toThrow();
  });

  it("refuses a slot term that reads three's unrolled index", () => {
    expect(() => withPointSlotTerm('#include <lights_fragment_begin>', 'x[UNROLLED_LOOP_INDEX];')).toThrow(POINT_SLOT);
  });
});
