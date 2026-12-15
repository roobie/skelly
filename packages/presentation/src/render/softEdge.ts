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

float cellHash(vec3 c) {
  c = mod(c, 4096.0);
  return fract(sin(dot(c, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
}

// The brightness of a block that no pattern shades, by the cell it occupies.
float cellShade(vec3 cell) {
  return 0.94 + 0.12 * cellHash(floor(cell + 1e-3));
}

// What a surface class looks like at a point: the colour patterns draw themselves, any other ground is its colour
// under its pattern's shade, or its cell's, as an ordinary block of it would be. \`cell\` is the one the class is drawn
// from, so a plain ground frays in with the brightness its own faces show.
vec3 blendClassColour(int cls, vec3 cell, vec2 uv, float fw, vec2 fwv, float worldY, float seed, float ao) {
  float pat = uBlendPattern[cls];
  if (pat == PAT_ROCK) return rockColor(uv, fw, worldY, 0.0, ao) * ao;
  if (pat == PAT_SCREE) return screeColor(uv, fw) * ao;
  if (pat == PAT_HEATHER) return heatherColor(uv, fw) * ao;
  float shade = pat > 0.5 ? patternShade(pat, uv, fw, fwv, seed) : cellShade(cell);
  return paletteColour(uBlendColor[cls]) * ao * shade;
}

// A border face's colour with its neighbours' grounds frayed into it. The point's ground is worked out from the classes
// around it and their distances to the point, which both faces of a border and every face of a junction read alike, and
// the classes fold in from lowest to highest, each drawn over the ones before it where the world-anchored wander of the
// line pushes it past their distance gap. Which face asks therefore never changes the answer, so no seam is left: a
// class is drawn from the nearest cell of it, the face's own cell for its own class, and \`ownCell\` is that cell.
vec3 softEdgeColour(vec3 own, vec4 packedClasses, vec3 world, vec3 ownCell, vec2 uv, float fw, vec2 fwv, float seed, vec3 vertexColor, float blockSize) {
  ivec4 b = ivec4(packedClasses + 0.5);
  int bits = b.x | (b.y << 8) | (b.z << 16) | (b.w << 24);
  int ownClass = bits & ${SLOTS - 1};
  vec2 lo = fract(world.xz / blockSize) * blockSize;
  vec2 hi = vec2(blockSize) - lo;
  float wander = clamp((fbm(world.xz / 0.45 + vec2(11.0, 3.0), 2) - 0.5) * 3.0, -1.0, 1.0);
  wander += (vnoise(world.xz / 0.09) - 0.5) * 0.7 * rangeFade(fw, 0.09);
  float soft = max(fw, 0.015);
  float distanceTo[${SLOTS}];
  vec2 nearest[${SLOTS}];
  for (int c = 0; c < ${SLOTS}; c++) {
    distanceTo[c] = 1e9;
    nearest[c] = vec2(0.0);
  }
  distanceTo[ownClass] = 0.0;
  for (int i = 0; i < ${BLEND_NEIGHBOURS.length}; i++) {
    int cls = (bits >> (${BLEND_CLASS_BITS} * (i + 1))) & ${SLOTS - 1};
    if (cls == 0) continue;
    vec2 toward = BLEND_STEP[i];
    vec2 gap = vec2(toward.x < 0.0 ? lo.x : (toward.x > 0.0 ? hi.x : 0.0), toward.y < 0.0 ? lo.y : (toward.y > 0.0 ? hi.y : 0.0));
    float d = (toward.x != 0.0 && toward.y != 0.0) ? length(gap) : max(gap.x, gap.y);
    if (d < distanceTo[cls]) {
      distanceTo[cls] = d;
      nearest[cls] = toward;
    }
  }
  vec3 ownBase = paletteColour(uBlendColor[ownClass]);
  float ao = clamp((vertexColor.r + vertexColor.g + vertexColor.b) / max(ownBase.r + ownBase.g + ownBase.b, 1e-4), 0.0, 1.0);
  vec3 acc = own;
  float accDistance = 0.0;
  bool first = true;
  for (int c = 1; c < ${SLOTS}; c++) {
    if (distanceTo[c] > 1e8) continue;
    vec3 colour = c == ownClass ? own : blendClassColour(c, ownCell + vec3(nearest[c].x, 0.0, nearest[c].y), uv, fw, fwv, world.y, seed, ao);
    if (first) {
      acc = colour;
      accDistance = distanceTo[c];
      first = false;
      continue;
    }
    float t = clamp((wander * ${FRINGE_METRES.toFixed(3)} - (distanceTo[c] - accDistance)) / soft + 0.5, 0.0, 1.0);
    acc = mix(acc, colour, t);
    accDistance = mix(accDistance, distanceTo[c], t);
  }
  return acc;
}
`;
