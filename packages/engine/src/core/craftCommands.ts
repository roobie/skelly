// Craft intents revalidate live ownership; views never execute a previously displayed plan.
import type { BlockEntity } from './blockEntities.ts';
import type { CellDisassemblyPlan, CellWorkReview } from './cellWork.ts';
import { type CraftCharacter, dominantSide } from './character.ts';
import { blockId, type ItemDef, type RecipeDef, type Registry, repairTargetName } from './content.ts';
import type { Vec3 } from './coords.ts';
import { type ActionRefusal, coreLabel, coreMessage, coreRefusal, type Refusal, refusalText } from './coreText.ts';
import {
  type CraftPreference,
  type CraftRequirements,
  type CraftResult,
  type CraftSources,
  planCraft,
  requirementStatus,
  toolSkillStatus,
} from './crafting.ts';
import { cellRepairRefusal, cellTakeApartRefusal, entityRepairRefusal, placementRefusal } from './craftWork.ts';
import { type DigWork, digWork } from './digging.ts';
import {
  type PieceDisassemblyPlan,
  pieceRecoveryWork,
  planDisassembly,
  planPieceDisassembly,
  type RecoveryOperation,
  type RecoveryQualityStatus,
  recoveryQualityRefusal,
  recoveryQualityStatus,
} from './disassembly.ts';
import { type FellWork, fellQualityLevels, fellWork, pinTools } from './felling.ts';
import type { HandlingQueue } from './handling.ts';
import { housingBlueprint } from './housing.ts';
import type { Inventory, Plan } from './inventory.ts';
import { type ConditionBand, conditionBand, type Item, type PartServiceOperation, repairCeiling } from './items.ts';
import type { LiquidAmount, LiquidRecoveryChoices } from './liquids.ts';
import {
  fittingSpares,
  looseSpares,
  type PartServicePlan,
  type PartServiceRequest,
  type PartServiceTarget,
  type PartServiceWork,
  type PreviewVerdicts,
  planPartService,
  planVehiclePartService,
  type ServiceSlot,
  type SpareWhere,
  serviceSlot,
  serviceStatus,
  spareWhere,
} from './partService.ts';
import type { ReachSnapshot } from './reach.ts';
import { recipeSkillLevel } from './recipeSkills.ts';
import { type RubbleClearWork, rubbleClearWork } from './rubble.ts';
import type { Simulation } from './sim.ts';
import {
  copyWorldDestination,
  recipeForDestination,
  validWorldDestination,
  type WorldDestination,
} from './worldDestination.ts';

const reachableRepairTarget = (reach: ReachSnapshot, type: string, ceiling: number): Item | undefined =>
  reach.entries
    .map(({ item }) => item)
    .filter((item) => item.type === type && item.count === 1 && item.condition < ceiling)
    .sort((a, b) => a.condition - b.condition || a.uid - b.uid)[0];

/** Whether an item repair recipe has a reachable target below its ceiling; the default crafting list hides it otherwise. */
export const hasRepairTarget = (registry: Registry, reach: ReachSnapshot, recipe: RecipeDef): boolean =>
  'item' in recipe.result &&
  reachableRepairTarget(reach, recipe.result.item, repairCeiling(registry, recipe)) !== undefined;

const partServiceName = (registry: Registry, { operation, part, site }: PartServiceWork): string => {
  const doing = coreLabel(registry, operation === 'fit' ? 'fittingPart' : 'removingPart', {
    item: registry.items.get(part)!.name,
  });
  return site.kind === 'slot'
    ? coreLabel(registry, 'servicingSlot', {
        work: doing,
        slot: housingBlueprint(registry, site.furniture)!.slots.find(({ id }) => id === site.slot)!.name,
      })
    : doing;
};

/** What a job makes or works on, as its Continue label and running caption name it. */
export const jobName = (registry: Registry, work: NonNullable<Item['work']>): string => {
  switch (work.kind) {
    case 'craft':
      return repairTargetName(registry, registry.recipes.get(work.recipe)!);
    case 'disassembly':
      return registry.items.get(work.source)!.name;
    case 'pieceDisassembly':
      return work.boarding === undefined
        ? registry.furniture.get(work.furniture)!.name
        : registry.boardings.get(work.boarding)!.name;
    case 'cellDisassembly':
      if (work.target.kind === 'fell') {
        return coreLabel(registry, 'fellingTree');
      }
      {
        const { name } = registry.blocks[registry.blockIds.get(work.target.block)!]!;
        return work.target.kind === 'dig' ? coreLabel(registry, 'diggingGround', { item: name.toLowerCase() }) : name;
      }
    case 'partService':
      return partServiceName(registry, work);
    default:
      throw new Error('Unknown work kind');
  }
};

export type RecoveryChoices = LiquidRecoveryChoices & { recoveryOperation?: RecoveryOperation };

export interface RecoveryProjection {
  liquids: (LiquidAmount & { name: string })[];
  choices: RecoveryChoices;
  vessels: { liquid: string; uid: number; name: string }[];
  spills: LiquidAmount[];
  spillLabel?: string;
  refusal?: string;
}

const disassemblyChoices = ({ receivers = [], spillApproval = [], recoveryOperation }: RecoveryChoices) => ({
  receivers,
  spillApproval,
  ...(recoveryOperation ? { operation: recoveryOperation } : {}),
});

export type WorkOperation = 'continue' | 'apart' | 'disassemble';
export interface WorkOption {
  operation: WorkOperation;
  label: string;
  plan: Plan;
  /** Game seconds for a long action; ordinary plan time remains handling seconds. */
  duration?: number;
}

/** One remove or fit a housing slot or vehicle site offers now, with what it needs and why it can't start. */
export interface PartServiceOption {
  /** The slot's id, or the vehicle site's. */
  slot: string;
  operation: PartServiceOperation;
  /** The part leaving the slot, or the type going in; a fit's condition is its spare's. */
  part: { type: string; condition?: number };
  /** A fit's spare in reach, absent when none of the type is. */
  itemUid?: number;
  /** Where a fit's spare lies. */
  where?: SpareWhere;
  /** Game seconds, after content load. */
  timeGameMinutes: number;
  qualities: { quality: string; required: number; best: number }[];
  skills: { skill: string; required: number; available: number }[];
  refusal: ActionRefusal | undefined;
}

/** The job a piece hosts, as its Continue would resume it: the same job and progress, read-only. */
export interface PieceWorkProjection {
  /** The hosted work item that Continue resumes. */
  workUid: number;
  /** What the job works on, as its Continue names it (`jobName`). */
  name: string;
  elapsedGameSeconds: number;
  durationGameSeconds: number;
  /** Inputs the job holds: a repair's escrow or a fit's spare. */
  held: { item: string; count: number }[];
  /** What finishing gives: a take apart's snapshotted yield. */
  outputs: { item: string; count: number }[];
  refusal: ActionRefusal | undefined;
}

export interface EntityRepairProjection {
  targetUid: number;
  targetName: string | undefined;
  /** The piece's condition band now and after this repair (`conditionBand`). */
  condition: { now: ConditionBand; after: ConditionBand } | undefined;
  requirements: ReturnType<typeof requirementStatus> | undefined;
  refusal: ActionRefusal | undefined;
}

export interface CellRepairProjection {
  identity: Readonly<{ epoch: number }> | undefined;
  condition: { now: ConditionBand; after: ConditionBand } | undefined;
  targetCell: Vec3;
  targetName: string | undefined;
  requirements: ReturnType<typeof requirementStatus> | undefined;
  refusal: ActionRefusal | undefined;
}

/** A service as asked about, with the plan its Start begins, before the job path has been asked. */
interface PlannedService {
  plan: PartServicePlan;
  /** Why it is refused ahead of the job path's admission. */
  refused: ActionRefusal | undefined;
  option: Omit<PartServiceOption, 'refusal'>;
}

export class CraftCommands {
  private readonly inventory: Inventory;
  private readonly character: CraftCharacter;
  private readonly sim: Simulation;
  private readonly queue: HandlingQueue;
  private readonly reach: () => ReachSnapshot;
  private readonly loose = new WeakMap<ReachSnapshot, readonly Item[]>();
  constructor({
    inventory,
    character,
    sim,
    queue,
    reach,
  }: {
    inventory: Inventory;
    character: CraftCharacter;
    sim: Simulation;
    queue: HandlingQueue;
    reach: () => ReachSnapshot;
  }) {
    this.inventory = inventory;
    this.character = character;
    this.sim = sim;
    this.queue = queue;
    this.reach = reach;
  }
  get currentUid(): number | undefined {
    const { job } = this.sim.actions;
    if (job?.jobType === 'craft' && !job.stopped) {
      return job.workUid;
    }
    if (this.sim.actions.rest) {
      return undefined;
    }
    // A held work item is the one a continue means, even when another item's stopped job is the last one.
    const held = this.inventory.hands[dominantSide(this.inventory.character)];
    if (held?.work) {
      return held.uid;
    }
    return job?.jobType === 'craft' ? job.workUid : undefined;
  }
  /**
   * Unlike a busy handling queue, neither waiting nor another aim clears occupied hands.
   * `taken` is the one held item a Start may escrow; see `Inventory.handsFreeBut`.
   */
  handsReason(taken?: Item): Refusal | undefined {
    if (this.inventory.buried()) {
      return coreRefusal(this.inventory.registry, 'handsBusy');
    }
    if (!this.inventory.handsFreeBut(taken)) {
      return coreRefusal(this.inventory.registry, 'handsFull');
    }
    return undefined;
  }
  /** `taken` is the one held item a Start may escrow from the hands; see `Inventory.handsFreeBut`. */
  startReason(taken?: Item): Refusal | undefined {
    const hands = this.handsReason(taken);
    if (hands) {
      return hands;
    }
    if (this.queue.busy) {
      return coreRefusal(this.inventory.registry, 'handsBusy');
    }
    return undefined;
  }
  preview(recipeId: string, prefer?: CraftPreference, sources?: CraftSources): CraftResult | undefined {
    const recipe = this.inventory.registry.recipes.get(recipeId);
    return recipe && !(recipe.activation || recipe.kind === 'process')
      ? planCraft(recipe, this.reach(), this.character, { prefer, sources })
      : undefined;
  }
  start(recipeId: string, prefer?: CraftPreference, sources?: CraftSources): ActionRefusal | undefined {
    // Every command that acts settles first, since what a due batch made may be among the sources it chooses or the
    // things it judges. A preview changes nothing, so it does not.
    this.inventory.settleProcesses();
    const reason = this.startReason();
    if (reason) {
      return reason;
    }
    const result = this.preview(recipeId, prefer, sources);
    if (!result) {
      return 'Unknown recipe';
    }
    if ('missing' in result) {
      return result.refusal;
    }
    const recipe = this.inventory.registry.recipes.get(recipeId)!;
    if (!('item' in recipe.result)) {
      return coreMessage(this.inventory.registry, 'placementTargetRequired');
    }
    if (recipe.kind !== 'repair') {
      return this.sim.actions.beginCraft(result.plan);
    }
    if (recipe.repair?.entity !== undefined || recipe.repair?.block !== undefined) {
      return coreMessage(this.inventory.registry, 'noRepairTarget');
    }
    const target = this.repairTarget(recipe.result.item, repairCeiling(this.inventory.registry, recipe));
    if (!target) {
      return coreMessage(this.inventory.registry, 'noRepairTarget');
    }
    const repair = recipe.repair!;
    const skill = recipeSkillLevel(this.inventory.registry, this.character, repair.skill);
    const amount = Math.min(1, repair.amount + repair.perSkill * skill);
    return this.sim.actions.beginCraft(result.plan, { target: { kind: 'item', uid: target.uid }, amount });
  }
  beamRun(recipeId: string, aim: import('./coords.ts').Vec3, axis: 'x' | 'z'): WorldDestination {
    return this.inventory.worldPlacement!.run(this.inventory.registry.recipes.get(recipeId)!, aim, axis);
  }
  /** Admission to choosing a spot, distinct from committing the spot currently under the crosshair. */
  pickingAdmission(recipeId: string, chosenUid?: number): { refusal: Refusal | undefined } {
    const { registry, entities } = this.inventory;
    const hands = this.handsReason();
    if (hands !== undefined) {
      return { refusal: hands };
    }
    const recipe = registry.recipes.get(recipeId);
    if (!recipe || 'item' in recipe.result) {
      return { refusal: coreRefusal(registry, 'placementTargetRequired') };
    }
    if (chosenUid === undefined) {
      return { refusal: undefined };
    }
    const target = entities.byUid(chosenUid);
    if (!(target && entities.stands(target))) {
      return { refusal: coreRefusal(registry, 'placementTargetRequired') };
    }
    return {
      refusal: 'boarding' in recipe.result ? entities.boardingRefusal(target, recipe.result.boarding) : undefined,
    };
  }
  /** The pick is already admitted; a turn's capability must not run admission again. */
  pickingCanTurn(destination: WorldDestination): boolean {
    return destination.kind !== 'cell';
  }
  previewPlacement(
    recipeId: string,
    destination: WorldDestination,
    prefer?: CraftPreference,
    sources?: CraftSources,
  ): { result: CraftResult | undefined; refusal: Refusal | undefined } {
    const recipe = this.inventory.registry.recipes.get(recipeId);
    const result =
      recipe && !recipe.activation && validWorldDestination(destination, recipe)
        ? planCraft(recipeForDestination(recipe, destination), this.reach(), this.character, { prefer, sources })
        : undefined;
    return {
      result,
      refusal:
        this.startReason() ??
        (!recipe || 'item' in recipe.result
          ? coreRefusal(this.inventory.registry, 'placementTargetRequired')
          : placementRefusal(this.inventory, recipeId, destination)) ??
        (result && 'missing' in result ? result.refusal : undefined),
    };
  }
  place(
    recipeId: string,
    destination: WorldDestination,
    prefer?: CraftPreference,
    sources?: CraftSources,
  ): ActionRefusal | undefined {
    this.inventory.settleProcesses();
    const refusal = this.startReason();
    if (refusal) {
      return refusal;
    }
    const recipe = this.inventory.registry.recipes.get(recipeId);
    if (!recipe || 'item' in recipe.result) {
      return coreRefusal(this.inventory.registry, 'placementTargetRequired');
    }
    if (!validWorldDestination(destination, recipe)) {
      return placementRefusal(this.inventory, recipeId, destination);
    }
    const result = planCraft(recipeForDestination(recipe, destination), this.reach(), this.character, {
      prefer,
      sources,
    });
    if ('missing' in result) {
      return placementRefusal(this.inventory, recipeId, destination) ?? result.refusal;
    }
    return this.sim.actions.beginCraft({ ...result.plan, destination: copyWorldDestination(destination) });
  }
  previewEntityRepair(
    recipeId: string,
    entityUid: number,
    prefer?: CraftPreference,
    sources?: CraftSources,
  ): EntityRepairProjection {
    const { registry, entities } = this.inventory;
    const entity = entities.byUid(entityUid);
    const recipe = registry.recipes.get(recipeId);
    const repair = recipe?.kind === 'repair' ? recipe.repair : undefined;
    const snapshot = this.reach();
    const result = repair?.entity ? planCraft(recipe!, snapshot, this.character, { prefer, sources }) : undefined;
    const skill = repair ? recipeSkillLevel(registry, this.character, repair.skill) : 0;
    const amount = repair ? repair.amount + repair.perSkill * skill : 0;
    const ceiling = repairCeiling(registry, recipe);
    const targetRefusal = repair?.entity
      ? entityRepairRefusal(this.inventory, { uid: entityUid, entityType: repair.entity, amount, ceiling })
      : coreMessage(registry, 'noRepairTarget');
    return {
      targetUid: entityUid,
      targetName: entity ? registry.furniture.get(entity.type)!.name : undefined,
      condition:
        entity && repair?.entity === entity.type
          ? {
              now: conditionBand(registry, entities.conditionOf(entity)),
              after: conditionBand(registry, entities.conditionAfterRepair(entity, amount, ceiling)),
            }
          : undefined,
      requirements: repair?.entity ? requirementStatus(recipe!, snapshot, this.character) : undefined,
      refusal: this.startReason() ?? targetRefusal ?? (result && 'missing' in result ? result.refusal : undefined),
    };
  }
  repairEntity(
    recipeId: string,
    entityUid: number,
    prefer?: CraftPreference,
    sources?: CraftSources,
  ): ActionRefusal | undefined {
    this.inventory.settleProcesses();
    const reason = this.previewEntityRepair(recipeId, entityUid, prefer, sources).refusal;
    if (reason) {
      return reason;
    }
    const recipe = this.inventory.registry.recipes.get(recipeId);
    const entity = this.inventory.entities.byUid(entityUid);
    if (recipe?.kind !== 'repair' || !recipe.repair?.entity || !entity || entity.type !== recipe.repair.entity) {
      return coreMessage(this.inventory.registry, 'noRepairTarget');
    }
    const result = this.preview(recipeId, prefer, sources);
    if (!result || 'missing' in result) {
      return result && 'missing' in result ? result.refusal : coreRefusal(this.inventory.registry, 'noRepairTarget');
    }
    const skill = recipeSkillLevel(this.inventory.registry, this.character, recipe.repair.skill);
    const amount = recipe.repair.amount + recipe.repair.perSkill * skill;
    return this.sim.actions.beginCraft(result.plan, { target: { kind: 'entity', uid: entityUid }, amount });
  }
  previewCellRepair(
    recipeId: string,
    cell: Vec3,
    prefer?: CraftPreference,
    sources?: CraftSources,
  ): CellRepairProjection {
    const { registry } = this.inventory;
    const recipe = registry.recipes.get(recipeId);
    const repair = recipe?.kind === 'repair' ? recipe.repair : undefined;
    const snapshot = this.reach();
    const result = repair?.block ? planCraft(recipe!, snapshot, this.character, { prefer, sources }) : undefined;
    const skill = repair ? recipeSkillLevel(registry, this.character, repair.skill) : 0;
    const state = repair?.block ? this.inventory.cellRepair?.state(cell) : undefined;
    const targetRefusal = repair?.block
      ? cellRepairRefusal(this.inventory, {
          cell,
          epoch: state?.epoch ?? 0,
          block: repair.block,
          amount: repair.amount + repair.perSkill * skill,
          ceiling: repairCeiling(registry, recipe),
        })
      : coreMessage(registry, 'noRepairTarget');
    return {
      identity: state ? { epoch: state.epoch } : undefined,
      condition:
        state && repair
          ? {
              now: conditionBand(registry, 1 - state.damage / state.durability),
              after: conditionBand(
                registry,
                Math.max(
                  1 - state.damage / state.durability,
                  Math.min(
                    repairCeiling(registry, recipe),
                    1 - Math.max(0, state.damage - repair.amount - repair.perSkill * skill) / state.durability,
                  ),
                ),
              ),
            }
          : undefined,
      targetCell: [...cell],
      targetName: state ? registry.blocks[blockId(registry, state.block)]!.name : undefined,
      requirements: repair?.block ? requirementStatus(recipe!, snapshot, this.character) : undefined,
      refusal: this.startReason() ?? targetRefusal ?? (result && 'missing' in result ? result.refusal : undefined),
    };
  }
  repairCell(
    recipeId: string,
    cell: Vec3,
    expected: Readonly<{ epoch: number }>,
    { prefer, sources }: { prefer?: CraftPreference; sources?: CraftSources | undefined } = {},
  ): ActionRefusal | undefined {
    this.inventory.settleProcesses();
    if (this.inventory.cellRepair?.state(cell)?.epoch !== expected.epoch) {
      return { ...coreRefusal(this.inventory.registry, 'repairTargetGone'), cells: [[...cell]] };
    }
    const reason = this.startReason();
    if (reason) {
      return reason;
    }
    const recipe = this.inventory.registry.recipes.get(recipeId);
    const repair = recipe?.kind === 'repair' ? recipe.repair : undefined;
    if (!repair?.block) {
      return coreMessage(this.inventory.registry, 'noRepairTarget');
    }
    const state = this.inventory.cellRepair?.state(cell);
    if (!state) {
      return { ...coreRefusal(this.inventory.registry, 'repairTargetGone'), cells: [[...cell]] };
    }
    const result = this.preview(recipeId, prefer, sources);
    if (!result || 'missing' in result) {
      return result && 'missing' in result ? result.refusal : coreRefusal(this.inventory.registry, 'noRepairTarget');
    }
    const skill = recipeSkillLevel(this.inventory.registry, this.character, repair.skill);
    const amount = repair.amount + repair.perSkill * skill;
    return this.sim.actions.beginCraft(result.plan, {
      target: { kind: 'cell', cell: [...cell], epoch: state.epoch },
      amount,
    });
  }
  /** The yield taking a piece apart gives now, with why it can't start; the work's admission owns the piece checks. */
  previewTakeApartEntity(entityUid: number): {
    plan: PieceDisassemblyPlan | undefined;
    qualities?: readonly RecoveryQualityStatus[];
    refusal: ActionRefusal | undefined;
  } {
    const { registry } = this.inventory;
    const entity = this.inventory.entities.byUid(entityUid);
    if (!entity) {
      return { plan: undefined, refusal: coreMessage(registry, 'gone') };
    }
    const snapshot = this.reach();
    const plan = planPieceDisassembly(entity, snapshot, this.character);
    if (!plan) {
      return { plan: undefined, refusal: coreMessage(registry, 'cantTakeApart') };
    }
    const work = pieceRecoveryWork(registry, entity.type, entity.boarding?.type);
    const qualities = work
      ? recoveryQualityStatus(work, snapshot, { excludeEntity: entity.boarding ? undefined : entity })
      : [];
    const { craft } = this.sim.actions;
    return {
      plan,
      qualities,
      refusal: this.startReason() ?? (craft ? craft.admit(plan) : 'Missing craft action owner'),
    };
  }
  takeApartEntity(entityUid: number): ActionRefusal | undefined {
    this.inventory.settleProcesses();
    const { plan, refusal } = this.previewTakeApartEntity(entityUid);
    if (refusal || !plan) {
      return refusal;
    }
    return this.sim.actions.beginCraft(plan);
  }
  /** What clearing a rubble cell would give now, with why it can't start; a job's start pins the cell's episode. */
  previewTakeApartCell(cell: Vec3): {
    identity: CellWorkReview | undefined;
    work: (RubbleClearWork & { block: string }) | undefined;
    refusal: ActionRefusal | undefined;
  } {
    const { registry, rubble } = this.inventory;
    const block = rubble?.standing(cell);
    const work = block ? rubbleClearWork(registry, block) : undefined;
    if (!(block && work)) {
      return {
        identity: undefined,
        work: undefined,
        refusal: { ...coreRefusal(registry, 'rubbleGone'), cells: [[...cell]] },
      };
    }
    const { craft } = this.sim.actions;
    const review = rubble?.review(cell);
    return {
      identity: review && { kind: 'rubble', ...review },
      work: { block, ...work },
      refusal:
        this.startReason() ??
        cellTakeApartRefusal(this.inventory, { cell }) ??
        (craft ? undefined : 'Missing craft action owner'),
    };
  }
  /**
   * What felling the tree at a trunk cell would take and give now, with why it can't start. It proves the whole tree
   * may come down, so ask it when a review opens, never each frame.
   */
  previewFellCell(cell: Vec3): {
    identity: Extract<CellWorkReview, { kind: 'fell' }> | undefined;
    work: (FellWork & { block: string }) | undefined;
    qualities: ReturnType<typeof fellQualityLevels>;
    refusal: ActionRefusal | undefined;
  } {
    const { registry, felling } = this.inventory;
    const found = felling?.identify(cell) ?? coreRefusal(registry, 'fellNotTree');
    const work = 'tree' in found ? fellWork(registry, found.block, found.tree.tree.shape) : undefined;
    if (!('tree' in found && work)) {
      const refusal = 'tree' in found ? coreRefusal(registry, 'fellNotTree') : found;
      return { identity: undefined, work: undefined, qualities: [], refusal: { ...refusal, cells: [[...cell]] } };
    }
    const { tree, block } = found;
    const { origin, shape } = tree.tree;
    const snapshot = this.reach();
    const tools = pinTools(registry, work.qualities, snapshot);
    const { craft } = this.sim.actions;
    return {
      identity: { kind: 'fell', block, epoch: 0, origin: [...origin] as Vec3, shape },
      work: { block, ...work },
      qualities: fellQualityLevels(registry, work.qualities, snapshot),
      refusal:
        this.startReason() ??
        (Array.isArray(tools) ? undefined : tools) ??
        (this.inventory.canReachCell(cell) ? undefined : coreRefusal(registry, 'outOfReach')) ??
        felling!.obstruction(tree, work.outputs) ??
        (craft ? undefined : 'Missing craft action owner'),
    };
  }
  private fellCell(cell: Vec3, expected: Extract<CellWorkReview, { kind: 'fell' }>): ActionRefusal | undefined {
    const { registry, felling } = this.inventory;
    const found = felling?.identify(cell) ?? coreRefusal(registry, 'fellNotTree');
    if (!('tree' in found)) {
      return found;
    }
    const { tree, block } = found;
    const { origin, shape } = tree.tree;
    if (
      block !== expected.block ||
      shape !== expected.shape ||
      !origin.every((value, axis) => value === expected.origin[axis])
    ) {
      return coreRefusal(registry, 'treeChanged');
    }
    const refusal = this.startReason();
    if (refusal) {
      return refusal;
    }
    const work = fellWork(registry, block, shape);
    if (!work) {
      return coreRefusal(registry, 'fellNotTree');
    }
    const tools = pinTools(registry, work.qualities, this.reach());
    if (!Array.isArray(tools)) {
      return tools;
    }
    const target = {
      kind: 'fell' as const,
      cell: [...cell] as Vec3,
      block,
      epoch: 0,
      origin: [...origin] as Vec3,
      shape,
      tools,
    };
    return this.sim.actions.beginCraft({
      kind: 'cellDisassembly',
      target,
      outputs: work.outputs,
      timeGameMinutes: work.timeGameMinutes,
    });
  }
  /** What digging the deposit at a cell would take and give now, with why it can't start. */
  previewDigCell(cell: Vec3): {
    identity: Extract<CellWorkReview, { kind: 'dig' }> | undefined;
    work: (DigWork & { block: string }) | undefined;
    refusal: ActionRefusal | undefined;
  } {
    const { registry, digging } = this.inventory;
    const found = digging?.identify(cell) ?? coreRefusal(registry, 'digNotGround');
    const work = 'block' in found ? digWork(registry, found.block) : undefined;
    if (!('block' in found && work)) {
      const refusal = 'block' in found ? coreRefusal(registry, 'digNotGround') : found;
      return { identity: undefined, work: undefined, refusal: { ...refusal, cells: [[...cell]] } };
    }
    const { block } = found;
    const { craft } = this.sim.actions;
    return {
      identity: { kind: 'dig', block, epoch: 0 },
      work: { block, ...work },
      refusal:
        this.startReason() ??
        (this.inventory.canReachCell(cell) ? undefined : coreRefusal(registry, 'outOfReach')) ??
        digging!.obstruction(cell, work.outputs) ??
        (craft ? undefined : 'Missing craft action owner'),
    };
  }
  private digCell(cell: Vec3, expected: Extract<CellWorkReview, { kind: 'dig' }>): ActionRefusal | undefined {
    const { registry, digging } = this.inventory;
    const found = digging?.identify(cell) ?? coreRefusal(registry, 'digNotGround');
    if (!('block' in found)) {
      return found;
    }
    if (found.block !== expected.block) {
      return coreRefusal(registry, 'digChanged');
    }
    const refusal = this.startReason();
    if (refusal) {
      return refusal;
    }
    const work = digWork(registry, found.block);
    if (!work) {
      return coreRefusal(registry, 'digNotGround');
    }
    return this.sim.actions.beginCraft({
      kind: 'cellDisassembly',
      target: { kind: 'dig', cell: [...cell] as Vec3, block: found.block, epoch: 0 },
      outputs: work.outputs,
      timeGameMinutes: work.timeGameMinutes,
    });
  }
  takeApartCell(cell: Vec3, expected: CellWorkReview): ActionRefusal | undefined {
    this.inventory.settleProcesses();
    if (expected.kind === 'fell') {
      return this.fellCell(cell, expected);
    }
    if (expected.kind === 'dig') {
      return this.digCell(cell, expected);
    }
    const identity = this.inventory.rubble?.review(cell);
    if (identity?.block !== expected.block || identity.epoch !== expected.epoch) {
      return coreRefusal(this.inventory.registry, 'rubbleGone');
    }
    const refusal = this.startReason();
    if (refusal) {
      return refusal;
    }
    const work = rubbleClearWork(this.inventory.registry, identity.block);
    if (!work) {
      return coreRefusal(this.inventory.registry, 'rubbleGone');
    }
    const pinned = this.inventory.rubble?.pin(cell);
    if (!pinned || pinned.block !== identity.block) {
      return { ...coreRefusal(this.inventory.registry, 'rubbleGone'), cells: [[...cell]] };
    }
    const plan: CellDisassemblyPlan = {
      kind: 'cellDisassembly',
      target: { kind: 'rubble', cell: [...cell] as Vec3, block: identity.block, epoch: pinned.epoch },
      outputs: work.outputs.map((output) => ({ ...output })),
      timeGameMinutes: work.timeGameMinutes,
    };
    return this.sim.actions.beginCraft(plan);
  }
  /**
   * Every service a housing offers now: a filled slot offers its remove, an empty one a fit per fitting spare in
   * reach, or one refused fit for an accepted type with none. Each refusal is the one Start would give.
   */
  partServiceOptions(entityUid: number): PartServiceOption[] {
    const entity = this.inventory.entities.byUid(entityUid);
    const blueprint = entity && housingBlueprint(this.inventory.registry, entity.type);
    if (!(entity && blueprint)) {
      return [];
    }
    const snapshot = this.reach();
    const views = this.inventory.entities.housingView(entity);
    const offered = (slot: ServiceSlot, job: Parameters<CraftCommands['serviceOption']>[2]): PartServiceOption =>
      this.judgedOption(this.serviceOption(entity, slot, job, snapshot));
    return blueprint.slots.flatMap((slot) => {
      const part = views.find((view) => view.slot === slot.id)?.part;
      if (part) {
        return [offered(slot, { operation: 'remove', part: part.type })];
      }
      return slot.accepts.flatMap((type) => {
        const spares = fittingSpares(slot, type, snapshot, (item) => !this.inventory.fittingSourceRefusal(item));
        if (spares.length === 0) {
          return [offered(slot, { operation: 'fit', part: type })];
        }
        return spares.map((spare) => offered(slot, { operation: 'fit', part: type, spare }));
      });
    });
  }
  /**
   * The fits a vehicle's vacant site offers from the loose parts in reach: one for each part of its mount, and near
   * misses, which do the same job on another mount and say why they don't go on, one for each type.
   */
  vehicleFitOptions(target: Extract<PartServiceTarget, { kind: 'vehicle' }>): {
    fits: PartServiceOption[];
    nearMisses: PartServiceOption[];
  } {
    const { fits, nearMisses } = this.vehicleSpares(target, this.reach());
    const verdicts: PreviewVerdicts = new Map();
    const options = (items: readonly Item[]) =>
      items.map(({ uid }) =>
        this.judgedOption(this.vehiclePlan(target, { target, operation: 'fit', itemUid: uid })!, verdicts),
      );
    return { fits: options(fits), nearMisses: options(nearMisses) };
  }
  /** The item of each fit `vehicleFitOptions` offers, in its order, with none of them judged. */
  vehicleFitSpares(target: Extract<PartServiceTarget, { kind: 'vehicle' }>): number[] {
    return this.vehicleSpares(target, this.reach()).fits.map(({ uid }) => uid);
  }
  private vehicleSpares(
    target: Extract<PartServiceTarget, { kind: 'vehicle' }>,
    snapshot: ReturnType<CraftCommands['reach']>,
  ): { fits: Item[]; nearMisses: Item[] } {
    const { registry, vehicles } = this.inventory;
    const mount = vehicles.get(target.vehicleId)?.sites.find(({ id }) => id === target.site.id)?.service?.mount;
    if (mount === undefined) {
      return { fits: [], nearMisses: [] };
    }
    const spares = (takes: (part: NonNullable<ItemDef['vehicle']>) => boolean) =>
      this.looseParts(snapshot).filter(({ type }) => takes(registry.items.get(type)!.vehicle!));
    const job = registry.vehicleMounts.get(mount)?.capability;
    // Everything that holds something up is structure, so one part of it is no likelier to be meant than another.
    const near =
      job === undefined || job === 'structure'
        ? []
        : spares((part) => part.mount !== undefined && part.mount !== mount && part.capabilities.includes(job));
    return {
      fits: spares((part) => part.mount === mount),
      nearMisses: near.filter(({ type }, index) => near.findIndex((item) => item.type === type) === index),
    };
  }
  /** The vehicle parts loose in reach, gathered once for a snapshot: every vacant place of a build asks after them. */
  private looseParts(snapshot: ReturnType<CraftCommands['reach']>): readonly Item[] {
    let parts = this.loose.get(snapshot);
    if (!parts) {
      parts = looseSpares(
        snapshot,
        ({ type }) => this.inventory.registry.items.get(type)?.vehicle !== undefined,
        (item) => !this.inventory.fittingSourceRefusal(item),
      );
      this.loose.set(snapshot, parts);
    }
    return parts;
  }
  /** The one service a request names, judged live; a fit's request names its spare. */
  previewPartService(request: PartServiceRequest): PartServiceOption | undefined {
    const planned = this.servicePlan(request);
    return planned && this.judgedOption(planned);
  }
  servicePart(request: PartServiceRequest): ActionRefusal | undefined {
    this.inventory.settleProcesses();
    const planned = this.servicePlan(request);
    if (!planned) {
      return coreMessage(this.inventory.registry, 'gone');
    }
    if (planned.refused) {
      return planned.refused;
    }
    // `beginCraft` admits, and afresh: somebody may have walked up since the rows were read. It asks the body and a
    // running job first, so where those refuse, the row's own reason is still the one said.
    const blocked = this.sim.actions.beginRefusal(planned.plan);
    return blocked ? (this.judgedOption(planned).refusal ?? blocked) : this.sim.actions.beginCraft(planned.plan);
  }
  /** The row as the screen shows it, with the refusal Start would give now. */
  private judgedOption({ plan, refused, option }: PlannedService, judged?: PreviewVerdicts): PartServiceOption {
    const { craft } = this.sim.actions;
    const refusal = refused ?? (craft ? craft.admit(plan, undefined, judged) : 'Missing craft action owner');
    return { ...option, refusal };
  }
  private servicePlan(request: PartServiceRequest): PlannedService | undefined {
    const { target } = request;
    return target.kind === 'piece' ? this.slotPlan(target, request) : this.vehiclePlan(target, request);
  }
  private slotPlan(
    target: Extract<PartServiceTarget, { kind: 'piece' }>,
    request: PartServiceRequest,
  ): PlannedService | undefined {
    const entity = this.inventory.entities.byUid(target.entityUid);
    const slot = entity && serviceSlot(this.inventory.registry, entity.type, target.slot);
    if (!(entity && slot)) {
      return undefined;
    }
    const snapshot = this.reach();
    if (request.operation === 'remove') {
      const part = this.inventory.entities.housingView(entity).find((view) => view.slot === slot.id)?.part;
      return part && this.serviceOption(entity, slot, { operation: 'remove', part: part.type }, snapshot);
    }
    const spare = this.inventory.itemByUid(request.itemUid);
    return spare && this.serviceOption(entity, slot, { operation: 'fit', part: spare.type, spare }, snapshot);
  }
  private vehiclePlan(
    target: Extract<PartServiceTarget, { kind: 'vehicle' }>,
    request: PartServiceRequest,
  ): PlannedService | undefined {
    const { vehicleId, site } = target;
    const spare = request.operation === 'fit' ? this.inventory.itemByUid(request.itemUid) : undefined;
    const moved =
      request.operation === 'fit'
        ? spare
        : this.inventory.vehicles.get(vehicleId)?.fittings.find(({ id }) => id === site.id)?.item;
    if (!moved) {
      return undefined;
    }
    // A site's own work is shown whether or not the part goes there; an add-on's is its own only where it fits.
    const service =
      this.inventory.vehicles.get(vehicleId)?.sites.find(({ id }) => id === site.id)?.service ??
      this.inventory.vehiclePlacementService(vehicleId, site, moved.uid);
    const job = { operation: request.operation, part: moved.type, ...(spare ? { spare } : {}) };
    const plan = planVehiclePartService(target, job, service?.timeGameMinutes ?? 0);
    const status = toolSkillStatus({ skills: {}, qualities: { ...service?.qualities } }, this.reach(), this.character);
    // A wrong mount stays wrong, so it is said ahead of anything the player could change.
    const never = spare && this.inventory.vehicleMountRefusal(vehicleId, site, spare.uid);
    return this.servicePlanned(plan, status, { slot: site.id, housed: moved, never });
  }
  private serviceOption(
    entity: BlockEntity,
    slot: ServiceSlot,
    job: Pick<PartServicePlan, 'operation' | 'part' | 'spare'>,
    snapshot: ReachSnapshot,
  ): PlannedService {
    const housed =
      job.operation === 'remove'
        ? this.inventory.entities.housingView(entity).find((view) => view.slot === slot.id)?.part
        : job.spare;
    return this.servicePlanned(planPartService(entity, slot, job), serviceStatus(slot, snapshot, this.character), {
      slot: slot.id,
      housed,
    });
  }
  private servicePlanned(
    plan: PartServicePlan,
    status: Pick<CraftRequirements, 'skills' | 'qualities'>,
    { slot, housed, never }: { slot: string; housed: { condition: number } | undefined; never?: string | undefined },
  ): PlannedService {
    const location = plan.spare && this.inventory.locate(plan.spare);
    const where = location && spareWhere(this.inventory.registry, location);
    return {
      plan,
      refused: never ?? this.startReason(plan.spare),
      option: {
        slot,
        operation: plan.operation,
        part: { type: plan.part, ...(housed ? { condition: housed.condition } : {}) },
        ...(plan.spare ? { itemUid: plan.spare.uid } : {}),
        ...(where ? { where } : {}),
        timeGameMinutes: plan.timeGameMinutes,
        qualities: status.qualities.map(({ quality, required, available }) => ({ quality, required, best: available })),
        skills: status.skills.map(({ skill, required, available }) => ({ skill, required, available })),
      },
    };
  }
  /** The job a piece hosts, with the refusal its Continue would give now; undefined when the piece hosts none. */
  previewPieceWork(entityUid: number): PieceWorkProjection | undefined {
    return this.hostedWork(this.inventory.entities.byUid(entityUid)?.work);
  }
  /** The same for the job a vehicle hosts. */
  previewVehicleWork(vehicleId: number): PieceWorkProjection | undefined {
    return this.hostedWork(this.inventory.vehicles.get(vehicleId)?.work);
  }
  private hostedWork(item: Item | undefined): PieceWorkProjection | undefined {
    const work = item?.work;
    if (!(item && work)) {
      return undefined;
    }
    const options = this.existingWorkOptions(item.uid, item);
    const resume = options.find(({ operation }) => operation === 'continue')!.plan;
    return {
      workUid: item.uid,
      name: jobName(this.inventory.registry, work),
      elapsedGameSeconds: work.elapsed,
      durationGameSeconds: work.duration,
      held: work.components.map(({ type, count }) => ({ item: type, count })),
      outputs: 'outputs' in work ? work.outputs.map((output) => ({ ...output })) : [],
      refusal: resume.ok ? undefined : (resume.refusal ?? resume.reason),
    };
  }
  private repairTarget(type: string, ceiling: number): Item | undefined {
    return reachableRepairTarget(this.reach(), type, ceiling);
  }
  private reachable(uid: number): ActionRefusal | undefined {
    const item = this.inventory.itemByUid(uid);
    const { registry } = this.inventory;
    if (!item?.work) {
      return coreMessage(registry, 'gone');
    }
    const at = this.inventory.locate(item);
    if (at?.kind === 'vehicleWork') {
      const verdict = this.inventory.vehicleWorkReach(at.vehicleId);
      if (verdict === 'reached') {
        return undefined;
      }
      // Work on a cargo space behind its vehicle's own side is shut away, not far.
      return coreMessage(registry, verdict === 'shut' ? 'shutAway' : 'outOfReach');
    }
    const reachable =
      at?.kind === 'pieceWork'
        ? this.inventory.canReachEntity(at.entity)
        : this.reach().entries.some((entry) => entry.item === item);
    return reachable ? undefined : coreMessage(registry, 'outOfReach');
  }
  private disassemblyOption(item: Item, choices: RecoveryChoices): WorkOption[] {
    const { registry } = this.inventory;
    const definition = registry.items.get(item.type)!;
    if (!(definition.disassembly || definition.salvage)) {
      return [];
    }
    const snapshot = this.reach();
    const reachable = snapshot.entries.some((entry) => entry.item === item);
    const operation = choices.recoveryOperation ?? (definition.disassembly ? 'disassembly' : 'salvage');
    const missingTool =
      reachable && operation === 'disassembly' && definition.disassembly
        ? recoveryQualityRefusal(registry, definition.disassembly, snapshot, { excludeItem: item })
        : undefined;
    const reason = reachable ? (this.startReason() ?? missingTool) : coreMessage(registry, 'outOfReach');
    const plan = planDisassembly(item, snapshot, this.character, disassemblyChoices(choices));
    let result: Plan;
    if (reason) {
      result = { ok: false, reason: refusalText(reason), ...(typeof reason === 'string' ? {} : { refusal: reason }) };
    } else if (plan) {
      result = { ok: true, durationSimSeconds: 0 };
    } else {
      result = { ok: false, reason: coreMessage(registry, 'cantTakeApart') };
    }
    return [
      {
        operation: 'disassemble',
        label: coreLabel(registry, 'takeApart'),
        ...(!reason && plan ? { duration: plan.duration } : {}),
        plan: result,
      },
    ];
  }
  private existingWorkOptions(uid: number, item: Item): WorkOption[] {
    const { work } = item;
    if (!work) {
      return [];
    }
    const { registry } = this.inventory;
    const { job } = this.sim.actions;
    const crafting = job?.jobType === 'craft' && !job.stopped;
    const reason =
      this.reachable(uid) ??
      (this.queue.busy ? coreMessage(registry, 'handsBusy') : undefined) ??
      (crafting && job.workUid !== uid ? coreMessage(registry, 'otherCraft') : undefined) ??
      (crafting ? coreMessage(registry, 'alreadyWorking') : undefined) ??
      this.sim.actions.craft?.validate(uid, false);
    const name = jobName(registry, work).toLowerCase();
    const apart = this.reachable(uid);
    return [
      {
        operation: 'continue',
        label: coreLabel(registry, 'continueWork', { item: name }),
        plan: reason
          ? { ok: false, reason: refusalText(reason), ...(typeof reason === 'string' ? {} : { refusal: reason }) }
          : { ok: true, durationSimSeconds: 0 },
      },
      {
        operation: 'apart',
        label: coreLabel(registry, 'takeApart'),
        plan: apart
          ? { ok: false, reason: refusalText(apart), ...(typeof apart === 'string' ? {} : { refusal: apart }) }
          : { ok: true, durationSimSeconds: 0 },
      },
    ];
  }
  recovery(uid: number, choices: RecoveryChoices = {}): RecoveryProjection | undefined {
    const item = this.inventory.itemByUid(uid);
    if (!item || (item.work && item.work.kind !== 'disassembly')) {
      return undefined;
    }
    const work = item.work?.kind === 'disassembly' ? item.work : undefined;
    const snapshot = this.reach();
    const plan = work ?? planDisassembly(item, snapshot, this.character, disassemblyChoices(choices));
    if (!plan || plan.liquids.length === 0) {
      return undefined;
    }
    const selected: RecoveryChoices = {
      receivers: choices.receivers ?? work?.receivers ?? [],
      spillApproval: [],
      ...(choices.recoveryOperation ? { recoveryOperation: choices.recoveryOperation } : {}),
    };
    const receipt = this.inventory.planLiquidReceipts(plan.liquids, selected);
    const spills = 'spills' in receipt ? receipt.spills.filter(({ volumeMicrolitres }) => volumeMicrolitres > 0) : [];
    const refusal = this.inventory.liquidReceiptRefusal(receipt);
    const needsApproval = !receipt.ok && receipt.reason === 'spill-approval';
    return {
      liquids: plan.liquids.map((liquid) => ({
        ...liquid,
        name: this.inventory.registry.liquids.get(liquid.liquid)!.name,
      })),
      choices: { ...selected, spillApproval: spills },
      vessels: plan.liquids.flatMap((amount) =>
        snapshot.entries.flatMap(({ item: vessel }) => {
          if (vessel.uid === item.uid) {
            return [];
          }
          const receive = this.inventory.planLiquidReceipts([amount], {
            receivers: [{ liquid: amount.liquid, uid: vessel.uid }],
            spillApproval: [amount],
          });
          return receive.ok ? [{ liquid: amount.liquid, uid: vessel.uid, name: this.inventory.name(vessel) }] : [];
        }),
      ),
      spills,
      ...(needsApproval && refusal ? { spillLabel: refusal } : {}),
      ...(!needsApproval && refusal ? { refusal } : {}),
    };
  }

  options(uid: number, choices: RecoveryChoices = {}): WorkOption[] {
    const item = this.inventory.itemByUid(uid);
    if (!item) {
      return [];
    }
    return item.work ? this.existingWorkOptions(uid, item) : this.disassemblyOption(item, choices);
  }
  act(uid: number, operation: WorkOperation, choices: RecoveryChoices = {}): ActionRefusal | undefined {
    this.inventory.settleProcesses();
    const option = this.options(uid, choices).find((candidate) => candidate.operation === operation);
    if (!option) {
      return coreMessage(this.inventory.registry, 'gone');
    }
    if (!option.plan.ok) {
      return option.plan.refusal ?? option.plan.reason;
    }
    if (operation === 'continue') {
      const work = this.inventory.itemByUid(uid)?.work;
      if (work?.kind === 'disassembly') {
        const reason = this.inventory.updateRecovery(uid, choices);
        if (reason) {
          return reason;
        }
      }
      return this.sim.actions.startCraft(uid);
    }
    if (operation === 'apart') {
      return this.sim.actions.cancelCraft(uid);
    }
    const item = this.inventory.itemByUid(uid);
    const reason = item ? this.startReason() : coreMessage(this.inventory.registry, 'gone');
    if (reason) {
      return reason;
    }
    const plan = item && planDisassembly(item, this.reach(), this.character, disassemblyChoices(choices));
    if (plan) {
      const refusal = this.inventory.liquidReceiptRefusal(this.inventory.planLiquidReceipts(plan.liquids, plan));
      return refusal ?? this.sim.actions.beginCraft(plan);
    }
    return coreMessage(this.inventory.registry, 'cantTakeApart');
  }
}
