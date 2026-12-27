// A vehicle part's surface marks: one field through the part's own geometry, revealed further as its condition
// falls and drawn over whatever paint covers it.

import type { Registry } from '@skelly/engine/content';
import { BufferAttribute, type BufferGeometry, Color, type Material, Matrix4, Mesh, type Object3D } from 'three';
import type { PartMarks } from './itemLook.ts';
import { materialPatch, replaceHook } from './materialPatches.ts';

export type SurfaceRecipe = NonNullable<NonNullable<ReturnType<Registry['itemWear']['get']>>['recipes']>[string];

/** Per vertex, in bytes: the part's two offsets, how far its marks show, and the height in its model. */
export const WEAR_ATTRIBUTE = 'wearField';

/** A material's recipe, in its user data, which every paint, coat and sky copy carries with it. */
const RECIPE = 'partWear';

export const markSurface = (material: Material, recipe: SurfaceRecipe): void => {
  material.userData[RECIPE] = recipe;
};

/** A loaded file's own extras land in the user data too, so a material is loaded without a recipe. */
export const forgetSurface = (material: Material): void => {
  delete material.userData[RECIPE];
};

export const isMarkedSurface = (material: Material): boolean => material.userData[RECIPE] !== undefined;

/** A recipe for a stand-in that only has to compile the marked program, whatever its numbers. */
const BLANK = { color: '#000000', mix: 0 };
export const STAND_IN_RECIPE: SurfaceRecipe = {
  chipMetres: 1,
  patchMetres: 1,
  lowBias: 0,
  rim: BLANK,
  core: BLANK,
  floor: BLANK,
  roughness: 0,
  metalness: 0,
  coat: 0,
};

/** The height of a point in a model, from zero at its foot to one at its top, from a vertex's own coordinates. */
type HeightRow = readonly [x: number, y: number, z: number, constant: number];
/** A mesh's row, in its user data: two meshes may draw one geometry at two heights, and every clone keeps its own. */
const HEIGHT = 'wearHeight';

/** Records each mesh's height within the whole model, from the upright, unposed frame the model is loaded in. */
export const frameWearHeight = (root: Object3D): void => {
  root.updateMatrixWorld(true);
  const toRoot = root.matrixWorld.clone().invert();
  const placed: { mesh: Mesh; matrix: Matrix4 }[] = [];
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  root.traverse((object) => {
    if (!(object instanceof Mesh)) {
      return;
    }
    const geometry: BufferGeometry = object.geometry;
    const matrix = new Matrix4().multiplyMatrices(toRoot, object.matrixWorld);
    geometry.computeBoundingBox();
    const box = geometry.boundingBox!.clone().applyMatrix4(matrix);
    low = Math.min(low, box.min.y);
    high = Math.max(high, box.max.y);
    placed.push({ mesh: object, matrix });
  });
  for (const { mesh, matrix } of placed) {
    const e = matrix.elements;
    const span = high - low;
    mesh.userData[HEIGHT] = (
      span > 0 ? [e[1]! / span, e[5]! / span, e[9]! / span, (e[13]! - low) / span] : [0, 0, 0, 0.5]
    ) satisfies HeightRow;
  }
};

const ownHeight = (geometry: BufferGeometry): HeightRow => {
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox!;
  const span = max.y - min.y;
  return span > 0 ? [0, 1 / span, 0, -min.y / span] : [0, 0, 0, 0.5];
};

/** A private copy of `mesh`'s geometry carrying one part's field: the library's buffers are never written. */
export const withWearField = (mesh: Mesh, marks: PartMarks, strength: number): BufferGeometry => {
  const geometry: BufferGeometry = mesh.geometry;
  const position = geometry.getAttribute('position');
  const [x, y, z, constant] = (mesh.userData[HEIGHT] as HeightRow | undefined) ?? ownHeight(geometry);
  const field = new Uint8Array(position.count * 4);
  for (let vertex = 0; vertex < position.count; vertex += 1) {
    const height = x * position.getX(vertex) + y * position.getY(vertex) + z * position.getZ(vertex) + constant;
    field[vertex * 4] = marks.offsets[0];
    field[vertex * 4 + 1] = marks.offsets[1];
    field[vertex * 4 + 2] = strength;
    field[vertex * 4 + 3] = Math.round(Math.min(1, Math.max(0, height)) * 255);
  }
  const copy = geometry.clone();
  copy.setAttribute(WEAR_ATTRIBUTE, new BufferAttribute(field, 4, true));
  return copy;
};

const VARYINGS = /* glsl */ `
varying vec4 vWearField;
varying vec3 vWearPosition;
varying vec3 vWearNormal;
`;

// The vertex as the file places it, before any grounding, grip, mirroring or pose, so the marks turn with the part.
const VERTEX = /* glsl */ `
vWearField = ${WEAR_ATTRIBUTE};
vWearPosition = position;
vWearNormal = normal;
`;

const FRAGMENT_HEAD = /* glsl */ `
#define PART_WEAR
${VARYINGS}
uniform vec4 wearRecipe[5];
#define wearRim wearRecipe[0]
#define wearCore wearRecipe[1]
#define wearFloor wearRecipe[2]
#define wearChip wearRecipe[3].x
#define wearPatch wearRecipe[3].y
#define wearLowBias wearRecipe[3].z
#define wearRoughness wearRecipe[3].w
#define wearMetalness wearRecipe[4].x
#define wearCoat wearRecipe[4].y
float partWearCoat = 0.0;
float wearHash(ivec3 cell) {
  uvec3 q = uvec3(cell) * uvec3(1597334673u, 3812015801u, 2798796415u);
  uint h = (q.x ^ q.y ^ q.z) * 1597334673u;
  h ^= h >> 16u;
  return float(h >> 8u) / 16777216.0;
}
float wearNoise(vec3 p) {
  ivec3 i = ivec3(floor(p));
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(wearHash(i), wearHash(i + ivec3(1, 0, 0)), f.x), mix(wearHash(i + ivec3(0, 1, 0)), wearHash(i + ivec3(1, 1, 0)), f.x), f.y),
    mix(mix(wearHash(i + ivec3(0, 0, 1)), wearHash(i + ivec3(1, 0, 1)), f.x), mix(wearHash(i + ivec3(0, 1, 1)), wearHash(i + ivec3(1, 1, 1)), f.x), f.y),
    f.z);
}
`;

/** The step, in model metres, that the marks' edges follow: half the models' coarse grid. */
const STEP = 1 / 64;

// A score fixed to each place on the part: the strength only moves the two thresholds it is read against, so damage
// spreads one pattern and repair draws it back.
const SURFACE = /* glsl */ `
if (vWearField.z > 0.0) {
  float strength = vWearField.z;
  // Read from just inside the surface, so a face that lies on a step boundary does not flicker between steps.
  vec3 wearAt = (floor((vWearPosition - normalize(vWearNormal) * ${STEP / 2}) / ${STEP}) + 0.5) * ${STEP};
  vec2 offsets = floor(vWearField.xy * 255.0 + 0.5);
  vec3 seed = vec3(offsets.x * 17.0 + offsets.y * 3.0, offsets.y * 13.0, offsets.x * 7.0 + offsets.y * 29.0);
  // Chips finer than a pixel would shimmer, so they give way to their mean.
  float wearFine = 1.0 - smoothstep(0.6, 1.6, length(fwidth(vWearPosition)) / wearChip);
  float broad = wearNoise(wearAt / (wearPatch * vec3(1.4, 0.8, 1.4)) + seed);
  float chips = mix(0.5, wearNoise(wearAt / wearChip + seed.zxy), wearFine);
  float score = broad * 0.76 + chips * 0.24 + wearLowBias * 0.16 * (0.5 - vWearField.w);
  float edge = mix(0.86, 0.5, strength);
  float rim = step(edge, score) * wearRim.a;
  float core = step(edge + 0.07, score) * wearCore.a;
  // Every step of strength rubs and dulls a little, unevenly, even where no chip falls.
  float rub = wearFloor.a * strength * (0.25 + 1.5 * smoothstep(0.35, 0.7, broad));
  vec3 wearShade = vec3(1.0);
  #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
    wearShade = vColor.rgb;
  #endif
  diffuseColor.rgb = mix(diffuseColor.rgb, wearFloor.rgb * wearShade, rub);
  diffuseColor.rgb = mix(diffuseColor.rgb, wearRim.rgb * wearShade, rim);
  diffuseColor.rgb = mix(diffuseColor.rgb, wearCore.rgb * wearShade, core);
  float mask = max(rub, max(rim, core));
  roughnessFactor = mix(roughnessFactor, 1.0, wearRoughness * mask);
  metalnessFactor *= 1.0 - wearMetalness * mask;
  partWearCoat = wearCoat * mask;
}
`;

const VERTEX_HOOK = '#include <begin_vertex>';
const SURFACE_HOOK = '#include <emissivemap_fragment>';

const pigment = ({ color, mix }: SurfaceRecipe['rim']): number[] => [...new Color(color).toArray(), mix];

/**
 * A recipe's numbers in one uniform array, because three sends each of a material's uniforms in a GL call of its own
 * at every change of material, and a yard of parts changes material hundreds of times a frame.
 */
const packed = (recipe: SurfaceRecipe): Float32Array =>
  Float32Array.of(
    ...pigment(recipe.rim),
    ...pigment(recipe.core),
    ...pigment(recipe.floor),
    recipe.chipMetres,
    recipe.patchMetres,
    recipe.lowBias,
    recipe.roughness,
    recipe.metalness,
    recipe.coat,
    0,
    0,
  );

/** One program for every recipe, whose numbers are uniforms. */
export const partWear = materialPatch({
  applies: isMarkedSurface,
  key: () => 'part-wear',
  compile: (shader, _renderer, material) => {
    const recipe = material.userData[RECIPE] as SurfaceRecipe | undefined;
    if (recipe === undefined) {
      return;
    }
    shader.uniforms.wearRecipe = { value: packed(recipe) };
    shader.vertexShader = replaceHook(
      `attribute vec4 ${WEAR_ATTRIBUTE};\n${VARYINGS}${shader.vertexShader}`,
      VERTEX_HOOK,
      `${VERTEX_HOOK}\n${VERTEX}`,
    );
    shader.fragmentShader = replaceHook(
      `${FRAGMENT_HEAD}${shader.fragmentShader}`,
      SURFACE_HOOK,
      `${SURFACE_HOOK}\n${SURFACE}`,
    );
  },
});
