import * as landings from '../skelly.audio.impact/landings.ts';

const directions = [
  { rise: '+x', suffix: 'px', bearing: '-x' },
  { rise: '-x', suffix: 'nx', bearing: '+x' },
  { rise: '+z', suffix: 'pz', bearing: '-z' },
  { rise: '-z', suffix: 'nz', bearing: '+z' },
];

export interface StrutRow {
  id: string;
  material: string;
  name: string;
  color: string;
  widthBlocks: number;
  yields: { item: string; count: number }[];
  footstep: string;
  burnsTo?: string;
}

export const struts = (materials: StrutRow[]) =>
  materials.flatMap((row) =>
    directions.map((direction) => ({
      id: row.id + '_strut_' + direction.suffix,
      material: row.material,
      name: row.name,
      color: row.color,
      solid: true,
      opaque: false,
      loadPath: { kind: 'strut', bearing: direction.bearing },
      strut: { rise: direction.rise, widthBlocks: row.widthBlocks },
      weatherable: false,
      cracks: false,
      fallsTo: { yields: row.yields },
      drops: { default: 'item_drop_wood', ...landings.forBlock(row.material) },
      footsteps: { player: row.footstep },
      ...(row.burnsTo !== undefined ? { burnsTo: row.burnsTo + '_strut_' + direction.suffix } : {}),
    })),
  );
