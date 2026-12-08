import type { ContentSource } from '@skelly/engine/content';

/**
 * The base content files a vehicle case needs, not the whole base: a full rebuild per case grows with every content
 * file and times out on loaded runners. Besides the vehicle pack, that is the sounds its parts name, the inventory's
 * cell size cargo is measured in, item wear, the shared item models, and the fuel pack's liquids its tanks take, with
 * the container model the fuel pack's canister needs. One list for every such case, so a dependency the vehicle pack
 * gains is added once.
 */
const VEHICLE_CONTENT_FILES = [
  'vehicles.json',
  'ground-vehicles-sounds.json',
  'fuel-items.json',
  'models-containers.json',
  'models-items.json',
  'inventory.json',
  'item-wear.json',
  'natural-sounds.json',
  'sounds-impact.json',
];

/** The vehicle content among `sources`, whether they are named by bare file or by path. */
export const vehicleContent = (sources: readonly ContentSource[]): ContentSource[] =>
  sources.filter(({ source }) => VEHICLE_CONTENT_FILES.some((file) => source === file || source.endsWith(`/${file}`)));
