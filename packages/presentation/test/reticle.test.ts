import { type Reticle, ReticleSchema, reticleScale } from '@skelly/thing-core/reticle';
import { safeParse } from 'valibot';
import { describe, expect, it } from 'vitest';
import { opticLensPass, setOpticLensUniforms } from '../src/render/opticLens.ts';

const opticLens = { rimSoftness: 0.04, reticleAntiAliasWidth: 0.5 };
const reticle: Reticle = {
  focalPlane: 'first',
  referenceMagnification: 8,
  primitives: [
    { kind: 'dot', center: [0, 0], radius: 0.02, color: [1, 0, 0] },
    { kind: 'ring', center: [0, 0], radius: 0.3, width: 0.01, color: [1, 0, 0] },
    { kind: 'line', from: [-0.5, 0], to: [0.5, 0], width: 0.01, color: [0, 0, 0] },
  ],
};

describe('reticle boundary', () => {
  it('rejects marks crossing the reference lens, degenerate lines and empty pictures', () => {
    expect(safeParse(ReticleSchema, reticle).success).toBe(true);
    for (const primitive of reticle.primitives) {
      const outside = primitive.kind === 'line' ? { ...primitive, to: [1, 0] } : { ...primitive, center: [1, 0] };
      expect(safeParse(ReticleSchema, { ...reticle, primitives: [outside] }).success).toBe(false);
    }
    expect(
      safeParse(ReticleSchema, { ...reticle, primitives: [{ ...reticle.primitives[2], from: [0, 0], to: [0, 0] }] })
        .success,
    ).toBe(false);
    expect(safeParse(ReticleSchema, { ...reticle, primitives: [] }).success).toBe(false);
  });

  it('scales first-plane shader marks with power but keeps second-plane screen size fixed', () => {
    const pass = opticLensPass(opticLens);
    const frame = {
      center: [0.5, 0.5] as const,
      reticleCenter: [0.5, 0.5] as const,
      radius: [0.2, 0.2] as const,
      worldAtUnity: true,
      magnifying: true,
      aperture: { aspectRatio: 1, exponent: 2 },
    };
    const low = 2;
    const high = 6;
    for (const focalPlane of ['first', 'second'] as const) {
      const scales = [low, high].map((magnification) => {
        setOpticLensUniforms(pass, { ...frame, magnification, reticle: { ...reticle, focalPlane } });
        return pass.uniforms.uReticleScale!.value;
      });
      expect(scales[1] / scales[0]).toBe(focalPlane === 'first' ? high / low : 1);
    }
    pass.dispose();
  });

  it('owns reticle buffers per pass despite three sharing typed arrays when cloning uniforms', () => {
    const first = opticLensPass(opticLens);
    const second = opticLensPass(opticLens);
    for (const name of ['uReticleGeometry', 'uReticleStyle', 'uReticleColor']) {
      expect(first.uniforms[name]!.value).not.toBe(second.uniforms[name]!.value);
    }
    first.dispose();
    second.dispose();
  });

  it('packs every primitive and clears the previous sight picture when no reticle is active', () => {
    const pass = opticLensPass(opticLens);
    const frame = {
      center: [0.5, 0.5] as const,
      reticleCenter: [0.5, 0.5] as const,
      radius: [0.2, 0.2] as const,
      magnification: 4,
      worldAtUnity: true,
      magnifying: true,
      aperture: { aspectRatio: 1.3, exponent: 6 },
    };
    setOpticLensUniforms(pass, { ...frame, reticle });
    expect(pass.uniforms.uLensShape!.value.toArray()).toEqual([frame.aperture.aspectRatio, frame.aperture.exponent]);
    expect(pass.uniforms.uReticleCount!.value).toBe(reticle.primitives.length);
    expect(pass.uniforms.uReticleScale!.value).toBe(reticleScale(reticle, frame.magnification));
    const buffers = ['uReticleGeometry', 'uReticleStyle', 'uReticleColor'].map((name) => pass.uniforms[name]!.value);
    for (const [index, primitive] of reticle.primitives.entries()) {
      expect(Array.from(pass.uniforms.uReticleColor!.value.slice(index * 3, index * 3 + 3))).toEqual(
        primitive.color.map(Math.fround),
      );
      const geometry = Array.from(pass.uniforms.uReticleGeometry!.value.slice(index * 4, index * 4 + 4));
      const style = Array.from(pass.uniforms.uReticleStyle!.value.slice(index * 3, index * 3 + 3));
      if (primitive.kind === 'line') {
        expect(geometry).toEqual([...primitive.from, ...primitive.to].map(Math.fround));
        expect(style).toEqual([2, 0, primitive.width].map(Math.fround));
      } else {
        expect(geometry).toEqual([...primitive.center, 0, 0].map(Math.fround));
        expect(style).toEqual(
          [primitive.kind === 'dot' ? 0 : 1, primitive.radius, primitive.kind === 'ring' ? primitive.width : 0].map(
            Math.fround,
          ),
        );
      }
    }
    setOpticLensUniforms(pass, frame);
    expect(pass.uniforms.uReticleCount!.value).toBe(0);
    for (const [index, name] of ['uReticleGeometry', 'uReticleStyle', 'uReticleColor'].entries()) {
      expect(pass.uniforms[name]!.value).toBe(buffers[index]);
    }
    pass.dispose();
  });
});
