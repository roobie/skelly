import type { Vec3 } from './coords.ts';

export const BLAST_MATERIAL_TARGETS = {
  radial: (_supportCell: Vec3): Vec3[] => [],
  'face-neighbours': ([x, y, z]: Vec3): Vec3[] => [
    [x, y, z],
    [x - 1, y, z],
    [x + 1, y, z],
    [x, y - 1, z],
    [x, y + 1, z],
    [x, y, z - 1],
    [x, y, z + 1],
  ],
};
