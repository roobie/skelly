// One half-metre ASCII placement authority for authored-site stamping and spawn validation.
import { innerAftermathOdds } from './aftermathOdds.ts';
import { buildingBounds, type lotOf } from './authoredTerrain.mjs';
import type { Registry, TemplateDef } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { LootContext } from './loot.ts';
import type { LayoutVehicle, MapAssemblyDef, SiteLayoutDef } from './schema.ts';
import { TEMPLATE_BLOCK_SIZE } from './settlementSpawns.ts';
import { type Rect, rectContains } from './site.ts';
import {
  type AssemblyContext,
  compileAssembly,
  compileTemplate,
  type Placement,
  stackTemplate,
  type Turn,
} from './templates.ts';
import { parkedOutline } from './vehicleProjection.ts';

type LayoutBuilding = SiteLayoutDef['buildings'][number];

export type BuildingSource =
  | { readonly kind: 'template'; readonly definition: TemplateDef }
  | { readonly kind: 'assembly'; readonly definition: MapAssemblyDef };

/** The seed and stable identity an assembly's slot alternatives resolve from, and who hears each draw. */
export type BuildingSite = Pick<
  AssemblyContext,
  'seed' | 'siteId' | 'onDraw' | 'onVariants' | 'pieceCache' | 'aftermathOdds'
>;

export const blocks = (position: readonly number[]): Vec3 =>
  position.map((value) => value / TEMPLATE_BLOCK_SIZE) as Vec3;

export const layoutBuildingSite = (
  seed: number,
  layout: Pick<SiteLayoutDef, 'id' | 'aftermathOdds'>,
  index: number,
): BuildingSite => ({
  seed,
  siteId: `layout:${layout.id}:building:${index}`,
  aftermathOdds: layout.aftermathOdds,
});

/** What a building id names; nothing when it names neither, or both a template and an assembly. */
export const buildingSource = (
  registry: Registry,
  { template: id }: Pick<LayoutBuilding, 'template'>,
): BuildingSource | undefined => {
  const template = registry.templates.get(id);
  const assembly = registry.mapAssemblies.get(id);
  if (template && assembly) {
    return undefined;
  }
  if (template) {
    return { kind: 'template', definition: template };
  }
  return assembly && { kind: 'assembly', definition: assembly };
};

const requiredSource = (registry: Registry, building: LayoutBuilding): BuildingSource => {
  const source = buildingSource(registry, building);
  if (!source) {
    throw new Error(`Missing or ambiguous layout building template/assembly "${building.template}"`);
  }
  return source;
};

/** The key of the lot a parked vehicle holds. */
export const parkedLotKey = (vehicle: Pick<LayoutVehicle, 'placementKey'>): string => `vehicle:${vehicle.placementKey}`;

/**
 * The level ground parked vehicles hold, as buildings hold their lots: each outline at the floor its wheels stand on, so
 * it rests on the ground wherever the layout parks it. A vehicle wholly on a building, as in a garage, stands on the
 * building's floor and holds none, and so does one whose blueprint content lacks, which its own issue names. One nosed
 * into a building holds its lot as on open ground, which validation keeps level with the building's own.
 */
export const parkedLots = (
  registry: Registry,
  vehicles: readonly LayoutVehicle[],
  footprints: readonly Rect[],
): ReturnType<typeof lotOf>[] =>
  vehicles.flatMap((vehicle) => {
    if (!registry.vehicleBlueprints.has(vehicle.blueprint)) {
      return [];
    }
    const rect = parkedOutline(registry, vehicle);
    return footprints.some((footprint) => rectContains(footprint, rect))
      ? []
      : [{ rect, floor: vehicle.position[1] - TEMPLATE_BLOCK_SIZE, key: parkedLotKey(vehicle) }];
  });

/** The building's footprint in metres; every alternative of an assembly keeps its envelope. */
export const buildingFootprint = (registry: Registry, building: LayoutBuilding): Rect =>
  buildingBounds(building, requiredSource(registry, building).definition.size);

/**
 * A layout building's placement. A path without a world seed resolves assembly alternatives at seed 0, which the slot
 * contract allows because every alternative keeps the same reserved circulation, support and anchors.
 */
export const placementOf = (
  registry: Registry,
  building: LayoutBuilding,
  siteContext?: LootContext,
  site: BuildingSite = { seed: 0, siteId: building.template },
): Placement => {
  const source = requiredSource(registry, building);
  const template =
    source.kind === 'assembly'
      ? compileAssembly(registry, source.definition, {
          ...site,
          ...(building.style ? { style: building.style } : {}),
          aftermathOdds: innerAftermathOdds(site.aftermathOdds, building.aftermathOdds),
        })
      : stackTemplate(compileTemplate(registry, source.definition), building.storeys ?? 1);
  const origin = blocks(building.position);
  origin[1] -= template.groundLayer ?? 0;
  const lootContext = building.lootContext ?? {
    usage: template.lootContext.usage,
    tier: siteContext?.tier ?? template.lootContext.tier,
  };
  return {
    template,
    origin,
    turn: (building.rotation / 90) as Turn,
    lootContext,
    ...(building.grid ? { grid: building.grid } : {}),
    ...(building.wired === false ? { wired: false as const } : {}),
  };
};
