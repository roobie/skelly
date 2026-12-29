import { lotChoices, type PlannedLot } from './cityLots.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { type PlacementLootSource, pieceItemIssues, placementLootIssues } from './placementLoot.ts';
import { composeStart, type ScenarioStart, type StartPlacementDef, startTemplate } from './scenarioStart.ts';
import type { ComposedSiteDef } from './schema/scenarios.ts';
import type { StartDef } from './schema/starts.ts';
import type { CityScenarioDef, FixedLootOverrideDef, ScenarioDef, TemplateDef } from './schema.ts';
import { admittedChoices, cityRowDepth, frontFacingTurn, streetPropRows } from './settlementPools.ts';
import {
  type CompiledTemplate,
  cellsOf,
  compileAssembly,
  compileTemplate,
  footprint,
  type Placement,
  pieceSize,
  placedGroundLoot,
  placedPieces,
  placedPoint,
  templateResolves,
} from './templates.ts';

const PIECE_PATH = /^\.pieces\[(\d+)\]/;

export interface ScenarioComposition {
  /** Absent in a city-only build: no start is selected, so nothing roots a playable run. */
  readonly start?: ScenarioStart;
  readonly leads: readonly Placement[];
  readonly leadFaces?: readonly (Readonly<Vec3> | undefined)[];
  readonly events: readonly Placement[];
  readonly landmarks: readonly Placement[];
  readonly lootSources: readonly PlacementLootSource[];
  readonly objective: Readonly<Vec3>;
  readonly objectiveFace: Readonly<Vec3>;
  readonly retreat: Readonly<Vec3>;
  readonly resources: readonly ScenarioResource[];
  readonly storeys: readonly { readonly id: string; readonly standing: Readonly<Vec3> }[];
  readonly seals: readonly {
    readonly doors: readonly Readonly<Vec3>[];
    readonly key: Readonly<Vec3>;
    /** The card is stock in the fixed container anchored at `key`, not ground loot there. */
    readonly held?: true;
    readonly standing: Readonly<Vec3>;
  }[];
  readonly stairs: readonly { readonly upper: Readonly<Vec3>; readonly lower: Readonly<Vec3> }[];
  readonly descents: readonly {
    readonly ladder: Readonly<Vec3>;
    readonly upper: Readonly<Vec3>;
    readonly lower: Readonly<Vec3>;
  }[];
}

export interface ScenarioResource {
  readonly at: Readonly<Vec3>;
  readonly standing: Readonly<Vec3>;
  /** A lot's resource is reached from the start's feet; a service resource through the lab's storeys. */
  readonly lot?: string;
  readonly key?: {
    readonly at: Readonly<Vec3>;
    readonly standing: Readonly<Vec3>;
    readonly climbs: readonly {
      readonly ladder: Readonly<Vec3>;
      readonly upper: Readonly<Vec3>;
      readonly lower: Readonly<Vec3>;
    }[];
  };
}

type CompositionDef = NonNullable<CityScenarioDef['composition']>;
type Lot = NonNullable<CityScenarioDef['city']['lots']>[number];
type Issue = [string, string];
type ExtraKind = 'leads' | 'landmarks' | 'incidentalTemplates';

const leadPlacementIssues = (scenario: CityScenarioDef, index: number, size: Vec3): Issue[] => {
  const lead = scenario.composition!.leads[index]!;
  const { city } = scenario;
  const path = `.composition.leads[${index}]`;
  if (lead.lot) {
    const parent = city.lots?.find((lot) => lot.id === lead.lot);
    return parent?.source && parent.source.kind !== 'pool' && lead.at && lead.standing
      ? []
      : [[path, 'a named lead needs a fixed building lot, local placement and readable standing pose']];
  }
  return [size[0], size[2]].some((extent) => extent > city.street / 2 - 1)
    ? [[path, 'public lead must fit beside its street junction']]
    : [];
};

/**
 * An incidental utility fills an ordinary city row with its declared front to the street, so its front-facing
 * footprint must fit the row the fill turns it into.
 */
const incidentalFitsRow = (template: TemplateDef, city: CityScenarioDef['city']): boolean => {
  const [along, depth] = footprint({ template, turn: frontFacingTurn(template.access?.front) });
  return along <= city.blockX - 2 * city.pad && 2 * depth <= city.blockZ - 2 * city.pad;
};

const extraTemplateIssues = (
  registry: Registry,
  scenario: CityScenarioDef,
  service: CompiledTemplate,
  { id, index, kind }: { id: string; index: number; kind: ExtraKind },
): Issue[] => {
  const path = `.composition.${kind}[${index}]`;
  const template = registry.templates.get(id);
  if (!(template && templateResolves(registry, template))) {
    return [[path, `missing or unresolved template "${id}"`]];
  }
  const issues: Issue[] = [];
  const { city } = scenario;
  const side = Math.max(service.size[0], service.size[2]);
  if (kind === 'leads') {
    issues.push(...leadPlacementIssues(scenario, index, template.size));
    const compiled = compileTemplate(registry, template);
    const { pieces } = compiled;
    const fixedLoot = scenario.composition!.leads[index]!.fixedLoot ?? [];
    issues.push(
      ...placementLootIssues({ registry, context: template.lootContext }, compiled, fixedLoot, `${path}.fixedLoot`),
    );
    const readableItem = fixedLoot.some((source) =>
      source.items.some((item) => registry.items.get(item.item)?.readable),
    );
    if (!(readableItem || pieces.some((piece) => registry.furniture.get(piece.furniture)?.readable))) {
      issues.push([path, 'public lead needs an ordinary readable source']);
    }
  } else if (kind === 'landmarks') {
    if (
      !scenario.composition?.landmarkPositions &&
      (side + 4 + template.size[0] > city.blockX - 2 * city.pad ||
        index * Math.floor(side / 2) + template.size[2] > side)
    ) {
      issues.push([path, 'landmark must fit outside every service turn in the reserved block']);
    }
  } else if (!incidentalFitsRow(template, city)) {
    issues.push([path, 'incidental utility must fit an ordinary city row']);
  }
  return issues;
};

const localAnchorIssues = (registry: Registry, composition: CompositionDef, service: CompiledTemplate): Issue[] => {
  const issues: Issue[] = [];
  const anchor = (point: Vec3, path: string): void => {
    if (point.some((value, axis) => value < 0 || value >= service.size[axis]!)) {
      issues.push([path, 'anchor outside service excavation']);
    }
  };
  anchor(composition.objective, '.composition.objective');
  anchor(composition.objectiveFace, '.composition.objectiveFace');
  anchor(composition.retreat, '.composition.retreat');
  if (
    !service.pieces.some(
      (piece) =>
        piece.pos.join(',') === composition.objective.join(',') &&
        registry.furniture.get(piece.furniture)?.scenarioGoal,
    )
  ) {
    issues.push(['.composition.objective', 'objective needs a scenario-goal furniture anchor']);
  }
  composition.storeys.forEach((storey, index) => {
    anchor(storey.standing, `.composition.storeys[${index}]`);
  });
  composition.resources.forEach((resource, index) => {
    if (resource.lot) {
      return;
    }
    anchor(resource.standing, `.composition.resources[${index}].standing`);
    if (!composition.fixedLoot.some((source) => source.at.join(',') === resource.at.join(','))) {
      issues.push([`.composition.resources[${index}].at`, 'resource needs a fixed loot source']);
    }
  });
  const sealedDoors = new Set(composition.seals.flatMap((seal) => seal.doors.map((door) => door.join(','))));
  for (const piece of service.pieces) {
    if (piece.lock?.locked && registry.furniture.get(piece.furniture)?.door && !sealedDoors.has(piece.pos.join(','))) {
      issues.push(['.composition.seals', 'every locked service door needs a seal-key witness']);
    }
  }
  composition.seals.forEach((seal, index) => {
    anchor(seal.key, `.composition.seals[${index}].key`);
    anchor(seal.standing, `.composition.seals[${index}].standing`);
    if (seal.held && !composition.fixedLoot.some((source) => source.at.join(',') === seal.key.join(','))) {
      issues.push([`.composition.seals[${index}].key`, 'held seal key needs a fixed loot source']);
    }
    seal.doors.forEach((door, doorIndex) => {
      anchor(door, `.composition.seals[${index}].doors[${doorIndex}]`);
    });
  });
  composition.stairs.forEach((stair, index) => {
    anchor(stair.upper, `.composition.stairs[${index}].upper`);
    anchor(stair.lower, `.composition.stairs[${index}].lower`);
  });
  composition.descents.forEach((descent, index) => {
    for (const key of ['ladder', 'upper', 'lower'] as const) {
      anchor(descent[key], `.composition.descents[${index}].${key}`);
    }
    if (
      !service.pieces.some(
        (piece) =>
          piece.pos.join(',') === descent.ladder.join(',') && registry.furniture.get(piece.furniture)?.climbable,
      )
    ) {
      issues.push([`.composition.descents[${index}].ladder`, 'descent needs an actual ladder anchor']);
    }
  });
  return issues;
};

const fixedLotTemplate = (registry: Registry, scenario: CityScenarioDef, lot: Lot): CompiledTemplate | undefined => {
  const { source } = lot;
  if (!source || source.kind === 'pool') {
    return undefined;
  }
  if (source.kind === 'assembly') {
    const assembly = registry.mapAssemblies.get(source.id);
    return (
      assembly &&
      compileAssembly(registry, assembly, {
        seed: 0,
        siteId: `city:lot:${lot.id}`,
        aftermathOdds: scenario.aftermathOdds,
        ...(source.style ? { style: source.style } : {}),
      })
    );
  }
  const template = registry.templates.get(source.id);
  return template && templateResolves(registry, template) ? compileTemplate(registry, template) : undefined;
};

const eventCells = (registry: Registry, template: CompiledTemplate): readonly Vec3[] => {
  const cells = new Map<string, Vec3>();
  const add = (cell: Vec3): void => {
    cells.set(cell.join(','), cell);
  };
  for (const [x, y, z] of cellsOf(template.size)) {
    const index = x + template.size[0] * (z + template.size[2] * y);
    if (template.blocks[index] !== 0 && template.ground?.[index] !== 1) {
      add([x, y, z]);
    }
  }
  for (const piece of template.pieces) {
    const furniture = registry.furniture.get(piece.furniture)!;
    for (const offset of cellsOf(pieceSize(furniture.size, piece.facing, piece.tip))) {
      add(piece.pos.map((value, axis) => value + offset[axis]!) as Vec3);
    }
  }
  for (const vehicle of template.vehicles ?? []) {
    for (const offset of cellsOf(vehicle.size)) {
      add(vehicle.pos.map((value, axis) => value + offset[axis]!) as Vec3);
    }
  }
  return [...cells.values()];
};

const eventIssues = (registry: Registry, scenario: CityScenarioDef): Issue[] => {
  const issues: Issue[] = [];
  const events = scenario.composition!.events ?? [];
  const occupied = new Map<string, readonly Vec3[]>();
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Independent event authoring errors are collected together.
  events.forEach((event, index) => {
    const path = `.composition.events[${index}]`;
    const definition = registry.templates.get(event.template);
    if (!(definition && templateResolves(registry, definition))) {
      issues.push([`${path}.template`, `missing or unresolved template "${event.template}"`]);
      return;
    }
    const hostLot = scenario.city.lots?.find((lot) => lot.id === event.lot);
    const host = hostLot && fixedLotTemplate(registry, scenario, hostLot);
    if (!host) {
      issues.push([`${path}.lot`, 'an event needs a fixed building lot']);
      return;
    }
    const template = compileTemplate(registry, definition);
    if (event.at.some((value, axis) => value < 0 || value + template.size[axis]! > host.size[axis]!)) {
      issues.push([`${path}.at`, 'an event lies outside its lot']);
      return;
    }
    const cells = eventCells(registry, template);
    const hostFurniture = new Set(
      [
        ...host.pieces.map((piece) => {
          const furniture = registry.furniture.get(piece.furniture)!;
          return { pos: piece.pos, size: pieceSize(furniture.size, piece.facing, piece.tip) };
        }),
        ...(host.vehicles ?? []),
      ].flatMap(({ pos, size }) =>
        [...cellsOf(size)].map((offset) => pos.map((value, axis) => value + offset[axis]!).join(',')),
      ),
    );
    const overlapsHost = cells.some((cell) => {
      const at = cell.map((value, axis) => value + event.at[axis]!) as Vec3;
      const block = at[0] + host.size[0] * (at[2] + host.size[2] * at[1]);
      return host.blocks[block] !== 0 || hostFurniture.has(at.join(','));
    });
    if (overlapsHost) {
      issues.push([`${path}.at`, "an event overlaps its host's blocks or furniture"]);
    }
    for (let prior = 0; prior < index; prior++) {
      const previous = events[prior]!;
      const previousCells = occupied.get(`${prior}`);
      if (previous.lot !== event.lot || !previousCells) {
        continue;
      }
      if (
        cells.some((cell) =>
          previousCells.some((other) =>
            cell.every((value, axis) => value + event.at[axis]! === other[axis]! + previous.at[axis]!),
          ),
        )
      ) {
        issues.push([`${path}.at`, 'events overlap']);
        break;
      }
    }
    occupied.set(`${index}`, cells);
    issues.push(
      ...placementLootIssues(
        { registry, context: template.lootContext },
        template,
        event.fixedLoot,
        `${path}.fixedLoot`,
      ),
    );
  });
  return issues;
};

const promisedStockIssues = (registry: Registry, scenario: CityScenarioDef): Issue[] => {
  const composition = scenario.composition!;
  const issues: Issue[] = [];
  const promised = (template: CompiledTemplate, fixedLoot: readonly FixedLootOverrideDef[], path: string) => {
    issues.push(...placementLootIssues({ registry, context: template.lootContext }, template, fixedLoot, path));
  };
  const named = new Set<string>();
  (composition.stops ?? []).forEach((stop, index) => {
    const path = `.composition.stops[${index}]`;
    if (named.has(stop.lot)) {
      issues.push([`${path}.lot`, 'a lot takes at most one stop']);
    }
    named.add(stop.lot);
    const lot = scenario.city.lots?.find(({ id }) => id === stop.lot);
    const template = lot && fixedLotTemplate(registry, scenario, lot);
    if (template) {
      promised(template, stop.fixedLoot, `${path}.fixedLoot`);
    } else {
      issues.push([`${path}.lot`, 'a stop needs a fixed building lot']);
    }
  });
  return issues;
};

const lotResourceIssues = (registry: Registry, scenario: CityScenarioDef): Issue[] => {
  const composition = scenario.composition!;
  const issues: Issue[] = [];
  composition.resources.forEach((resource, index) => {
    const path = `.composition.resources[${index}]`;
    if (!resource.lot) {
      if (resource.key) {
        issues.push([`${path}.key`, 'a key route needs a resource lot']);
      }
      return;
    }
    const lot = scenario.city.lots?.find(({ id }) => id === resource.lot);
    const template = lot && fixedLotTemplate(registry, scenario, lot);
    if (!template) {
      issues.push([`${path}.lot`, 'a resource lot needs a fixed building lot']);
      return;
    }
    const anchor = (point: Vec3, at: string): void => {
      if (point.some((value, axis) => value < 0 || value >= template.size[axis]!)) {
        issues.push([`${path}${at}`, 'anchor outside its lot']);
      }
    };
    const piece = (point: Vec3) => template.pieces.find((candidate) => candidate.pos.join(',') === point.join(','));
    anchor(resource.standing, '.standing');
    const stop = composition.stops?.find((candidate) => candidate.lot === resource.lot);
    if (!stop?.fixedLoot.some((source) => source.at.join(',') === resource.at.join(','))) {
      issues.push([`${path}.at`, 'resource needs a fixed loot source']);
    }
    if (!resource.key) {
      return;
    }
    anchor(resource.key.standing, '.key.standing');
    const groundKey = template.groundLoot?.some(({ pos }) => pos.join(',') === resource.key!.at.join(','));
    if (!(piece(resource.key.at) || groundKey)) {
      issues.push([`${path}.key.at`, 'key needs a furniture or ground-loot anchor']);
    }
    resource.key.climbs.forEach((climb, climbIndex) => {
      const at = `.key.climbs[${climbIndex}]`;
      anchor(climb.upper, `${at}.upper`);
      anchor(climb.lower, `${at}.lower`);
      const ladder = piece(climb.ladder);
      if (!(ladder && registry.furniture.get(ladder.furniture)?.climbable)) {
        issues.push([`${path}${at}.ladder`, 'climb needs an actual ladder anchor']);
      }
    });
  });
  return issues;
};

export const scenarioCompositionIssues = (
  registry: Registry,
  scenario: CityScenarioDef,
  service: CompiledTemplate,
): Issue[] => {
  const { composition } = scenario;
  if (!composition) {
    return [];
  }
  const issues = placementLootIssues(
    { registry, context: service.lootContext },
    service,
    composition.fixedLoot,
    '.composition.fixedLoot',
  );
  issues.push(...promisedStockIssues(registry, scenario));
  issues.push(...lotResourceIssues(registry, scenario));
  issues.push(...eventIssues(registry, scenario));
  for (const kind of ['leads', 'landmarks', 'incidentalTemplates'] as const) {
    composition[kind].forEach((ref, index) => {
      const id = typeof ref === 'string' ? ref : ref.template;
      issues.push(...extraTemplateIssues(registry, scenario, service, { id, index, kind }));
    });
  }
  issues.push(...localAnchorIssues(registry, composition, service));
  return issues;
};

const scenarioBuildingSources = (registry: Registry, scenario: CityScenarioDef): string[] => {
  const { city } = scenario;
  if (!registry.mapPools.has(city.pool) || (city.ring && !registry.mapPools.has(city.ring.pool))) {
    return [];
  }
  const choices =
    city.fillRows === false
      ? []
      : admittedChoices(registry, city.pool, city.settlementKind, {
          along: city.blockX - 2 * city.pad,
          depth: cityRowDepth(city),
        });
  for (const lot of city.lots ?? []) {
    choices.push(...lotChoices(registry, city, lot));
  }
  if (city.ring) {
    choices.push(
      ...admittedChoices(registry, city.ring.pool, city.settlementKind, {
        along: Math.min(city.blockX, city.blockZ) - 2 * city.pad,
        depth: cityRowDepth(city),
      }),
    );
  }
  return [
    ...choices.filter(({ weight, atMost }) => weight > 0 && atMost !== 0).map(({ ref }) => ref.id),
    ...cityDressingSources(registry, city),
  ];
};

/** What a city places outside its buildings' rows: its street props, its wall's dressing and what lies under it. */
const cityDressingSources = (registry: Registry, { streetProps, perimeter, underground }: CityScenarioDef['city']) => [
  ...(streetProps ?? []).flatMap((id) => streetPropRows(registry, id).map(({ ref }) => ref.id)),
  ...[perimeter?.lining, perimeter?.gate].flatMap((dressing) => (dressing ? [dressing.assembly] : [])),
  ...(underground ?? []).map(({ assembly }) => assembly),
];

/** The start's promised stock, checked at its template-local anchors; paths are on the start row. */
export const startFixedLootIssues = (
  registry: Registry,
  scenario: CityScenarioDef,
  start: StartPlacementDef,
): Issue[] => {
  const { fixedLoot } = start;
  if (!fixedLoot) {
    return [];
  }
  let template: CompiledTemplate;
  try {
    template = startTemplate(registry, start.template, 0, scenario);
  } catch {
    // `scenarioStartIssues` reports an unresolved start template once.
    return [];
  }
  const path = '.placement.fixedLoot';
  const issues = placementLootIssues({ registry, context: template.lootContext }, template, fixedLoot, path);
  // A template's own stock errors belong to the template; only those the override's context causes belong here.
  const own = new Set(pieceItemIssues(registry, template).map((issue) => issue.join('\0')));
  return issues.flatMap(([at, message]): Issue[] => {
    if (at.startsWith(path)) {
      return [[at, message]];
    }
    const piece = PIECE_PATH.exec(at);
    if (!piece || own.has([at, message].join('\0'))) {
      return [];
    }
    const { furniture, pos } = template.pieces[Number(piece[1])]!;
    const index = fixedLoot.findIndex((override) => override.at.join(',') === pos.join(','));
    const field = fixedLoot[index]!.lootUsage ? 'lootUsage' : 'lootTier';
    return [
      [
        `${path}[${index}].${field}`,
        `template "${template.id}" piece "${furniture}" at ${pos.join(',')} under this override: ${message}`,
      ],
    ];
  });
};

type Ask = ComposedSiteDef['asks'][number];

/** The parts of an ask that each stand one building, by template or by pool: a place ask itself, or a compound's children. */
const askSingles = (ask: Ask): { template?: string | undefined; pool?: string | undefined }[] => {
  switch (ask.kind) {
    case 'place':
      return [ask];
    case 'compound':
      return ask.children;
    case 'fill':
    case 'roads':
      return [];
    default: {
      const unknown: never = ask;
      throw new Error(`no buildings known for ask ${JSON.stringify(unknown)}`);
    }
  }
};

/** The map pools a composed site's ask draws from: its own, each of its compound children's, or each of its fill rows'. */
export const askPools = (ask: Ask): string[] => {
  switch (ask.kind) {
    case 'place':
    case 'compound':
      return askSingles(ask).flatMap(({ pool }) => (pool === undefined ? [] : [pool]));
    case 'fill':
      return [...ask.mix.map(({ pool }) => pool), ask.rest.pool];
    case 'roads':
      return [];
    default: {
      const unknown: never = ask;
      throw new Error(`no pools known for ask ${JSON.stringify(unknown)}`);
    }
  }
};

/** The templates and map assemblies a composed site's ask names outright: its own, or each of its compound children's. */
export const askTemplates = (ask: Ask): string[] =>
  askSingles(ask).flatMap(({ template }) => (template === undefined ? [] : [template]));

/** Every building a composed site's ask may place: each template it names, and each row of every pool it can draw from. */
const askSources = (registry: Registry, ask: Ask): string[] => [
  ...askTemplates(ask),
  ...poolSources(registry, askPools(ask)),
];

/** Every row each pool can draw. */
const poolSources = (registry: Registry, pools: string[]): string[] =>
  pools.flatMap((pool) =>
    (registry.mapPools.get(pool)?.choices ?? [])
      .filter(({ weight, atLeast }) => weight > 0 || atLeast !== undefined)
      .map(({ ref }) => ref.id),
  );

export const scenarioSources = (
  registry: Registry,
  scenarios: Iterable<ScenarioDef> = registry.scenarios.values(),
  starts: Iterable<StartDef> = registry.starts.values(),
) => {
  const all = [...scenarios];
  const selected = all.filter((scenario) => scenario.kind === 'assembledCity');
  const ids = new Set(selected.map(({ id }) => id));
  const placements = [...starts].flatMap(({ site, placement }) => (placement && ids.has(site) ? [placement] : []));
  return {
    vehicles: all.flatMap((scenario) =>
      scenario.kind === 'composedSite'
        ? scenario.asks.flatMap((ask) => (ask.kind === 'place' ? (ask.vehicles ?? []) : []))
        : [],
    ),
    templates: [
      ...all.flatMap((scenario) =>
        scenario.kind === 'composedSite' ? scenario.asks.flatMap((ask) => askSources(registry, ask)) : [],
      ),
      ...placements.map(({ template }) => template),
      ...selected.flatMap((scenario) => [
        scenario.serviceTemplate,
        ...scenarioBuildingSources(registry, scenario),
        ...(scenario.composition
          ? [
              ...scenario.composition.leads.map((lead) => lead.template),
              ...(scenario.composition.events ?? []).map((event) => event.template),
              ...scenario.composition.landmarks,
              ...scenario.composition.incidentalTemplates,
            ]
          : []),
      ]),
    ],
    fixedLoot: [
      ...placements.flatMap(({ fixedLoot }) => fixedLoot ?? []),
      ...selected.flatMap((scenario) => [
        ...(scenario.composition?.fixedLoot ?? []),
        ...(scenario.composition?.leads.flatMap((lead) => lead.fixedLoot ?? []) ?? []),
        ...(scenario.composition?.events?.flatMap((event) => event.fixedLoot) ?? []),
        ...(scenario.composition?.stops?.flatMap((stop) => stop.fixedLoot) ?? []),
      ]),
    ],
  };
};

export const composeScenario = (
  registry: Registry,
  scenario: CityScenarioDef,
  service: Placement,
  {
    floor,
    start,
    lots = [],
  }: {
    floor: number;
    /** The selected start's authored placement and its placed building; a city-only build composes without one. */
    start?: { readonly definition: StartPlacementDef; readonly placement: Placement } | undefined;
    lots?: readonly PlannedLot[];
  },
): ScenarioComposition | undefined => {
  const authored = scenario.composition;
  if (!authored) {
    return undefined;
  }
  const placement = (id: string, origin: Vec3): Placement =>
    Object.freeze({
      template: compileTemplate(registry, registry.templates.get(id)!),
      origin: Object.freeze(origin) as Vec3,
      turn: 0,
    });
  const point = (local: Vec3): Readonly<Vec3> => Object.freeze(placedPoint(service, local));
  const placed = new Map<Placement, ReturnType<typeof placedPieces>>();
  const anchorIn = (building: Placement, local: Vec3): Readonly<Vec3> => {
    const index = building.template.pieces.findIndex((piece) => piece.pos.join(',') === local.join(','));
    if (index < 0) {
      throw new Error(`Missing scenario furniture anchor ${local.join(',')} in ${building.template.id}`);
    }
    if (!placed.has(building)) {
      placed.set(building, placedPieces(building));
    }
    return Object.freeze([...placed.get(building)![index]!.pos]) as Readonly<Vec3>;
  };
  const furnitureAnchor = (local: Vec3): Readonly<Vec3> => anchorIn(service, local);
  const { city } = scenario;
  const side = Math.max(service.template.size[0], service.template.size[2]);
  const leadFaces: (Readonly<Vec3> | undefined)[] = [];
  const placedInLot = (id: string, at: Vec3, parent: Placement): Placement => {
    const template = compileTemplate(registry, registry.templates.get(id)!);
    const near = placedPoint(parent, at);
    const far = placedPoint(parent, at.map((value, axis) => value + template.size[axis]!) as Vec3);
    const origin = Object.freeze(near.map((value, axis) => Math.min(value, far[axis]!)) as Vec3) as Vec3;
    return Object.freeze({ template, origin, turn: parent.turn });
  };
  const leads = Object.freeze(
    authored.leads.map((lead, index): Placement => {
      if (!lead.lot) {
        leadFaces.push(undefined);
        return placement(lead.template, [
          Math.floor(city.street / 2) + 1,
          floor,
          index === 0
            ? Math.floor(city.street / 2) + 1
            : -city.blocksZ * (city.street + city.blockZ) + Math.floor(city.street / 2) + 1,
        ]);
      }
      const parent = lots.find(({ definition }) => definition.id === lead.lot)?.placement;
      if (!(parent && lead.at && lead.standing)) {
        throw new Error(`Missing named lead lot "${lead.lot}" or its poses`);
      }
      leadFaces.push(Object.freeze(placedPoint(parent, lead.standing)));
      return placedInLot(lead.template, lead.at, parent);
    }),
  );
  const events = Object.freeze(
    (authored.events ?? []).map((event): Placement => {
      const parent = lots.find(({ definition }) => definition.id === event.lot)?.placement;
      if (!parent) {
        throw new Error(`Missing event lot "${event.lot}"`);
      }
      return placedInLot(event.template, event.at, parent);
    }),
  );
  const landmarks = Object.freeze(
    authored.landmarks.map((id, index) =>
      placement(
        id,
        authored.landmarkPositions
          ? [
              authored.landmarkPositions[index]![0],
              floor + authored.landmarkPositions[index]![1],
              authored.landmarkPositions[index]![2],
            ]
          : [service.origin[0] + side + 4, floor, service.origin[2] + index * Math.floor(side / 2)],
      ),
    ),
  );
  const fixedLoot = authored.fixedLoot.map((source) => ({
    ...source,
    at: Object.freeze([...source.at]) as Vec3,
    items: source.items.map((item) =>
      Object.freeze({ ...item, ...(item.fitted ? { fitted: Object.freeze({ ...item.fitted }) } : {}) }),
    ),
  }));
  for (const source of fixedLoot) {
    Object.freeze(source.items);
    Object.freeze(source);
  }
  Object.freeze(fixedLoot);
  // A seeded build may compile a lot differently from validation, so each promise is checked on its placed building.
  const promised = (building: Placement, stock: readonly FixedLootOverrideDef[]): PlacementLootSource => {
    for (const { at, items } of stock) {
      const piece = building.template.pieces.find((candidate) => candidate.pos.join(',') === at.join(','));
      const container = piece && registry.furniture.get(piece.furniture)?.container;
      if (!(piece && (container || items.every((item) => item.placement === 'surface')))) {
        throw new Error(`Promised stock at ${at.join(',')} has no anchor in ${building.template.id}`);
      }
    }
    return Object.freeze({ placement: building, fixedLoot: stock });
  };
  const stops = (authored.stops ?? []).map((stop) => {
    const parent = lots.find(({ definition }) => definition.id === stop.lot)?.placement;
    if (!parent) {
      throw new Error(`Missing stop lot "${stop.lot}"`);
    }
    return promised(parent, stop.fixedLoot);
  });
  return Object.freeze({
    ...(start ? { start: composeStart(start.definition, start.placement) } : {}),
    leads,
    leadFaces: Object.freeze(leadFaces),
    events,
    landmarks,
    lootSources: Object.freeze([
      Object.freeze({ placement: service, fixedLoot }),
      ...leads.map((lead, index) => Object.freeze({ placement: lead, fixedLoot: authored.leads[index]!.fixedLoot })),
      ...events.map((event, index) => promised(event, authored.events![index]!.fixedLoot)),
      ...(start?.definition.fixedLoot ? [promised(start.placement, start.definition.fixedLoot)] : []),
      ...stops,
    ]),
    objective: furnitureAnchor(authored.objective),
    objectiveFace: point(authored.objectiveFace),
    retreat: point(authored.retreat),
    resources: Object.freeze(
      authored.resources.map((resource): ScenarioResource => {
        if (!resource.lot) {
          return Object.freeze({ at: furnitureAnchor(resource.at), standing: point(resource.standing) });
        }
        const parent = lots.find(({ definition }) => definition.id === resource.lot)?.placement;
        if (!parent) {
          throw new Error(`Missing resource lot "${resource.lot}"`);
        }
        const local = (at: Vec3): Readonly<Vec3> => Object.freeze(placedPoint(parent, at));
        const { key } = resource;
        const keyAnchor = (at: Vec3): Readonly<Vec3> => {
          const index = parent.template.groundLoot?.findIndex(({ pos }) => pos.join(',') === at.join(','));
          return index === undefined || index < 0
            ? anchorIn(parent, at)
            : Object.freeze(placedGroundLoot(parent)[index]!.pos);
        };
        return Object.freeze({
          at: anchorIn(parent, resource.at),
          standing: local(resource.standing),
          lot: resource.lot,
          ...(key
            ? {
                key: Object.freeze({
                  at: keyAnchor(key.at),
                  standing: local(key.standing),
                  climbs: Object.freeze(
                    key.climbs.map((climb) =>
                      Object.freeze({
                        ladder: anchorIn(parent, climb.ladder),
                        upper: local(climb.upper),
                        lower: local(climb.lower),
                      }),
                    ),
                  ),
                }),
              }
            : {}),
        });
      }),
    ),
    storeys: Object.freeze(
      authored.storeys.map((storey) => Object.freeze({ id: storey.id, standing: point(storey.standing) })),
    ),
    seals: Object.freeze(
      authored.seals.map((seal) =>
        Object.freeze({
          doors: Object.freeze(seal.doors.map(furnitureAnchor)),
          ...(seal.held ? { key: furnitureAnchor(seal.key), held: true as const } : { key: point(seal.key) }),
          standing: point(seal.standing),
        }),
      ),
    ),
    stairs: Object.freeze(
      authored.stairs.map((stair) => Object.freeze({ upper: point(stair.upper), lower: point(stair.lower) })),
    ),
    descents: Object.freeze(
      authored.descents.map((descent) =>
        Object.freeze({
          ladder: furnitureAnchor(descent.ladder),
          upper: point(descent.upper),
          lower: point(descent.lower),
        }),
      ),
    ),
  });
};
