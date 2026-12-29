// biome-ignore-all lint/suspicious/noMisplacedAssertion: shared rejection assertions called only by tests.

import { readFileSync } from 'node:fs';
import type { Registry } from '@skelly/engine/content';
import { authoredLayoutIssues, inPolygon } from '@skelly/engine/internal/core/authoredLayout.ts';
import { parkedLots } from '@skelly/engine/internal/core/authoredPlacement.ts';
import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import {
  LOT_APRON_M,
  LOT_BLEND_M,
  LOT_REACH_M,
  layoutHeight,
  lotBlendDistance,
  polylineDistance,
  profileHeight,
} from '@skelly/engine/internal/core/authoredTerrain.mjs';
import { createAuthoredGround } from '@skelly/engine/internal/core/authoredTerrainEvaluator.ts';
import { compareCodeUnits } from '@skelly/engine/internal/core/codeUnitOrder.ts';
import { couldFit } from '@skelly/engine/internal/core/items.ts';
import { lootTypeIssue, militaryLootItems } from '@skelly/engine/internal/core/loot.ts';
import { layoutApproaches } from '@skelly/engine/internal/core/lotApproach.ts';
import { SiteLayoutSchema } from '@skelly/engine/internal/core/schema/layouts.ts';
import type { SiteLayoutDef, TemplateDef } from '@skelly/engine/internal/core/schema.ts';
import { grow, rectsOverlap } from '@skelly/engine/internal/core/site.ts';
import { layoutPieces } from '@skelly/engine/internal/core/siteGround.ts';
import { siteGenerationOf } from '@skelly/engine/internal/core/sitePalette.ts';
import { actorBodyDimensions } from '@skelly/engine/internal/core/spawnClearance.ts';
import { templateSpawnClearanceIssues } from '@skelly/engine/internal/core/templateSpatial.ts';
import {
  compileTemplate,
  placedBlockAt,
  placedSpawns,
  placedVehicles,
  placementBounds,
} from '@skelly/engine/internal/core/templates.ts';
// biome-ignore lint/performance/noNamespaceImport: spyOn must observe the real placement entry point.
import * as vegetation from '@skelly/engine/internal/core/vegetation.ts';
import { fallenWith } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { parkedBoxes, parkedOutline, parkedRoom } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { claimedId, Inventory, ItemFactory } from '@skelly/engine/inventory';
import { buildingBounds, defaultFoundation, lotOf, standingHeight } from '@skelly/engine/terrain';
import {
  CHUNK,
  compassBearing,
  createTerrainEvaluator,
  footprint,
  HORDE_MEMBERS,
  makeScale,
  placementOf,
  toChunk,
  type Vec3,
  World,
} from '@skelly/engine/world';
import { parse } from 'valibot';
import { describe, expect, it, vi } from 'vitest';
import { baseContentSources, doorTrailLookSources } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { vehicleLockerStart } from './browser/vehicle-locker-flow.mjs';
import { buildFixtureRegistry as buildRegistry } from './economyFixtures.ts';
import { fixtureActorFigures } from './fixtures/actorFigures.ts';
import { fixtureLiquid } from './fixtures/liquidBlock.ts';
import { parkedVehicleSources } from './fixtures/parkedVehicles.ts';
import { terrainFor } from './fixtures/terrain.ts';
import { parkVehicles } from './parkVehicles.ts';
import { sweepGroup } from './sweeps.ts';

const NOT_WHOLE = /\.vehicle\.blueprint .*no whole vehicle/u;
const base = baseContentSources().filter(({ source }) => !source.startsWith('layouts') && source !== 'starts.json');
const layout = (
  JSON.parse(readFileSync('mods/skelly.deadvox.scenario.lone-house/layouts.json', 'utf8')) as {
    layouts: SiteLayoutDef[];
  }
).layouts[0]!;
const load = (data: unknown) => buildRegistry([...base, { source: 'layout-test.json', data: { layouts: [data] } }]);
const { registry } = load(layout);
const baseLayoutIds = [...registry.layouts.keys()].filter((id) => id !== layout.id);
const validationLayout = (id: string): SiteLayoutDef => ({
  id,
  lootContext: { usage: ['Residential'], tier: 'Tier1' },
  bounds: { x0: 0, z0: 0, x1: 10, z1: 10 },
  ground: 0,
  terrain: [],
  buildings: [],
  player: { position: [5, 0.5, 5], bearing: 0 },
  actors: [],
  woodlands: [],
  tracks: [],
});
const vehicleSources = parkedVehicleSources();
const admitParked = (data: SiteLayoutDef) =>
  buildRegistry([...vehicleSources, { source: 'fixture-parking.json', data: { layouts: [data] } }]);

it('admits layout-selected vehicles and rejects missing blueprints or duplicate placement keys', () => {
  const data = validationLayout('fixture_parking');
  // A blueprint these sources hold: the base's others may need packs this subset leaves out.
  const blueprint = buildRegistry(vehicleSources).registry.vehicleBlueprints.keys().next().value!;
  data.vehicles = [{ blueprint, placementKey: 'fixture.parked', position: [5, 0.5, 2], facing: 'n' }];
  const admit = () => admitParked(data);
  expect(admit().issues).toEqual([]);
  data.vehicles[0]!.blueprint = 'fixture_missing_blueprint';
  expect(admit().issues.some(({ path, message }) => path.includes('vehicles') && message.includes('blueprint'))).toBe(
    true,
  );
  data.vehicles[0]!.blueprint = blueprint;
  data.vehicles.push(structuredClone(data.vehicles[0]!));
  expect(admit().issues.some(({ message }) => message.includes('duplicate vehicle placement key'))).toBe(true);
});

it('fills a parked vehicle only in a fitted vessel, with a liquid it takes and no more than it holds', () => {
  const { registry: subset } = buildRegistry(vehicleSources);
  const [blueprint, tank] = [...subset.vehicleBlueprints.values()].flatMap(({ id, fittings }) =>
    fittings.flatMap((fitting) => {
      const vessel = subset.items.get(fitting.part)?.vessel;
      return vessel && vessel.accepts !== 'any' ? [[id, { fitting, vessel, liquid: vessel.accepts[0]! }] as const] : [];
    }),
  )[0]!;
  const dry = subset.vehicleBlueprints.get(blueprint)!.fittings.find(({ part }) => !subset.items.get(part)?.vessel)!;
  const refused = [...subset.liquids.keys()].find((liquid) => !tank.vessel.accepts.includes(liquid))!;
  const data = validationLayout('fixture_fuelled');
  const fill = (fittingId: string, liquid: string, volumeMicrolitres: number) => {
    data.vehicles = [
      {
        blueprint,
        placementKey: 'fixture.fuelled',
        position: [1, 0.5, 1],
        facing: 'e',
        liquids: { [fittingId]: { liquid, volumeMicrolitres } },
      },
    ];
    return admitParked(data).issues.filter(({ path }) => path.includes('.liquids.'));
  };
  const capacity = tank.vessel.capacityMicrolitres;
  expect(fill(tank.fitting.id, tank.liquid, capacity)).toEqual([]);
  expect(fill(tank.fitting.id, tank.liquid, capacity + 1)).toHaveLength(1);
  expect(fill(tank.fitting.id, refused, 1)).toHaveLength(1);
  expect(fill(dry.id, tank.liquid, 1)).toHaveLength(1);
  expect(fill('fixture_missing_fitting', tank.liquid, 1)).toHaveLength(1);
});

/** A blueprint with a fitted part that opens and one that does not, from the parked-vehicle sources. */
const openingFittings = () => {
  const { registry: subset } = buildRegistry(vehicleSources);
  const opening = (part: string) => subset.items.get(part)?.vehicle?.opening !== undefined;
  const [blueprint, opens, fixed] = [...subset.vehicleBlueprints.values()].flatMap(({ id, fittings }) => {
    const door = fittings.find(({ part }) => opening(part));
    const other = fittings.find(({ part }) => !opening(part));
    return door && other ? [[id, door.id, other.id] as const] : [];
  })[0]!;
  return { subset, blueprint, opens, fixed };
};
const openParked = (blueprint: string, open: string[]) => ({
  blueprint,
  placementKey: 'fixture.opened',
  position: [1, 0.5, 1] as Vec3,
  facing: 'e' as const,
  open,
});

it('stands a parked vehicle open only at fitted parts that open', () => {
  const { blueprint, opens, fixed } = openingFittings();
  const data = validationLayout('fixture_opened');
  const standOpen = (open: string[]) => {
    data.vehicles = [openParked(blueprint, open)];
    return admitParked(data).issues.filter(({ path }) => path.includes('.open['));
  };
  expect(standOpen([opens])).toEqual([]);
  expect(standOpen([fixed])).toHaveLength(1);
  expect(standOpen(['fixture_missing_fitting'])).toHaveLength(1);
});

it('registers a parked vehicle with the parts its layout stands open open, and no others', () => {
  const { subset, blueprint, opens } = openingFittings();
  const inventory = new Inventory(subset);
  parkVehicles(inventory, [openParked(blueprint, [opens])], 0.5);
  const vehicle = inventory.vehicles.get(inventory.vehicles.idForPlacementKey('fixture.opened')!);
  expect(vehicle!.fittings.filter(({ open }) => open).map(({ id }) => id)).toEqual([opens]);
});

it('takes parts from a parked vehicle only where a build can stand without them, naming the fitting', () => {
  const { subset, blueprint, opens } = openingFittings();
  const { fittings } = subset.vehicleBlueprints.get(blueprint)!;
  const supports = new Set(fittings.flatMap(({ supportedBy }) => supportedBy));
  const spare = fittings.find(({ id }) => !supports.has(id) && id !== opens)!.id;
  const rests = fittings.find(({ supportedBy }) => supportedBy.length > 0)!;
  const data = validationLayout('fixture_stripped');
  const removedIssues = (removed: string[], state: object = {}) => {
    data.vehicles = [
      { blueprint, placementKey: 'fixture.stripped', position: [1, 0.5, 1], facing: 'e', removed, ...state },
    ];
    return admitParked(data)
      .issues.filter(({ path }) => path.includes('.removed'))
      .map(({ path, message }) => `${path.slice(path.indexOf('.removed'))} ${message}`);
  };
  const names = (path: string, fitting: string) => expect.stringMatching(`^\\.removed${path} .*\\b${fitting}\\b`);

  expect(removedIssues([spare])).toEqual([]);
  expect(removedIssues(['fixture_missing_fitting'])).toEqual([names('\\[0\\]', 'fixture_missing_fitting')]);
  expect(removedIssues([spare, spare])).toEqual([names('\\[1\\]', spare)]);
  expect(removedIssues([spare], { wear: { [spare]: 0.5 } })).toEqual([names('\\[0\\]', spare)]);
  const fill = { liquid: 'gasoline', volumeMicrolitres: 1 };
  expect(removedIssues([spare], { liquids: { [spare]: fill } })).toEqual([names('\\[0\\]', spare)]);
  expect(removedIssues([opens], { open: [opens] })).toContainEqual(names('\\[0\\]', opens));
  expect(removedIssues(fittings.map(({ id }) => id))).toEqual([names('', blueprint)]);
  expect(removedIssues([rests.supportedBy[0]!])).toContainEqual(names('', rests.id));
});

it('keeps the room of the whole vehicle for one parked with parts gone', () => {
  const { subset, blueprint, opens } = openingFittings();
  const { fittings } = subset.vehicleBlueprints.get(blueprint)!;
  const supports = new Set(fittings.flatMap(({ supportedBy }) => supportedBy));
  const removed = fittings.filter(({ id }) => !supports.has(id) && id !== opens).map(({ id }) => id);
  // Well inside the validation layout's bounds, so validation admits both placements.
  const whole = { ...openParked(blueprint, [opens]), position: [5, 0.5, 2] as Vec3, facing: 'n' as const };
  const stripped = { ...whole, removed };
  const data = validationLayout('fixture_stripped_room');
  const issuesFor = (vehicle: typeof whole) => {
    data.vehicles = [vehicle];
    return admitParked(data).issues;
  };
  expect(removed).not.toEqual([]);
  expect(issuesFor(whole)).toEqual([]);
  expect(issuesFor(stripped)).toEqual([]);
  const room = parkedBoxes(subset, whole);
  expect(room).not.toEqual([]);
  expect(parkedBoxes(subset, stripped)).toEqual(room);
});

it('levels the ground under a parked vehicle to the floor its wheels stand on', () => {
  const data = validationLayout('fixture_raised_parking');
  const blueprint = registry.vehicleBlueprints.keys().next().value!;
  // A metre above the site's ground, so only the vehicle's own lot can raise the ground to meet it.
  const vehicle = { blueprint, placementKey: 'fixture.raised', position: [5, 1.5, 2] as Vec3, facing: 'n' as const };
  data.vehicles = [vehicle];
  // The player stands on the vehicle's level apron, which the lot raises with it.
  data.player.position = [5, 1.5, 5];
  // The whole base, since the site's terrain needs its generation tuning and palette.
  const { registry: parking, issues } = load(data);
  expect(issues).toEqual([]);
  const spy = vi.spyOn(vegetation, 'vegetationPlacements');
  const site = new AuthoredSite(1, parking, makeScale(0.5), parking.layouts.get(data.id)!);
  // Trees keep off the vehicle's level apron, so it can drive away.
  const apron = grow(parkedOutline(parking, vehicle), LOT_APRON_M);
  const { reserved } = spy.mock.calls.at(-1)![0];
  spy.mockRestore();
  expect(reserved).toContainEqual({ x0: apron.x0 * 2, x1: apron.x1 * 2, z0: apron.z0 * 2, z1: apron.z1 * 2 });
  if (site.terrain.kind !== 'authored') {
    throw new Error('An authored site consumes authored terrain');
  }
  const ground = createAuthoredGround(site.terrain.ground);
  const outline = parkedOutline(parking, vehicle);
  for (let x = Math.ceil(outline.x0 * 2); x < Math.floor(outline.x1 * 2); x++) {
    for (let z = Math.ceil(outline.z0 * 2); z < Math.floor(outline.z1 * 2); z++) {
      expect((ground.height(x, z, data.ground * 2) + 1) / 2).toBe(vehicle.position[1]);
    }
  }
});

it('refuses a parked vehicle that a member of a horde stands on, though the horde is released clear of it', () => {
  const data = validationLayout('fixture_horde_parking');
  const blueprint = registry.vehicleBlueprints.keys().next().value!;
  const vehicle = { blueprint, placementKey: 'fixture.parked', position: [5, 0.5, 2] as Vec3, facing: 'n' as const };
  data.vehicles = [vehicle];
  const { x0 } = parkedOutline(registry, vehicle);
  const released = (members: number) => {
    data.hordes = [{ id: 'fixture_horde', position: [x0 - 1, 0.5, 2], members: [members, members] }];
    return authoredLayoutIssues(data, registry).filter(([path]) => path === '.vehicles[0]');
  };
  expect(released(1)).toEqual([]);
  expect(released(40)).toContainEqual(['.vehicles[0]', expect.stringContaining('hordes[0]')]);
});

it('refuses a parked vehicle outside the bounds, on a spawn or another vehicle, in a building, off its foundation or its floor', () => {
  const blueprint = registry.vehicleBlueprints.keys().next().value!;
  const parkedAt = (position: Vec3) => ({
    blueprint,
    placementKey: `fixture.${position.join('_')}`,
    position,
    facing: 'n' as const,
  });
  // Validation reads the layout it is given, so every case shares the file's registry.
  const vehicleIssues = (data: SiteLayoutDef) =>
    authoredLayoutIssues(data, registry).filter(([path]) => path.startsWith('.vehicles'));
  const clear = validationLayout('fixture_clear_parking');
  clear.vehicles = [parkedAt([5, 0.5, 2])];
  expect(vehicleIssues(clear)).toEqual([]);
  const onSpawn = structuredClone(clear);
  onSpawn.player.position = [5, 0.5, 2];
  expect(vehicleIssues(onSpawn)).toContainEqual(['.vehicles[0]', 'stands on the player spawn']);
  const pair = structuredClone(clear);
  pair.vehicles!.push({ ...parkedAt([5, 0.5, 2.5]), placementKey: 'fixture.second' });
  expect(vehicleIssues(pair)).toContainEqual(['.vehicles[1]', 'overlaps vehicles[0]']);
  const outside = structuredClone(clear);
  outside.vehicles = [parkedAt([0.5, 0.5, 2])];
  expect(vehicleIssues(outside)).toContainEqual(['.vehicles[0].position', 'outside site bounds']);
  const raised = structuredClone(clear);
  raised.vehicles = [parkedAt([5, 3, 2])];
  expect(vehicleIssues(raised)).toContainEqual(['.vehicles[0].position', 'foundation cut or fill exceeds 1 m']);
  const between = structuredClone(clear);
  between.vehicles = [parkedAt([5, 0.75, 2])];
  expect(vehicleIssues(between)).toContainEqual(['.vehicles[0].position', 'vehicle must stand on a supported surface']);
  // In the lone house's first building, at its floor, the vehicle cuts its walls or furniture.
  const housed = structuredClone(layout);
  const footprintOf = buildingBounds(housed.buildings[0]!, registry.templates.get(housed.buildings[0]!.template)!.size);
  housed.vehicles = [
    parkedAt([
      (footprintOf.x0 + footprintOf.x1) / 2,
      housed.buildings[0]!.position[1] + 0.5,
      (footprintOf.z0 + footprintOf.z1) / 2,
    ]),
  ];
  expect(vehicleIssues(housed).map(([, message]) => message)).toContainEqual(
    expect.stringContaining('collision overlaps solid cell'),
  );
  // Nosed in across the building's east edge, its floor must be the building's lot's.
  const floor = housed.buildings[0]!.position[1] + 0.5;
  const nosedIn = (y: number) => {
    const data = structuredClone(housed);
    data.vehicles = [parkedAt([footprintOf.x1, y, (footprintOf.z0 + footprintOf.z1) / 2])];
    return vehicleIssues(data);
  };
  const straddles = ['.vehicles[0].position', 'straddles the edge of buildings[0] off the level of its lot'];
  expect(nosedIn(floor)).not.toContainEqual(straddles);
  expect(nosedIn(floor + 0.5)).toContainEqual(straddles);
});

it('gives a vehicle nosed into a building a lot, and one wholly inside none', () => {
  const blueprint = registry.vehicleBlueprints.keys().next().value!;
  const building = { x0: 0, z0: 0, x1: 20, z1: 20 };
  const at = (x: number) => ({
    blueprint,
    placementKey: `fixture.${x}`,
    position: [x, 0.5, 10] as Vec3,
    facing: 'n' as const,
  });
  expect(parkedLots(registry, [at(10)], [building])).toEqual([]);
  expect(parkedLots(registry, [at(20)], [building])).toEqual([
    { rect: parkedOutline(registry, at(20)), floor: 0, key: 'vehicle:fixture.20' },
  ]);
});

// The stage boots this site and waits on play, so a site its parked vehicle makes invalid fails only as a timeout.
it("lets the vehicle locker stage's site, its fire engine parked beside the player, pass layout validation", () => {
  const site = parse(SiteLayoutSchema, vehicleLockerStart.layouts[0]);
  expect(site.vehicles?.length).toBeGreaterThan(0);
  expect(authoredLayoutIssues(site, baseRegistry())).toEqual([]);
});

it('refuses unsupported parking bays', () => {
  const data = validationLayout('fixture_supported_bay');
  data.bays = [{ position: [2, data.player.position[1], 2], facing: 'e' }];
  expect(authoredLayoutIssues(data, registry)).toEqual([]);
  data.bays[0]!.position[1] += 1;
  const paths = authoredLayoutIssues(data, registry).map(([path]) => path);
  expect(paths).toContain('.bays[0].position');
});

const layoutTemplateIds = new Set(layout.buildings.map(({ template }) => template));
const layoutActorIds = new Set(layout.actors.map(({ type }) => type));
const layoutSurfaces = new Set([
  ...layout.tracks.map(({ surface }) => surface),
  ...Object.values(siteGenerationOf(registry).vegetation.regionProfiles).map(({ surface }) => surface),
]);
const layoutValidationBase = [
  // Named spawn windows resolve against a day cycle.
  base.find(({ source }) => source === 'dayCycle.json')!,
  // The track surfaces name the landing sounds of what falls on them.
  base.find(({ source }) => source === 'sounds-impact.json')!,
  {
    source: 'layout-validation-support.json',
    data: {
      siteGeneration: [
        {
          ...siteGenerationOf(registry),
          // The support content has no ground blocks beyond the track surface, so no class mixes or stands any.
          vegetation: {
            ...siteGenerationOf(registry).vegetation,
            regionProfiles: Object.fromEntries(
              Object.entries(siteGenerationOf(registry).vegetation.regionProfiles).map(
                ([id, { mix: _mix, knobs: _knobs, ...profile }]) => [id, profile],
              ),
            ),
          },
          palette: {
            terrain: {
              grass: layout.tracks[0]!.surface,
              dirt: layout.tracks[0]!.surface,
              rock: layout.tracks[0]!.surface,
              sand: layout.tracks[0]!.surface,
              water: 'validation_water',
            },
            paving: layout.tracks[0]!.surface,
            trees: {
              trunk: layout.tracks[0]!.surface,
              branch: layout.tracks[0]!.surface,
              leaves: layout.tracks[0]!.surface,
            },
            leafLitter: layout.tracks[0]!.surface,
          },
        },
      ],
      templates: [...layoutTemplateIds].map((id) => {
        const [width, height, depth] = registry.templates.get(id)!.size;
        return {
          id,
          size: [width, height, depth],
          palette: { '.': 'air' },
          layers: Array.from({ length: height }, () => Array.from({ length: depth }, () => '.'.repeat(width))),
        };
      }),
      actors: [...layoutActorIds].map((id) => {
        const actor = structuredClone(registry.actors.get(id)!);
        actor.loot = undefined;
        actor.severedItems = {};
        return actor;
      }),
      actorFigures: fixtureActorFigures(...[...layoutActorIds].map((id) => registry.actors.get(id)!)),
      // The actors' blows and bashes name the strikes that own their damage.
      meleeClasses: [
        ...new Set(
          [...layoutActorIds].flatMap((id) => {
            const { attack, pounce, bashStrike } = registry.actors.get(id)!;
            const moves = [...(attack?.moves ?? []), ...(pounce?.moves ?? [])];
            return [...moves.map(({ strike }) => strike), ...(bashStrike ? [bashStrike] : [])];
          }),
        ),
      ].map((id) => structuredClone(registry.meleeClasses.get(id)!)),
      // The actors name the tool quality that dismembers them, so one tool has to have it.
      items: [
        {
          id: 'layout_blade',
          name: 'Blade',
          category: 'tool',
          weight: 1,
          size: [1, 1],
          tool: {
            qualities: Object.fromEntries(
              [...layoutActorIds].flatMap((id) => {
                const dismember = registry.actors.get(id)!.downed?.dismember;
                return dismember ? [[dismember.quality, dismember.level]] : [];
              }),
            ),
          },
        },
      ],
      sounds: [...new Set([...layoutActorIds].flatMap((id) => Object.values(registry.actors.get(id)!.sounds)))].map(
        (id) => structuredClone(registry.sounds.get(id)!),
      ),
      // The track and cover surfaces are real blocks, minus the footstep sounds this fixture does not carry.
      blocks: [
        ...base
          .filter(({ source }) => source === 'manufactured-blocks.json' || source === 'natural-blocks.json')
          .flatMap(({ data }) => (data as { blocks: { id: string }[] }).blocks)
          .filter(({ id }) => layoutSurfaces.has(id))
          .map(
            ({
              footsteps: _,
              material: _material,
              ...block
            }: {
              id: string;
              footsteps?: unknown;
              material?: unknown;
            }) => block,
          ),
        { id: 'validation_water', name: 'Water', color: '#123456', solid: false, opaque: false, liquid: fixtureLiquid },
        {
          id: 'validation_posts',
          name: 'Posts',
          color: '#123456',
          solid: true,
          opaque: false,
          fencePosts: { widthBlocks: 0.2, spacingBlocks: 1 },
        },
      ],
      layouts: baseLayoutIds.map(validationLayout),
    },
  },
];
const scale = makeScale(0.5);
interface AuthoredTerrainCase {
  site: AuthoredSite;
  sourceLayout: SiteLayoutDef;
  lots: ReturnType<typeof lotOf>[];
  natural: number;
}
const authoredSiteHeight = ({ sourceLayout, lots, natural }: AuthoredTerrainCase, x: number, z: number): number =>
  Math.round(
    layoutHeight(
      sourceLayout,
      lots,
      [(x + 0.5) * scale.blockSize, (z + 0.5) * scale.blockSize],
      natural * scale.blockSize,
    ) / scale.blockSize,
  );
const expectAuthoredSiteHeight = (terrain: AuthoredTerrainCase, x: number, z: number): void =>
  expect(
    terrainFor(terrain.site, terrain.site.registry, scale, terrain.site.seed).surface!.height(x, z, terrain.natural),
  ).toBe(authoredSiteHeight(terrain, x, z));
const expectLotReachUnnoised = (terrain: AuthoredTerrainCase): void => {
  let checked = 0;
  for (const building of terrain.sourceLayout.buildings) {
    const bounds = buildingBounds(building, registry.templates.get(building.template)!.size);
    for (
      let x = Math.floor((bounds.x0 - LOT_REACH_M) / scale.blockSize);
      x < Math.ceil((bounds.x1 + LOT_REACH_M) / scale.blockSize);
      x++
    ) {
      for (
        let z = Math.floor((bounds.z0 - LOT_REACH_M) / scale.blockSize);
        z < Math.ceil((bounds.z1 + LOT_REACH_M) / scale.blockSize);
        z++
      ) {
        const centreX = (x + 0.5) * scale.blockSize;
        const centreZ = (z + 0.5) * scale.blockSize;
        if (lotBlendDistance(bounds, centreX, centreZ) < LOT_BLEND_M) {
          expectAuthoredSiteHeight(terrain, x, z);
          checked += 1;
        }
      }
    }
  }
  expect(checked).toBeGreaterThan(0);
};
const expectTracksUnnoised = (terrain: AuthoredTerrainCase): void => {
  let checked = 0;
  for (const track of terrain.sourceLayout.tracks) {
    const halfWidth = track.width / 2;
    const xs = track.points.map(([x]) => x);
    const zs = track.points.map(([, z]) => z);
    for (
      let x = Math.floor((Math.min(...xs) - halfWidth) / scale.blockSize);
      x < Math.ceil((Math.max(...xs) + halfWidth) / scale.blockSize);
      x++
    ) {
      for (
        let z = Math.floor((Math.min(...zs) - halfWidth) / scale.blockSize);
        z < Math.ceil((Math.max(...zs) + halfWidth) / scale.blockSize);
        z++
      ) {
        const centre: [number, number] = [(x + 0.5) * scale.blockSize, (z + 0.5) * scale.blockSize];
        if (polylineDistance(centre, track.points) <= halfWidth) {
          expectAuthoredSiteHeight(terrain, x, z);
          checked += 1;
        }
      }
    }
  }
  expect(checked).toBeGreaterThan(0);
};
const expectSpawnMarginsUnnoised = (terrain: AuthoredTerrainCase): void => {
  const spawnClearanceRadiusMetres = 2;
  const spawnPoints = [
    [terrain.sourceLayout.player.position[0], terrain.sourceLayout.player.position[2]],
    ...terrain.sourceLayout.actors.map((spawn) => [spawn.position[0], spawn.position[2]]),
    ...terrain.site.placements
      .flatMap(placedSpawns)
      .map((marker) => [marker.pos[0] * scale.blockSize, marker.pos[2] * scale.blockSize]),
  ];
  let checked = 0;
  for (const [spawnX, spawnZ] of spawnPoints) {
    for (
      let x = Math.floor((spawnX! - spawnClearanceRadiusMetres) / scale.blockSize);
      x < Math.ceil((spawnX! + spawnClearanceRadiusMetres) / scale.blockSize);
      x++
    ) {
      for (
        let z = Math.floor((spawnZ! - spawnClearanceRadiusMetres) / scale.blockSize);
        z < Math.ceil((spawnZ! + spawnClearanceRadiusMetres) / scale.blockSize);
        z++
      ) {
        const centreX = (x + 0.5) * scale.blockSize;
        const centreZ = (z + 0.5) * scale.blockSize;
        if (Math.hypot(centreX - spawnX!, centreZ - spawnZ!) <= spawnClearanceRadiusMetres) {
          expectAuthoredSiteHeight(terrain, x, z);
          checked += 1;
        }
      }
    }
  }
  expect(checked).toBeGreaterThan(0);
};
const openGroundHasNoise = (terrain: AuthoredTerrainCase): boolean => {
  for (let x = Math.ceil(terrain.sourceLayout.bounds.x0 / 16) * 16; x < terrain.sourceLayout.bounds.x1; x += 16) {
    for (let z = Math.ceil(terrain.sourceLayout.bounds.z0 / 16) * 16; z < terrain.sourceLayout.bounds.z1; z += 16) {
      const cellX = Math.floor(x / scale.blockSize);
      const cellZ = Math.floor(z / scale.blockSize);
      if (
        terrainFor(terrain.site, terrain.site.registry, scale, terrain.site.seed).surface!.height(
          cellX,
          cellZ,
          terrain.natural,
        ) !== authoredSiteHeight(terrain, cellX, cellZ)
      ) {
        return true;
      }
    }
  }
  return false;
};
const withClearTemplateSpawn = (
  contentRegistry: Registry,
  definition: TemplateDef,
  markerChar: string,
  air: string,
): TemplateDef | undefined => {
  for (const [index, layer] of definition.layers.slice(1).entries()) {
    const y = index + 1;
    for (const [z, row] of layer.entries()) {
      for (let x = 0; x < row.length; x += 1) {
        if (row[x] !== air) {
          continue;
        }
        const layers = definition.layers.map((rows) => [...rows]);
        layers[y]![z] = `${row.slice(0, x)}${markerChar}${row.slice(x + 1)}`;
        const candidate: TemplateDef = {
          ...definition,
          layers,
          palette: {
            ...definition.palette,
            [markerChar]: { spawn: 'shambler', window: { fromGameTimeOfDay: 'dusk' } },
          } as unknown as TemplateDef['palette'],
        };
        if (templateSpawnClearanceIssues(contentRegistry, compileTemplate(contentRegistry, candidate)).length === 0) {
          return candidate;
        }
      }
    }
  }
  return undefined;
};

const minimalLayoutBaselineIssues = buildRegistry([
  ...layoutValidationBase,
  { source: 'layout-test.json', data: { layouts: [layout] } },
]).issues.filter((issue) => issue.source === 'layout-test.json');
const invalid = (data: unknown, message: string) => {
  expect(minimalLayoutBaselineIssues.some((issue) => issue.message.includes(message))).toBe(false);
  const result = buildRegistry([...layoutValidationBase, { source: 'layout-test.json', data: { layouts: [data] } }]);
  expect(result.issues.some((issue) => issue.source === 'layout-test.json' && issue.message.includes(message))).toBe(
    true,
  );
  expect([...result.registry.layouts.keys()]).toEqual(baseLayoutIds); // No rejected fixture layouts; unrelated bundled sites survive.
};
const invalidWithSharedRegistry = (data: SiteLayoutDef, message: string) => {
  expect(authoredLayoutIssues(data, registry).some(([, issue]) => issue.includes(message))).toBe(true);
};
// A non-square building from the layout, so a quarter turn changes its footprint.
const fixtureBuildingSource = layout.buildings.find(({ template }) => {
  const [width, , depth] = registry.templates.get(template)!.size;
  return width !== depth;
})!;
const fixtureBuildingRect = (building: SiteLayoutDef['buildings'][number]) =>
  buildingBounds(building, registry.templates.get(building.template)!.size);
/** One building on flat ground with the player beside it, accepted by both the shared and the minimal registry. */
const acceptedSiteFixture = (): SiteLayoutDef => {
  const empty = validationLayout('fixture_site');
  const { fixedLoot: _, ...source } = fixtureBuildingSource;
  const unplaced = { ...source, position: [0, empty.ground, 0] as [number, number, number], rotation: 0 as const };
  const rect = fixtureBuildingRect(unplaced);
  const span = Math.ceil(Math.max(rect.x1 - rect.x0, rect.z1 - rect.z0));
  const fixture: SiteLayoutDef = {
    ...empty,
    bounds: { x0: 0, z0: 0, x1: span * 4, z1: span * 4 },
    buildings: [{ ...unplaced, storeys: 1, position: [span, empty.ground, span] }],
    player: { position: [span / 2, empty.player.position[1], span / 2], bearing: 0 },
  };
  expect(authoredLayoutIssues(fixture, registry)).toEqual([]);
  expect(
    buildRegistry([
      ...layoutValidationBase,
      { source: 'layout-test.json', data: { layouts: [fixture] } },
    ]).issues.filter((issue) => issue.source === 'layout-test.json'),
  ).toEqual([]);
  return fixture;
};
const fixedLootBuilding = layout.buildings[0]!;
const fixedLootTemplate = compileTemplate(registry, registry.templates.get(fixedLootBuilding.template)!);
const fixedLootContainer = fixedLootTemplate.pieces.find(
  (piece) => registry.furniture.get(piece.furniture)?.container,
)!;
const withFixedLoot = (at: [number, number, number], item: string) => ({
  ...layout,
  buildings: [{ ...fixedLootBuilding, fixedLoot: [{ at, items: [{ item }] }] }, ...layout.buildings.slice(1)],
});

const siteColumns = (site: AuthoredSite, fixture: SiteLayoutDef): [number, number][] => {
  const columns = new Map<string, [number, number]>();
  const addRange = (x0: number, x1: number, z0: number, z1: number) => {
    for (let cx = toChunk(x0); cx <= toChunk(x1); cx++) {
      for (let cz = toChunk(z0); cz <= toChunk(z1); cz++) {
        columns.set(`${cx},${cz}`, [cx, cz]);
      }
    }
  };
  for (const placement of site.placements) {
    const [width, depth] = footprint(placement);
    addRange(
      placement.origin[0],
      placement.origin[0] + width - 1,
      placement.origin[2],
      placement.origin[2] + depth - 1,
    );
  }
  for (const spawn of fixture.actors) {
    const x = Math.floor(spawn.position[0] / scale.blockSize);
    const z = Math.floor(spawn.position[2] / scale.blockSize);
    addRange(x, x, z, z);
  }
  return [...columns.values()];
};

const siteWorld = (site: AuthoredSite, columns: [number, number][], seed: number): World => {
  const world = new World();
  for (const [cx, cz] of columns) {
    for (const chunk of terrainFor(site, site.registry, scale, seed).generateColumn(cx, cz)) {
      world.addChunk(chunk);
    }
  }
  return world;
};

describe('authored layout acceptance', () => {
  it('keeps the fixed camp amalgam clear of authored vehicle routes', () => {
    const playtest = JSON.parse(
      readFileSync('mods/skelly.deadvox.scenario.playtest/layouts-playtest.json', 'utf8'),
    ) as {
      layouts: SiteLayoutDef[];
    };
    const camp = playtest.layouts[0]!;
    const amalgams = camp.actors.filter(({ type }) => type === 'amalgam');
    expect(amalgams.length).toBeGreaterThan(0);
    const { blockSize } = makeScale(0.5);
    for (const marker of amalgams) {
      const body = actorBodyDimensions(registry.actors.get(marker.type)!, blockSize);
      const bodyRadius = Math.hypot(body.halfWidth, body.halfDepth ?? body.halfWidth) * blockSize;
      const nearestTrackEdge = Math.min(
        ...camp.tracks.map(
          (track) => polylineDistance([marker.position[0], marker.position[2]], track.points) - track.width / 2,
        ),
      );

      expect(nearestTrackEdge).toBeGreaterThan(bodyRadius);
    }
  });
  sweepGroup('from a re-admitted base pack', () => {
    it('carries a spawn window from a template marker into its world column', () => {
      const templateSource = base.find((file) => file.source === 'templates.json')!;
      const templateFile = structuredClone(templateSource.data) as { templates: TemplateDef[] };
      const building = layout.buildings[0]!;
      const templateIndex = templateFile.templates.findIndex(({ id }) => id === building.template);
      const definition = templateFile.templates[templateIndex]!;
      const air = Object.entries(definition.palette).find(([, entry]) => entry === 'air')?.[0];
      expect(air).toBeDefined();
      const used = new Set(Object.keys(definition.palette));
      const markerChar = ['@', '$', '?', '!'].find((char) => !used.has(char));
      expect(markerChar).toBeDefined();
      const timedTemplate = withClearTemplateSpawn(registry, definition, markerChar!, air!);
      expect(timedTemplate).toBeDefined();
      templateFile.templates[templateIndex] = timedTemplate!;
      const files = base.map((file) =>
        file.source === templateSource.source ? { source: file.source, data: templateFile } : file,
      );
      const result = buildRegistry([...files, { source: 'layout-test.json', data: { layouts: [layout] } }]);
      expect(result.issues.filter((issue) => issue.source === 'layout-test.json')).toEqual([]);
      const admitted = result.registry.layouts.get(layout.id)!;
      const placement = placementOf(result.registry, admitted.buildings[0]!);
      const expected = placedSpawns(placement).find(({ window }) => window?.fromGameTimeOfDay === 'dusk')!;
      expect(expected.window).toEqual({ fromGameTimeOfDay: 'dusk' });
      const site = new AuthoredSite(1, result.registry, scale, admitted);
      expect(site.actorsIn(toChunk(expected.pos[0]), toChunk(expected.pos[2]))).toContainEqual({
        type: 'shambler',
        pos: expected.pos,
        window: { fromGameTimeOfDay: 'dusk' },
      });
    });
  });
  it('carries a spawn window from an authored marker into its world column', () => {
    const marker = {
      ...layout.actors[0]!,
      position: [5, 0.5, 5] as const,
      chance: 1,
      window: { fromGameTimeOfDay: 'dusk' },
    };
    const timedLayout = { ...validationLayout('timed_spawn_fixture'), actors: [marker] };
    const result = buildRegistry([
      ...layoutValidationBase,
      { source: 'layout-test.json', data: { layouts: [timedLayout] } },
    ]);
    expect(result.issues.filter((issue) => issue.source === 'layout-test.json')).toEqual([]);
    const admitted = result.registry.layouts.get(timedLayout.id)!;
    const site = new AuthoredSite(1, registry, scale, admitted);
    const x = marker.position[0] / scale.blockSize;
    const z = marker.position[2] / scale.blockSize;
    expect(site.actorsIn(toChunk(x), toChunk(z))).toContainEqual({
      type: marker.type,
      pos: [x, marker.position[1] / scale.blockSize, z],
      window: { fromGameTimeOfDay: 'dusk' },
    });
  });

  it('rejects a spawn window whose named and clock ends resolve to the same time', () => {
    const noon = registry.dayCycle!.noonGameTimeOfDay;
    const clockNoon = `${String(Math.floor(noon / 3600)).padStart(2, '0')}:${String(Math.floor((noon % 3600) / 60)).padStart(2, '0')}`;
    const marker = {
      ...layout.actors[0]!,
      position: [5, 0.5, 5] as const,
      window: { fromGameTimeOfDay: 'noon', toGameTimeOfDay: clockNoon },
    };
    const result = buildRegistry([
      ...layoutValidationBase,
      {
        source: 'layout-test.json',
        data: { layouts: [{ ...validationLayout('equal_window_fixture'), actors: [marker] }] },
      },
    ]);
    expect(result.issues.map(({ path, message }) => [path, message])).toContainEqual([
      expect.stringContaining('.actors[0].window'),
      'from and to must differ',
    ]);
  });

  it('rejects an authored horde whose capability provider has no agent', () => {
    const fixture: SiteLayoutDef = {
      ...validationLayout('agentless_horde_fixture'),
      hordes: [{ id: 'group', position: [5, 0.5, 5] }],
    };
    expect(authoredLayoutIssues(fixture, registry)).toEqual([]);
    const type = registry.actors.get(claimedId(registry.actors, 'settlementHorde'))!;
    const agentless = {
      ...registry,
      actors: new Map(registry.actors).set(type.id, { ...type, agent: undefined }),
    };
    expect(authoredLayoutIssues(fixture, agentless)).toContainEqual([
      '.hordes',
      expect.stringContaining('needs an agent'),
    ]);
  });

  it('serves authored hordes only in the columns derived from their layout positions', () => {
    const playtest: SiteLayoutDef = {
      ...validationLayout('horde_columns_fixture'),
      bounds: { x0: 0, z0: 0, x1: 40, z1: 40 },
      hordes: [
        { id: 'near', position: [5, 0.5, 5], releaseTarget: [15, 0.5, 5] },
        { id: 'far', position: [25, 0.5, 25] },
      ],
    };
    const markers = playtest.hordes!;
    const site = new AuthoredSite(1, registry, scale, playtest);
    const expectedIn = (cx: number, cz: number) =>
      markers
        .filter(
          ({ position }) =>
            toChunk(position[0] / scale.blockSize) === cx && toChunk(position[2] / scale.blockSize) === cz,
        )
        .map(({ id, position, releaseTarget }) => ({
          id: `${playtest.id}_${id}`,
          type: claimedId(registry.actors, 'settlementHorde'),
          pos: position.map((metres) => metres / scale.blockSize),
          releaseTarget: releaseTarget?.map((metres) => metres / scale.blockSize),
        }));
    const minX = Math.floor(playtest.bounds.x0 / scale.blockSize / CHUNK) - 1;
    const maxX = Math.ceil(playtest.bounds.x1 / scale.blockSize / CHUNK) + 1;
    const minZ = Math.floor(playtest.bounds.z0 / scale.blockSize / CHUNK) - 1;
    const maxZ = Math.ceil(playtest.bounds.z1 / scale.blockSize / CHUNK) + 1;
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cz = minZ; cz <= maxZ; cz++) {
        const hordes = site.hordesIn(cx, cz);
        for (const { members } of hordes) {
          expect(members).toBeGreaterThanOrEqual(HORDE_MEMBERS[0]);
          expect(members).toBeLessThanOrEqual(HORDE_MEMBERS[1]);
        }
        expect(hordes.map(({ id, type, pos, releaseTarget }) => ({ id, type, pos, releaseTarget }))).toEqual(
          expectedIn(cx, cz),
        );
      }
    }
  });
  it("gives a horde its authored size in place of the settlement horde's", () => {
    const size = 3;
    // Outside the settlement horde's size, so only the authored size can produce it.
    expect(size < HORDE_MEMBERS[0] || size > HORDE_MEMBERS[1]).toBe(true);
    const sized: SiteLayoutDef = {
      ...validationLayout('horde_size_fixture'),
      bounds: { x0: 0, z0: 0, x1: 40, z1: 40 },
      hordes: [{ id: 'small', position: [5, 0.5, 5], members: [size, size] }],
    };
    const site = new AuthoredSite(1, registry, scale, sized);
    const [horde] = site.hordesIn(toChunk(5 / scale.blockSize), toChunk(5 / scale.blockSize));
    expect(horde?.members).toBe(size);
  });
  it('maps a clockwise east bearing to an east-facing authored spawn', () => {
    const east = new AuthoredSite(1, registry, scale, {
      ...layout,
      player: { ...layout.player, bearing: 90 },
    });
    expect(compassBearing(east.spawn.yaw)).toBeCloseTo(90, 8);
  });
  it('rejects floating foundations and buried interior cells even when footprint corners fit', () => {
    const fixture = acceptedSiteFixture();
    const building = fixture.buildings[0]!;
    const rect = fixtureBuildingRect(building);
    invalid(
      {
        ...fixture,
        buildings: [{ ...building, position: [building.position[0], fixture.ground + 2, building.position[2]] }],
      },
      'foundation cut or fill',
    );
    const centre: [number, number] = [(rect.x0 + rect.x1) / 2, (rect.z0 + rect.z1) / 2];
    invalid({ ...fixture, terrain: [{ kind: 'hill', centre, radii: [1, 1], rise: 2 }] }, 'foundation cut or fill');
  });
  it('rejects a player spawn floating above its terrain floor', () => {
    const fixture = acceptedSiteFixture();
    const [x, y, z] = fixture.player.position;
    invalidWithSharedRegistry(
      { ...fixture, player: { ...fixture.player, position: [x, y + 1, z] } },
      'supported surface',
    );
  });
  it('rejects an amalgam whose feet are clear but whose full envelope intersects a building', () => {
    const template: TemplateDef = {
      id: 'spawn_clearance_fixture',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [4, 4, 4],
      palette: { '.': 'air', '#': 'planks', z: { spawn: 'amalgam' } },
      layers: [
        ['####', '####', '####', '####'],
        ['....', '#.z.', '....', '....'],
        ['....', '....', '....', '....'],
        ['....', '....', '....', '....'],
      ],
    };
    const fixtureRegistry = {
      ...registry,
      templates: new Map(registry.templates).set(template.id, template),
    };
    const site = {
      ...validationLayout('spawn_clearance_fixture'),
      buildings: [{ template: template.id, position: [4, 0, 4] as [number, number, number], rotation: 0, storeys: 1 }],
      player: { position: [2, 0.5, 2], bearing: 0 },
      actors: [{ type: 'amalgam', position: [4.8, 0.5, 4.5], chance: 1 }],
    } as SiteLayoutDef;

    const amalgamIssues = authoredLayoutIssues(site, fixtureRegistry).map(([path]) => path);
    const smallActorSite = {
      ...site,
      actors: [{ ...site.actors[0]!, type: 'shambler' }],
    };

    expect(authoredLayoutIssues(smallActorSite, fixtureRegistry).map(([path]) => path)).not.toContain(
      '.actors[0].position',
    );
    expect(amalgamIssues).toContain('.actors[0].position');
  });
  it('rejects an elevated shambler spawn without support', () => {
    const supported = validationLayout('shambler_support_fixture');
    const unsupported = {
      ...supported,
      actors: [{ ...layout.actors[0]!, position: [5, 10.5, 5] as const }],
    };
    const accepted = buildRegistry([
      ...layoutValidationBase,
      { source: 'layout-test.json', data: { layouts: [supported] } },
    ]);
    expect(accepted.issues.filter((issue) => issue.source === 'layout-test.json')).toEqual([]);
    const rejected = buildRegistry([
      ...layoutValidationBase,
      { source: 'layout-test.json', data: { layouts: [unsupported] } },
    ]);
    expect(
      rejected.issues.some(
        (issue) => issue.source === 'layout-test.json' && issue.message.includes('supported surface'),
      ),
    ).toBe(true);
    expect([...rejected.registry.layouts.keys()]).toEqual(baseLayoutIds);
  });
  it('rejects a player spawn on an unsupported building cell', () => {
    const fixture = acceptedSiteFixture();
    const placement = placementOf(registry, fixture.buildings[0]!, fixture.lootContext);
    const [width, depth] = footprint(placement);
    const [x0, y0, z0] = placement.origin;
    const cells = Array.from(
      { length: placement.template.size[1] * width * depth },
      (_, index): Vec3 => [
        x0 + (index % width),
        y0 + Math.floor(index / (width * depth)),
        z0 + (Math.floor(index / width) % depth),
      ],
    );
    const open = cells.find((cell) => {
      const block = placedBlockAt(placement, cell);
      return block !== undefined && registry.blocks[block]?.solid !== true;
    });
    if (open === undefined) {
      throw new Error('fixture building needs a non-solid cell');
    }
    const [bx, by, bz] = open;
    invalidWithSharedRegistry(
      {
        ...fixture,
        player: {
          ...fixture.player,
          position: [(bx + 0.5) * scale.blockSize, (by + 1) * scale.blockSize, (bz + 0.5) * scale.blockSize],
        },
      },
      'supported surface',
    );
  });
  it('has no baseline layout issues for the fields covered by the minimal registry', () => {
    const supportedIssues = minimalLayoutBaselineIssues.filter((issue) => !issue.message.includes('supported surface'));
    expect(supportedIssues).toEqual([]);
  });
  it('rejects ridge primitives with zero width or no non-zero segment', () => {
    const ridge = {
      kind: 'ridge',
      points: [
        [2, 2],
        [4, 2],
      ],
      rise: 1,
      width: 1,
    };
    expect(load({ ...layout, terrain: [ridge] }).issues).toEqual([]);
    invalid({ ...layout, terrain: [{ ...ridge, width: 0 }] }, 'Invalid value');
    invalid(
      {
        ...layout,
        terrain: [
          {
            ...ridge,
            points: [
              [2, 2],
              [2, 2],
            ],
          },
        ],
      },
      'non-zero segment',
    );
  });
  it('rejects hill primitives with non-positive radius or rise', () => {
    const hill = { kind: 'hill', centre: [2, 2], radii: [1, 1], rise: 1 };
    expect(load({ ...layout, terrain: [hill] }).issues).toEqual([]);
    invalid({ ...layout, terrain: [{ ...hill, radii: [0, 1] }] }, 'Invalid value');
    invalid({ ...layout, terrain: [{ ...hill, rise: -1 }] }, 'Invalid value');
  });
  it('rejects fixed loot that names an unknown item', () => {
    invalidWithSharedRegistry(withFixedLoot(fixedLootContainer.pos, 'not_an_item'), 'no item');
  });
  it('rejects fixed loot on a non-container', () => {
    const nonContainer = fixedLootTemplate.pieces.find((piece) => !registry.furniture.get(piece.furniture)?.container)!;
    invalidWithSharedRegistry(withFixedLoot(nonContainer.pos, 'rag'), 'has no container');
  });
  it('rejects fixed container loot that fits no pocket of its furniture', () => {
    const { pockets } = registry.furniture.get(fixedLootContainer.furniture)!.container!;
    const factory = new ItemFactory();
    const oversized = [...registry.itemEconomy.values()].find(
      (row) =>
        lootTypeIssue(registry, row.id, { usage: row.usage, tier: row.tiers[0]! }) === undefined &&
        !pockets.some(
          ({ grid }) => !grid || couldFit(registry, { w: grid[0], h: grid[1] }, factory.create(registry, row.id)),
        ),
    );
    if (oversized === undefined) {
      throw new Error('fixture needs an economy item larger than the container');
    }
    const fixed = withFixedLoot(fixedLootContainer.pos, oversized.id);
    fixed.buildings[0]!.lootContext = { usage: oversized.usage, tier: oversized.tiers[0]! };
    invalidWithSharedRegistry(fixed, 'fits no pocket');
  });
  it('admits fixed stock by building context rather than its container table', () => {
    const [military] = militaryLootItems(registry);
    if (military === undefined) {
      throw new Error('fixture needs a Military-only item');
    }
    const fixed = withFixedLoot(fixedLootContainer.pos, military);
    invalidWithSharedRegistry(fixed, 'outside the source loot context');
    const accepted = structuredClone(fixed);
    accepted.buildings[0]!.lootContext = { usage: ['Military'], tier: 'Tier2' };
    expect(authoredLayoutIssues(accepted, registry)).toEqual([]);
  });
  it('rejects fixed loot without a furniture anchor', () => {
    invalidWithSharedRegistry(withFixedLoot([0, 0, 0], 'rag'), 'no furniture anchor');
  });
  it('rejects an unknown building template', () => {
    invalid({ ...layout, buildings: [{ ...layout.buildings[0], template: 'missing' }] }, 'no template');
  });
  it('reports a placed template with an unknown furniture id instead of throwing', () => {
    const template = {
      id: 'bad_palette',
      size: [1, 1, 1],
      palette: { X: { furniture: 'no_such_furniture' } },
      layers: [['X']],
    };
    const building = { ...layout.buildings[0], template: 'bad_palette', storeys: 1 };
    const data = { templates: [template], layouts: [{ ...layout, id: 'bad_palette_site', buildings: [building] }] };
    const result = buildRegistry([{ source: 'layout-test.json', data }]);
    expect(result.issues.map((issue) => `${issue.path}: ${issue.message}`)).toContain(
      'templates[0].palette["X"].furniture: no furniture "no_such_furniture"',
    );
  });
  it('validates optional windows on authored shambler markers', () => {
    const timed = {
      ...validationLayout('timed_marker_fixture'),
      actors: [
        {
          ...layout.actors[0]!,
          position: [5, 0.5, 5],
          window: { fromGameTimeOfDay: 'dusk', toGameTimeOfDay: 'dawn' },
        },
      ],
    };
    const result = buildRegistry([...layoutValidationBase, { source: 'layout-test.json', data: { layouts: [timed] } }]);
    expect(result.issues.filter((issue) => issue.source === 'layout-test.json')).toEqual([]);
    invalid(
      { ...layout, actors: [{ ...layout.actors[0]!, window: { fromGameTimeOfDay: 'sunset' } }] },
      'expected a named game time or HH:MM',
    );
    invalid(
      {
        ...layout,
        actors: [{ ...layout.actors[0]!, window: { fromGameTimeOfDay: 'dusk', toGameTimeOfDay: 'dusk' } }],
      },
      'from and to must differ',
    );
  });
  it('rejects an unknown shambler type', () => {
    invalid({ ...layout, actors: [{ ...layout.actors[0], type: 'missing' }] }, 'no actor type');
  });
  it('rejects a building whose rotated depth leaves the bounds', () => {
    const fixture = acceptedSiteFixture();
    const building = fixture.buildings[0]!;
    const unrotated = fixtureBuildingRect(building);
    // Flush with both upper bounds unrotated, so the quarter turn's swapped extents overrun one of them.
    const flush = {
      ...building,
      position: [
        fixture.bounds.x1 - (unrotated.x1 - unrotated.x0),
        building.position[1],
        fixture.bounds.z1 - (unrotated.z1 - unrotated.z0),
      ] as [number, number, number],
    };
    expect(
      authoredLayoutIssues({ ...fixture, buildings: [flush] }, registry).filter(([, issue]) =>
        issue.includes('outside site bounds'),
      ),
    ).toEqual([]);
    invalid({ ...fixture, buildings: [{ ...flush, rotation: 90 }] }, 'outside site bounds');
  });
  it('rejects a player spawn on the exclusive upper boundary', () => {
    const fixture = acceptedSiteFixture();
    const [, y, z] = fixture.player.position;
    invalid({ ...fixture, player: { ...fixture.player, position: [fixture.bounds.x1, y, z] } }, 'outside site bounds');
  });
  it('rejects an out-of-bounds shambler even when its chance is zero', () => {
    const fixture = acceptedSiteFixture();
    const [, y, z] = fixture.player.position;
    invalid(
      {
        ...fixture,
        actors: [{ ...layout.actors[0]!, position: [fixture.bounds.x1 + 1, y, z], chance: 0 }],
      },
      'outside site bounds',
    );
  });
  it('rejects a woodland vertex outside the bounds', () => {
    const fixture = acceptedSiteFixture();
    const { x0, z0, x1, z1 } = fixture.bounds;
    invalid(
      {
        ...fixture,
        woodlands: [
          {
            polygon: [
              [x0, z0],
              [x1 + 1, z0],
              [x0, z1],
            ],
            profile: 'woodland',
          },
        ],
      },
      'outside site bounds',
    );
  });
  it('rejects a yard reaching outside the bounds', () => {
    const fixture = acceptedSiteFixture();
    const { x0, z0, x1, z1 } = fixture.bounds;
    invalid({ ...fixture, yards: [{ x0, z0, x1: x1 + 1, z1 }] }, 'outside site bounds');
  });
  it('rejects paving reaching outside the bounds or surfaced in no block', () => {
    const fixture = acceptedSiteFixture();
    const { x0, z0, x1, z1 } = fixture.bounds;
    const paving = (rect: typeof fixture.bounds, surface: string) => ({ ...fixture, paving: [{ rect, surface }] });
    invalid(paving({ x0, z0, x1: x1 + 1, z1 }, fixture.tracks[0]?.surface ?? 'asphalt'), 'outside site bounds');
    invalid(paving({ x0, z0, x1, z1 }, 'no_such_block'), 'no block "no_such_block"');
  });
  it.each(['air', 'validation_water', 'validation_posts'])('rejects paving surfaced in %s, as no ground', (surface) => {
    const fixture = acceptedSiteFixture();
    const data = { ...fixture, paving: [{ rect: fixture.bounds, surface }] };
    const { issues } = buildRegistry([
      ...layoutValidationBase,
      { source: 'layout-test.json', data: { layouts: [data] } },
    ]);
    expect(issues.filter(({ source }) => source === 'layout-test.json')).toEqual([
      expect.objectContaining({
        path: expect.stringContaining('.paving[0].surface'),
        message: expect.stringContaining('not ground'),
      }),
    ]);
  });
  it('checks the track width, not only its centreline, against bounds', () => {
    const fixture = acceptedSiteFixture();
    const { x1, z0, z1 } = fixture.bounds;
    const width = 4;
    // The centreline sits inside the bounds by less than half the track width.
    const x = x1 - width / 4;
    invalid(
      {
        ...fixture,
        tracks: [
          {
            points: [
              [x, z0 + width],
              [x, z1 - width],
            ],
            width,
            surface: layout.tracks[0]!.surface,
          },
        ],
      },
      'outside site bounds',
    );
  });
  it('lets a track end on the bounds only where it meets the edge head-on', () => {
    const fixture = acceptedSiteFixture();
    const { x0, z0, z1 } = fixture.bounds;
    const width = 4;
    const z = (z0 + z1) / 2;
    const track = (points: [number, number][]): SiteLayoutDef => ({
      ...fixture,
      tracks: [{ points, width, surface: layout.tracks[0]!.surface }],
    });
    const trackIssues = (data: SiteLayoutDef) =>
      authoredLayoutIssues(data, registry).filter(([at]) => at.startsWith('.tracks'));
    expect(
      trackIssues(
        track([
          [x0, z],
          [x0 + 2 * width, z],
        ]),
      ),
    ).toEqual([]);
    // The same end met at a slant: its surface's corner leaves the land.
    expect(
      trackIssues(
        track([
          [x0, z],
          [x0 + 2 * width, z + width],
        ]),
      ),
    ).toEqual([['.tracks[0].points[0]', 'outside site bounds']]);
    // A head-on end and a point after it within half the width of the edge: only the end may stand that close.
    expect(
      trackIssues(
        track([
          [x0, z],
          [x0 + width / 4, z],
          [x0 + 2 * width, z],
        ]),
      ),
    ).toEqual([['.tracks[0].points[1]', 'outside site bounds']]);
  });
  it('rejects overlapping rotated building footprints', () => {
    const fixture = acceptedSiteFixture();
    const building = fixture.buildings[0]!;
    const rect = fixtureBuildingRect(building);
    const overlapping = {
      ...building,
      rotation: 90 as const,
      position: [(rect.x0 + rect.x1) / 2, building.position[1], (rect.z0 + rect.z1) / 2] as [number, number, number],
    };
    invalid({ ...fixture, buildings: [building, overlapping] }, 'overlaps buildings[0]');
  });
  it('rejects building positions between half-metre blocks', () => {
    const fixture = acceptedSiteFixture();
    const building = fixture.buildings[0]!;
    const [x, y, z] = building.position;
    invalid({ ...fixture, buildings: [{ ...building, position: [x + 0.25, y, z] }] }, 'snapped to 0.5 m');
  });
  it('rejects a non-quarter-turn building rotation', () => {
    invalid({ ...layout, buildings: [{ ...layout.buildings[0], rotation: 45 }] }, 'quarter turn');
  });
  it('rejects an unknown cover profile', () => {
    invalid({ ...layout, woodlands: [{ ...layout.woodlands[0], profile: 'constructor' }] }, 'no cover profile');
  });
  it('rejects a cover rule naming an unknown cover profile', () => {
    const breakup = { wavelengthMetres: 40, heightMetres: 0, slope: 0, waterMetres: 0 };
    invalid(
      { ...layout, cover: { slopeStepMetres: 2, breakup, rules: [{ id: 'rest', classes: ['constructor'] }] } },
      'no cover profile',
    );
  });
  it('rejects shambler chance outside 0..1', () => {
    invalid({ ...layout, actors: [{ ...layout.actors[0], chance: 1.1 }] }, 'must be 0 to 1');
  });
  it('rejects a zero-width track', () => {
    invalid({ ...layout, tracks: [{ ...layout.tracks[0], width: 0 }] }, 'Invalid value');
  });
  it('rejects a track without a surface block, or whose surface names no block', () => {
    const { surface: _, ...unsurfaced } = layout.tracks[0]!;
    invalid({ ...layout, tracks: [unsurfaced as SiteLayoutDef['tracks'][number]] }, 'missing');
    invalid({ ...layout, tracks: [{ ...layout.tracks[0]!, surface: 'no_such_block' }] }, 'no block "no_such_block"');
  });
  it('rejects bounds without positive area', () => {
    invalid({ ...layout, bounds: { ...layout.bounds, x1: 0 } }, 'positive area');
  });
  it('rejects a foundation elevation between block layers', () => {
    invalid({ ...layout, ground: 21.25 }, 'snapped to 0.5 m');
  });
  it('rejects a layout that shadows a built-in site', () => {
    invalid({ ...layout, id: 'city' }, 'reserved built-in site id');
  });
});

it("keeps noise off each lot's reach, tracks and spawns while varying open ground", () => {
  const ridge = registry.layouts.get('hunting_cabins')!;
  const site = new AuthoredSite(73, registry, scale, ridge);
  const terrain: AuthoredTerrainCase = {
    site,
    sourceLayout: ridge,
    lots: ridge.buildings.map((building) =>
      lotOf(building, buildingBounds(building, registry.templates.get(building.template)!.size)),
    ),
    natural: ridge.ground / scale.blockSize,
  };
  expectLotReachUnnoised(terrain);
  expectTracksUnnoised(terrain);
  expectSpawnMarginsUnnoised(terrain);
  expect(openGroundHasNoise(terrain)).toBe(true);
});

it('keeps authored trees grounded and clear of buildings, roads and spawn', () => {
  const ridge = registry.layouts.get('hunting_cabins')!;
  const site = new AuthoredSite(73, registry, makeScale(0.5), ridge);
  const s = makeScale(0.5).blockSize;
  const natural = ridge.ground / s;
  const buildingsInBlocks = ridge.buildings.map((building) => {
    const rect = buildingBounds(building, registry.templates.get(building.template)!.size);
    return { x0: rect.x0 / s, x1: rect.x1 / s, z0: rect.z0 / s, z1: rect.z1 / s };
  });
  const spawnPoints = [
    [ridge.player.position[0], ridge.player.position[2]],
    ...ridge.actors.map((spawn) => [spawn.position[0], spawn.position[2]]),
    ...site.placements.flatMap(placedSpawns).map((marker) => [marker.pos[0] * s, marker.pos[2] * s]),
  ];
  const spawnMargin = registry.siteGeneration.get('authored')!.vegetation.obstacleMarginMetres;
  expect(site.trees.length).toBeGreaterThan(0);
  expect(
    site.trees.some(
      (tree) =>
        tree.shape === 'young' &&
        !ridge.woodlands.some((wood) => inPolygon([tree.origin[0] * s, tree.origin[2] * s], wood.polygon)),
    ),
  ).toBe(true);
  for (const tree of site.trees) {
    const [x, y, z] = tree.origin;
    expect(y).toBe(terrainFor(site, site.registry, scale, site.seed).surface!.height(x, z, natural) + 1);
    expect(buildingsInBlocks.some((rect) => rectsOverlap(rect, tree.bounds))).toBe(false);
    const centreX = ((tree.bounds.x0 + tree.bounds.x1) / 2) * s;
    const centreZ = ((tree.bounds.z0 + tree.bounds.z1) / 2) * s;
    const radius = (Math.hypot(tree.bounds.x1 - tree.bounds.x0, tree.bounds.z1 - tree.bounds.z0) * s) / 2;
    expect(
      ridge.tracks.some((track) => polylineDistance([centreX, centreZ], track.points) <= track.width / 2 + radius),
    ).toBe(false);
    for (const [spawnX, spawnZ] of spawnPoints) {
      expect(Math.hypot(centreX - spawnX!, centreZ - spawnZ!)).toBeGreaterThan(radius + spawnMargin);
    }
  }
});

it('keeps trees out of an authored building covered by woodland', () => {
  const ridge = registry.layouts.get('hunting_cabins')!;
  const { bounds } = ridge;
  const woodlandLayout: SiteLayoutDef = {
    ...ridge,
    id: 'building-in-woodland-fixture',
    buildings: [],
    tracks: [],
    actors: [],
    woodlands: [
      {
        polygon: [
          [bounds.x0, bounds.z0],
          [bounds.x1, bounds.z0],
          [bounds.x1, bounds.z1],
          [bounds.x0, bounds.z1],
        ],
        profile: 'woodland',
      },
    ],
  };
  const seed = 73;
  const woodlandSite = new AuthoredSite(seed, registry, scale, woodlandLayout);
  const [witness] = woodlandSite.trees;
  if (!witness) {
    throw new Error('woodland fixture needs an unprotected tree witness');
  }
  const sourceBuilding = ridge.buildings[0]!;
  const building: SiteLayoutDef['buildings'][number] = {
    ...sourceBuilding,
    position: [witness.bounds.x0 * scale.blockSize, ridge.ground, witness.bounds.z0 * scale.blockSize],
    rotation: 0,
    storeys: 1,
  };
  const clearanceLayout: SiteLayoutDef = { ...woodlandLayout, buildings: [building] };
  const site = new AuthoredSite(seed, registry, scale, clearanceLayout);
  const metres = buildingBounds(building, registry.templates.get(building.template)!.size);
  const buildingInBlocks = {
    x0: metres.x0 / scale.blockSize,
    x1: metres.x1 / scale.blockSize,
    z0: metres.z0 / scale.blockSize,
    z1: metres.z1 / scale.blockSize,
  };
  expect(rectsOverlap(buildingInBlocks, witness.bounds)).toBe(true);
  expect(site.trees.length).toBeGreaterThan(0);
  expect(site.trees.some((tree) => rectsOverlap(buildingInBlocks, tree.bounds))).toBe(false);
});

it("keeps trees off a layout's yard while the woodland round it still grows", () => {
  const ridge = registry.layouts.get('hunting_cabins')!;
  const { bounds } = ridge;
  const woodland: SiteLayoutDef = {
    ...ridge,
    id: 'yard-in-woodland-fixture',
    buildings: [],
    tracks: [],
    actors: [],
    woodlands: [
      {
        polygon: [
          [bounds.x0, bounds.z0],
          [bounds.x1, bounds.z0],
          [bounds.x1, bounds.z1],
          [bounds.x0, bounds.z1],
        ],
        profile: 'woodland',
      },
    ],
  };
  // The middle half of the land each way, so trees can stand both inside and around it.
  const quarterX = (bounds.x1 - bounds.x0) / 4;
  const quarterZ = (bounds.z1 - bounds.z0) / 4;
  const yard = {
    x0: bounds.x0 + quarterX,
    z0: bounds.z0 + quarterZ,
    x1: bounds.x1 - quarterX,
    z1: bounds.z1 - quarterZ,
  };
  const yardInBlocks = {
    x0: yard.x0 / scale.blockSize,
    x1: yard.x1 / scale.blockSize,
    z0: yard.z0 / scale.blockSize,
    z1: yard.z1 / scale.blockSize,
  };
  const seed = 73;
  const inYard = (grown: AuthoredSite) => grown.trees.filter((tree) => rectsOverlap(yardInBlocks, tree.bounds));
  // Without the yard the woodland grows there, so the yard alone clears it.
  expect(inYard(new AuthoredSite(seed, registry, scale, woodland)).length).toBeGreaterThan(0);
  const site = new AuthoredSite(seed, registry, scale, { ...woodland, yards: [yard] });
  expect(site.trees.length).toBeGreaterThan(0);
  expect(inYard(site)).toEqual([]);
});

it('grounds the exported ridge lots, track and slope trees with order-independent overlapping profiles', () => {
  const ridge = (
    JSON.parse(readFileSync('mods/skelly.deadvox.scenario.hunting-cabins/hunting-cabins.json', 'utf8')) as {
      layouts: SiteLayoutDef[];
    }
  ).layouts[0]!;
  for (const building of ridge.buildings) {
    expect(building.position[1]).toBe(
      defaultFoundation(ridge, buildingBounds(building, registry.templates.get(building.template)!.size)),
    );
  }
  const site = new AuthoredSite(73, registry, scale, ridge);
  const reversed = new AuthoredSite(73, registry, scale, {
    ...ridge,
    terrain: [...ridge.terrain].reverse(),
    buildings: [...ridge.buildings].reverse(),
  });
  const ridgeFeature = ridge.terrain.find((feature) => feature.kind === 'ridge')!;
  const ridgePoint: [number, number] = [
    (ridgeFeature.points[0]![0] + ridgeFeature.points.at(-1)![0]) / 2,
    (ridgeFeature.points[0]![1] + ridgeFeature.points.at(-1)![1]) / 2,
  ];
  const addedHill: SiteLayoutDef['terrain'][number] = {
    kind: 'hill',
    centre: ridgePoint,
    radii: [10, 10],
    rise: 3,
  };
  const terrainHeight = profileHeight(ridge, ...ridgePoint);
  const hillHeight = profileHeight({ ...ridge, terrain: [addedHill] }, ...ridgePoint);
  const overlappingHeight = profileHeight({ ...ridge, terrain: [...ridge.terrain, addedHill] }, ...ridgePoint);
  expect(overlappingHeight).toBe(Math.max(terrainHeight, hillHeight));

  const toCell = (x: number, z: number): [number, number] => [
    Math.floor(x / scale.blockSize),
    Math.floor(z / scale.blockSize),
  ];
  const [ridgeX, ridgeZ] = toCell(...ridgePoint);
  const [playerX, , playerZ] = ridge.player.position;
  const [spawnX, spawnZ] = toCell(playerX, playerZ);
  const natural = ridge.ground / scale.blockSize;
  expect(terrainFor(site, site.registry, scale, site.seed).surface!.height(ridgeX, ridgeZ, natural)).toBeGreaterThan(
    terrainFor(site, site.registry, scale, site.seed).surface!.height(spawnX, spawnZ, natural),
  );

  const blendBuilding = ridge.buildings[0]!;
  const blendBounds = buildingBounds(blendBuilding, registry.templates.get(blendBuilding.template)!.size);
  const blendFixture = { ...ridge, buildings: [blendBuilding] };
  const blendSite = new AuthoredSite(73, registry, scale, blendFixture);
  const blendTargetX = blendBounds.x1 + LOT_APRON_M + LOT_BLEND_M / 2;
  const blendX = Math.floor((blendTargetX - scale.blockSize / 2) / scale.blockSize);
  const blendZ = Math.floor((blendBounds.z0 + blendBounds.z1) / 2 / scale.blockSize);
  const blendCentre: [number, number] = [(blendX + 0.5) * scale.blockSize, (blendZ + 0.5) * scale.blockSize];
  const blendDistance = blendCentre[0] - (blendBounds.x1 + LOT_APRON_M - scale.blockSize / 2);
  expect(Math.abs(blendDistance - LOT_BLEND_M / 2)).toBeLessThanOrEqual(scale.blockSize / 2);
  const authoredProfile = profileHeight(blendFixture, ...blendCentre);
  const [, floorHeight] = blendBuilding.position;
  const blendLow = Math.min(floorHeight, authoredProfile);
  const blendHigh = Math.max(floorHeight, authoredProfile);
  const blendedHeight =
    terrainFor(blendSite, blendSite.registry, scale, blendSite.seed).surface!.height(blendX, blendZ, natural) *
    scale.blockSize;
  expect(blendedHeight).toBeGreaterThanOrEqual(blendLow - scale.blockSize / 2);
  expect(blendedHeight).toBeLessThanOrEqual(blendHigh + scale.blockSize / 2);
  const naturalGap = ridge.ground < blendLow ? blendLow - ridge.ground : ridge.ground - blendHigh;
  expect(naturalGap).toBeGreaterThan(scale.blockSize);

  for (const building of ridge.buildings) {
    const bounds = buildingBounds(building, registry.templates.get(building.template)!.size);
    const [x, z] = toCell((bounds.x0 + bounds.x1) / 2, (bounds.z0 + bounds.z1) / 2);
    expect(terrainFor(site, site.registry, scale, site.seed).surface!.height(x, z, natural)).toBe(
      building.position[1] / scale.blockSize,
    );
  }
  const track = ridge.tracks.find((candidate) => candidate.points.length > 1)!;
  const [start, end] = [track.points[0]!, track.points[1]!];
  const [trackX, trackZ] = toCell((start[0] + end[0]) / 2, (start[1] + end[1]) / 2);
  expect(terrainFor(site, site.registry, scale, site.seed).surface!.top(trackX, trackZ)).toBe(
    registry.blockIds.get(track.surface ?? 'dirt'),
  );
  expect(standingHeight(ridge, [], playerX, playerZ)).toBe(ridge.player.position[1]);

  const isGrounded = (tree: (typeof site.trees)[number]) => {
    const [x, y, z] = tree.origin;
    return y === terrainFor(site, site.registry, scale, site.seed).surface!.height(x, z, natural) + 1;
  };
  expect(site.trees.some(isGrounded)).toBe(true);
  for (const tree of site.trees) {
    expect(isGrounded(tree)).toBe(true);
  }
  const columns = siteColumns(site, ridge);
  const a = siteWorld(site, columns, 73);
  const b = siteWorld(reversed, [...columns].reverse(), 73);
  for (const [key, chunk] of a.chunks) {
    expect(Buffer.from(chunk.toArray().buffer).equals(Buffer.from(b.chunks.get(key)!.toArray().buffer)), key).toBe(
      true,
    );
  }
});

sweepGroup('on a ridge site', () => {
  it('grounds a seed-owned woodland tree in the lot blend rather than on the raw ridge', () => {
    const ridge = structuredClone(registry.layouts.get('hunting_cabins')!);
    const fixture: SiteLayoutDef = {
      ...ridge,
      id: 'ridge_tree_blend',
      buildings: [44, 52, 60, 68, 76, 84].map((cx) => {
        const building = {
          template: 'shed',
          lootContext: registry.templates.get('shed')!.lootContext,
          position: [cx - 1.5, 0, 67.5] as [number, number, number],
          rotation: 90 as const,
        };
        building.position[1] = defaultFoundation(ridge, buildingBounds(building, registry.templates.get('shed')!.size));
        return building;
      }),
      tracks: [],
      woodlands: [
        {
          polygon: [
            [38, 62],
            [90, 62],
            [90, 82],
            [38, 82],
          ],
          profile: 'woodland',
        },
      ],
    };
    expect(load(fixture).issues).toEqual([]);
    const site = new AuthoredSite(28, registry, scale, fixture);
    // Six steep-flank lots offer several tree-cell opportunities in the uphill blend.
    // Protect grounding, not a particular seeded tree mix or canopy position.
    let witnesses = 0;
    for (const tree of site.trees) {
      const [x, y, z] = tree.origin;
      expect(y).toBe(
        terrainFor(site, site.registry, scale, site.seed).surface!.height(x, z, fixture.ground / scale.blockSize) + 1,
      );
      const raw =
        Math.round(profileHeight(fixture, (x + 0.5) * scale.blockSize, (z + 0.5) * scale.blockSize) / scale.blockSize) +
        1;
      if (raw !== y) {
        witnesses += 1;
      }
    }
    expect(witnesses, 'lot blend should affect the grounded height of a woodland tree').toBeGreaterThan(0);
  });
});

it('keeps adjacent lot floors, apron blending and footprint ties independent of building order', () => {
  const lowered = structuredClone(layout);
  const shedIndex = lowered.buildings.findIndex(({ template }) => template === 'shed');
  const houseIndex = lowered.buildings.findIndex(({ storeys }) => (storeys ?? 1) > 1);
  const lowerBuilding = lowered.buildings[shedIndex]!;
  const upperBuilding = lowered.buildings[houseIndex]!;
  lowerBuilding.position[1] = upperBuilding.position[1] - 2;
  const bounds = lowered.buildings.map((building) =>
    buildingBounds(building, registry.templates.get(building.template)!.size),
  );
  const lowerBounds = bounds[shedIndex]!;
  const upperBounds = bounds[houseIndex]!;
  const left = lowerBounds.x0 < upperBounds.x0 ? lowerBounds : upperBounds;
  const right = left === lowerBounds ? upperBounds : lowerBounds;
  const overlapZ0 = Math.max(lowerBounds.z0, upperBounds.z0);
  const overlapZ1 = Math.min(lowerBounds.z1, upperBounds.z1);
  const centerZ = (overlapZ0 + overlapZ1) / 2;
  const lowerIsLeft = left === lowerBounds;
  const apronPoint: [number, number] = [
    lowerIsLeft ? lowerBounds.x1 + LOT_APRON_M / 2 : lowerBounds.x0 - LOT_APRON_M / 2,
    centerZ,
  ];
  const tiePoint: [number, number] = [(left.x1 + right.x0) / 2, centerZ];
  const pointSample = ([x, z]: [number, number]) => [x / scale.blockSize - 0.5, z / scale.blockSize - 0.5] as const;
  const sampleHeights = (site: AuthoredSite) => {
    const lowerCenter = pointSample([(lowerBounds.x0 + lowerBounds.x1) / 2, centerZ]);
    const upperCenter = pointSample([(upperBounds.x0 + upperBounds.x1) / 2, centerZ]);
    return [
      terrainFor(site, site.registry, scale, site.seed).surface!.height(
        ...lowerCenter,
        lowered.ground / scale.blockSize,
      ),
      terrainFor(site, site.registry, scale, site.seed).surface!.height(
        ...pointSample(apronPoint),
        lowered.ground / scale.blockSize,
      ),
      terrainFor(site, site.registry, scale, site.seed).surface!.height(
        ...pointSample(tiePoint),
        lowered.ground / scale.blockSize,
      ),
      terrainFor(site, site.registry, scale, site.seed).surface!.height(
        ...upperCenter,
        lowered.ground / scale.blockSize,
      ),
    ];
  };
  const ordered = new AuthoredSite(1, registry, scale, lowered);
  const reversedLayout = { ...lowered, buildings: [...lowered.buildings].reverse() };
  const reversed = new AuthoredSite(1, registry, scale, reversedLayout);
  const heights = sampleHeights(ordered);
  expect(sampleHeights(reversed)).toEqual(heights);
  expect(heights[0]!).toBe(lowerBuilding.position[1] / scale.blockSize);
  expect(heights[3]!).toBe(upperBuilding.position[1] / scale.blockSize);
  expect(heights[0]!).toBeLessThan(heights[3]!);
  expect(heights[1]!).toBeGreaterThanOrEqual(heights[0]!);
  expect(heights[1]!).toBeLessThan(heights[3]!);
  expect(heights[2]!).toBeGreaterThanOrEqual(heights[0]!);
  expect(heights[2]!).toBeLessThanOrEqual(heights[3]!);

  const apronX = Math.floor(apronPoint[0] / scale.blockSize);
  const apronZ = Math.floor(apronPoint[1] / scale.blockSize);
  const columns = siteColumns(ordered, lowered);
  columns.push([toChunk(apronX), toChunk(apronZ)]);
  const world = siteWorld(ordered, [...new Map(columns.map((column) => [column.join(','), column])).values()], 1);
  const floorY = Math.floor(lowerBuilding.position[1] / scale.blockSize);
  for (let y = floorY + 1; y <= floorY + LOT_APRON_M / scale.blockSize; y++) {
    expect(world.getBlock(apronX, y, apronZ)).toBe(0);
  }
});

it('stamps the rotated multi-storey house deterministically with supported spawns and upstairs furniture', () => {
  const site = new AuthoredSite(1, registry, scale, layout);
  const columns = siteColumns(site, layout);
  const a = siteWorld(site, columns, 1);
  const b = siteWorld(site, [...columns].reverse(), 1);
  for (const [key, chunk] of a.chunks) {
    expect(Buffer.from(chunk.toArray().buffer).equals(Buffer.from(b.chunks.get(key)!.toArray().buffer)), key).toBe(
      true,
    );
  }

  const spawns = columns.flatMap(([cx, cz]) => site.actorsIn(cx, cz));
  const hasFloorAndHeadroom = ({ pos }: (typeof spawns)[number]) =>
    registry.blocks[a.getBlock(pos[0], pos[1] - 1, pos[2])!]?.solid === true &&
    a.getBlock(pos[0], pos[1], pos[2]) === 0;
  expect(spawns.some(hasFloorAndHeadroom)).toBe(true);
  for (const spawn of spawns) {
    expect(hasFloorAndHeadroom(spawn)).toBe(true);
  }

  const furniture = columns.flatMap(([cx, cz]) => site.furnitureIn(cx, cz));
  const multiStoreyIndex = layout.buildings.findIndex((building) => (building.storeys ?? 1) > 1);
  expect(multiStoreyIndex).toBeGreaterThanOrEqual(0);
  const multiStoreyBuilding = layout.buildings[multiStoreyIndex]!;
  const placement = site.placements[multiStoreyIndex]!;
  const perStorey = registry.templates.get(multiStoreyBuilding.template)!.size[1] - 1;
  const hasUpstairsBed = furniture.some(
    ({ spec }) => spec.type === 'bed' && spec.pos[1] > placement.origin[1] + perStorey,
  );
  expect(hasUpstairsBed).toBe(true);

  const optionalLayout = {
    ...layout,
    actors: layout.actors.map((spawn) => ({ ...spawn, chance: 0 })),
  };
  const optional = new AuthoredSite(1, registry, scale, optionalLayout);
  const optionalColumns = siteColumns(optional, optionalLayout);
  expect(optionalColumns.flatMap(([cx, cz]) => optional.actorsIn(cx, cz))).toEqual([]);
});

const coverFixture = () => {
  const tuning = structuredClone(siteGenerationOf(registry));
  tuning.topography.amplitudeMetres = 0;
  tuning.vegetation.openDensity = 0.3;
  tuning.vegetation.regionProfiles = {
    forest: { density: 1, treeMix: ['broadleaf'] },
    pasture: { density: 0.1, treeMix: ['young'] },
  };
  tuning.vegetation.forestDensityField = { wavelengthMetres: 8, seedSalt: 0, floor: 1, gain: 0, ceiling: 1 };
  const local = { ...registry, siteGeneration: new Map([[tuning.id, tuning]]) };
  const plot: SiteLayoutDef = {
    ...validationLayout('cover-fixture'),
    bounds: { x0: 0, z0: 0, x1: 96, z1: 96 },
    ground: 20,
    player: { position: [4, 20.5, 4], bearing: 0 },
    tracks: [
      {
        points: [
          [48, 0],
          [48, 96],
        ],
        width: 4,
        surface: tuning.palette.paving,
      },
    ],
    woodlands: [
      {
        polygon: [
          [0, 0],
          [96, 0],
          [96, 96],
          [0, 96],
        ],
        profile: 'forest',
      },
      {
        polygon: [
          [60, 0],
          [96, 0],
          [96, 96],
          [60, 96],
        ],
        profile: 'pasture',
      },
    ],
  };
  return { local, plot, tuning };
};

it('lets a later low-density field override woodland and the open-ground floor', () => {
  const { local, plot, tuning } = coverFixture();
  const original = new AuthoredSite(7, local, scale, plot);
  const query = terrainFor(original, local, scale, 7).densityAt;
  expect(query(76, 44)).toBe(tuning.vegetation.regionProfiles.pasture!.density);
  expect(query(24, 44)).toBe(tuning.vegetation.regionProfiles.forest!.density);
  const reversed = new AuthoredSite(7, local, scale, { ...plot, woodlands: [...plot.woodlands].reverse() });
  expect(terrainFor(reversed, local, scale, 7).densityAt(76, 44)).toBe(
    tuning.vegetation.regionProfiles.forest!.density,
  );
});

it('changes surface at the covering region’s metre edge, falling back where its profile names no block', () => {
  const { local, plot, tuning } = coverFixture();
  tuning.vegetation.regionProfiles.forest!.surface = tuning.palette.terrain.dirt;
  tuning.vegetation.regionProfiles.forest!.density = 0;
  tuning.vegetation.regionProfiles.pasture!.density = 0;
  const terrain = terrainFor(new AuthoredSite(7, local, scale, plot), local, scale, 7);
  const edge = plot.woodlands[1]!.polygon[0]![0] / scale.blockSize;
  const z = 44 / scale.blockSize;
  expect(terrain.top(edge - 1, z)).toBe(terrain.plan.blocks.dirt);
  expect(terrain.top(edge, z)).toBeUndefined();
});

it('grows nothing on paving that dense woodland would otherwise cover', () => {
  const { local, plot, tuning } = coverFixture();
  tuning.vegetation.regionProfiles.forest!.surface = tuning.palette.terrain.dirt;
  const rect = { x0: 8, z0: 16, x1: 40, z1: 72 };
  const blocks = grow(rect, 0);
  blocks.x0 /= scale.blockSize;
  blocks.x1 /= scale.blockSize;
  blocks.z0 /= scale.blockSize;
  blocks.z1 /= scale.blockSize;
  const grown = (data: SiteLayoutDef) => {
    const site = new AuthoredSite(7, local, scale, data);
    return {
      terrain: terrainFor(site, local, scale, 7),
      trees: site.trees.filter((tree) => rectsOverlap(blocks, tree.bounds)),
    };
  };
  const bare = grown(plot);
  const paved = grown({ ...plot, paving: [{ rect, surface: tuning.palette.paving }] });
  const [x, z] = [(blocks.x0 + blocks.x1) / 2, (blocks.z0 + blocks.z1) / 2];
  // Without the paving the forest stands there, on its own floor, so only the paving clears it.
  expect(bare.trees.length).toBeGreaterThan(0);
  expect(bare.terrain.densityAt(24, 44)).toBeGreaterThan(0);
  expect(paved.trees).toEqual([]);
  expect(paved.terrain.densityAt(24, 44)).toBe(0);
  expect(paved.terrain.top(x, z)).toBe(local.blockIds.get(tuning.palette.paving));
});

it('leaves a crossing track its surface, and water its shore and bed, where paving lies over them', () => {
  const { local, tuning } = coverFixture();
  const surface = tuning.palette.paving;
  const plot: SiteLayoutDef = {
    ...validationLayout('paving-order'),
    bounds: { x0: 0, z0: 0, x1: 40, z1: 40 },
    paving: [{ rect: { x0: 8, z0: 8, x1: 38, z1: 38 }, surface }],
    tracks: [
      {
        points: [
          [0, 16],
          [40, 16],
        ],
        width: 4,
        surface: tuning.palette.terrain.dirt,
      },
    ],
    water: [
      {
        level: 1,
        polygon: [
          [26, 26],
          [34, 26],
          [34, 34],
          [26, 34],
        ],
        shore: 1,
      },
    ],
  };
  const terrain = terrainFor(new AuthoredSite(7, local, scale, plot), local, scale, 7);
  const topAt = (x: number, z: number) => terrain.top(x / scale.blockSize, z / scale.blockSize);
  expect(topAt(20, 24)).toBe(local.blockIds.get(surface));
  expect(topAt(20, 16)).toBe(terrain.plan.blocks.dirt);
  expect(terrain.water(30 / scale.blockSize, 30 / scale.blockSize)).toBeDefined();
  expect(topAt(30, 30)).toBe(terrain.plan.blocks.sand);
  expect(topAt(25, 30)).toBe(terrain.plan.blocks.sand);
});

it('uses the vegetation density query for cloneable baseline cover and mandatory clearances', () => {
  const { local, plot } = coverFixture();
  const spy = vi.spyOn(vegetation, 'vegetationPlacements');
  try {
    const site = new AuthoredSite(7, local, scale, plot);
    const supplied = spy.mock.calls.at(-1)![0].density;
    expect(typeof supplied).toBe('function');
    const terrain = terrainFor(site, local, scale, 7);
    const restored = createTerrainEvaluator(structuredClone(terrain.plan));
    for (const [x, z] of [
      [24, 44],
      [76, 44],
      [48, 44],
      [4, 4],
    ] as const) {
      expect(terrain.densityAt(x, z)).toBe((supplied as (x: number, z: number) => number)(x, z));
      expect(restored.densityAt(x, z)).toBe(terrain.densityAt(x, z));
    }
    expect(terrain.densityAt(48, 44)).toBe(0);
    expect(terrain.densityAt(4, 4)).toBe(0);
    expect(site.trees.length).toBeGreaterThan(0);
  } finally {
    spy.mockRestore();
  }
});

// Each declared way answers one march: the columns out along a hall's front, at the doorway's x, from the doorstep
// to the road, all read off the site the layout builds. Nothing pins the fixture's numbers; the hall's own
// position and the road the terrain draws carry the case.
describe('a building type declares its local way from the road connection to its door', () => {
  const source = buildRegistry(doorTrailLookSources()).registry;
  const tuning = structuredClone(siteGenerationOf(source));
  tuning.vegetation.regionProfiles.test = { density: 0, treeMix: ['young'], surface: tuning.palette.terrain.rock };
  const local = { ...source, siteGeneration: new Map([[tuning.id, tuning]]) };
  const plot: SiteLayoutDef = {
    ...local.layouts.get('doorTrailLook')!,
    yards: [{ x0: -12, x1: -10, z0: 0, z1: 2 }],
    cover: {
      slopeStepMetres: 2,
      breakup: { wavelengthMetres: 40, heightMetres: 0, slope: 0, waterMetres: 0 },
      rules: [{ id: 'rest', classes: ['test'] }],
    },
  };
  const site = new AuthoredSite(1, local, scale, plot);
  const terrain = terrainFor(site, local, scale, site.seed);

  it('covers the blend but leaves square aprons, plots, yards and off-site ground alone across plan transfer', () => {
    const { blockSize: s } = scale;
    const [left, , back] = plot.buildings[0]!.position;
    const { grass, rock } = terrain.plan.blocks;
    const transfer = structuredClone(terrain.plan);
    if (transfer.site.kind !== 'authored') {
      throw new Error('Expected hall placements');
    }
    const retained = createTerrainEvaluator({
      ...transfer,
      site: {
        ...transfer.site,
        placements: transfer.site.placements.map(({ template, ...placement }) => ({
          ...placement,
          template: { ...template, ground: new Uint8Array(template.blocks.length).fill(1) },
        })),
      },
    });
    for (const evaluator of [terrain, retained]) {
      for (const [xm, zm, expected] of [
        [left - LOT_APRON_M - s, back - LOT_APRON_M, rock],
        [left - LOT_APRON_M, back - LOT_APRON_M, grass],
        [left, back, grass],
        [-11, 1, grass],
        [-10, 1, rock],
        [plot.bounds.x1, 0, grass],
      ] as const) {
        const x = xm / s;
        const z = zm / s;
        const y = evaluator.height(x, z);
        const chunk = evaluator.generateBaseChunk([toChunk(x), toChunk(y), toChunk(z)]);
        expect(chunk.get(x - chunk.cx * CHUNK, y - chunk.cy * CHUNK, z - chunk.cz * CHUNK)).toBe(expected);
        expect(evaluator.top(x, z) ?? grass).toBe(expected);
      }
      const x = left / s;
      const z = back / s;
      const y = evaluator.height(x, z);
      const floor = evaluator.generateChunk([toChunk(x), toChunk(y), toChunk(z)]);
      expect(floor.get(x - floor.cx * CHUNK, y - floor.cy * CHUNK, z - floor.cz * CHUNK)).toBe(
        evaluator === retained ? grass : local.blockIds.get('concrete'),
      );
    }
  });

  /** The doorway's x and the columns from the doorstep out along the hall's front, until past the layout's bound;
   * `out` names the front's outward direction in columns, so a turned hall marches its own way. */
  const frontLine = (templateId: string, out: -1 | 1): { doorX: number; columns: number[] } => {
    const building = plot.buildings.find((candidate) => candidate.template === templateId)!;
    const originX = Math.floor(building.position[0] / scale.blockSize);
    // The hall's two-cell doorway centres on cells 2 and 3 of a six-wide front; a half turn mirrors it.
    const doorX = originX + (out === -1 ? 3 : 2);
    const face = Math.floor(building.position[2] / scale.blockSize) + (out === -1 ? -1 : 6);
    const bound = (out === -1 ? plot.bounds.z0 : plot.bounds.z1) / scale.blockSize;
    const columns: number[] = [];
    for (let z = face; out === -1 ? z >= bound : z <= bound; z += out) {
      columns.push(z);
    }
    return { doorX, columns };
  };

  it('trods a declared trail from the road connection to the door, and only there', () => {
    const dirt = local.blockIds.get('dirt')!;
    const asphalt = local.blockIds.get('asphalt')!;
    const { doorX, columns } = frontLine('door_trail_hall', 1);
    const tops = columns.map((z) => terrain.top(doorX, z));
    const roadAt = tops.indexOf(asphalt);
    expect(roadAt).toBeGreaterThan(0);
    // The way runs whole from the doorstep to the road's edge, and the road, not the trail, covers what follows.
    expect(tops.slice(0, roadAt).every((top) => top === dirt)).toBe(true);
    // The way stays local: columns off the doorway's line keep the ground the terrain would show.
    const beside = columns.map((z) => terrain.top(doorX + 3, z));
    expect(beside.slice(0, roadAt)).not.toContain(dirt);
  });

  it('climbs declared steps from the road connection up to the door', () => {
    const stone = local.blockIds.get('dressed_stone')!;
    const asphalt = local.blockIds.get('asphalt')!;
    const building = plot.buildings.find((candidate) => candidate.template === 'door_steps_hall')!;
    const { doorX, columns } = frontLine('door_steps_hall', -1);
    const tops = columns.map((z) => terrain.top(doorX, z));
    const heights = columns.map((z) => terrain.height(doorX, z));
    const roadAt = tops.indexOf(asphalt);
    expect(roadAt).toBeGreaterThan(0);
    expect(tops.slice(0, roadAt).every((top) => top === stone)).toBe(true);
    // The doorstep stands at the door's own ground, and the way meets the road at the road's own ground.
    expect(heights[0]).toBe(Math.round(building.position[1] / scale.blockSize));
    expect(Math.min(...heights.slice(0, roadAt + 1))).toBe(heights[roadAt]);
    expect(heights[0]! - heights[roadAt]!).toBeGreaterThan(0);
    // Going north toward the road the climb only descends, one tread at a time.
    for (let i = 0; i < roadAt; i++) {
      expect(heights[i]! - heights[i + 1]!).toBeGreaterThanOrEqual(0);
      expect(heights[i]! - heights[i + 1]!).toBeLessThanOrEqual(1);
    }
  });

  it('places the doorstep on the turned front face', () => {
    // The trail hall is turned a half turn, so its front is its south face and its door faces the southern road.
    const building = plot.buildings.find((candidate) => candidate.template === 'door_trail_hall')!;
    const placements = plot.buildings.map((candidate) => placementOf(local, candidate, plot.lootContext));
    const { trails } = layoutApproaches(local, plot, placements);
    const bounds = buildingBounds(building, local.mapAssemblies.get('door_trail_hall')!.size);
    const trail = trails.find(({ points }) => points.at(-1)![0] >= bounds.x0 && points.at(-1)![0] <= bounds.x1)!;
    const door = trail.points.at(-1)!;
    const connection = trail.points[0]!;
    // The doorstep stands on the turned face's line, at the doorway's midline, and the connection lies beyond it.
    expect(door[1]).toBe(bounds.z1);
    expect(door[0]).toBeGreaterThanOrEqual(bounds.x0);
    expect(door[0]).toBeLessThanOrEqual(bounds.x1);
    expect(connection[1]).toBeGreaterThan(bounds.z1);
  });
});

describe('a vehicle a template parks', () => {
  const blueprint = 'hatchback';
  const [wide, high, deep] = parkedRoom(registry, { blueprint, facing: 'e' }, 0.5).size;
  /** A floor under the car's room and nowhere else, one column of bare cells to the west and a row to the south. */
  const carPark = (entry: object = { blueprint, facing: 'e' }, short = 0): TemplateDef => {
    const rows = (mark: string) => [
      ...Array.from({ length: deep }, () => `.${mark.repeat(wide - short)}${'.'.repeat(short + 1)}`),
      '.'.repeat(wide + 2),
    ];
    return {
      id: 'fixture_car_park',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [wide + 2, high + 1, deep + 1],
      palette: { '.': 'air', F: 'planks', V: { vehicle: entry } } as TemplateDef['palette'],
      layers: [rows('F'), ...Array.from({ length: high }, () => rows('V'))],
    };
  };
  const wall: TemplateDef = {
    id: 'fixture_wall',
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    size: [1, 3, 1],
    palette: { '#': 'planks' },
    layers: [['#'], ['#'], ['#']],
  };
  const parking = {
    ...registry,
    templates: new Map(registry.templates).set('fixture_car_park', carPark()).set(wall.id, wall),
  } as Registry;
  const building = { template: 'fixture_car_park', position: [1, 0, 1] as Vec3, rotation: 0 as const };
  /** The middle of the car's room, standing on its floor. */
  const middle: Vec3 = [1 + (1 + wide / 2) * 0.5, 0.5, 1 + deep * 0.25];
  const parkingLot = (id: string): SiteLayoutDef => {
    const data = validationLayout(id);
    data.buildings = [building];
    data.player.position = [8, 0.5, 8];
    return data;
  };

  it('turns with its template, on the floor drawn under it, keyed by the world cell it stands on', () => {
    const template = compileTemplate(parking, carPark());
    const floor = parking.blockIds.get('planks');
    const at = ([x, z]: [number, number], turn: 0 | 1 | 2 | 3) => {
      const placement = { template, origin: [x, 4, z] as Vec3, turn };
      const [vehicle, ...more] = placedVehicles(placement);
      expect(more).toEqual([]);
      const { min, max } = placementBounds(placement);
      const columns: (readonly [number, number])[] = [];
      const [x0, , z0] = min;
      for (let cx = x0; cx < max[0]; cx++) {
        for (let cz = z0; cz < max[2]; cz++) {
          if (placedBlockAt(placement, [cx, 4, cz]) === floor) {
            columns.push([cx, cz] as const);
          }
        }
      }
      return { vehicle: vehicle!, columns };
    };
    const posed = ([0, 1, 2, 3] as const).map((turn) => {
      const { vehicle, columns } = at([10, 20], turn);
      const outline = parkedOutline(parking, vehicle);
      // In metres, the drawn floor's middle and edges: the car's outline is centred on them and inside them.
      const span = (axis: 0 | 1) => {
        const cells = columns.map((column) => column[axis]);
        return [Math.min(...cells) * 0.5, (Math.max(...cells) + 1) * 0.5] as const;
      };
      const [west, east] = span(0);
      const [north, south] = span(1);
      expect((outline.x0 + outline.x1) / 2).toBeCloseTo((west + east) / 2);
      expect((outline.z0 + outline.z1) / 2).toBeCloseTo((north + south) / 2);
      expect(outline.x0).toBeGreaterThanOrEqual(west - 1e-6);
      expect(outline.x1).toBeLessThanOrEqual(east + 1e-6);
      expect(outline.z0).toBeGreaterThanOrEqual(north - 1e-6);
      expect(outline.z1).toBeLessThanOrEqual(south + 1e-6);
      expect(vehicle.position[1]).toBe(2.5);
      // Every solid box of the car, from the middle of its outline.
      const [cx, cz] = [(outline.x0 + outline.x1) / 2, (outline.z0 + outline.z1) / 2];
      return parkedBoxes(parking, vehicle).map(({ min, max }) => [min[0] - cx, min[2] - cz, max[0] - cx, max[2] - cz]);
    });
    // A quarter turn of the template takes each cell's x to z and its z to minus x, and the car's solids go with it.
    // To the millimetre, off the half where float noise would round the two ways.
    const sorted = (boxes: number[][]) =>
      boxes.map((box) => box.map((v) => Math.round(v * 1000 + 0.137)).join()).sort(compareCodeUnits);
    let expected = posed[0]!;
    for (const turn of [1, 2, 3]) {
      expected = expected.map(([x0, z0, x1, z1]) => [-z1!, x0!, -z0!, x1!]);
      expect(sorted(posed[turn]!)).toEqual(sorted(expected));
    }
    expect(sorted(posed[1]!)).not.toEqual(sorted(posed[0]!));
    const key = (origin: [number, number]) => at(origin, 0).vehicle.placementKey;
    expect(key([10, 20])).toBe(key([10, 20]));
    expect(new Set([key([10, 20]), key([11, 20]), key([10, 21])]).size).toBe(3);
  });

  it('is one of the vehicles of a site that places the template', () => {
    const data = parkingLot('fixture_template_parking');
    const site = new AuthoredSite(1, parking, makeScale(0.5), data);
    const placed = site.placements.flatMap(placedVehicles);
    expect(placed).toHaveLength(1);
    expect(site.vehicles).toEqual(placed);
  });

  it('is refused in a wall, on a spawn or on a parked vehicle', () => {
    const issues = (change: (data: SiteLayoutDef) => void = () => undefined) => {
      const data = parkingLot('fixture_template_clearance');
      change(data);
      return authoredLayoutIssues(data, parking)
        .filter(([path]) => path.includes('vehicle'))
        .map(([, message]) => message);
    };
    expect(issues()).toEqual([]);
    expect(
      issues((data) => data.buildings.push({ template: wall.id, position: [middle[0], 0, middle[2]], rotation: 0 })),
    ).toEqual([expect.stringContaining('collision overlaps solid cell')]);
    expect(
      issues((data) => {
        data.player.position = [...middle];
      }),
    ).toEqual(['stands on the player spawn']);
    expect(
      issues((data) => {
        data.vehicles = [{ blueprint, placementKey: 'fixture.on_top', position: [...middle], facing: 'e' }];
      }),
    ).toEqual(['overlaps vehicles[0]']);
  });

  it('stands clear of a car parked on a floor over it and of a spawn over its roof', () => {
    // The car park with its floor laid again over the car's room.
    const park = carPark();
    const decked = {
      ...park,
      id: 'fixture_decked_park',
      size: [park.size![0], park.size![1] + 1, park.size![2]],
      layers: [...park.layers!, park.layers![0]!],
    } as TemplateDef;
    const content = { ...parking, templates: new Map(parking.templates).set(decked.id, decked) } as Registry;
    const onDeck: Vec3 = [middle[0], middle[1] + (high + 1) * 0.5, middle[2]];
    const deckedLot = (id: string) => ({ ...parkingLot(id), buildings: [{ ...building, template: decked.id }] });
    const stacked = deckedLot('fixture_stacked_parking');
    stacked.vehicles = [{ blueprint, placementKey: 'fixture.on_deck', position: onDeck, facing: 'e' }];
    expect(authoredLayoutIssues(stacked, content)).toEqual([]);
    const overhead = deckedLot('fixture_spawn_overhead');
    overhead.player.position = onDeck;
    expect(authoredLayoutIssues(overhead, content)).toEqual([]);
  });

  it('is judged where the given placements put it, not where the layout without a seed would', () => {
    // The layout's own building parks nothing, as a slot may at one seed and not at another.
    const bare = { ...carPark(), id: 'fixture_bare_park' };
    const unparked = { ...bare, palette: { ...bare.palette, V: 'air' } } as TemplateDef;
    const content = { ...parking, templates: new Map(parking.templates).set(unparked.id, unparked) } as Registry;
    const data = parkingLot('fixture_drawn_parking');
    data.player.position = [...middle];
    const drawn = layoutPieces(content, 1, data).buildings;
    data.buildings = [{ ...building, template: unparked.id }];
    const messages = (placements?: typeof drawn) =>
      authoredLayoutIssues(data, content, placements)
        .filter(([path]) => path.includes('vehicle'))
        .map(([, message]) => message);
    expect(messages()).toEqual([]);
    expect(messages(drawn)).toEqual(['stands on the player spawn']);
  });

  it('keys what it parks where no author can write one', () => {
    const [parked] = placedVehicles(layoutPieces(parking, 1, parkingLot('fixture_keyed_parking')).buildings[0]!);
    const data = parkingLot('fixture_borrowed_key');
    data.vehicles = [{ blueprint, placementKey: parked!.placementKey, position: [8, 0.5, 4], facing: 'e' }];
    expect(() => parse(SiteLayoutSchema, data)).toThrow('which keys the vehicles building plans park');
  });

  it('is refused where its box is too small, its blueprint no whole vehicle or its state unknown', () => {
    const refusals = (template: TemplateDef, vehicleBlueprints: unknown[] = []) =>
      buildRegistry([...base, { source: 'fixture-car-park.json', data: { templates: [template], vehicleBlueprints } }])
        .issues.filter(({ source }) => source === 'fixture-car-park.json')
        .map(({ path, message }) => `${path.slice(path.indexOf('.palette'))} ${message}`);
    expect(refusals(carPark())).toEqual([]);
    expect(refusals(carPark(undefined, 1))).toEqual([
      expect.stringContaining(`.vehicle "${blueprint}" facing e needs a box of ${wide} × ${high} × ${deep} cells`),
    ]);
    // A car of the test's own with its engine out, and all that rests on it.
    const whole = registry.vehicleBlueprints.get(blueprint)!;
    const engine = whole.fittings.filter(({ part }) => registry.items.get(part)!.vehicle!.engine).map(({ id }) => id);
    const gone = fallenWith(whole.fittings, engine);
    const half = { ...whole, id: 'fixture_half_car', fittings: whole.fittings.filter(({ id }) => !gone.has(id)) };
    const parked = carPark({ blueprint: half.id, facing: 'e' });
    expect(refusals(parked, [half])).toContainEqual(expect.stringMatching(NOT_WHOLE));
    expect(refusals(carPark({ blueprint, facing: 'e', state: 'fixture_missing_state' }))).toContainEqual(
      expect.stringContaining('.vehicle.state '),
    );
  });
});
