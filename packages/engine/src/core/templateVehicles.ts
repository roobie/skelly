import type { Registry, TemplateDef } from './content.ts';
import { parkedVehicleIssues } from './parkedVehicles.ts';
import { TEMPLATE_BLOCK_SIZE } from './settlementSpawns.ts';
import { findPieces } from './templates.ts';
import { parkedRoom } from './vehicleProjection.ts';

type PaletteThing = Exclude<TemplateDef['palette'][string], string>;

/**
 * What is wrong with a template or map piece's vehicle mark, each with a path under its palette entry: the vehicle's own
 * state, as for one a layout parks, or marks that do not split into whole rooms for it.
 */
export const paletteVehicleIssues = (
  registry: Registry,
  template: Pick<TemplateDef, 'size' | 'layers'>,
  char: string,
  vehicle: NonNullable<PaletteThing['vehicle']>,
): [path: string, message: string][] => {
  const own = parkedVehicleIssues(registry, [{ ...vehicle, placementKey: char }]).map(
    ([, path, message]): [string, string] => [`.vehicle${path}`, message],
  );
  if (!registry.vehicleBlueprints.has(vehicle.blueprint)) {
    return own;
  }
  const { size } = parkedRoom(registry, vehicle, TEMPLATE_BLOCK_SIZE);
  const { problem } = findPieces(template, char, size);
  return problem === undefined
    ? own
    : [
        ...own,
        [
          '.vehicle',
          `"${vehicle.blueprint}" facing ${vehicle.facing} needs a box of ${size.join(' × ')} cells: ${problem}`,
        ],
      ];
};
