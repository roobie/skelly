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
const COLOURS = LOOKS.map(({ color }) => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16)));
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
/** The brightness an unpatterned block takes by its cell, as a fraction of its colour, and the rounding of 8 bits. */
const SHADE = [0.94, 1.06];
const ROUNDING = 2;

interface Face {
  readonly cls: number;
  readonly bytes: [number, number, number, number];
  /** The cell the face belongs to, in blocks. */
  readonly cell: [number, number];
}

/** The face of the cell (x, z) of a junction at `origin` metres, carrying its class and those of the cells around it that differ. */
const faceOf = (cells: readonly (readonly number[])[], x: number, z: number, origin: number): Face => {
  const at = (cx: number, cz: number): number => cells[cz]?.[cx] ?? 0;
  const cls = at(x, z);
  const neighbours = BLEND_NEIGHBOURS.map(([dx, dz]) => (at(x + dx, z + dz) === cls ? 0 : at(x + dx, z + dz)));
  const packed = packBlend(cls, neighbours);
  return {
    cls,
    bytes: [packed & 0xff, (packed >> 8) & 0xff, (packed >> 16) & 0xff, (packed >> 24) & 0xff],
    cell: [origin / BLOCK + x, origin / BLOCK + z],
  };
};

/** Whether an 8-bit colour is the class's own, within the shade an unpatterned block of it takes by its cell. */
const isClass = (colour: readonly number[], cls: number): boolean =>
  colour.every((channel, index) => {
    const base = COLOURS[cls - 1]![index]!;
    return channel >= base * SHADE[0]! - ROUNDING && channel <= base * SHADE[1]! + ROUNDING;
  });

/** Whether a border's colour lies in the range its corner's surfaces span, where a third surface or a blend may show. */
const amongClasses = (colour: readonly number[], cells: readonly (readonly number[])[]): boolean => {
  const present = [...new Set(cells.flat())].map((cls) => COLOURS[cls - 1]!);
  return colour.every((channel, index) => {
    const levels = present.map((base) => base[index]!);
    return (
      channel >= Math.min(...levels) * SHADE[0]! - ROUNDING && channel <= Math.max(...levels) * SHADE[1]! + ROUNDING
    );
  });
};

/** The colour one 8-bit pixel of `softEdgeColour` takes for a face at a world point, from the colour the chunk shader gives the face itself. */
const colourDrawer = (renderer: WebGLRenderer, target: WebGLRenderTarget, material: RawShaderMaterial) => {
  const quad = new FullScreenQuad(material);
  const pixel = new Uint8Array(4);
  const { uWord, uWorld, uBase, uCell } = material.uniforms as Record<string, { value: Vector3 & Vector4 }>;
  return {
    draw: (face: Face, x: number, z: number): number[] => {
      uWord!.value.set(...face.bytes);
      uWorld!.value.set(x, 0, z);
      uBase!.value.set(...(COLOURS[face.cls - 1]!.map((channel) => channel / 255) as [number, number, number]));
      uCell!.value.set(face.cell[0], 0, face.cell[1]);
      renderer.setRenderTarget(target);
      quad.render(renderer);
      renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
      return [...pixel.subarray(0, 3)];
    },
    dispose: () => quad.dispose(),
  };
};

type Draw = (face: Face, x: number, z: number) => number[];

/** Where a cell's own middle, far from every border, is not its class's colour: a shader that draws nothing, or one colour. */
const interiorProblems = (draw: Draw, cells: readonly (readonly number[])[], name: string, origin: number): string[] =>
  cells.flatMap((row, z) =>
    row.flatMap((_cls, x) => {
      const face = faceOf(cells, x, z, origin);
      const drawn = draw(face, origin + (x + 0.5) * BLOCK, origin + (z + 0.5) * BLOCK);
      return isClass(drawn, face.cls)
        ? []
        : [
            `${name} at ${origin}: the middle of cell (${x},${z}) of class ${face.cls} draws ${drawn}, not its own colour`,
          ];
    }),
  );

/** Where the two faces of a shared edge draw different colours along it, and how many of their draws are the neighbour's colour. */
const edgeDraws = (
  draw: Draw,
  cells: readonly (readonly number[])[],
  [ax, az, bx, bz]: (typeof EDGES)[number],
  { name, origin }: { name: string; origin: number },
): { problems: string[]; neighbours: number } => {
  const [a, b] = [faceOf(cells, ax, az, origin), faceOf(cells, bx, bz, origin)];
  const alongX = bx !== ax;
  const gap = alongX ? [EPSILON, 0] : [0, EPSILON];
  const problems: string[] = [];
  let neighbours = 0;
  for (const along of a.cls === b.cls ? [] : EDGE_POINTS) {
    const edge = alongX ? [bx * BLOCK, (az + along) * BLOCK] : [(ax + along) * BLOCK, bz * BLOCK];
    const [low, high] = [
      draw(a, origin + edge[0]! - gap[0]!, origin + edge[1]! - gap[1]!),
      draw(b, origin + edge[0]! + gap[0]!, origin + edge[1]! + gap[1]!),
    ];
    const where = `${name} at ${origin}: faces (${ax},${az}) and (${bx},${bz}) ${along} along their edge`;
    if (low.some((channel, index) => Math.abs(channel - high[index]!) > TOLERANCE)) {
      problems.push(`${where} disagree: ${low} against ${high}`);
    } else if (!amongClasses(low, cells)) {
      problems.push(`${where} draw ${low}, a colour none of the corner's surfaces can give`);
    }
    neighbours += isClass(low, b.cls) ? 1 : 0;
  }
  return { problems, neighbours };
};

/**
 * Every face of a junction of surfaces must draw the same colour at a point it shares with its neighbour, whichever of
 * the two faces draws it, or a seam shows along the grid wherever three grounds meet. Agreement alone would hold for a
 * shader that draws one colour, so each cell's middle must show its own class's colour, a border must draw colours its
 * corner's surfaces can give, and some border draw must be the neighbour's.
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
      uBase: { value: new Vector3() },
      uCell: { value: new Vector3() },
    },
    vertexShader: `precision highp float; in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    // The face's own colour is made as the chunk shader makes an unpatterned block's: its colour under its cell's shade,
    // with the corner shading read back against the colour (none here, so one).
    fragmentShader: `precision highp float;
uniform vec4 uWord;
uniform vec3 uWorld;
uniform vec3 uBase;
uniform vec3 uCell;
out vec4 result;
${SURFACE_PATTERN_GLSL}
void main() {
  vec3 own = uBase * cellShade(uCell);
  result = vec4(softEdgeColour(own, uWord, uWorld, uCell, vec2(0.0), 0.002, vec2(0.002), 0.0, uBase, ${BLOCK.toFixed(2)}), 1.0);
}`,
  });
  const drawer = colourDrawer(renderer, target, material);
  try {
    const problems: string[] = [];
    let neighbours = 0;
    for (const [name, cells] of Object.entries(JUNCTIONS)) {
      for (const origin of ORIGINS) {
        problems.push(...interiorProblems(drawer.draw, cells, name, origin));
        for (const edge of EDGES) {
          const drawn = edgeDraws(drawer.draw, cells, edge, { name, origin });
          problems.push(...drawn.problems);
          neighbours += drawn.neighbours;
        }
      }
    }
    if (neighbours === 0) {
      problems.push('no border drew its neighbour, so the fringe is not shown');
    }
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
