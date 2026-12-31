/** Every vehicle any shipped pack builds, found by loading the packs, each with the content its pack loads with. */

import process from 'node:process';
import { buildRegistry, type Registry } from '@skelly/engine/content';
import { admitPacks } from '@skelly/engine/packs';
import { readPackSelections } from '../tools/readBundledPacks.ts';
import { registry } from './vehicleDriveReplaySupport.ts';

export interface FleetBuild {
  readonly blueprint: string;
  readonly content: Registry;
}

const rolls = (content: Registry, part: string): boolean =>
  content.items.get(part)!.vehicle!.capabilities.some((capability) => capability === 'wheel' || capability === 'track');

const buildFleet = (): FleetBuild[] => {
  const found = new Map<string, FleetBuild>();
  const add = (content: Registry) => {
    for (const { id, fittings } of content.vehicleBlueprints.values()) {
      if (!found.has(id) && fittings.some(({ part }) => rolls(content, part))) {
        found.set(id, { blueprint: id, content });
      }
    }
  };
  add(registry);
  for (const { optIn, packs } of readPackSelections(process.cwd(), 'skelly.deadvox')) {
    const adds = packs.some(
      ({ manifest, files }) =>
        manifest.id === optIn && files.some(({ data }) => Object.hasOwn(data as object, 'vehicleBlueprints')),
    );
    if (!adds) {
      continue;
    }
    const { registry: content, issues } = buildRegistry(admitPacks(packs).sources);
    if (issues.length > 0) {
      throw new Error(`${optIn} does not build: ${JSON.stringify(issues.slice(0, 3))}`);
    }
    add(content);
  }
  return [...found.values()];
};

let built: readonly FleetBuild[] | undefined;

/**
 * The builds that stand on wheels or tracks: the default packs' and every opt-in's own. Building the opt-ins'
 * registries is slow, so a test file builds them once and every caller shares them: change a copy, never these.
 */
export const fleet = (): readonly FleetBuild[] => {
  built ??= buildFleet();
  return built;
};
