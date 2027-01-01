// Native craft effects and live admission. Item progress/inputs stay Inventory-owned.

import type { BlockEntity } from './blockEntities.ts';
import { claimed } from './capabilities.ts';
import type { CellDisassemblyPlan, DigTarget, FellTarget, RubbleTarget } from './cellWork.ts';
import { type Character, dominantSide, offSide } from './character.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import { spendConsumable } from './consumableSlot.ts';
import type { RecipeDef } from './content.ts';
import type { Vec3 } from './coords.ts';
import { type ActionRefusal, coreMessage, coreRefusal, type Refusal, RefusalError } from './coreText.ts';
import { admissionRefusal, craftFuel, usableStations, type WorkPlan } from './crafting.ts';
import { digWork } from './digging.ts';
import type { DisassemblyOutput } from './disassembly.ts';
import {
  type DisassemblyPlan,
  pieceRecoveryWork,
  planDisassembly,
  planPieceDisassembly,
  recoveryQualityRefusal,
  sameDisassemblyOutputs,
  samePieceDisassembly,
} from './disassembly.ts';
import { fellWork, pinnedToolRefusal } from './felling.ts';
import { type Inventory, keptByVersion, validateWorkItem } from './inventory.ts';
import { type Item, repairCeiling } from './items.ts';
import { type CraftActionHooks, type CraftRepair, workedTo } from './longAction.ts';
import type { PartHosts, PartJob, PartJobContext, PartServiceWork } from './partService.ts';
import { POWER_UNITS } from './powerContent.ts';
import type { ReachSnapshot } from './reach.ts';
import { recipeSkillRequirements } from './recipeSkills.ts';
import { rubbleClearWork } from './rubble.ts';
import { craftingActivityTier } from './skillTraining.ts';
import { gameSecondsToMinutes } from './time.ts';
import type { StandingTree } from './treeHarvest.ts';
import { validWorldDestination, type WorldDestination } from './worldDestination.ts';

export const placementRefusal = (
  inventory: Inventory,
  recipeId: string,
  destination?: WorldDestination,
  work?: Item,
): Refusal | undefined => {
  const recipe = inventory.registry.recipes.get(recipeId);
  if (!(recipe && validWorldDestination(destination, recipe))) {
    return coreRefusal(inventory.registry, 'placementTargetRequired');
  }
  if (!destination) {
    return undefined;
  }
  return inventory.worldPlacement
    ? inventory.worldPlacement.refusal(recipe, destination, work)
    : coreRefusal(inventory.registry, 'placementTargetRequired');
};

const inputsValid = (inventory: Inventory, item: Item): boolean => {
  try {
    validateWorkItem(inventory.registry, item);
    return true;
  } catch {
    return false;
  }
};

/** `work` is the repair's own work item once begun, which the piece's reservation admits. */
export const entityRepairRefusal = (
  inventory: Inventory,
  target: { uid: number; entityType: string | undefined; amount: number; ceiling: number },
  work?: Item,
): string | undefined => {
  const entity = inventory.entities.byUid(target.uid);
  if (
    !entity ||
    entity.type !== target.entityType ||
    !inventory.entities.canRepair(entity, target.amount, target.ceiling)
  ) {
    return coreMessage(inventory.registry, 'repairTargetGone');
  }
  return (
    inventory.entities.jobRefusal(entity, work) ??
    (inventory.canReachEntity(entity) ? undefined : coreMessage(inventory.registry, 'outOfReach'))
  );
};

/**
 * Why a damaged terrain cell can't be repaired now, at Start, at each resume and at completion alike. A cell holds no
 * work item, so nothing reserves it: identity, damage and reach revalidate live instead, and the epoch pins the
 * damage episode so a replacement block's fresh damage is a different target.
 */
export const cellRepairRefusal = (
  inventory: Inventory,
  target: { cell: Vec3; epoch: number; block: string | undefined; amount: number; ceiling: number },
): Refusal | undefined =>
  (inventory.cellRepair
    ? inventory.cellRepair.refusal(target.cell, target.epoch, target.block, {
        amount: target.amount,
        ceiling: target.ceiling,
      })
    : coreRefusal(inventory.registry, 'repairTargetGone')) ??
  (inventory.canReachCell(target.cell)
    ? undefined
    : { ...coreRefusal(inventory.registry, 'outOfReach'), cells: [target.cell] });

/**
 * Why a rubble cell can't be cleared now, at Start, at each resume and at completion alike. A cell holds no
 * work item, so nothing reserves it: the pinned episode and reach revalidate live instead.
 */
export const cellTakeApartRefusal = (
  inventory: Inventory,
  target: { cell: Vec3; epoch?: number },
): Refusal | undefined =>
  (inventory.buried() ? coreRefusal(inventory.registry, 'handsBusy') : undefined) ??
  (inventory.rubble
    ? inventory.rubble.refusal(target.cell, target.epoch)
    : coreRefusal(inventory.registry, 'rubbleGone')) ??
  (inventory.canReachCell(target.cell)
    ? undefined
    : { ...coreRefusal(inventory.registry, 'outOfReach'), cells: [target.cell] });

/** Why the player can't be working at a fell job's cell with the tools it started with. */
const fellHandRefusal = (inventory: Inventory, target: FellTarget, snapshot: ReachSnapshot): Refusal | undefined =>
  (inventory.buried() ? coreRefusal(inventory.registry, 'handsBusy') : undefined) ??
  (inventory.felling ? undefined : coreRefusal(inventory.registry, 'fellNotTree')) ??
  (inventory.canReachCell(target.cell)
    ? undefined
    : { ...coreRefusal(inventory.registry, 'outOfReach'), cells: [target.cell] }) ??
  pinnedToolRefusal(inventory.registry, target.tools, snapshot);

/** The tree a fell job would take down now, having proven it may; dear, so never asked of a running job. */
const fellProof = (
  inventory: Inventory,
  target: FellTarget,
  outputs: readonly DisassemblyOutput[],
  snapshot: ReachSnapshot,
): StandingTree | Refusal => {
  const blocked = fellHandRefusal(inventory, target, snapshot);
  if (blocked) {
    return blocked;
  }
  const felling = inventory.felling!;
  const tree = felling.standing(target);
  return 'tree' in tree ? (felling.obstruction(tree, outputs) ?? tree) : tree;
};

/** Why the player can't be working at a dig job's cell, which takes bare hands. */
const digHandRefusal = (inventory: Inventory, target: DigTarget): Refusal | undefined =>
  (inventory.buried() ? coreRefusal(inventory.registry, 'handsBusy') : undefined) ??
  (inventory.digging ? undefined : coreRefusal(inventory.registry, 'digNotGround')) ??
  (inventory.canReachCell(target.cell)
    ? undefined
    : { ...coreRefusal(inventory.registry, 'outOfReach'), cells: [target.cell] });

/** Why the target's cell is no longer the deposit the job was started on. */
const depositRefusal = (inventory: Inventory, target: DigTarget): Refusal | undefined => {
  const found = inventory.digging!.identify(target.cell);
  if (!('block' in found)) {
    return found;
  }
  return found.block === target.block ? undefined : coreRefusal(inventory.registry, 'digChanged');
};

/** Why a dig job could not pay now; it asks the world's removal, so never asked of a running job. */
const digProof = (
  inventory: Inventory,
  target: DigTarget,
  outputs: readonly DisassemblyOutput[],
): Refusal | undefined =>
  digHandRefusal(inventory, target) ??
  depositRefusal(inventory, target) ??
  inventory.digging!.obstruction(target.cell, outputs);

/** The facts of a dig plan, asked again of content, the reach and the world, since a plan may be stale. */
const digAdmission = (
  inventory: Inventory,
  target: DigTarget,
  plan: CellDisassemblyPlan,
): ActionRefusal | undefined => {
  const work = digWork(inventory.registry, target.block);
  if (!work || work.timeGameMinutes !== plan.timeGameMinutes || !sameDisassemblyOutputs(work.outputs, plan.outputs)) {
    return coreMessage(inventory.registry, 'yieldChanged');
  }
  return digProof(inventory, target, plan.outputs);
};

/** The facts of a fell plan, asked again of content, the reach and the world, since a plan may be stale. */
const fellAdmission = (
  inventory: Inventory,
  target: FellTarget,
  plan: CellDisassemblyPlan,
  snapshot: ReachSnapshot,
): ActionRefusal | undefined => {
  const work = fellWork(inventory.registry, target.block, target.shape);
  const asked = (tools: readonly { quality: string; level: number }[]) =>
    tools
      .map(({ quality, level }) => `${quality}:${level}`)
      .sort(compareCodeUnits)
      .join();
  if (
    !work ||
    work.timeGameMinutes !== plan.timeGameMinutes ||
    !sameDisassemblyOutputs(work.outputs, plan.outputs) ||
    asked(work.qualities) !== asked(target.tools)
  ) {
    return coreMessage(inventory.registry, 'yieldChanged');
  }
  const proof = fellProof(inventory, target, plan.outputs, snapshot);
  return 'tree' in proof ? undefined : proof;
};

/**
 * Ownership only: the cell holds no work item, so the world's episode and reach gate the job, and the yield
 * must still match what the standing block's content gives.
 */
const cellDisassemblyAdmission = (
  inventory: Inventory,
  plan: CellDisassemblyPlan,
  snapshot: ReachSnapshot,
): ActionRefusal | undefined => {
  const { target } = plan;
  if (target.kind === 'fell') {
    return fellAdmission(inventory, target, plan, snapshot);
  }
  if (target.kind === 'dig') {
    return digAdmission(inventory, target, plan);
  }
  const standing = inventory.rubble?.standing(target.cell);
  const current = standing ? rubbleClearWork(inventory.registry, standing) : undefined;
  return (
    cellTakeApartRefusal(inventory, target) ??
    (current &&
    standing === target.block &&
    current.timeGameMinutes === plan.timeGameMinutes &&
    sameDisassemblyOutputs(current.outputs, plan.outputs)
      ? undefined
      : coreMessage(inventory.registry, 'yieldChanged'))
  );
};

/** Releases a finished cell clearing through the world's clear; a refusal keeps the job paused in hand. */
const releaseCellClear = (
  inventory: Inventory,
  item: Item,
  work: Extract<NonNullable<Item['work']>, { kind: 'cellDisassembly' }>,
  release: {
    feet: () => Vec3;
    calendar: () => number;
    clear?: (cell: Readonly<Vec3>, epoch: number) => string | undefined;
  },
): void => {
  const blocked =
    cellTakeApartRefusal(inventory, work.target as RubbleTarget) ??
    (release.clear ? undefined : 'No rubble owner for a cell taken apart');
  if (blocked) {
    if (typeof blocked === 'string') {
      throw new Error(blocked);
    }
    throw new RefusalError(blocked);
  }
  inventory.releaseWork(item, true, {
    feet: release.feet(),
    calendar: release.calendar(),
    ...(release.clear ? { clearRubble: release.clear } : {}),
  });
};

/**
 * Pays a finished fell or dig job through the protected removal alone, then discards the work item without releasing
 * its outputs a second time; a refusal keeps the job, whole, in hand.
 */
const releaseToWorld = (
  inventory: Inventory,
  item: Item,
  { target, outputs }: { target: FellTarget | DigTarget; outputs: readonly DisassemblyOutput[] },
  reach: () => ReachSnapshot,
): void => {
  let refusal: Refusal | undefined;
  if (target.kind === 'dig') {
    refusal = digProof(inventory, target, outputs) ?? inventory.digging!.dig(target.cell, outputs);
  } else {
    const proof = fellProof(inventory, target, outputs, reach());
    refusal = 'tree' in proof ? inventory.felling!.fell(proof, outputs) : proof;
  }
  if (refusal) {
    throw new RefusalError(refusal);
  }
  inventory.consumeWork(item);
};

const repairTargetRefusal = (inventory: Inventory, item: Item, reach: ReachSnapshot): ActionRefusal | undefined => {
  const destination = item.work?.repairTarget;
  if (destination === undefined) {
    return undefined;
  }
  if (destination.kind === 'entity') {
    const recipe = item.work?.kind === 'craft' ? inventory.registry.recipes.get(item.work.recipe) : undefined;
    return entityRepairRefusal(
      inventory,
      {
        uid: destination.uid,
        entityType: recipe?.repair?.entity,
        amount: item.work?.repairAmount ?? 0,
        ceiling: repairCeiling(inventory.registry, recipe),
      },
      item,
    );
  }
  if (destination.kind === 'cell') {
    const recipe = item.work?.kind === 'craft' ? inventory.registry.recipes.get(item.work.recipe) : undefined;
    return cellRepairRefusal(inventory, {
      cell: destination.cell,
      epoch: destination.epoch,
      block: recipe?.repair?.block,
      amount: item.work?.repairAmount ?? 0,
      ceiling: repairCeiling(inventory.registry, recipe),
    });
  }
  const target = inventory.itemByUid(destination.uid);
  const { work } = item;
  const { registry } = inventory;
  if (work?.kind !== 'craft') {
    return coreMessage(registry, 'repairTargetGone');
  }
  const recipe = registry.recipes.get(work.recipe);
  if (
    !(recipe && target && 'item' in recipe.result) ||
    target.uid === item.uid ||
    target.type !== recipe.result.item ||
    target.count !== 1
  ) {
    return coreMessage(registry, 'repairTargetGone');
  }
  if (target.condition >= repairCeiling(registry, recipe)) {
    return coreMessage(registry, 'noRepairTarget');
  }
  return reach.entries.some((entry) => entry.item === target) ? undefined : coreMessage(registry, 'outOfReach');
};

/** The world's say over a piece leaving it: what stands in the way, and the removal itself. */
export interface PieceRemoval {
  removalRefusal: (entity: BlockEntity) => string | undefined;
  remove: (entity: BlockEntity) => string | undefined;
}

/**
 * Why a piece can't be taken apart now, at Start, at each resume and at completion alike. `work` is the job's own
 * work item once begun, which the piece's reservation admits.
 */
export const pieceTakeApartRefusal = (
  inventory: Inventory,
  entity: BlockEntity | undefined,
  pieces: PieceRemoval | undefined,
  { work, boarding }: { work?: Item | undefined; boarding?: string | undefined } = {},
): string | undefined => {
  const refusal = pieceJobRefusal(inventory, entity, { work });
  if (refusal) {
    return refusal;
  }
  if (boarding) {
    return entity!.boarding?.type === boarding ? undefined : coreMessage(inventory.registry, 'yieldChanged');
  }
  return pieces ? pieces.removalRefusal(entity!) : 'No piece remover';
};

/**
 * Why a job on a piece can't run now: the piece stands, both hands are free for it but for the `taken` item Start
 * escrows from them, no other job holds it and it is in reach. `work` is the job's own work item once begun, which the
 * piece's reservation admits.
 */
export const pieceJobRefusal = (
  inventory: Inventory,
  entity: BlockEntity | undefined,
  { work, taken }: { work?: Item | undefined; taken?: Item | undefined } = {},
): string | undefined => {
  const messages = claimed(inventory.registry.ui, 'interface')!.furnitureMoveMessages;
  if (!(entity && inventory.entities.stands(entity))) {
    return coreMessage(inventory.registry, 'gone');
  }
  if (!inventory.handsFreeBut(taken)) {
    return messages.handsFull;
  }
  return (
    inventory.entities.jobRefusal(entity, work) ?? (inventory.canReachEntity(entity) ? undefined : messages.outOfReach)
  );
};

/** Why a part job can't run now, as its host says; with no host to ask, or none its work lies on, it is gone. */
const partJobRefusal = (
  inventory: Inventory,
  parts: PartHosts | undefined,
  job: PartJob | undefined,
  context: PartJobContext,
): string | undefined => (parts && job ? parts.refusal(job, context) : coreMessage(inventory.registry, 'gone'));

/** A finished part service: a blocker at the last moment keeps the job on its host, paused, to finish once it clears. */
const finishPartService = (
  inventory: Inventory,
  parts: PartHosts | undefined,
  { item, work }: { item: Item; work: PartServiceWork },
  context: { snapshot: ReachSnapshot; character: Character; feet: () => Vec3 },
): void => {
  const { snapshot, character } = context;
  // Whether the car may move is the host's to ask as it moves the part.
  const asked = { snapshot, character, work: item, running: true };
  const blocked = partJobRefusal(inventory, parts, parts?.hosted(item, work), asked);
  if (blocked || !parts) {
    throw new Error(blocked);
  }
  parts.finish(item, work, context.feet());
};

const hostOf = (inventory: Inventory, item: Item): BlockEntity | undefined => {
  const at = inventory.locate(item);
  return at?.kind === 'pieceWork' ? at.entity : undefined;
};

const disassemblyToolRefusal = (
  inventory: Inventory,
  work: NonNullable<Item['work']>,
  snapshot: ReachSnapshot,
): ActionRefusal | undefined => {
  if (work.kind !== 'disassembly' || work.operation !== 'disassembly') {
    return undefined;
  }
  const disassembly = inventory.registry.items.get(work.source)?.disassembly;
  return disassembly ? recoveryQualityRefusal(inventory.registry, disassembly, snapshot) : undefined;
};

const pieceQualityRefusal = (
  inventory: Inventory,
  entity: BlockEntity | undefined,
  boarding: string | undefined,
  snapshot: ReachSnapshot,
): ActionRefusal | undefined => {
  if (!entity) {
    return undefined;
  }
  const work = pieceRecoveryWork(inventory.registry, entity.type, boarding);
  return work
    ? recoveryQualityRefusal(inventory.registry, work, snapshot, { excludeEntity: boarding ? undefined : entity })
    : undefined;
};

const disassemblyAdmission = (
  inventory: Inventory,
  plan: DisassemblyPlan,
  snapshot: ReachSnapshot,
  character: Character,
): ActionRefusal | undefined => {
  if (plan.operation === 'disassembly') {
    const disassembly = inventory.registry.items.get(plan.source.type)?.disassembly;
    const missingTool = disassembly
      ? recoveryQualityRefusal(inventory.registry, disassembly, snapshot, { excludeItem: plan.source })
      : undefined;
    if (missingTool) {
      return missingTool;
    }
  }
  const current = planDisassembly(plan.source, snapshot, character, plan);
  const sameTools =
    current &&
    Object.keys(current.toolLevels).length === Object.keys(plan.toolLevels).length &&
    Object.entries(current.toolLevels).every(([quality, level]) => plan.toolLevels[quality] === level);
  return current &&
    current.source === plan.source &&
    current.skillLevel === plan.skillLevel &&
    current.duration === plan.duration &&
    current.gather === plan.gather &&
    sameTools &&
    sameDisassemblyOutputs(current.outputs, plan.outputs) &&
    JSON.stringify(current.liquids) === JSON.stringify(plan.liquids)
    ? inventory.liquidReceiptRefusal(inventory.planLiquidReceipts(plan.liquids, plan))
    : coreMessage(inventory.registry, 'yieldChanged');
};

/** A job on a piece leaves both hands free; a hand-held job takes the dominant hand with the other empty. */
const handsReady = (inventory: Inventory, item: Item, hosted: boolean): boolean =>
  hosted
    ? !(inventory.hands.left || inventory.hands.right)
    : inventory.hands[dominantSide(inventory.character)] === item && !inventory.hands[offSide(inventory.character)];

const recipePractice = (inventory: Inventory, work: NonNullable<Item['work']>) => {
  const recipe = work.kind === 'craft' ? inventory.registry.recipes.get(work.recipe) : undefined;
  if (!recipe) {
    return [];
  }
  return recipeSkillRequirements(inventory.registry, recipe).map(({ skill, level, provider }) => {
    const offset = provider.training?.craftingTierOffset;
    if (offset === undefined) {
      throw new Error('Missing crafting practice tier offset');
    }
    return { skill, amount: gameSecondsToMinutes(recipe.timeGameMinutes), tier: craftingActivityTier(level, offset) };
  });
};

/** A finished piece take-apart: a blocker at the last moment keeps the job on its piece, paused, to finish once it clears. */
const finishPieceTakeApart = (
  inventory: Inventory,
  item: Item,
  pieces: PieceRemoval | undefined,
  release: { feet: () => Vec3; calendar: () => number },
): void => {
  const boarding = item.work?.kind === 'pieceDisassembly' ? item.work.boarding : undefined;
  const blocked = pieceTakeApartRefusal(inventory, hostOf(inventory, item), pieces, { work: item, boarding });
  if (blocked || !(boarding || pieces)) {
    throw new Error(blocked);
  }
  inventory.releaseWork(item, true, {
    feet: release.feet(),
    calendar: release.calendar(),
    ...(boarding
      ? {
          removeBoarding: (entity, type) =>
            inventory.entities.unboard(entity, type) ? undefined : coreMessage(inventory.registry, 'yieldChanged'),
        }
      : { retirePiece: pieces!.remove }),
  });
};

/** A finished craft, disassembly or repair: a gone repair target only drops the job; practice pays the maker. */
const finishCraftWork = (
  inventory: Inventory,
  item: Item,
  work: NonNullable<Item['work']>,
  context: { character: Character; snapshot: ReachSnapshot; feet: () => Vec3; calendar: () => number },
): ActionRefusal | undefined => {
  const refusal = repairTargetRefusal(inventory, item, context.snapshot);
  if (refusal) {
    inventory.releaseWork(item, false, { feet: context.feet() });
    return refusal;
  }
  const practice = recipePractice(inventory, work);
  inventory.releaseWork(item, true, { feet: context.feet(), calendar: context.calendar() });
  for (const entry of practice) {
    context.character.awardPractice(entry.skill, entry.amount, entry.tier);
  }
  return undefined;
};

const craftAdmission = (
  inventory: Inventory,
  plan: Extract<WorkPlan, { kind: 'craft' }>,
  snapshot: ReachSnapshot,
  { character, repair }: { character: Character; repair: CraftRepair | undefined },
): ActionRefusal | undefined => {
  const recipe = inventory.registry.recipes.get(plan.recipe);
  if (!recipe) {
    return coreRefusal(inventory.registry, 'recipeUnknown');
  }
  const placement = placementRefusal(inventory, plan.recipe, plan.destination);
  if (placement) {
    return placement;
  }
  if (repair?.target.kind === 'cell') {
    const blocked = cellRepairRefusal(inventory, {
      cell: repair.target.cell,
      epoch: repair.target.epoch,
      block: recipe.repair?.block,
      amount: repair.amount,
      ceiling: repairCeiling(inventory.registry, recipe),
    });
    if (blocked) {
      return blocked;
    }
  }
  return admissionRefusal(recipe, snapshot, character) ?? fuelShortage(recipe, snapshot, plan.gather + plan.work);
};

const fuelShortage = (recipe: RecipeDef, snapshot: ReachSnapshot, durationGameSeconds: number): string | undefined => {
  const fuel = craftFuel(recipe, snapshot, durationGameSeconds);
  return typeof fuel === 'string' ? fuel : undefined;
};

/** Why a running craft can't go on: the same admission as its start, over the duration it recorded. */
const craftWorkRefusal = (
  inventory: Inventory,
  work: Extract<NonNullable<Item['work']>, { kind: 'craft' }>,
  snapshot: ReachSnapshot,
  character: Character,
): ActionRefusal | undefined => {
  const recipe = inventory.registry.recipes.get(work.recipe)!;
  // Work that is done needs no more heat to be handed over, nor the machine that did it.
  const { heat: _, ...handed } = recipe;
  const done = work.elapsed === work.duration;
  const needed = done
    ? { ...handed, workstation: work.machine === undefined ? handed.workstation : undefined }
    : recipe;
  return admissionRefusal(needed, snapshot, character) ?? fuelShortage(recipe, snapshot, work.duration);
};

/**
 * Whether the power network's time moves the work instead of the worker's seconds: a machine's work and work that needs
 * heat (`src/core/machineWork.ts`, `MachineWork`).
 */
const movedByNetwork = (inventory: Inventory, work: NonNullable<Item['work']>): boolean =>
  work.kind === 'craft' &&
  (work.machine !== undefined || inventory.registry.recipes.get(work.recipe)!.heat !== undefined);

/** Why the machine a job runs on can't move it now: out of reach, gone or without power. */
const runningMachineRefusal = (inventory: Inventory, work: Item['work'], reach: ReachSnapshot): Refusal | undefined => {
  if (work?.kind !== 'craft' || work.machine === undefined || work.elapsed === work.duration) {
    return undefined;
  }
  const station = reach.workstations.find(({ entity }) => entity.uid === work.machine);
  return station ? inventory.machineRefusal(station.entity) : coreRefusal(inventory.registry, 'workstationNotInReach');
};

/**
 * Finishes the work and burns the fuel a craft used. A tool that no longer holds that fuel refuses the finish, and a
 * refused finish spends nothing.
 */
const finishFuelledWork = (
  inventory: Inventory,
  item: Item,
  work: NonNullable<Item['work']>,
  context: Parameters<typeof finishCraftWork>[3],
): ActionRefusal | undefined => {
  const fuel =
    work.kind === 'craft'
      ? craftFuel(inventory.registry.recipes.get(work.recipe)!, context.snapshot, work.duration)
      : [];
  if (typeof fuel === 'string') {
    return fuel;
  }
  const refusal = finishCraftWork(inventory, item, work, context);
  if (refusal === undefined) {
    for (const { tool, amount } of fuel) {
      spendConsumable(inventory, tool, amount);
    }
  }
  return refusal;
};

const worldWorkRefusal = (inventory: Inventory, item: Item, snapshot: ReachSnapshot): Refusal | undefined => {
  const work = item.work!;
  if (work.kind === 'cellDisassembly') {
    const { target } = work;
    if (target.kind === 'fell') {
      return fellHandRefusal(inventory, target, snapshot) ?? inventory.felling!.stillStanding(target);
    }
    return target.kind === 'dig'
      ? (digHandRefusal(inventory, target) ?? depositRefusal(inventory, target))
      : cellTakeApartRefusal(inventory, target);
  }
  return work.kind === 'craft' ? placementRefusal(inventory, work.recipe, work.destination, item) : undefined;
};

/** Why a job held in the hand can't go on: its place in the world, what it repairs, disassembly tools and craft admission. */
const heldWorkRefusal = (
  inventory: Inventory,
  item: Item,
  snapshot: ReachSnapshot,
  character: Character,
): ActionRefusal | undefined => {
  const work = item.work!;
  return (
    worldWorkRefusal(inventory, item, snapshot) ??
    repairTargetRefusal(inventory, item, snapshot) ??
    disassemblyToolRefusal(inventory, work, snapshot) ??
    (work.kind === 'craft' ? craftWorkRefusal(inventory, work, snapshot, character) : undefined)
  );
};

/** The standing piece a job works on, if it works on one. */
const jobPiece = (inventory: Inventory, job: Parameters<CraftActionHooks['handle']>[0]): BlockEntity | undefined => {
  if (typeof job === 'number') {
    const item = inventory.itemByUid(job);
    const at = item && inventory.locate(item);
    return at?.kind === 'pieceWork' ? at.entity : undefined;
  }
  const { plan, repair } = job;
  if (plan.kind === 'pieceDisassembly') {
    return plan.entity;
  }
  if (plan.kind === 'partService') {
    return plan.site.kind === 'slot' ? plan.site.host : undefined;
  }
  return repair?.target.kind === 'entity' ? inventory.entities.byUid(repair.target.uid) : undefined;
};

/** The items a plan takes from where they are. */
const plannedItems = (plan: WorkPlan): readonly Item[] => {
  switch (plan.kind) {
    case 'craft':
      return plan.components.map(({ item }) => item);
    case 'disassembly':
      return [plan.source];
    case 'partService':
      return plan.spare ? [plan.spare] : [];
    default:
      return [];
  }
};

export const craftActionHooks = (
  inventory: Inventory,
  character: Character,
  reach: () => ReachSnapshot,
  {
    feet,
    calendar,
    pieces,
    parts,
    rubble,
    handle,
  }: {
    feet: () => Vec3;
    calendar: () => number;
    pieces?: PieceRemoval;
    parts?: PartHosts;
    /** The world's clear for a finished rubble take-apart; it rechecks the episode and clears the cell. */
    rubble?: { clear: (cell: Readonly<Vec3>, epoch: number) => string | undefined };
    /** The player lays hands on a standing piece to work on it; returns why they can't go on. */
    handle?: (piece: BlockEntity) => ActionRefusal | undefined;
  },
): CraftActionHooks => {
  const forecastItem = keptByVersion(inventory, (uid) => inventory.itemByUid(uid));
  return {
    handle: (job) => {
      const piece = jobPiece(inventory, job);
      return piece && handle?.(piece);
    },
    admit: (plan, repair, judged) => {
      const stowed = plannedItems(plan)
        .map((item) => inventory.loadMovingRefusal(item))
        .find(Boolean);
      if (stowed) {
        return stowed;
      }
      const snapshot = reach();
      if (plan.kind === 'craft') {
        return craftAdmission(inventory, plan, snapshot, { character, repair });
      }
      if (plan.kind === 'pieceDisassembly') {
        const current = planPieceDisassembly(plan.entity, snapshot, character);
        return (
          pieceTakeApartRefusal(inventory, plan.entity, pieces, { boarding: plan.boarding }) ??
          pieceQualityRefusal(inventory, plan.entity, plan.boarding, snapshot) ??
          (current && samePieceDisassembly(current, plan) ? undefined : coreMessage(inventory.registry, 'yieldChanged'))
        );
      }
      if (plan.kind === 'cellDisassembly') {
        return cellDisassemblyAdmission(inventory, plan, snapshot);
      }
      if (plan.kind === 'partService') {
        return partJobRefusal(inventory, parts, plan, { snapshot, character, judged });
      }
      return disassemblyAdmission(inventory, plan, snapshot, character);
    },
    begin: (plan, repair) => inventory.beginWork(plan, repair, parts)?.uid,
    owns: (uid) => inventory.itemByUid(uid)?.work !== undefined,
    settle: () => inventory.settleMachines(),
    resume: (uid) => {
      const work = inventory.itemByUid(uid)?.work;
      const snapshot = reach();
      if (work?.kind !== 'craft' || !runningMachineRefusal(inventory, work, snapshot)) {
        return;
      }
      const [other] = usableStations(inventory.registry.recipes.get(work.recipe)!, snapshot);
      if (other) {
        work.machine = other.entity.uid;
        inventory.version += 1;
      }
    },
    continueRefusal: (uid) => {
      const work = inventory.itemByUid(uid)?.work;
      if (work?.kind !== 'cellDisassembly' || work.target.kind === 'rubble') {
        return;
      }
      if (work.target.kind === 'dig') {
        return digProof(inventory, work.target, work.outputs);
      }
      const proof = fellProof(inventory, work.target, work.outputs, reach());
      return 'tree' in proof ? undefined : proof;
    },
    validate: (uid, running) => {
      const item = inventory.itemByUid(uid);
      const work = item?.work;
      if (!(item && work)) {
        return coreMessage(inventory.registry, 'gone');
      }
      if (!inputsValid(inventory, item)) {
        return coreMessage(inventory.registry, 'craftInputsChanged');
      }
      const host = hostOf(inventory, item);
      if (work.kind === 'pieceDisassembly') {
        return (
          pieceTakeApartRefusal(inventory, host, pieces, { work: item, boarding: work.boarding }) ??
          pieceQualityRefusal(inventory, host, work.boarding, reach())
        );
      }
      if (work.kind === 'partService') {
        const context = { snapshot: reach(), character, work: item, running };
        return partJobRefusal(inventory, parts, parts?.hosted(item, work), context);
      }
      if (!handsReady(inventory, item, host !== undefined)) {
        return coreMessage(inventory.registry, 'workNeedsBothHands');
      }
      const snapshot = reach();
      return (
        runningMachineRefusal(inventory, running ? work : undefined, snapshot) ??
        heldWorkRefusal(inventory, item, snapshot, character)
      );
    },
    advance: (uid, seconds) => {
      const work = inventory.itemByUid(uid)!.work!;
      if (!movedByNetwork(inventory, work)) {
        work.elapsed = workedTo(work.elapsed + seconds, work.duration);
        inventory.version += 1;
      }
      return work.elapsed === work.duration;
    },
    remaining: (uid) => {
      const work = forecastItem(uid)?.work;
      if (!work) {
        return;
      }
      const gameSeconds = work.duration - work.elapsed;
      if (!movedByNetwork(inventory, work)) {
        return { gameSeconds };
      }
      // The network counts to the nearest whole Game millisecond, which may fall short of the end, so it asks for one more.
      return {
        gameSeconds: gameSeconds + 1 / POWER_UNITS.gameMillisecondsPerGameSecond,
        since: inventory.machinesSettledAt(),
      };
    },
    finish: (uid): ActionRefusal | undefined => {
      // What a due batch made may be among the tools and fuel the finish chooses.
      inventory.settleProcesses();
      const item = inventory.itemByUid(uid);
      const work = item?.work;
      if (!(item && work)) {
        return undefined;
      }
      if (work.kind === 'pieceDisassembly') {
        finishPieceTakeApart(inventory, item, pieces, { feet, calendar });
        return undefined;
      }
      if (work.kind === 'partService') {
        finishPartService(inventory, parts, { item, work }, { snapshot: reach(), character, feet });
        return undefined;
      }
      if (work.kind === 'cellDisassembly' && work.target.kind !== 'rubble') {
        releaseToWorld(inventory, item, { target: work.target, outputs: work.outputs }, reach);
        return undefined;
      }
      if (work.kind === 'cellDisassembly') {
        releaseCellClear(inventory, item, work, {
          feet,
          calendar,
          ...(rubble ? { clear: rubble.clear } : {}),
        });
        return undefined;
      }
      return finishFuelledWork(inventory, item, work, { character, snapshot: reach(), feet, calendar });
    },
    cancel: (uid) => {
      const item = inventory.itemByUid(uid);
      if (item) {
        inventory.releaseWork(item, false, { feet: feet() });
      }
    },
  };
};
