import { fbm2 } from './random.ts';
import type { siteGenerationOf } from './sitePalette.ts';

type Vegetation = ReturnType<typeof siteGenerationOf>['vegetation'];

interface Layer {
  readonly block: number;
  readonly wavelengthMetres: number;
  readonly seedSalt: number;
  readonly octaves: number;
  readonly edgeAbove: number;
  readonly coreAbove: number;
}

interface Mix {
  readonly reachMetres: number;
  readonly fallback: number;
  /** The distance between the lattice points whose depth is cached and interpolated. */
  readonly latticeMetres: number;
  readonly layers: readonly Layer[];
}

const LATTICE_PER_REACH = 3;

/** Whether a layer can show anywhere: its noise stays below 1 and must beat a cut between the layer's two thresholds. */
const layerCanShow = ({ edgeAbove, coreAbove }: Pick<Layer, 'edgeAbove' | 'coreAbove'>): boolean =>
  Math.min(edgeAbove, coreAbove) < 1;

/** The blocks a class can put on top: a mix's layers and fallback replace the profile's own surface. */
export const profileSurfaces = ({ surface, mix }: Vegetation['regionProfiles'][string]): readonly string[] => {
  if (mix) {
    return [...mix.layers.filter(layerCanShow).map((layer) => layer.surface), mix.fallback];
  }
  return surface === undefined ? [] : [surface];
};

/**
 * The mosaic of top blocks a cover class draws where its profile has a `mix`: patches of a few metres by layered noise,
 * with the first layer to hold winning. Only the top block changes, so heights and placement are untouched; what
 * outranks cover (plots, tracks, sand, steps) is decided before it, in `worldgen.ts`, `terrainTop`. See
 * `packages/deadvox/docs/holdout.md`, "Land cover".
 *
 * Depth is an approximate cover share, not a distance to the edge: the part of four probes `reachMetres` out that lie in
 * the class. It is cached on a lattice and interpolated so the class lookup runs per lattice point, not per block.
 */
export const createCoverMix = ({
  seed,
  vegetation,
  classAt,
  blockOf,
}: {
  seed: number;
  vegetation: Vegetation;
  classAt: (x: number, z: number) => string | undefined;
  blockOf: (surface: string) => number;
}) => {
  const mixes = new Map<string, Mix>();
  for (const [id, { mix }] of Object.entries(vegetation.regionProfiles)) {
    if (mix) {
      mixes.set(id, {
        reachMetres: mix.reachMetres,
        fallback: blockOf(mix.fallback),
        latticeMetres: mix.reachMetres / LATTICE_PER_REACH,
        layers: mix.layers.map((layer) => ({ ...layer, block: blockOf(layer.surface) })),
      });
    }
  }
  const lattices = new Map<string, Map<number, number>>();
  const depthAt = (id: string, mix: Mix, i: number, j: number): number => {
    const cache = lattices.get(id) ?? new Map<number, number>();
    lattices.set(id, cache);
    const key = (i & 0xff_ff) * 0x1_00_00 + (j & 0xff_ff);
    const known = cache.get(key);
    if (known !== undefined) {
      return known;
    }
    const x = i * mix.latticeMetres;
    const z = j * mix.latticeMetres;
    const { reachMetres: reach } = mix;
    const share =
      classAt(x, z) === id
        ? (
            [
              [reach, 0],
              [-reach, 0],
              [0, reach],
              [0, -reach],
            ] as const
          ).filter(([dx, dz]) => classAt(x + dx, z + dz) === id).length / 4
        : 0;
    cache.set(key, share);
    return share;
  };
  /** 0 at the class edge to 1 `reachMetres` inside it. */
  const depth = (id: string, mix: Mix, x: number, z: number): number => {
    const u = x / mix.latticeMetres;
    const v = z / mix.latticeMetres;
    const i = Math.floor(u);
    const j = Math.floor(v);
    const fu = u - i;
    const fv = v - j;
    const row = (jj: number): number => depthAt(id, mix, i, jj) * (1 - fu) + depthAt(id, mix, i + 1, jj) * fu;
    return row(j) * (1 - fv) + row(j + 1) * fv;
  };
  return {
    has: (id: string): boolean => mixes.has(id),
    /** How far inside a class a point lies, in [0, 1]; 0 for a class without a mix. */
    depthAt: (id: string, x: number, z: number): number => {
      const mix = mixes.get(id);
      return mix ? depth(id, mix, x, z) : 0;
    },
    /** The block the mosaic puts on top at a point of class `id`, which must have a mix. */
    topAt: (id: string, x: number, z: number): number => {
      const mix = mixes.get(id)!;
      const inside = depth(id, mix, x, z);
      return (
        mix.layers.find(
          (layer) =>
            fbm2(seed + layer.seedSalt, x / layer.wavelengthMetres, z / layer.wavelengthMetres, layer.octaves) >
            layer.edgeAbove + (layer.coreAbove - layer.edgeAbove) * inside,
        )?.block ?? mix.fallback
      );
    },
  };
};
