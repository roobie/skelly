import { packBlend } from '@skelly/engine/internal/core/softEdge.ts';
import { BLEND_NEIGHBOURS } from '@skelly/engine/mesh';
import { softEdgeUniforms } from '@skelly/presentation/internal/render/softEdge.ts';
import { SURFACE_PATTERN_GLSL } from '@skelly/presentation/internal/render/surfacePatterns.ts';
import { GLSL3, RawShaderMaterial, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget } from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const BLOCK = 0.5;
/** The proof owns its looks: four plain colours, none of whose patterns draw themselves. */
const LOOKS = [
  { pattern: 0, color: '#c04030' },
  { pattern: 0, color: '#30a050' },
  { pattern: 0, color: '#3050c0' },
  { pattern: 0, color: '#c0c030' },
];
const COLOURS = LOOKS.map(({ color }) => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16) / 255));
/** Two by two corners of cells by [z][x], naming each cell's class. */
const JUNCTIONS: Record<string, readonly (readonly number[])[]> = {
  'four classes': [
    [1, 2],
    [3, 4],
  ],
  'three classes': [
    [1, 2],
    [3, 3],
  ],
};
/** The cell pairs of a corner that share an edge, as (x, z) of each. */
const EDGES = [
  [0, 0, 1, 0],
  [0, 1, 1, 1],
  [0, 0, 0, 1],
  [1, 0, 1, 1],
] as const;
/** Where the corner stands in the world: at the origin, at a chunk seam, and far from both. */
const ORIGINS = [0, 8, 40.5];
const EDGE_POINTS = [0.06, 0.15, 0.3, 0.5, 0.7, 0.85, 0.94];
/** How far either side of the shared edge the faces are asked, and how many levels of an 8-bit channel they may differ by. */
const EPSILON = 2e-5;
const TOLERANCE = 4;

interface Face {
  readonly cls: number;
  readonly bytes: [number, number, number, number];
}

/** The face of the cell (x, z) of a junction, carrying its class and those of the cells around it that differ. */
const faceOf = (cells: readonly (readonly number[])[], x: number, z: number): Face => {
  const at = (cx: number, cz: number): number => cells[cz]?.[cx] ?? 0;
  const cls = at(x, z);
  const neighbours = BLEND_NEIGHBOURS.map(([dx, dz]) => (at(x + dx, z + dz) === cls ? 0 : at(x + dx, z + dz)));
  const packed = packBlend(cls, neighbours);
  return { cls, bytes: [packed & 0xff, (packed >> 8) & 0xff, (packed >> 16) & 0xff, (packed >> 24) & 0xff] };
};

/** The colour one 8-bit pixel of `softEdgeColour` takes for a face at a world point. */
const colourDrawer = (renderer: WebGLRenderer, target: WebGLRenderTarget, material: RawShaderMaterial) => {
  const quad = new FullScreenQuad(material);
  const pixel = new Uint8Array(4);
  const { uWord, uWorld, uOwn } = material.uniforms as Record<string, { value: Vector3 & Vector4 }>;
  return {
    draw: (face: Face, x: number, z: number): number[] => {
      uWord!.value.set(...face.bytes);
      uWorld!.value.set(x, 0, z);
      uOwn!.value.set(...(COLOURS[face.cls - 1] as [number, number, number]));
      renderer.setRenderTarget(target);
      quad.render(renderer);
      renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
      return [...pixel.subarray(0, 3)];
    },
    dispose: () => quad.dispose(),
  };
};

/** Where the two faces of a shared edge draw different colours along it, one line for each such point. */
const disagreements = (
  draw: (face: Face, x: number, z: number) => number[],
  cells: readonly (readonly number[])[],
  [ax, az, bx, bz]: (typeof EDGES)[number],
  { name, origin }: { name: string; origin: number },
): string[] => {
  const [a, b] = [faceOf(cells, ax, az), faceOf(cells, bx, bz)];
  const alongX = bx !== ax;
  const gap = alongX ? [EPSILON, 0] : [0, EPSILON];
  return (a.cls === b.cls ? [] : EDGE_POINTS).flatMap((along) => {
    const edge = alongX ? [bx * BLOCK, (az + along) * BLOCK] : [(ax + along) * BLOCK, bz * BLOCK];
    const [low, high] = [
      draw(a, origin + edge[0]! - gap[0]!, origin + edge[1]! - gap[1]!),
      draw(b, origin + edge[0]! + gap[0]!, origin + edge[1]! + gap[1]!),
    ];
    return low.some((channel, index) => Math.abs(channel - high[index]!) > TOLERANCE)
      ? [
          `${name} at ${origin}: faces (${ax},${az}) and (${bx},${bz}) disagree ${along} along their edge: ${low} against ${high}`,
        ]
      : [];
  });
};

/**
 * Every face of a junction of surfaces must draw the same colour at a point it shares with its neighbour, whichever of
 * the two faces draws it, or a seam shows along the grid wherever three grounds meet.
 */
export function softEdgeJunctionProof(): void {
  const renderer = new WebGLRenderer();
  renderer.setSize(1, 1);
  const target = new WebGLRenderTarget(1, 1, { depthBuffer: false });
  const material = new RawShaderMaterial({
    glslVersion: GLSL3,
    uniforms: {
      ...softEdgeUniforms(LOOKS),
      uWord: { value: new Vector4() },
      uWorld: { value: new Vector3() },
      uOwn: { value: new Vector3() },
    },
    vertexShader: `precision highp float; in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: `precision highp float;
uniform vec4 uWord;
uniform vec3 uWorld;
uniform vec3 uOwn;
out vec4 result;
${SURFACE_PATTERN_GLSL}
void main() {
  result = vec4(softEdgeColour(uOwn, uWord, uWorld, vec2(0.0), 0.002, vec2(0.002), 0.0, uOwn, ${BLOCK.toFixed(2)}), 1.0);
}`,
  });
  const drawer = colourDrawer(renderer, target, material);
  try {
    const problems = Object.entries(JUNCTIONS).flatMap(([name, cells]) =>
      ORIGINS.flatMap((origin) => EDGES.flatMap((edge) => disagreements(drawer.draw, cells, edge, { name, origin }))),
    );
    if (problems.length > 0) {
      throw new Error(problems.join('\n'));
    }
  } finally {
    drawer.dispose();
    material.dispose();
    target.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
