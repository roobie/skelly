import { type AftermathOdds, aftermathWeight, innerAftermathOdds } from './aftermathOdds.ts';
import { boardableDoor } from './blockEntities.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { RegistryReadMemo } from './registryReads.ts';
import type { ComposedSiteDef } from './schema/scenarios.ts';
import type { BuildingBriefDef, KitRef, MapAssemblyDef } from './schema.ts';
import { eligibilityExclusion } from './settlementPools.ts';
import { ownershipCell } from './templateOwnership.ts';
import { templateDrawReaches, templateEntranceEdges, templateStandingRouteBeside } from './templateSpatial.ts';
import {
  type CompiledTemplate,
  cellsOf,
  compileAssembly,
  compileMapPiece,
  kitSlotChoices,
  placedCell,
  placedPieces,
  type TemplateVehicle,
  type Turn,
  turnedVehicles,
} from './templates.ts';

// Why each fit rule exists: `packages/deadvox/docs/building-pathway.md`, "Fit check".

export interface BriefIssue {
  section: 'worldSettings' | 'buildingBriefs' | 'mapAssemblies';
  id: string;
  path: string;
  message: string;
}

type FitRule = 'plot' | 'storeys' | 'styles' | 'doorways' | 'entrance' | 'program' | 'services';

/** Whether a walk may cross a cell beyond reserved circulation. */
type Free = (cell: Vec3) => boolean;

type FitReport = (rule: FitRule, path: string, detail: string, choice?: string) => void;

/** What an ask stands by name: a place ask its own building, a compound its children, and a fill none. */
const askBuildings = (
  ask: ComposedSiteDef['asks'][number],
): { template?: string | undefined; style?: string | undefined }[] => {
  if (ask.kind === 'compound') {
    return ask.children;
  }
  return ask.kind === 'place' ? [ask] : [];
};

/** The styles an assembly is placed in from outside: unstyled, and every ref elsewhere that names it with a style. */
export const rootStyles = (registry: Registry, assembly: MapAssemblyDef): (string | undefined)[] => {
  const refs = [
    ...[...registry.mapPools.values()].flatMap((pool) => pool.choices.map(({ ref }) => ref)),
    ...[...registry.mapAssemblies.values()]
      .flatMap((outer) => outer.slots.flatMap((slot) => slot.choices ?? []))
      .map(({ ref }) => ref),
    ...[...registry.layouts.values()]
      .flatMap((layout) => layout.buildings)
      .map(({ template: id, style }) => ({ kind: 'assembly' as const, id, style })),
    ...[...registry.scenarios.values()]
      .flatMap((scenario) => (scenario.kind === 'composedSite' ? scenario.asks : []))
      .flatMap(askBuildings)
      .flatMap(({ template, style }) =>
        template === undefined ? [] : [{ kind: 'assembly' as const, id: template, style }],
      ),
  ];
  const styled = refs.filter((ref) => ref.kind === 'assembly' && ref.id === assembly.id && ref.style !== undefined);
  return [undefined, ...new Set(styled.map(({ style }) => style))];
};

const styleLabel = (style: string | undefined): string => (style === undefined ? 'its own styles' : `style "${style}"`);

/** The floors of the storeys an assembly declares below its ground storey: its cellar storeys. */
const cellarFloors = (assembly: MapAssemblyDef): number[] => {
  const storeys = assembly.access?.storeys ?? [];
  const ground = storeys.find(({ id }) => id === assembly.access?.ground)?.floor;
  return ground === undefined ? [] : storeys.filter(({ floor }) => floor < ground).map(({ floor }) => floor);
};

type ProgramRoom = BuildingBriefDef['program'][string];

/** The brief's rooms `assembly` must carry: every room, but a cellar room only when the answer has a cellar. */
const carriedRooms = (assembly: MapAssemblyDef, brief: BuildingBriefDef): [string, ProgramRoom][] => {
  const cellar = cellarFloors(assembly).length > 0;
  return Object.entries(brief.program).filter(([, room]) => cellar || !room.cellar);
};

/** Where `pieceStyles` stands in the slot tree: the style handed down, whether no slot above set one, and the path. */
interface StyleWalk {
  inherited: string | undefined;
  fromRoot: boolean;
  path: string;
  ancestors: readonly string[];
}

/**
 * Every piece style reachable under `assembly`, with the first slot path and variant that leads to it, and whether any
 * piece is built in the style the assembly is placed in rather than one a slot under it sets. Slots whose choices do
 * not resolve and nesting cycles are skipped here because the map kit check reports them.
 */
const pieceStyles = (
  registry: Registry,
  root: MapAssemblyDef,
  rootStyle: string | undefined,
): { built: Map<string, string>; rootReaches: boolean } => {
  const found = new Map<string, string>();
  let rootReaches = false;
  const walk = (assembly: MapAssemblyDef, { inherited, fromRoot, path, ancestors }: StyleWalk) => {
    if (ancestors.includes(assembly.id)) {
      return;
    }
    const visit = (slotId: string, ref: KitRef): void => {
      const at = `${path}/${slotId}=${ref.kind}:${ref.id}`;
      const style = ref.style ?? inherited;
      const rooted = fromRoot && ref.style === undefined;
      if (ref.kind === 'assembly') {
        const nested = registry.mapAssemblies.get(ref.id);
        if (nested) {
          walk(nested, { inherited: style, fromRoot: rooted, path: at, ancestors: [...ancestors, assembly.id] });
        }
        return;
      }
      rootReaches ||= rooted;
      const built = style ?? registry.mapPieces.get(ref.id)?.style;
      if (built !== undefined && !found.has(built)) {
        found.set(built, at);
      }
    };
    for (const slot of assembly.slots) {
      let choices: ReturnType<typeof kitSlotChoices>;
      try {
        choices = kitSlotChoices(registry, slot);
      } catch {
        continue;
      }
      for (const { ref } of choices) {
        visit(slot.id, ref);
      }
    }
    for (const join of assembly.joins) {
      visit(`seam_${join.id}`, { kind: 'piece', id: join.seam.piece });
    }
  };
  walk(root, { inherited: rootStyle, fromRoot: true, path: root.id, ancestors: [] });
  return { built: found, rootReaches };
};

/** The cheap rules, read from the assembly and its slot tree without compiling it. */
const declaredFitIssues = (
  registry: Registry,
  assembly: MapAssemblyDef,
  brief: BuildingBriefDef,
  report: FitReport,
): void => {
  for (const kind of brief.eligibility.settlementKinds) {
    const reason = eligibilityExclusion(registry, { kind: 'assembly', id: assembly.id }, kind, brief.plot);
    if (reason !== undefined) {
      report('plot', assembly.eligibility?.settlementKinds.includes(kind) ? '.size' : '.eligibility', reason);
    }
  }
  const cellars = cellarFloors(assembly);
  const storeys = (assembly.access?.storeys.length ?? 0) - cellars.length;
  const [fewest, most] = brief.storeys;
  if (storeys < fewest || storeys > most) {
    report('storeys', '.access.storeys', `declares ${storeys} storeys over its cellars, outside ${fewest} to ${most}`);
  }
  styleFitIssues(registry, assembly, brief, report);
  for (const [room, { cellar }] of carriedRooms(assembly, brief)) {
    const anchor = assembly.anchors[room];
    if (anchor?.kind !== 'standing') {
      report('program', `.anchors.${room}`, `room "${room}" has no standing anchor`);
    } else if (cellar && !cellars.includes(anchor.at[1])) {
      report('program', `.anchors.${room}`, `cellar room "${room}" stands on no cellar storey`);
    }
  }
};

const styleFitIssues = (
  registry: Registry,
  assembly: MapAssemblyDef,
  brief: BuildingBriefDef,
  report: FitReport,
): void => {
  for (const style of rootStyles(registry, assembly)) {
    const { built, rootReaches } = pieceStyles(registry, assembly, style);
    for (const [piece, at] of built) {
      if (!brief.styles.includes(piece)) {
        report('styles', '.slots', `builds in style "${piece}"`, `${styleLabel(style)}, ${at}`);
      }
    }
    // A slot's own style overrides the one the assembly is placed in, so a place that names a style would get another.
    if (style !== undefined && !rootReaches) {
      report('styles', '.slots', 'builds no piece in it: every slot sets its own style', styleLabel(style));
    }
  }
};

/**
 * The rules that need placed geometry. They walk reserved circulation and doorways only, which the slot contract and
 * the doorway contract keep passable across every variant (`templates.ts`, `resolveSlot`; `doorwayBlock`), so one
 * compile per root style answers for every slot variant.
 */
const builtFitIssues = (
  registry: Registry,
  { template, doorway }: Built,
  rooms: readonly string[],
  report: (rule: FitRule, path: string, detail: string) => void,
): void => {
  const { access } = template;
  if (!access) {
    report('entrance', '.access', 'declares no entrance');
    return;
  }
  // A city plan turns every building so its declared front, not its north edge, faces the street; see
  // `packages/engine/src/core/cityPlan.ts`, `fillRow`, `SIDES` and `frontTurn`. The building's own access declares
  // that front, so the rule holds through whatever turn a placement gives it.
  const front = access.front ?? 'n';
  if (!templateEntranceEdges(registry, template, doorway).has(front)) {
    report('entrance', '.access.entrance', `entrance reaches no ground-storey opening on its front (${front}) edge`);
  }
  const route = templateStandingRouteBeside(registry, template, doorway);
  for (const room of rooms) {
    const anchor = template.anchors?.[room];
    if (anchor?.kind === 'standing' && !route(access.entrance, anchor.at)) {
      report(
        'program',
        `.anchors.${room}`,
        `room "${room}" has no walk through reserved circulation and doorways from the entrance`,
      );
    }
  }
};

/** The services an answer must place: what its brief's rooms ask, and its setting's standards for its kinds and usage. */
const requiredServices = (registry: Registry, assembly: MapAssemblyDef, brief: BuildingBriefDef): string[] => {
  const standards = (registry.worldSettings.get(brief.setting)?.standards ?? []).filter(
    ({ settlementKind, usage }) =>
      brief.eligibility.settlementKinds.includes(settlementKind) && assembly.lootContext.usage.includes(usage),
  );
  return [
    ...new Set([
      ...carriedRooms(assembly, brief).flatMap(([, { serves }]) => serves ?? []),
      ...standards.flatMap(({ serves }) => serves),
    ]),
  ];
};

type Furniture = CompiledTemplate['pieces'][number];

/** Where one level of the slot tree sits in the level around it. */
interface Frame {
  readonly size: Vec3;
  readonly origin: Vec3;
  readonly turn: Turn;
}

/**
 * One alternative a slot can be built as: a leaf piece's furniture and claimed cells in root coordinates, or a nested
 * assembly's slots.
 */
interface Variant {
  readonly at: string;
  readonly pieces: readonly Furniture[];
  readonly vehicles: readonly TemplateVehicle[];
  /** The cells a leaf piece claims; none for an assembly, whose slots claim them. */
  readonly owned: readonly Vec3[];
  /** Each slot's alternatives. */
  readonly slots: readonly (readonly Variant[])[];
  /** Set on an alternative of a doorway slot, whose claimed cells a walk may cross. */
  readonly doorway?: { readonly blocked: string | undefined };
  /** Whether a draw can pick it under the odds its assemblies set; an outer place's odds can only drop more. */
  readonly drawn: boolean;
}

/**
 * Why a doorway alternative may not leave its slot passable, or undefined when it must: every cell is claimed, so no
 * other slot builds into it, none is solid, and the only furniture is a door leaf that opens. A locked or boarded leaf
 * passes, because a key or forcing opens the lock and blows break a boarded leaf open.
 */
const doorwayBlock = (registry: Registry, piece: CompiledTemplate): string | undefined => {
  const cells = [...cellsOf(piece.size)];
  const at = (index: number) => `[${cells[index]!.join(',')}]`;
  const unclaimed = piece.ownership!.indexOf(0);
  if (unclaimed !== -1) {
    return `leaves cell ${at(unclaimed)} unclaimed`;
  }
  const solid = piece.blocks.findIndex((block) => registry.blocks[block]?.solid === true);
  if (solid !== -1) {
    return `fills cell ${at(solid)} with a solid block`;
  }
  if (piece.vehicles?.length) {
    return 'parks a vehicle';
  }
  const stop = piece.pieces.find(({ furniture }) => {
    const def = registry.furniture.get(furniture);
    return !(def && boardableDoor(def));
  });
  return stop && `holds "${stop.furniture}", which is not a door leaf that opens`;
};

/** What the alternatives under one assembly compile with: the style it is built in and the fit check's piece cache. */
interface VariantContext {
  readonly registry: Registry;
  readonly style: string | undefined;
  readonly odds: AftermathOdds | undefined;
  readonly pieceCache: Map<string, CompiledTemplate>;
}

/**
 * Every alternative under `assembly`, slot by slot, lifted through `frames`, innermost first, into the root's
 * coordinates. Called only once the root has compiled in the context's style, which compiles every alternative, so none
 * of them throws here.
 */
const slotVariants = (
  context: VariantContext,
  assembly: MapAssemblyDef,
  frames: readonly Frame[],
  path: string,
): Variant[][] => {
  const { registry, style, pieceCache } = context;
  const odds = innerAftermathOdds(context.odds, assembly.aftermathOdds);
  const slots: {
    id: string;
    at: Vec3;
    turn: Turn;
    choices: { ref: KitRef; weight: number }[];
    doorway?: true | undefined;
  }[] = [
    ...assembly.slots.map((slot) => ({ ...slot, choices: kitSlotChoices(registry, slot) })),
    ...assembly.joins.map(({ id, seam }) => ({
      id: `seam_${id}`,
      at: seam.at,
      turn: seam.turn,
      choices: [{ ref: { kind: 'piece', id: seam.piece } as const, weight: 1 }],
    })),
  ];
  return slots.map(({ id, at: origin, turn, choices, doorway }) =>
    choices.map((choice): Variant => {
      const { ref } = choice;
      const drawn = aftermathWeight(registry, choice, odds) > 0;
      const at = `${path}/${id}=${ref.kind}:${ref.id}`;
      const inner = ref.style ?? style;
      const placed = (size: Vec3): Frame[] => [{ size, origin, turn }, ...frames];
      if (ref.kind === 'assembly') {
        const nested = registry.mapAssemblies.get(ref.id)!;
        return {
          at,
          pieces: [],
          vehicles: [],
          owned: [],
          slots: slotVariants({ ...context, style: inner, odds }, nested, placed(nested.size), at),
          drawn,
          ...(doorway ? { doorway: { blocked: 'builds an assembly, not a door piece' } } : {}),
        };
      }
      const piece = compileMapPiece(registry, registry.mapPieces.get(ref.id)!, {
        seed: 0,
        siteId: `fit:${path}`,
        pieceCache,
        ...(inner === undefined ? {} : { style: inner }),
      });
      const lift = placed(piece.size);
      return {
        at,
        pieces: lift.reduce<Furniture[]>(
          (pieces, frame) =>
            placedPieces({ template: { size: frame.size, pieces }, origin: frame.origin, turn: frame.turn }),
          [...piece.pieces],
        ),
        vehicles: lift.reduce<TemplateVehicle[]>(
          (vehicles, frame) =>
            turnedVehicles({ template: { size: frame.size, vehicles }, origin: frame.origin, turn: frame.turn }),
          [...(piece.vehicles ?? [])],
        ),
        owned: [...cellsOf(piece.size)]
          .filter((_, index) => (piece.ownership?.[index] ?? 0) !== 0)
          .map((cell) => lift.reduce((lifted, frame) => placedCell(frame, lifted), cell)),
        slots: [],
        drawn,
        ...(doorway ? { doorway: { blocked: doorwayBlock(registry, piece) } } : {}),
      };
    }),
  );
};

/** Every alternative under `variant`, at any depth. */
const everyChoice = (variant: Variant): Variant[] =>
  variant.slots.flat().flatMap((choice) => [choice, ...everyChoice(choice)]);

/** `variant` with only the alternatives a draw can pick, which is all a proof about draws may read. */
const drawable = (variant: Variant): Variant => ({
  ...variant,
  slots: variant.slots.map((choices) => choices.filter(({ drawn }) => drawn).map(drawable)),
});

/** A root compile and the doorway cells its walks may cross. */
interface Built {
  readonly template: CompiledTemplate;
  readonly doorway: Free;
}

/** Cells by their `ownershipCell` in the root. */
type Cells = ReadonlyMap<number, Vec3>;

/**
 * The cells a slot built from `choices` leaves in a doorway whatever it draws: all a doorway slot claims, else what each
 * alternative's own slots leave. A blocked alternative's cells still count, so the walks report only what the doorway
 * report does not.
 */
const doorwayCells = (size: Vec3, choices: readonly Variant[]): Cells => {
  if (choices.some(({ doorway }) => doorway)) {
    return new Map(choices.flatMap(({ owned }) => owned.map((cell) => [ownershipCell(size, cell), cell])));
  }
  const [first, ...rest] = choices.map(({ slots }) => new Map(slots.flatMap((slot) => [...doorwayCells(size, slot)])));
  return new Map([...first!].filter(([index]) => rest.every((cells) => cells.has(index))));
};

/** Reports each alternative under `root` that may not leave its doorway slot passable. */
const doorwayIssues = (root: Variant, report: (detail: string, choice: string) => void): void => {
  for (const { at, doorway } of everyChoice(root)) {
    if (doorway?.blocked !== undefined) {
      report(`a doorway alternative ${doorway.blocked}`, at);
    }
  }
};

/** Whether `variant` places a fitting piece in every draw: itself, or through one slot whose every alternative does. */
const guarantees = (variant: Variant, fits: (piece: Furniture) => boolean): boolean =>
  variant.pieces.some(fits) || variant.slots.some((choices) => choices.every((choice) => guarantees(choice, fits)));

const everyPiece = (variant: Variant): Furniture[] => [
  ...variant.pieces,
  ...variant.slots.flat().flatMap((choice) => everyPiece(choice)),
];

/** The first alternative that drops a fitting piece its sibling alternatives place. */
const lackingVariant = (variant: Variant, fits: (piece: Furniture) => boolean): string | undefined => {
  for (const choices of variant.slots) {
    const missing = choices.find((choice) => !guarantees(choice, fits));
    if (missing && choices.some((choice) => guarantees(choice, fits))) {
      return missing.at;
    }
    for (const choice of choices) {
      const found = lackingVariant(choice, fits);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
};

const everyVehicle = (variant: Variant): TemplateVehicle[] => [
  ...variant.vehicles,
  ...variant.slots.flat().flatMap((choice) => everyVehicle(choice)),
];

/**
 * A leaf alternative with what a draw that places it may place beside it: the pieces and vehicles of the other slots at
 * every level it sits in, and the doorway cells those draws are sure of. The other alternatives of the slots it sits in
 * are never drawn with it.
 */
interface Leaf {
  readonly variant: Variant;
  readonly foreign: readonly Furniture[];
  readonly foreignVehicles: readonly TemplateVehicle[];
  readonly doorways: Cells;
}

/** The leaf alternatives under `root`, leaving out every slot that can place no `wanted` piece. */
const leafVariants = (size: Vec3, root: Variant, wanted: (piece: Furniture) => boolean): Leaf[] => {
  const walk = (at: Leaf): Leaf[] => {
    if (at.variant.slots.length === 0) {
      return [at];
    }
    // Summed once for all the slots that stand beside each, since a level may hold many.
    const slots = at.variant.slots.map((choices) => ({
      choices,
      pieces: choices.flatMap(everyPiece),
      vehicles: choices.flatMap(everyVehicle),
      doorways: [...doorwayCells(size, choices)],
    }));
    return slots.flatMap((slot) => {
      if (!slot.pieces.some(wanted)) {
        return [];
      }
      const others = slots.filter((other) => other !== slot);
      const foreign = [...at.foreign, ...others.flatMap(({ pieces }) => pieces)];
      const foreignVehicles = [...at.foreignVehicles, ...others.flatMap(({ vehicles }) => vehicles)];
      const doorways = new Map([...at.doorways, ...others.flatMap((other) => other.doorways)]);
      return slot.choices.flatMap((variant) => walk({ variant, foreign, foreignVehicles, doorways }));
    });
  };
  return walk({ variant: root, foreign: [], foreignVehicles: [], doorways: new Map() });
};

/** The walks of every leaf alternative under one root compile; see `templateSpatial.ts`, `templateDrawReaches`. */
type DrawReaches = ReturnType<typeof templateDrawReaches>;

/**
 * Whether a body can stand beside a piece, or under one hung from the ceiling, in every draw of `variant`, walking from the entrance through reserved
 * circulation, doorways and the floor the variant leaves free in the cells its own piece claims. Its own doors stand
 * outside any doorway contract, so they are not free. Every other slot's alternatives stand in at once, so no cell one
 * of them covers or stands over is free, whatever they draw; in reserved cells the slot contract keeps them equal
 * across draws, and in doorways the doorway contract keeps them passable.
 */
const variantReach = (
  registry: Registry,
  { template, doorway }: Built,
  draws: DrawReaches,
  { variant, foreign, foreignVehicles, doorways }: Leaf,
): ((piece: Furniture) => boolean) => {
  const [sx, , sz] = template.size;
  const index = ([x, y, z]: Vec3) => x + sx * (z + sz * y);
  const owned = new Set(variant.owned.map(index));
  const vehicles = [...variant.vehicles, ...foreignVehicles];
  const taken = new Set(
    [
      ...foreign,
      ...vehicles,
      ...variant.pieces.filter((piece) => registry.furniture.get(piece.furniture)?.door),
    ].flatMap(({ pos, size }) =>
      [...cellsOf(size)].map((offset) => index(offset.map((value, axis) => value + pos[axis]!) as Vec3)),
    ),
  );
  const free = (cell: Vec3) =>
    doorways.has(index(cell)) ||
    (owned.has(index(cell)) && !taken.has(index(cell)) && !taken.has(index([cell[0], cell[1] - 1, cell[2]])));
  const extra = [...variant.owned, ...[...doorways.values()].filter((cell) => !doorway(cell))];
  const reaches = draws({ pieces: [...variant.pieces, ...foreign], vehicles, free, extra });
  // A ceiling piece hangs over the room, so a body uses it from under it, not beside it.
  return (piece) => reaches(piece, registry.furniture.get(piece.furniture)?.mount === 'ceiling');
};

/**
 * Each required service has a piece serving it, beside a walk from the entrance, in every draw. What a walk meets
 * differs between variants, so each leaf alternative that places a serving piece gets its own walk (`variantReach`).
 */
const serviceFitIssues = (
  context: VariantContext,
  root: Variant,
  built: Built,
  services: readonly string[],
): { detail: string; choice: string }[] => {
  if (services.length === 0) {
    return [];
  }
  const { registry, style } = context;
  const serves = (piece: Furniture, service: string) =>
    registry.furniture.get(piece.furniture)?.serves?.includes(service) === true;
  const placed = everyPiece(root);
  const draws = templateDrawReaches(
    registry,
    { ...built.template, pieces: placed, vehicles: everyVehicle(root) },
    built.doorway,
  );
  const beside = new Set<Furniture>();
  const wanted = (piece: Furniture) => services.some((service) => serves(piece, service));
  for (const leaf of leafVariants(built.template.size, root, wanted)) {
    const fixtures = leaf.variant.pieces.filter(wanted);
    if (fixtures.length > 0) {
      const reaches = variantReach(registry, built, draws, leaf);
      for (const piece of fixtures.filter(reaches)) {
        beside.add(piece);
      }
    }
  }
  return services.flatMap((service) => {
    const serving = (piece: Furniture) => serves(piece, service);
    const reached = (piece: Furniture) => serving(piece) && beside.has(piece);
    if (guarantees(root, reached)) {
      return [];
    }
    if (!placed.some(serving)) {
      return [{ detail: `no piece serves "${service}" in any slot variant`, choice: styleLabel(style) }];
    }
    if (!placed.some(reached)) {
      return [
        {
          detail: `no piece serving "${service}" stands beside a walk from the entrance through reserved circulation, doorways and its own variant's free floor`,
          choice: styleLabel(style),
        },
      ];
    }
    const lacking = lackingVariant(root, reached);
    return [
      {
        detail: `no one slot places a reachable piece serving "${service}" in every variant`,
        choice: lacking === undefined ? styleLabel(style) : `${styleLabel(style)}, ${lacking}`,
      },
    ];
  });
};

/** The issue `report` files against `assembly` for a broken rule of `brief`. */
const fitReport =
  (assembly: MapAssemblyDef, brief: BuildingBriefDef, issues: BriefIssue[]): FitReport =>
  (rule, path, detail, choice) =>
    issues.push({
      section: 'mapAssemblies',
      id: assembly.id,
      path,
      message: `assembly "${assembly.id}" breaks the ${rule} rule of brief "${brief.id}"${choice ? ` with ${choice}` : ''}: ${detail}`,
    });

/** The rules `assembly` answers `brief` by once placed in one root style, over every slot variant. */
const placedFitIssues = (
  registry: Registry,
  assembly: MapAssemblyDef,
  brief: BuildingBriefDef,
  style: string | undefined,
): BriefIssue[] => {
  const issues: BriefIssue[] = [];
  const report = fitReport(assembly, brief, issues);
  const services = requiredServices(registry, assembly, brief);
  const rooms = carriedRooms(assembly, brief).map(([room]) => room);
  const pieceCache = new Map<string, CompiledTemplate>();
  let template: CompiledTemplate;
  try {
    template = compileAssembly(registry, assembly, {
      seed: 0,
      siteId: `fit:${assembly.id}`,
      pieceCache,
      ...(style === undefined ? {} : { style }),
    });
  } catch (error) {
    // The map kit check reports an assembly that does not compile in its own styles.
    if (style !== undefined) {
      report(
        'styles',
        '',
        `does not compile: ${error instanceof Error ? error.message : String(error)}`,
        styleLabel(style),
      );
    }
    return issues;
  }
  const context = { registry, style, odds: undefined, pieceCache };
  const every: Variant = {
    at: assembly.id,
    pieces: [],
    vehicles: [],
    owned: [],
    slots: slotVariants(context, assembly, [], assembly.id),
    drawn: true,
  };
  doorwayIssues(every, (detail, choice) => report('doorways', '.slots', detail, `${styleLabel(style)}, ${choice}`));
  const root = drawable(every);
  const crossed = new Map(root.slots.flatMap((slot) => [...doorwayCells(template.size, slot)]));
  const built: Built = { template, doorway: (cell) => crossed.has(ownershipCell(template.size, cell)) };
  builtFitIssues(registry, built, rooms, (rule, path, detail) =>
    report(rule, path, detail, `${styleLabel(style)}, every slot variant`),
  );
  for (const { detail, choice } of serviceFitIssues(context, root, built, services)) {
    report('services', '.slots', detail, choice);
  }
  return issues;
};

/**
 * Whether `assembly` answers `brief` in every style it can be placed in and with every slot variant. The placed rules
 * of each root style, the walks that cost the most, go through `fits` when given. A style is its own computation, so a
 * selection that places an assembly in one more style walks that style alone.
 */
const assemblyFitIssues = (
  registry: Registry,
  assembly: MapAssemblyDef,
  brief: BuildingBriefDef,
  fits: RegistryReadMemo | undefined,
): BriefIssue[] => {
  const issues: BriefIssue[] = [];
  declaredFitIssues(registry, assembly, brief, fitReport(assembly, brief, issues));
  for (const style of rootStyles(registry, assembly)) {
    // The assembly and its brief are read inside, so a memo sees them among the walk's inputs.
    const placed = (reading: Registry): BriefIssue[] =>
      placedFitIssues(reading, reading.mapAssemblies.get(assembly.id)!, reading.buildingBriefs.get(brief.id)!, style);
    issues.push(
      ...(fits ? fits.run(registry, JSON.stringify([assembly.id, style ?? null]), placed) : placed(registry)),
    );
  }
  return issues;
};

/**
 * A setting's standards and a brief's setting, tags, settlement kinds, styles and services resolve, an assembly's brief
 * exists, and an assembly fits the brief it names. A service resolves when some furniture serves it. With `fits`, an
 * assembly's placed rules in a style are reused from an earlier registry that read alike; see `registryReads.ts`,
 * `RegistryReadMemo`.
 */
export const buildingBriefIssues = (registry: Registry, fits?: RegistryReadMemo): BriefIssue[] => {
  const issues: BriefIssue[] = [];
  const served = new Set([...registry.furniture.values()].flatMap(({ serves }) => serves ?? []));
  const unserved = (
    services: readonly string[] | undefined,
    at: string,
    report: (path: string, message: string) => void,
  ) =>
    services?.forEach((service, index) => {
      if (!served.has(service)) {
        report(`${at}[${index}]`, `no furniture serves "${service}"`);
      }
    });
  for (const setting of registry.worldSettings.values()) {
    const report = (path: string, message: string) =>
      issues.push({ section: 'worldSettings', id: setting.id, path, message });
    setting.standards?.forEach(({ settlementKind, serves }, index) => {
      if (!setting.settlementKinds.includes(settlementKind)) {
        report(
          `.standards[${index}].settlementKind`,
          `world setting "${setting.id}" has no settlement kind "${settlementKind}"`,
        );
      }
      unserved(serves, `.standards[${index}].serves`, report);
    });
  }
  for (const brief of registry.buildingBriefs.values()) {
    const report = (path: string, message: string) =>
      issues.push({ section: 'buildingBriefs', id: brief.id, path, message });
    const setting = registry.worldSettings.get(brief.setting);
    if (!setting) {
      report('.setting', `no world setting "${brief.setting}"`);
    }
    brief.eligibility.settlementKinds.forEach((kind, index) => {
      if (setting && !setting.settlementKinds.includes(kind)) {
        report(
          `.eligibility.settlementKinds[${index}]`,
          `world setting "${setting.id}" has no settlement kind "${kind}"`,
        );
      }
    });
    brief.styles.forEach((style, index) => {
      if (!registry.mapStyles.has(style)) {
        report(`.styles[${index}]`, `no map style "${style}"`);
      }
    });
    brief.tags.forEach((tag, index) => {
      if (setting && !Object.hasOwn(setting.tags, tag)) {
        report(`.tags[${index}]`, `world setting "${setting.id}" has no tag "${tag}"`);
      }
    });
    for (const [room, { serves }] of Object.entries(brief.program)) {
      unserved(serves, `.program.${room}.serves`, report);
    }
  }
  for (const assembly of registry.mapAssemblies.values()) {
    if (assembly.brief === undefined) {
      continue;
    }
    const brief = registry.buildingBriefs.get(assembly.brief);
    issues.push(
      ...(brief
        ? assemblyFitIssues(registry, assembly, brief, fits)
        : [
            {
              section: 'mapAssemblies' as const,
              id: assembly.id,
              path: '.brief',
              message: `no building brief "${assembly.brief}"`,
            },
          ]),
    );
  }
  return issues;
};
