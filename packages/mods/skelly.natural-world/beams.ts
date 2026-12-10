import * as landings from '../skelly.audio.impact/landings.ts';

export interface BeamRow {
  id: string;
  material: string;
  name: string;
  color: string;
  footstep: string;
  span?: number;
  burnsTo?: string;
}

export const beams = (materials: BeamRow[]) =>
  materials.flatMap((row) =>
    (['x', 'z'] as const).map((axis) => ({
      id: row.id + '_beam_' + axis,
      material: row.material,
      name: row.name,
      color: row.color,
      solid: true,
      loadPath: { kind: 'beam', axis, ...(row.span === undefined ? {} : { span: row.span }) },
      weatherable: false,
      drops: { default: 'item_drop_wood', ...landings.forBlock(row.material) },
      footsteps: { player: row.footstep },
      ...(row.burnsTo === undefined ? {} : { burnsTo: row.burnsTo }),
    })),
  );
