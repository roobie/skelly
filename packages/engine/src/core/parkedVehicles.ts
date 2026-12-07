import type { Registry } from './content.ts';
import { vesselAccepts } from './liquids.ts';
import type { SiteLayoutDef } from './schema.ts';

type ParkedVehicle = Pick<NonNullable<SiteLayoutDef['vehicles']>[number], 'blueprint' | 'placementKey' | 'wear' | 'liquids'>;

/** Why a parked vehicle's fitted vessel cannot hold what its placement fills it with, if it cannot. */
const liquidIssue = (
  registry: Registry,
  part: string,
  { liquid, volumeMicrolitres }: { liquid: string; volumeMicrolitres: number },
): string | undefined => {
  const vessel = registry.items.get(part)?.vessel;
  if (!vessel) {
    return `"${part}" holds no liquid`;
  }
  if (!registry.liquids.has(liquid)) {
    return `no liquid "${liquid}"`;
  }
  if (!vesselAccepts(vessel, liquid)) {
    return `"${part}" does not take "${liquid}"`;
  }
  return volumeMicrolitres > vessel.capacityMicrolitres ? `more than "${part}" holds` : undefined;
};

/**
 * What is wrong with a site's parked vehicles, as paths under their list and messages: a blueprint content lacks, state
 * for a fitting the blueprint lacks, a fill its vessel cannot hold, or a placement key used twice, since a key is the
 * vehicle's identity in a save.
 */
export const parkedVehicleIssues = (
  registry: Registry,
  vehicles: readonly ParkedVehicle[],
): (readonly [path: string, message: string])[] => {
  const issues: (readonly [string, string])[] = [];
  const keys = new Set<string>();
  for (const [index, vehicle] of vehicles.entries()) {
    const at = `[${index}]`;
    if (keys.has(vehicle.placementKey)) {
      issues.push([`${at}.placementKey`, 'duplicate vehicle placement key']);
    }
    keys.add(vehicle.placementKey);
    const blueprint = registry.vehicleBlueprints.get(vehicle.blueprint);
    if (!blueprint) {
      issues.push([`${at}.blueprint`, `no vehicle blueprint "${vehicle.blueprint}"`]);
      continue;
    }
    const partOf = (fittingId: string) => blueprint.fittings.find(({ id }) => id === fittingId)?.part;
    for (const fittingId of Object.keys(vehicle.wear ?? {})) {
      if (partOf(fittingId) === undefined) {
        issues.push([`${at}.wear.${fittingId}`, `no fitting "${fittingId}" on the blueprint`]);
      }
    }
    for (const [fittingId, amount] of Object.entries(vehicle.liquids ?? {})) {
      const part = partOf(fittingId);
      const issue = part === undefined ? `no fitting "${fittingId}" on the blueprint` : liquidIssue(registry, part, amount);
      if (issue) {
        issues.push([`${at}.liquids.${fittingId}`, issue]);
      }
    }
  }
  return issues;
};
