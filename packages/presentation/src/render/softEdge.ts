// The fragment side of soft borders between natural ground surfaces: a border face arrives with the classes of the cells
// around it (`packages/engine/src/core/softEdge.ts`), and within a fringe of its cell the shader draws the neighbouring
// surface, so the line between two grounds frays instead of following the block grid. Spliced after the colour
// patterns, whose functions it draws a neighbour with.

import { BLEND_CLASS_BITS, BLEND_NEIGHBOURS, type BlendLook } from '@skelly/engine/mesh';

/** Slots of the class tables: class 0 is "none", so the classes index them directly. */
const SLOTS = 1 << BLEND_CLASS_BITS;

/** How far, in metres, a border may wander into its own cell; below half a block, so a fringe stays in the cell. */
const FRINGE_METRES = 0.2;

/** The shader uniforms that carry the surface classes' looks, named as `SOFT_EDGE_GLSL` declares them. */
export const softEdgeUniforms = (looks: readonly BlendLook[]): Record<string, { value: unknown }> => {
  const pattern = new Float32Array(SLOTS);
  const color = new Float32Array(SLOTS * 3);
  looks.forEach((look, index) => {
    pattern[index + 1] = look.pattern;
    for (const channel of [0, 1, 2]) {
      color[3 * (index + 1) + channel] = Number.parseInt(look.color.slice(2 * channel + 1, 2 * channel + 3), 16) / 255;
    }
  });
  return { uBlendPattern: { value: pattern }, uBlendColor: { value: color } };
};

const STEPS = BLEND_NEIGHBOURS.map(([x, z]) => `vec2(${x}.0, ${z}.0)`).join(', ');

export const SOFT_EDGE_GLSL = `
uniform float uBlendPattern[${SLOTS}];
uniform vec3 uBlendColor[${SLOTS}];

const vec2 BLEND_STEP[${BLEND_NEIGHBOURS.length}] = vec2[${BLEND_NEIGHBOURS.length}](${STEPS});

// What a surface class looks like at a point: the colour patterns draw themselves, any other ground is its colour
// under its pattern's shade, as an ordinary block of it would be.
vec3 blendClassColour(int cls, vec2 uv, float fw, vec2 fwv, float worldY, float seed, float ao) {
  float pat = uBlendPattern[cls];
  if (pat == PAT_ROCK) return rockColor(uv, fw, worldY, 0.0, ao) * ao;
  if (pat == PAT_SCREE) return screeColor(uv, fw) * ao;
  if (pat == PAT_HEATHER) return heatherColor(uv, fw) * ao;
  float shade = pat > 0.5 ? patternShade(pat, uv, fw, fwv, seed) : 1.0;
  return paletteColour(uBlendColor[cls]) * ao * shade;
}

// A border face's colour with its neighbours' grounds frayed into it. Both faces of a border compute the same wandering
// line from world-anchored noise, each drawing the other's ground on its own side of it, so the two sides meet without
// a seam; the lower class takes the positive side so they agree on which way the line has wandered.
vec3 softEdgeColour(vec3 own, vec4 packedClasses, vec3 world, vec2 uv, float fw, vec2 fwv, float seed, vec3 vertexColor, float blockSize) {
  ivec4 b = ivec4(packedClasses + 0.5);
  int bits = b.x | (b.y << 8) | (b.z << 16) | (b.w << 24);
  int ownClass = bits & ${SLOTS - 1};
  vec2 lo = fract(world.xz / blockSize) * blockSize;
  vec2 hi = vec2(blockSize) - lo;
  float wander = clamp((fbm(world.xz / 0.45 + vec2(11.0, 3.0), 2) - 0.5) * 3.0, -1.0, 1.0);
  wander += (vnoise(world.xz / 0.09) - 0.5) * 0.7 * rangeFade(fw, 0.09);
  float soft = max(fw, 0.015);
  float best = 0.0;
  int bestClass = 0;
  for (int i = 0; i < ${BLEND_NEIGHBOURS.length}; i++) {
    int cls = (bits >> (${BLEND_CLASS_BITS} * (i + 1))) & ${SLOTS - 1};
    if (cls == 0) continue;
    vec2 toward = BLEND_STEP[i];
    vec2 gap = vec2(toward.x < 0.0 ? lo.x : (toward.x > 0.0 ? hi.x : 0.0), toward.y < 0.0 ? lo.y : (toward.y > 0.0 ? hi.y : 0.0));
    float d = (toward.x != 0.0 && toward.y != 0.0) ? length(gap) : max(gap.x, gap.y);
    float side = ownClass < cls ? 1.0 : -1.0;
    float w = clamp((side * wander * ${FRINGE_METRES.toFixed(3)} - d) / soft + 0.5, 0.0, 1.0);
    if (w > best) {
      best = w;
      bestClass = cls;
    }
  }
  if (bestClass == 0) return own;
  vec3 ownBase = paletteColour(uBlendColor[ownClass]);
  float ao = clamp((vertexColor.r + vertexColor.g + vertexColor.b) / max(ownBase.r + ownBase.g + ownBase.b, 1e-4), 0.0, 1.0);
  return mix(own, blendClassColour(bestClass, uv, fw, fwv, world.y, seed, ao), best);
}
`;
