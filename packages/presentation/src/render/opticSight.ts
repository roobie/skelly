import type { OpticLensFrame } from '@skelly/engine/pose';
import { MAX_RETICLE_PRIMITIVES, reticleScale } from '@skelly/thing-core/reticle';
import { type Texture, Vector2 } from 'three';

export interface OpticLensTuning {
  readonly rimSoftness: number;
  readonly reticleAntiAliasWidth: number;
}

/** Where the lens shows through the optic; the lens pass and the output pass share these uniform objects. */
export const opticApertureUniforms = (tuning: OpticLensTuning) => ({
  uLensCenter: { value: new Vector2(0.5, 0.5) },
  uLensRadius: { value: new Vector2(0.25, 0.4) },
  uLensShape: { value: new Vector2() },
  uRimSoftness: { value: tuning.rimSoftness },
  uHousingTexture: { value: null as Texture | null },
  uHousingActive: { value: 0 },
});

export type OpticApertureUniforms = ReturnType<typeof opticApertureUniforms>;

export const OPTIC_APERTURE_GLSL = `
uniform vec2 uLensCenter;
uniform vec2 uLensRadius;
uniform vec2 uLensShape;
uniform float uRimSoftness;
uniform sampler2D uHousingTexture;
uniform float uHousingActive;

float opticAperture(vec2 uv) {
  vec2 local = (uv - uLensCenter) / uLensRadius;
  vec2 profile = abs(local) / vec2(uLensShape.x, 1.0);
  float radius = pow(pow(profile.x, uLensShape.y) + pow(profile.y, uLensShape.y), 1.0 / uLensShape.y);
  float housing = texture2D(uHousingTexture, uv).r * uHousingActive;
  return (1.0 - smoothstep(1.0 - uRimSoftness, 1.0, radius)) * (1.0 - housing);
}
`;

export const setOpticApertureUniforms = (
  uniforms: OpticApertureUniforms,
  frame: OpticLensFrame,
  housing: Texture | null,
): void => {
  uniforms.uLensCenter.value.set(...frame.center);
  uniforms.uLensRadius.value.set(...frame.radius);
  uniforms.uLensShape.value.set(frame.aperture.aspectRatio, frame.aperture.exponent);
  uniforms.uHousingTexture.value = housing;
};

/** The reticle's marks; each call owns its buffers, since three's uniform clone would share typed arrays. */
export const opticReticleUniforms = (tuning: OpticLensTuning) => ({
  uReticleCenter: { value: new Vector2(0.5, 0.5) },
  uReticleAntiAliasWidth: { value: tuning.reticleAntiAliasWidth },
  uReticleTexel: { value: new Vector2(1, 1) },
  uReticleCount: { value: 0 },
  uReticleScale: { value: 1 },
  uReticleGeometry: { value: new Float32Array(MAX_RETICLE_PRIMITIVES * 4) },
  uReticleStyle: { value: new Float32Array(MAX_RETICLE_PRIMITIVES * 3) },
  uReticleColor: { value: new Float32Array(MAX_RETICLE_PRIMITIVES * 3) },
});

export type OpticReticleUniforms = ReturnType<typeof opticReticleUniforms>;

/**
 * Needs `OPTIC_APERTURE_GLSL` and `vUv`. The edge width comes from the target's texel rather than `fwidth`, which a
 * GLSL ES 1.00 output shader cannot use under WebGL 2.
 */
export const OPTIC_RETICLE_GLSL = `
uniform vec2 uReticleCenter;
uniform float uReticleAntiAliasWidth;
uniform vec2 uReticleTexel;
uniform int uReticleCount;
uniform float uReticleScale;
uniform vec4 uReticleGeometry[${MAX_RETICLE_PRIMITIVES}];
uniform vec3 uReticleStyle[${MAX_RETICLE_PRIMITIVES}];
uniform vec3 uReticleColor[${MAX_RETICLE_PRIMITIVES}];

vec3 opticReticle(vec3 color) {
  if (uReticleCount == 0) {
    return color;
  }
  float aperture = opticAperture(vUv);
  if (aperture <= 0.0) {
    return color;
  }
  vec2 p = (vUv - uReticleCenter) / uLensRadius / uReticleScale;
  float aa = max(length(uReticleTexel / uLensRadius) / uReticleScale * uReticleAntiAliasWidth, 0.0001);
  for (int i = 0; i < ${MAX_RETICLE_PRIMITIVES}; i++) {
    if (i >= uReticleCount) break;
    vec4 g = uReticleGeometry[i];
    vec3 s = uReticleStyle[i];
    float distance;
    if (s.x < 0.5) {
      distance = length(p - g.xy) - s.y;
    } else if (s.x < 1.5) {
      distance = abs(length(p - g.xy) - s.y) - s.z * 0.5;
    } else {
      vec2 segment = g.zw - g.xy;
      float t = clamp(dot(p - g.xy, segment) / dot(segment, segment), 0.0, 1.0);
      distance = length(p - g.xy - t * segment) - s.z * 0.5;
    }
    float mark = (1.0 - smoothstep(-aa, aa, distance)) * aperture;
    color = mix(color, uReticleColor[i], mark);
  }
  return color;
}
`;

/** Packs the frame's reticle, if any, for a target `size` pixels wide and high; no frame draws none. */
export const setOpticReticleUniforms = (
  uniforms: OpticReticleUniforms,
  frame: OpticLensFrame | undefined,
  size: Vector2,
): void => {
  const reticle = frame?.reticle;
  uniforms.uReticleCount.value = reticle?.primitives.length ?? 0;
  if (!frame) {
    return;
  }
  uniforms.uReticleCenter.value.set(...frame.reticleCenter);
  uniforms.uReticleTexel.value.set(1 / size.x, 1 / size.y);
  uniforms.uReticleScale.value = reticle ? reticleScale(reticle, frame.magnification) : 1;
  if (!reticle) {
    return;
  }
  const geometry = uniforms.uReticleGeometry.value;
  const style = uniforms.uReticleStyle.value;
  reticle.primitives.forEach((primitive, index) => {
    const g = index * 4;
    const s = index * 3;
    if (primitive.kind === 'line') {
      geometry[g] = primitive.from[0];
      geometry[g + 1] = primitive.from[1];
      geometry[g + 2] = primitive.to[0];
      geometry[g + 3] = primitive.to[1];
      style[s] = 2;
      style[s + 1] = 0;
      style[s + 2] = primitive.width;
    } else {
      geometry[g] = primitive.center[0];
      geometry[g + 1] = primitive.center[1];
      geometry[g + 2] = 0;
      geometry[g + 3] = 0;
      style[s] = primitive.kind === 'dot' ? 0 : 1;
      style[s + 1] = primitive.radius;
      style[s + 2] = primitive.kind === 'ring' ? primitive.width : 0;
    }
    uniforms.uReticleColor.value.set(primitive.color, s);
  });
};
