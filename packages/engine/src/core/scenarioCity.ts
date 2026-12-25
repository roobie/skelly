import type { PlacedActorSpawn } from './authoredSite.ts';
import { lotRect } from './cityLots.ts';
import { buildCityPlan, type CityGrid, cityGridOf } from './cityPlan.ts';
import { CitySite } from './citySite.ts';
import { ColumnIndex, ownerColumn } from './columnIndex.ts';
import type { Registry } from './content.ts';
import { populationOutfitMix } from './populationOutfits.ts';
import { hash3, Rng } from './random.ts';
import type { Scale } from './scale.ts';
import type { StartPlacementDef } from './scenarioStart.ts';
import type { CityScenarioDef } from './schema.ts';
import { ordinarySpawnWeights, settlementActorSpawns, settlementHordeSpawn } from './settlementSpawns.ts';
import { type ActorSpawn, type HordeSpawn, rectDistance } from './site.ts';
import { terrainShapeOf } from './sitePalette.ts';
import { footprint, type Placement, placedSpawns } from './templates.ts';
import { terrainHeight } from './worldgen.ts';

export class ScenarioCitySite extends CitySite {
  readonly scenario: CityScenarioDef;
  override readonly outfitMixAt: NonNullable<CitySite['outfitMixAt']>;
  private readonly population: ColumnIndex<ActorSpawn>;
  private readonly hordes: ColumnIndex<HordeSpawn>;
  private readonly spawns: readonly PlacedActorSpawn[];
  private readonly hordeList: readonly HordeSpawn[];

  constructor({
    seed,
    registry,
    scale,
    scenario,
    start,
  }: {
    seed: number;
    registry: Registry;
    scale: Scale;
    scenario: CityScenarioDef;
    /** The selected start's placement; omitted, the scenario builds city-only. */
    start?: StartPlacementDef | undefined;
  }) {
    super(
      seed,
      registry,
      scale,
      buildCityPlan({
        seed,
        registry,
        floor: terrainHeight(seed, terrainShapeOf(registry), scale, 0, 0),
        grid: cityGridOf(registry, scenario.city),
        scenario,
        start,
      }),
    );
    this.scenario = scenario;
    const populationSources = (this.plan.lots ?? []).map(({ definition }) => ({
      ...lotRect(definition),
      outfitMix: definition.outfitMix,
    }));
    this.outfitMixAt = (position, explicitMix) =>
      populationOutfitMix(position, scenario.population.outfit, populationSources, explicitMix);
    const population = scenarioCityPopulation(this, scenario);
    this.spawns = population.spawns;
    this.hordeList = population.hordes;
    this.population = new ColumnIndex(population.actors, ({ pos }) => ownerColumn(pos));
    this.hordes = new ColumnIndex(population.hordes, ({ pos }) => ownerColumn(pos));
  }

  override get actorSpawns(): readonly PlacedActorSpawn[] {
    return this.spawns;
  }

  override get hordeSpawns(): readonly HordeSpawn[] {
    return this.hordeList;
  }

  override actorsIn(cx: number, cz: number): ActorSpawn[] {
    return [...this.population.in(cx, cz)];
  }

  hordesIn(cx: number, cz: number): HordeSpawn[] {
    return [...this.hordes.in(cx, cz)];
  }
}

const groupRoad = (group: Placement[], grid: CityGrid) => {
  const first = group[0]!;
  const [width, depth] = footprint(first);
  if (first.turn % 2 === 1) {
    const x =
      first.turn === 1
        ? first.origin[0] + width + grid.pad + grid.street / 2
        : first.origin[0] - grid.pad - grid.street / 2;
    return { x0: x - grid.street / 2, x1: x + grid.street / 2, z0: first.origin[2], z1: first.origin[2] + depth };
  }
  const frontage = group.filter(
    (placement) => placement.origin[2] === first.origin[2] && placement.turn === first.turn,
  );
  const z =
    first.turn === 0
      ? first.origin[2] - grid.pad - grid.street / 2
      : first.origin[2] + depth + grid.pad + grid.street / 2;
  return {
    x0: Math.min(...frontage.map((placement) => placement.origin[0])),
    x1: Math.max(...frontage.map((placement) => placement.origin[0] + footprint(placement)[0])),
    z0: z - grid.street / 2,
    z1: z + grid.street / 2,
  };
};

const groupStarts = (count: number, size: number) =>
  Array.from({ length: Math.ceil(count / size) }, (_, i) => i * size);

const ordinaryBuildings = (site: CitySite): Placement[] => {
  const { grid, core } = site.plan;
  const poolLots = site.plan.lots?.filter(({ definition }) => definition.source?.kind === 'pool');
  return poolLots?.length
    ? poolLots.flatMap(({ placement }) => (placement ? [placement] : []))
    : site.placements.filter(
        (placement) =>
          grid.templates.some(({ id }) => id === placement.template.id) &&
          rectDistance(core, placement.origin[0], placement.origin[2]) === 0,
      );
};
const authoredHordeSpawns = (
  site: CitySite,
  population: CityScenarioDef['population'],
  scenarioId: string,
): HordeSpawn[] => {
  if (!(population.settlementPressure && population.hordeAreas)) {
    return [];
  }
  return population.hordeAreas.slice(0, population.hordes).map((area, index) =>
    settlementHordeSpawn(site.registry, site.seed, area, {
      roadHeightAt: () => site.floor,
      id: `scenario:${scenarioId}:horde:area:${index}`,
    }),
  );
};
const hordeGroupStarts = (seed: number, starts: number[], population: CityScenarioDef['population']): Set<number> => {
  const { hordes, hordeAreas, settlementPressure } = population;
  const capacity = hordeAreas?.length ?? starts.length;
  if (settlementPressure && hordes > capacity) {
    throw new Error(`.population.hordes: ${hordes} hordes asked for, but the city has ${capacity} spawn areas`);
  }
  return new Set(
    [...starts].sort((a, b) => hash3(seed, a, 0, 602) - hash3(seed, b, 0, 602)).slice(0, hordeAreas ? 0 : hordes),
  );
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: City sources share one resolution path for ordinary, authored and horde spawns.
export const scenarioCityPopulation = (site: CitySite, { id: scenarioId, population }: CityScenarioDef) => {
  const actors: ActorSpawn[] = [];
  const hordes: HordeSpawn[] = [];
  const { grid, floor } = site.plan;
  const populationSources = (site.plan.lots ?? []).map(({ definition }) => ({
    ...lotRect(definition),
    outfitMix: definition.outfitMix,
  }));
  const outfitMixAt =
    site.outfitMixAt ??
    ((position, explicitMix) => populationOutfitMix(position, population.outfit, populationSources, explicitMix));
  const outfitSpawn = <T extends ActorSpawn | HordeSpawn>(spawn: T): T => {
    const outfitMix = outfitMixAt(spawn.pos, spawn.outfitMix);
    return outfitMix === undefined ? spawn : { ...spawn, outfitMix };
  };
  const ordinary = ordinaryBuildings(site);
  // A marker's spawn keeps its marker's position object, which is how a spawn is traced to the building that stood it.
  const planIndex = new Map(site.placements.map((placement, index) => [placement, index]));
  const markerBuildings = new Map<ActorSpawn['pos'], number>();
  const markersOf = (placement: Placement) => {
    const markers = placedSpawns(placement);
    for (const { pos } of markers) {
      markerBuildings.set(pos, planIndex.get(placement)!);
    }
    return markers;
  };
  const weights = ordinarySpawnWeights(site.registry);
  // Scale the ordinary settlement population by buildings, not by empty reserved-campus area.
  const { groupSize, roadsideOffset, extraStragglers, settlementPressure, authoredMarkers } = population;
  const starts = settlementPressure ? groupStarts(ordinary.length, groupSize) : [];
  const hordeStarts = hordeGroupStarts(site.seed, starts, population);
  for (const start of starts) {
    const group = ordinary.slice(start, start + groupSize);
    const road = groupRoad(group, grid);
    const seed = Math.floor(hash3(site.seed, start, 0, 601) * 0x7f_ff_ff_ff);
    for (const spawn of settlementActorSpawns(site.registry, seed, road, {
      markers: group.flatMap(markersOf),
      roadHeightAt: () => floor,
      spawnWeights: weights,
      roadsideOffset,
      extraWanderers: extraStragglers,
    })) {
      actors.push(outfitSpawn(spawn));
    }
    if (hordeStarts.has(start)) {
      hordes.push(
        outfitSpawn(
          settlementHordeSpawn(site.registry, seed, road, {
            roadHeightAt: () => floor,
            id: `scenario:${scenarioId}:horde:${start}`,
          }),
        ),
      );
    }
  }
  for (const spawn of authoredHordeSpawns(site, population, scenarioId)) {
    hordes.push(outfitSpawn(spawn));
  }
  const authored = authoredMarkers ? site.placements.filter((placement) => !ordinary.includes(placement)) : [];
  for (const marker of authored.flatMap(markersOf)) {
    if (Rng.stream(site.seed, `scenario:${scenarioId}:spawn:${marker.pos.join(',')}`).chance(marker.chance)) {
      actors.push(
        outfitSpawn({
          type: marker.actor,
          pos: marker.pos,
          outfitMix: marker.outfitMix,
          ...(marker.window ? { window: marker.window } : {}),
        }),
      );
    }
  }
  const spawns: PlacedActorSpawn[] = actors.map((spawn) => ({ spawn, building: markerBuildings.get(spawn.pos) }));
  return { actors, hordes, spawns };
};
