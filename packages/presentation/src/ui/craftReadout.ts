import type { RecipeDef, Registry, ScreenText } from '@skelly/engine/content';
import { repairTargetName } from '@skelly/engine/content';
import {
  type ConditionBand,
  type CraftCommands,
  type CraftPreference,
  type CraftSources,
  claimed,
  craftWorkDuration,
  type Inventory,
  type Item,
  indexCraftReach,
  instanceName,
  jobName,
  type PieceWorkProjection,
  pieceRecoveryWork,
  planCraft,
  repairCeiling,
  requirementStatus,
  stationPiece,
  usableStations,
} from '@skelly/engine/inventory';
import { compareCodeUnits } from '@skelly/engine/packs';
import { type ClockSettings, type CraftCharacter, gameSecondsOver, type ReachSnapshot } from '@skelly/engine/sim';
import { type ActionRefusal, decimalText, fillText, microlitresText } from '@skelly/engine/text';
import type { WorldDestination } from '@skelly/engine/world';
import { recipeForDestination } from '@skelly/engine/world';
import type { TimedActionPresentation } from './hud.ts';

/** What a whole-piece review reads of its piece. */
interface PieceFacts {
  readonly uid: number;
  readonly type: string;
  readonly boarding?: { readonly type: string } | undefined;
}

export const craftingText = (registry: Registry): ScreenText['crafting'] =>
  claimed(registry.ui, 'interface')!.screenText.crafting;
export const craftTime = (seconds: number, text: ScreenText['crafting']): string =>
  seconds >= 60
    ? fillText(text.mins, { value: decimalText(seconds / 60) })
    : fillText(text.secs, { value: decimalText(seconds) });
/** A recipe's name as the crafting list shows it. */
export const recipeListName = (registry: Registry, recipe: RecipeDef): string => {
  const item = repairTargetName(registry, recipe);
  return recipe.kind === 'repair' ? fillText(craftingText(registry).repairName, { item }) : item;
};
export const workName = (registry: Registry, item: Item): string => {
  const { work } = item;
  const text = craftingText(registry);
  if (work?.kind === 'disassembly') {
    return fillText(text.disassembly, { item: registry.items.get(work.source)!.name });
  }
  if (work?.kind === 'partService' || (work?.kind === 'cellDisassembly' && work.target.kind !== 'rubble')) {
    return jobName(registry, work);
  }
  const recipe = work?.kind === 'craft' ? registry.recipes.get(work.recipe) : undefined;
  if (!recipe) {
    return instanceName(registry, item);
  }
  return fillText(recipe.kind === 'repair' ? text.repairing : text.inProgress, {
    item: repairTargetName(registry, recipe),
  });
};
/** A running craft is progress in the handling HUD; a paused one has none, so a dropped work item shows nothing. */
export const runningCraftPresentation = (
  inventory: Inventory,
  // Only the fields read here: a long job's full type reaches every kind of work, which this screen must not.
  job:
    | { readonly jobType: string; readonly stopped: boolean; readonly last: number; readonly workUid?: number }
    | undefined,
  {
    simSeconds,
    clock,
    compressionActive,
  }: {
    readonly simSeconds: number;
    readonly clock: ClockSettings;
    readonly compressionActive: boolean;
  },
): TimedActionPresentation | undefined => {
  if (job?.jobType !== 'craft' || job.stopped || job.workUid === undefined) {
    return undefined;
  }
  const item = inventory.itemByUid(job.workUid);
  if (!item?.work) {
    return undefined;
  }
  const text = craftingText(inventory.registry);
  const draws =
    item.work.kind === 'craft'
      ? (item.work.liquids ?? []).flatMap((draw) =>
          draw.sources.map((source) => {
            const vessel = inventory.itemByUid(source.uid);
            return fillText(text.liquidDraw, {
              liquid: inventory.registry.liquids.get(draw.liquid)!.name,
              volume: microlitresText(source.volumeMicrolitres),
              vessel: vessel ? inventory.registry.items.get(vessel.type)!.name : decimalText(source.uid),
            });
          }),
        )
      : [];
  // Power moves a machine's job between the job's own ticks, so its progress is only ahead of the later of the two.
  const settled =
    item.work.kind === 'craft' && item.work.machine !== undefined
      ? Math.max(job.last, inventory.machinesSettledAt())
      : job.last;
  return {
    durationGameSeconds: item.work.duration,
    elapsedGameSeconds: Math.min(
      item.work.duration,
      item.work.elapsed +
        (compressionActive ? gameSecondsOver(clock, Math.max(0, simSeconds - settled), simSeconds) : 0),
    ),
    kind: 'craft',
    label: [workName(inventory.registry, item), ...draws].join(' · '),
    stopped: false,
  };
};
export interface CraftRow {
  id: string;
  name: string;
  /** The repair subject or craft result name, for the start button. */
  itemName: string;
  kind: 'craft' | 'repair' | 'take_apart' | 'fell' | 'dig' | 'remove_part' | 'fit_part' | 'continue' | 'cancel';
  /** The Start button's label where the producer words it whole. */
  commit?: string;
  /** The commitment strip's formatted length, from `craftTime`; the time left when `progress` is set. */
  length?: string;
  /** A resumed job's formatted time worked and in all. */
  progress?: { done: string; total: string };
  /** The inputs a resumed job holds, read-only. */
  held?: { name: string; count: number }[];
  /** A world repair's condition bands now and after the repair. */
  condition?: { now: ConditionBand; after: ConditionBand };
  /** A part service's slot and part: the band of the part leaving, or of the spare going in when one is in reach. */
  part?: { slot: string; condition?: ConditionBand };
  /** A placement recipe's review: its authored order and the pinned spot's name, none while no spot is pinned. */
  placement?: { order: 'spot-first' | 'review-first'; pinned: boolean; spot?: string };
  /** Where a fit's spare lies, worded. */
  where?: string;
  /** What a fit's spare holds, as a fitted one's row says it. */
  holds?: string;
  /** Take apart's read-only yield; crafting and repair choose inputs instead. */
  yields?: { name: string; count: number }[];
  reason: ActionRefusal | undefined;
  /** Start judges again when pressed, so it stays pressable while it shows the last answer's reason. */
  startAsksAgain?: true;
  components: {
    group: number;
    preferred: string;
    selected: string;
    alternatives: { kind: 'item' | 'liquid'; id: string; name: string; needed: bigint; found: bigint }[];
    draws: string[];
    automatic: boolean;
    vessels: { uid: number; label: string; selected: boolean }[];
  }[];
  qualities: { name: string; required: number; best: number }[];
  skills: { name: string; required: number; available: number }[];
  /** The piece that serves as the station, and what it draws if it is a machine. */
  workstation: { readonly name: string; readonly watts?: number } | null;
  /** The level of heat the recipe needs, for the whole of its work. */
  heat?: number;
}
/** An activation or world repair recipe never starts from the catalogue; the all-known view says where it does. */
const startsElsewhere = (recipe: RecipeDef, text: ScreenText['crafting'], allKnown: boolean): string | undefined => {
  if (!allKnown) {
    return undefined;
  }
  if (recipe.activation) {
    return text.startsFromItem;
  }
  if (recipe.repair?.block !== undefined) {
    return text.startsFromCell;
  }
  return recipe.repair?.entity === undefined ? undefined : text.startsFromPiece;
};
const recipeStartReason = (
  recipe: RecipeDef,
  result: ReturnType<typeof planCraft>,
  reach: ReachSnapshot,
  {
    startReason,
    noRepairTarget,
    ceiling,
  }: { startReason: ActionRefusal | undefined; noRepairTarget: string; ceiling: number },
): ActionRefusal | undefined => {
  if (startReason) {
    return startReason;
  }
  if ('missing' in result) {
    return result.refusal;
  }
  if (
    recipe.kind === 'repair' &&
    !reach.entries.some(
      (entry) =>
        'item' in recipe.result &&
        entry.item.type === recipe.result.item &&
        entry.item.count === 1 &&
        entry.item.condition < ceiling,
    )
  ) {
    return noRepairTarget;
  }
  return undefined;
};

/** Taking a pinned piece apart: the command owner's preview yield and refusal, read-only. */
export const takeApartRow = (
  registry: Registry,
  target: PieceFacts | import('./cellWork.ts').CellWorldWork,
  crafting: Pick<CraftCommands, 'previewTakeApartEntity' | 'previewTakeApartCell'>,
): CraftRow => {
  const text = craftingText(registry);
  const cell = 'cell' in target;
  const projection = cell ? crafting.previewTakeApartCell(target.cell) : crafting.previewTakeApartEntity(target.uid);
  const plan = 'plan' in projection ? projection.plan : projection.work;
  const { refusal } = projection;
  let itemName: string;
  let gameSeconds: number;
  if (cell) {
    itemName = registry.blocks[registry.blockIds.get(target.block)!]!.name;
    gameSeconds = plan?.timeGameMinutes ?? 0;
  } else {
    itemName = target.boarding
      ? registry.boardings.get(target.boarding.type)!.name
      : registry.furniture.get(target.type)!.name;
    gameSeconds =
      plan?.timeGameMinutes ?? pieceRecoveryWork(registry, target.type, target.boarding?.type)?.timeGameMinutes ?? 0;
  }
  return {
    id: `take_apart:${cell ? target.cell.join(',') : target.uid}`,
    name: fillText(text.takeApartName, { item: itemName }),
    itemName,
    kind: 'take_apart',
    length: craftTime(gameSeconds, text),
    yields: (plan?.outputs ?? []).map(({ item, count }) => ({ name: registry.items.get(item)!.name, count })),
    reason: refusal,
    components: [],
    qualities: ('qualities' in projection ? (projection.qualities ?? []) : []).map(
      ({ quality, required, available }) => ({ name: quality, required, best: available }),
    ),
    skills: [],
    workstation: null,
  };
};

export const fellLabel = (registry: Registry): string =>
  claimed(registry.ui, 'interface')!.screenText.worldService.fell;

/** Felling one tree, as the review's preview found it: what it needs, how long it takes and what it gives. */
export const fellRow = (
  registry: Registry,
  target: import('./cellWork.ts').CellWorldWork,
  preview: ReturnType<CraftCommands['previewFellCell']>,
): CraftRow => {
  const { work, refusal, qualities } = preview;
  return {
    id: `fell:${target.cell.join(',')}`,
    name: fellLabel(registry),
    itemName: registry.blocks[registry.blockIds.get(target.block)!]!.name,
    kind: 'fell',
    commit: fellLabel(registry),
    ...(work ? { length: craftTime(work.timeGameMinutes, craftingText(registry)) } : {}),
    yields: (work?.outputs ?? []).map(({ item, count }) => ({ name: registry.items.get(item)!.name, count })),
    reason: refusal,
    ...(preview.identity ? { startAsksAgain: true as const } : {}),
    components: [],
    qualities: qualities.map(({ name, required, available }) => ({ name, required, best: available })),
    skills: [],
    workstation: null,
  };
};

export const digLabel = (registry: Registry): string => claimed(registry.ui, 'interface')!.screenText.worldService.dig;

/** Digging one deposit, as the review's preview found it: how long it takes and what it gives. */
export const digRow = (
  registry: Registry,
  target: import('./cellWork.ts').CellWorldWork,
  preview: ReturnType<CraftCommands['previewDigCell']>,
): CraftRow => {
  const { work, refusal } = preview;
  return {
    id: `dig:${target.cell.join(',')}`,
    name: digLabel(registry),
    itemName: registry.blocks[registry.blockIds.get(target.block)!]!.name,
    kind: 'dig',
    commit: digLabel(registry),
    ...(work ? { length: craftTime(work.timeGameMinutes, craftingText(registry)) } : {}),
    yields: (work?.outputs ?? []).map(({ item, count }) => ({ name: registry.items.get(item)!.name, count })),
    reason: refusal,
    ...(preview.identity ? { startAsksAgain: true as const } : {}),
    components: [],
    qualities: [],
    skills: [],
    workstation: null,
  };
};

/** A held job as its Continue resumes it: the command owner's progress, holdings and refusal. */
export const heldWorkRow = (registry: Registry, work: PieceWorkProjection): CraftRow => {
  const text = craftingText(registry);
  const named = (entries: { item: string; count: number }[]) =>
    entries.map(({ item, count }) => ({ name: registry.items.get(item)!.name, count }));
  return {
    id: `continue:${work.workUid}`,
    name: work.name,
    itemName: work.name,
    kind: 'continue',
    length: craftTime(Math.max(0, work.durationGameSeconds - work.elapsedGameSeconds), text),
    progress: {
      done: craftTime(work.elapsedGameSeconds, text),
      total: craftTime(work.durationGameSeconds, text),
    },
    held: named(work.held),
    yields: named(work.outputs),
    reason: work.refusal,
    components: [],
    qualities: [],
    skills: [],
    workstation: null,
  };
};

/** The job a pinned piece hosts. */
export const pieceWorkRow = (
  registry: Registry,
  entityUid: number,
  crafting: Pick<CraftCommands, 'previewPieceWork'>,
): { row: CraftRow; workUid: number } | undefined => {
  const work = crafting.previewPieceWork(entityUid);
  return work && { workUid: work.workUid, row: heldWorkRow(registry, work) };
};

/** A placement recipe's review fields: its authored order with its pinned spot's name, and why that spot can't take the piece now. */
const placementRow = (
  registry: Registry,
  id: string,
  {
    preview,
    prefer,
    sources,
  }: {
    preview:
      | { destination: WorldDestination; spot?: string; crafting: Pick<CraftCommands, 'previewPlacement'> }
      | undefined;
    prefer: CraftPreference | undefined;
    sources: CraftSources | undefined;
  },
): { placement: NonNullable<CraftRow['placement']>; reason: ActionRefusal | undefined } | undefined => {
  const order = registry.recipes.get(id)?.placementReviewOrder;
  if (!order) {
    return undefined;
  }
  const placement = {
    order,
    pinned: preview !== undefined,
    ...(preview?.spot === undefined ? {} : { spot: preview.spot }),
  };
  if (!preview) {
    return { placement, reason: order === 'review-first' ? craftingText(registry).noSpotPicked : undefined };
  }
  return { placement, reason: preview.crafting.previewPlacement(id, preview.destination, prefer, sources).refusal };
};

/** What the recipe needs from the player's surroundings. */
const placeNeeds = (
  registry: Registry,
  recipe: RecipeDef,
  station: string | undefined,
  reach: ReachSnapshot,
): Pick<CraftRow, 'workstation' | 'heat'> => ({
  workstation: stationPiece(registry, recipe.workstation, station, reach),
  ...(recipe.heat ? { heat: recipe.heat.level } : {}),
});

export const craftRows = ({
  registry,
  character,
  reach,
  preferences,
  sources = {},
  startReason,
  entityRepair,
  placementPreview,
  cellRepair,
  recipeIds,
  allKnown = false,
}: {
  registry: Registry;
  character: CraftCharacter;
  reach: ReachSnapshot;
  preferences: Readonly<Record<string, CraftPreference>>;
  sources?: Readonly<Record<string, CraftSources>>;
  startReason: ActionRefusal | undefined;
  entityRepair?: { target: PieceFacts; crafting: Pick<CraftCommands, 'previewEntityRepair'> };
  /** The selected placement recipe's pinned spot, judged live; a spot-first recipe without one reviews as its Pick-a-spot. */
  placementPreview?: {
    destination: WorldDestination;
    spot?: string;
    crafting: Pick<CraftCommands, 'previewPlacement'>;
  };
  cellRepair?: { target: import('./cellWork.ts').CellWorldWork; crafting: Pick<CraftCommands, 'previewCellRepair'> };
  recipeIds?: readonly string[];
  /** The all-known view reviews every known recipe; those that cannot start from the catalogue read as refused. */
  allKnown?: boolean;
}): CraftRow[] => {
  const matchesTarget = (recipe: RecipeDef): boolean => {
    if (cellRepair) {
      return recipe.repair?.block === cellRepair.target.block;
    }
    return entityRepair
      ? recipe.repair?.entity === entityRepair.target.type
      : recipe.repair?.entity === undefined && recipe.repair?.block === undefined;
  };
  const previewWorld = (id: string, prefer: CraftPreference | undefined) => {
    if (cellRepair) {
      return cellRepair.crafting.previewCellRepair(id, cellRepair.target.cell, prefer, sources[id]);
    }
    return entityRepair?.crafting.previewEntityRepair(id, entityRepair.target.uid, prefer, sources[id]);
  };
  return [...(recipeIds ?? character.knownRecipes)]
    .filter((id) => {
      const recipe = registry.recipes.get(id)!;
      return (
        character.knownRecipes.has(id) &&
        recipe.kind !== 'process' &&
        (allKnown || (!recipe.activation && matchesTarget(recipe)))
      );
    })
    .sort(compareCodeUnits)
    .map((id) => {
      const recipe = recipeForDestination(registry.recipes.get(id)!, placementPreview?.destination);
      const prefer = preferences[id];
      const result = planCraft(recipe, reach, character, { prefer, sources: sources[id] });
      const status = requirementStatus(recipe, reach, character);
      const selected = 'plan' in result ? result.plan.selectedAlternatives : {};
      const text = craftingText(registry);
      const itemName = repairTargetName(registry, recipe);
      const world = previewWorld(id, prefer);
      const placement = placementRow(registry, id, { preview: placementPreview, prefer, sources: sources[id] });
      /** A review's own reason: a world repair's live refusal, a placement's spot answer, or the plan's. */
      const rowReason = (): ActionRefusal | undefined => {
        if (world) {
          return world.refusal;
        }
        if (placement) {
          return placement.reason;
        }
        return recipeStartReason(recipe, result, reach, {
          startReason: startsElsewhere(recipe, text, allKnown) ?? startReason,
          noRepairTarget: text.noRepairTarget,
          ceiling: repairCeiling(registry, recipe),
        });
      };
      return {
        id,
        name: recipeListName(registry, recipe),
        itemName,
        kind: recipe.kind === 'repair' ? 'repair' : 'craft',
        // Without a plan the gather time is unknown, so the work alone is shown.
        length: craftTime(
          'plan' in result
            ? result.plan.gather + result.plan.work
            : craftWorkDuration(registry, recipe, character, usableStations(recipe, reach)[0]?.workFactorBonus),
          text,
        ),
        ...(world?.condition ? { condition: world.condition } : {}),
        ...(placement ? { placement: placement.placement } : {}),
        reason: rowReason(),
        components: status.components.map(({ alternatives, group }) => ({
          group,
          preferred: prefer?.[group] ? JSON.stringify(prefer[group]) : '',
          selected: prefer?.[group] || selected[group] ? JSON.stringify(prefer?.[group] ?? selected[group]) : '',
          alternatives: alternatives.map((a) => ({
            kind: a.kind,
            id: JSON.stringify(a.kind === 'item' ? { kind: a.kind, item: a.item } : { kind: a.kind, liquid: a.liquid }),
            name: a.kind === 'item' ? registry.items.get(a.item)!.name : registry.liquids.get(a.liquid)!.name,
            needed: a.needed,
            found: a.available,
          })),
          automatic: sources[id]?.[group] === undefined,
          vessels: [
            ...new Map(
              alternatives
                .filter((a) => a.kind === 'liquid')
                .flatMap((a) => indexCraftReach(reach, recipe.consumeFitted).byLiquid.get(a.liquid) ?? [])
                .map((entry) => [entry.item.uid, entry]),
            ).values(),
          ].map(({ item }) => ({
            uid: item.uid,
            label: fillText(text.sourceVessel, {
              vessel: registry.items.get(item.type)!.name,
              volume: microlitresText(
                item.liquidContents!.kind === 'filled' ? item.liquidContents!.volumeMicrolitres : 0,
              ),
            }),
            selected: sources[id]?.[group]?.includes(item.uid) ?? false,
          })),
          draws:
            'plan' in result
              ? result.plan.liquids
                  .filter((draw) => draw.group === group)
                  .flatMap((draw) =>
                    draw.sources.map((source) =>
                      fillText(text.liquidDraw, {
                        liquid: registry.liquids.get(draw.liquid)!.name,
                        volume: microlitresText(source.volumeMicrolitres),
                        vessel: registry.items.get(source.item.type)!.name,
                      }),
                    ),
                  )
              : [],
        })),
        qualities: status.qualities.map(({ quality, required, available }) => ({
          name: quality,
          required,
          best: available,
        })),
        skills: status.skills.map(({ skill, required, available }) => ({
          name: registry.skills.get(skill)!.name,
          required,
          available,
        })),
        ...placeNeeds(registry, recipe, 'plan' in result ? result.plan.workstation?.type : undefined, reach),
      };
    });
};
