import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { CONSUMABLE_SLOT, consumableCharge } from '@skelly/engine/internal/core/consumable.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { craftActionHooks } from '@skelly/engine/internal/core/craftWork.ts';
import { disassemblyOutputs } from '@skelly/engine/internal/core/disassembly.ts';
import { repairCeiling } from '@skelly/engine/internal/core/items.ts';
import { SKILL_LEVEL_LEGENDARY } from '@skelly/engine/internal/core/skillLevels.ts';
import { craftingActivityTier } from '@skelly/engine/internal/core/skillTraining.ts';
import { gameMinutes, gamePerHour } from '@skelly/engine/internal/core/time.ts';
import { FirearmAttachmentHandling } from '@skelly/engine/internal/game/firearmAttachmentHandling.ts';
import {
  CraftCommands,
  HandlingQueue,
  type HandSide,
  Inventory,
  options,
  planCraft,
  SLING_SLOT,
} from '@skelly/engine/inventory';
import { compareCodeUnits } from '@skelly/engine/packs';
import { bindReach, Character, dominantSide, offSide, practiceForNextLevel } from '@skelly/engine/sim';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { Simulation } from './simulationFixture.ts';

const registry = baseRegistry();
// Any authored recipe with a tool quality and components serves; the inputs are read from it, not named.
const CRAFT = 'torch';
const SECOND_CRAFT = 'candle';
const stockFor = (recipeId: string, content = registry): [string, number][] => {
  const recipe = content.recipes.get(recipeId)!;
  const stock: [string, number][] = recipe.components
    .map((group) => group.filter((part) => 'item' in part))
    .map((alternatives) => [alternatives[0]!.item, alternatives[0]!.count]);
  const required = Object.entries(recipe.qualities);
  if (required.length === 0) {
    throw new Error('the recipe demands no tool quality, so no tool can be derived');
  }
  const toolType = [...content.items.values()].find(({ tool }) =>
    required.every(([quality, level]) => (tool?.qualities[quality] ?? 0) >= level),
  );
  if (toolType === undefined) {
    throw new Error('no authored tool provides the recipe qualities');
  }
  return [...stock, [toolType.id, 1]];
};
// The recipe's three component types in order, then the tool type that provides its qualities.
const [OTHER, LAST, TOOL] = ((stock) => [stock[0]![0], stock.at(-2)![0], stock.at(-1)![0]] as const)(stockFor(CRAFT));
const REPAIR = 'repair_crowbar';
const make = (handedness?: HandSide, content = registry) => {
  const character = new Character(content, handedness ? { handedness } : {});
  character.initializeProgression({}, [CRAFT, SECOND_CRAFT, REPAIR, 'door_bar']);
  const inventory = new Inventory(content, undefined, undefined, character);
  const queue = new HandlingQueue(inventory);
  const sim = new Simulation({ seed: 1 });
  const position: [number, number, number] = [0, 0, 0];
  const reach = bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory,
    position,
    blockSize: 0.5,
    clock: BASE_CLOCK,
  });
  sim.actions.craft = craftActionHooks(inventory, character, reach, {
    feet: () => position,
    calendar: () => sim.calendar,
  });
  const commands = new CraftCommands({ inventory, character, sim, queue, reach });
  for (const [type, count] of stockFor(CRAFT, content)) {
    if (!inventory.add(inventory.create(type, count), { kind: 'pile', pos: [0, 0, 0] })) {
      throw new Error('fixture input did not fit');
    }
  }
  return { inventory, character, queue, sim, commands, position, reach };
};
const workOf = (r: ReturnType<typeof make>) => r.inventory.hands.right!.work!;
// The repair target is the recipe's own result, damaged, beside the pile stocked for the repair.
const stockRepair = (r: ReturnType<typeof make>, condition = 0.5, content = r.inventory.registry) => {
  const { result } = content.recipes.get(REPAIR)!;
  if (!('item' in result)) {
    throw new Error('Expected an item repair');
  }
  const target = r.inventory.create(result.item, 1, condition);
  for (const item of [target, ...stockFor(REPAIR, content).map(([type, count]) => r.inventory.create(type, count))]) {
    if (!r.inventory.add(item, { kind: 'pile', pos: [0, 0, 0] })) {
      throw new Error('repair fixture item did not fit');
    }
  }
  return target;
};

describe('live craft commands', () => {
  it('awards the authored recipe minutes as crafting practice', () => {
    const r = make();
    const recipe = registry.recipes.get(CRAFT)!;
    const awards: { skill: string; amount: number }[] = [];
    const award = r.character.awardPractice.bind(r.character);
    r.character.awardPractice = (skill, amount, tier) => {
      awards.push({ skill, amount });
      award(skill, amount, tier);
    };

    expect(r.commands.start(CRAFT)).toBeUndefined();
    const work = workOf(r);
    r.sim.scheduler.advance(Math.ceil(work.duration / r.sim.clock.ratio) + 1);

    expect(awards).toEqual(
      Object.keys(recipe.skills).map((skill) => ({
        skill,
        amount: recipe.timeGameMinutes / 60,
      })),
    );
  });

  it('crafts a sling at its skill gate that fits a long gun', () => {
    const r = make();
    const recipe = registry.recipes.get('make_weapon_sling')!;
    r.character.learnRecipes([recipe.id]);

    expect(r.commands.start(recipe.id)).toMatchObject({ key: 'skillTooLow' });

    while (r.character.skills.crafting! < recipe.skills.crafting!) {
      r.character.awardPractice(
        'crafting',
        practiceForNextLevel(registry, r.character.skills.crafting!),
        SKILL_LEVEL_LEGENDARY,
      );
    }
    for (const [type, count] of stockFor(recipe.id)) {
      expect(r.inventory.add(r.inventory.create(type, count), { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    }
    expect(r.commands.start(recipe.id)).toBeUndefined();
    const work = workOf(r);
    r.sim.scheduler.advance(Math.ceil(work.duration / r.sim.clock.ratio) + 1);
    const sling = r.inventory.hands.right!;
    expect(recipe.result).toMatchObject({ item: sling.type });
    expect(r.inventory.move(sling, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);

    const shotgun = r.inventory.create('pump_shotgun');
    expect(r.inventory.add(shotgun, { kind: 'hand', side: 'right' })).toBe(true);
    const handling = new FirearmAttachmentHandling(r.inventory, r.queue, () => [0, 0, 0]);
    expect(handling.fit(shotgun.uid, SLING_SLOT, sling.uid)).toBeUndefined();
    r.queue.tick(10);
    expect(shotgun.slots?.[SLING_SLOT]).toBe(sling);
  });

  it('starts repair in the shared craft owner using the target and live skill-scaled effect', () => {
    const r = make();
    r.character.awardPractice('crafting', practiceForNextLevel(registry, 0), SKILL_LEVEL_LEGENDARY);
    const target = stockRepair(r);
    expect(r.commands.start(REPAIR)).toBeUndefined();
    const work = workOf(r);
    const effect = registry.recipes.get(REPAIR)!.repair!;
    expect(work.repairTarget).toEqual({ kind: 'item', uid: target.uid });
    expect(work.repairAmount).toBe(effect.amount + effect.perSkill * r.character.skills[effect.skill]!);
    expect(r.sim.actions.job?.jobType).toBe('craft');
  });

  it('a finished repair puts nothing down, so it completes with no ground nearby', () => {
    const r = make();
    const target = stockRepair(r);
    expect(r.commands.start(REPAIR)).toBeUndefined();
    const work = r.inventory.hands.right!;
    r.inventory.landing = () => undefined;
    // The long action calls the owner's finish when its time is up; waiting out the repair adds no coverage.
    r.sim.actions.craft!.finish(work.uid);
    expect(target.condition).toBeGreaterThan(0.5);
    expect(work.work).toBeUndefined();
  });

  it('stops an item repair at the repair ceiling and finds no repair target once it stands there', () => {
    const r = make();
    const recipe = registry.recipes.get(REPAIR)!;
    const ceiling = repairCeiling(registry, recipe);
    const gain = recipe.repair!.amount;
    const target = stockRepair(r, ceiling - Math.min(gain, ceiling) / 2);
    expect(target.condition + gain, 'an uncapped repair would pass the ceiling').toBeGreaterThan(ceiling);
    expect(r.commands.start(REPAIR)).toBeUndefined();
    r.sim.actions.craft!.finish(r.inventory.hands.right!.uid);
    expect(target.condition).toBe(ceiling);
    for (const [type, count] of stockFor(REPAIR)) {
      expect(r.inventory.add(r.inventory.create(type, count), { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    }
    expect(r.commands.start(REPAIR)).toBe(coreMessage(registry, 'noRepairTarget'));
  });

  const duplicateRepairRegistry = (opts?: { fuelled?: boolean; waiting?: boolean }) => {
    const baseRecipe = registry.recipes.get(REPAIR)!;
    const progression = claimed(registry.skillProgression, 'progression')!;
    const twoAwards = 2 * (baseRecipe.timeGameMinutes / 60);
    const skillProgression = new Map(registry.skillProgression);
    skillProgression.set(progression.id, {
      ...progression,
      practicePerLevel: Math.ceil(twoAwards * 4) + 10,
    });
    const items = new Map(registry.items);
    const recipes = new Map(registry.recipes);
    const skills = new Map(registry.skills);
    if (opts?.fuelled) {
      const torch = items.get('blowtorch')!;
      const slot = torch.consumableSlot!;
      items.set('blowtorch', {
        ...torch,
        consumableSlot: { ...slot, drainPerGameHour: gamePerHour(4) },
        tool: { ...torch.tool!, qualities: { ...torch.tool!.qualities, fixtureFuelledRepair: 1 } },
      });
      recipes.set(REPAIR, { ...baseRecipe, qualities: { fixtureFuelledRepair: 1 } });
    }
    if (opts?.waiting) {
      const skillId = Object.keys(baseRecipe.skills)[0]!;
      const skillDef = skills.get(skillId)!;
      skills.set(skillId, { ...skillDef, waitingRecovery: { levelsPerFullRecovery: 1 } });
    }
    return { ...registry, skillProgression, items, recipes, skills };
  };

  const requireOk = (ok: boolean, message: string): void => {
    if (!ok) {
      throw new Error(message);
    }
  };

  const setupPausedDuplicateRepair = (content: typeof registry, fuelled = false) => {
    const r = make(undefined, content);
    const recipe = content.recipes.get(REPAIR)!;
    const [skillId, requiredLevel] = Object.entries(recipe.skills)[0]!;
    const skillDef = content.skills.get(skillId)!;
    const awardTier = craftingActivityTier(requiredLevel, skillDef.training!.craftingTierOffset!);
    const ceiling = repairCeiling(content, recipe);
    const gain = recipe.repair!.amount;
    const belowCeiling = ceiling - Math.min(gain, ceiling) / 2;
    const target = stockRepair(r, belowCeiling, content);
    let cell: ReturnType<typeof r.inventory.create> | undefined;
    if (fuelled) {
      const torch = [...r.inventory.items()].find(({ item }) => item.type === 'blowtorch')!.item;
      cell = r.inventory.create('gas_canister');
      r.inventory.fitSlot(torch, CONSUMABLE_SLOT, cell);
    }

    requireOk(r.commands.start(REPAIR) === undefined, 'Expected repair A to start');
    const workA = r.inventory.hands.right!;
    const escrowedUids = workA.work!.components.map(({ uid }) => uid).sort((a, b) => a - b);
    r.sim.actions.stop();
    requireOk(r.inventory.move(workA, { kind: 'pile', pos: [0, 0, 0] }).ok, 'Could not move paused repair A to pile');

    // Restock only components for repair B so any fuelled tool stays the sole provider.
    for (const [type, count] of stockFor(REPAIR, content).slice(0, -1)) {
      requireOk(
        r.inventory.add(r.inventory.create(type, count), { kind: 'pile', pos: [0, 0, 0] }),
        'Could not restock repair B component',
      );
    }
    requireOk(r.commands.start(REPAIR) === undefined, 'Expected repair B to start');
    const workB = workOf(r);
    r.sim.scheduler.advance(Math.ceil(workB.duration / r.sim.clock.ratio) + 1);
    requireOk(r.sim.actions.job === undefined && target.condition === ceiling, 'Repair B did not finish to ceiling');

    return {
      r,
      target,
      workA,
      escrowedUids,
      skillId,
      awardTier,
      ceiling,
      belowCeiling,
      cell,
      conditionAfterB: target.condition,
      practiceAfterB: r.character.practice[skillId]!,
      waitingAfterB: r.character.snapshotState().waitingPractice[skillId],
      chargeAfterB: cell ? consumableCharge(content, cell) : undefined,
    };
  };

  it('a paused duplicate repair neither resumes nor awards practice once its target reaches the ceiling', () => {
    const content = duplicateRepairRegistry();

    // Branch 1: Continue is refused, work A stays held with the same escrowed inputs, condition and practice unchanged.
    {
      const s = setupPausedDuplicateRepair(content);
      expect(s.r.character.skills[s.skillId]!).toBeLessThan(s.awardTier);
      expect(s.r.inventory.move(s.workA, { kind: 'hand', side: 'right' }).ok).toBe(true);
      expect(s.r.commands.act(s.workA.uid, 'continue')).toBe(coreMessage(content, 'noRepairTarget'));
      expect(s.r.inventory.hands.right).toBe(s.workA);
      expect(s.workA.work!.components.map(({ uid }) => uid).sort((a, b) => a - b)).toEqual(s.escrowedUids);
      expect(s.target.condition).toBe(s.conditionAfterB);
      expect(s.r.character.practice[s.skillId]).toBe(s.practiceAfterB);
    }

    // Branch 2: Direct completion refuses, removes A's work item, returns the same input UIDs, and awards no practice.
    {
      const s = setupPausedDuplicateRepair(content);
      expect(s.r.character.skills[s.skillId]!).toBeLessThan(s.awardTier);
      expect(s.r.inventory.move(s.workA, { kind: 'hand', side: 'right' }).ok).toBe(true);
      expect(s.r.sim.actions.craft!.finish(s.workA.uid)).toBe(coreMessage(content, 'noRepairTarget'));
      expect(s.r.inventory.itemByUid(s.workA.uid)).toBeUndefined();
      for (const uid of s.escrowedUids) {
        expect(s.r.inventory.itemByUid(uid)).toBeDefined();
      }
      expect(s.target.condition).toBe(s.conditionAfterB);
      expect(s.r.character.practice[s.skillId]).toBe(s.practiceAfterB);
    }

    // Branch 3 (positive control): re-damaging the target below ceiling allows Continue and completion to award practice.
    {
      const s = setupPausedDuplicateRepair(content);
      expect(s.r.character.skills[s.skillId]!).toBeLessThan(s.awardTier);
      s.target.condition = s.belowCeiling;
      expect(s.r.inventory.move(s.workA, { kind: 'hand', side: 'right' }).ok).toBe(true);
      expect(s.r.commands.act(s.workA.uid, 'continue')).toBeUndefined();
      expect(s.r.sim.actions.craft!.finish(s.workA.uid)).toBeUndefined();
      expect(s.target.condition).toBe(s.ceiling);
      expect(s.r.character.practice[s.skillId]!).toBeGreaterThan(s.practiceAfterB);
    }
  });

  it('a paused duplicate repair using a fuelled tool leaves cell charge unchanged when refused and drains it when legal', () => {
    const content = duplicateRepairRegistry({ fuelled: true });

    // Refused Continue leaves cell charge unchanged.
    {
      const s = setupPausedDuplicateRepair(content, true);
      expect(s.r.character.skills[s.skillId]!).toBeLessThan(s.awardTier);
      expect(s.r.inventory.move(s.workA, { kind: 'hand', side: 'right' }).ok).toBe(true);
      expect(s.r.commands.act(s.workA.uid, 'continue')).toBe(coreMessage(content, 'noRepairTarget'));
      expect(consumableCharge(content, s.cell!)).toBe(s.chargeAfterB);
    }

    // Refused direct completion leaves cell charge unchanged.
    {
      const s = setupPausedDuplicateRepair(content, true);
      expect(s.r.character.skills[s.skillId]!).toBeLessThan(s.awardTier);
      expect(s.r.inventory.move(s.workA, { kind: 'hand', side: 'right' }).ok).toBe(true);
      expect(s.r.sim.actions.craft!.finish(s.workA.uid)).toBe(coreMessage(content, 'noRepairTarget'));
      expect(consumableCharge(content, s.cell!)).toBe(s.chargeAfterB);
    }

    // Positive control: legal completion via the same hook drains the cell.
    {
      const s = setupPausedDuplicateRepair(content, true);
      expect(s.r.character.skills[s.skillId]!).toBeLessThan(s.awardTier);
      s.target.condition = s.belowCeiling;
      expect(s.r.inventory.move(s.workA, { kind: 'hand', side: 'right' }).ok).toBe(true);
      expect(s.r.sim.actions.craft!.finish(s.workA.uid)).toBeUndefined();
      expect(consumableCharge(content, s.cell!)).toBeLessThan(s.chargeAfterB!);
    }
  });

  it('a paused duplicate repair on a waiting-recovery skill leaves waitingPractice unchanged when refused and raises it when legal', () => {
    const content = duplicateRepairRegistry({ waiting: true });
    const waitingTotal = (buckets: readonly { tier: number; amount: number }[] | undefined) =>
      (buckets ?? []).reduce((sum, entry) => sum + entry.amount, 0);

    // Refused Continue leaves waitingPractice unchanged.
    {
      const s = setupPausedDuplicateRepair(content);
      expect(s.r.character.skills[s.skillId]!).toBeLessThan(s.awardTier);
      expect(s.r.inventory.move(s.workA, { kind: 'hand', side: 'right' }).ok).toBe(true);
      expect(s.r.commands.act(s.workA.uid, 'continue')).toBe(coreMessage(content, 'noRepairTarget'));
      expect(s.r.character.snapshotState().waitingPractice[s.skillId]).toEqual(s.waitingAfterB);
    }

    // Refused direct completion leaves waitingPractice unchanged.
    {
      const s = setupPausedDuplicateRepair(content);
      expect(s.r.character.skills[s.skillId]!).toBeLessThan(s.awardTier);
      expect(s.r.inventory.move(s.workA, { kind: 'hand', side: 'right' }).ok).toBe(true);
      expect(s.r.sim.actions.craft!.finish(s.workA.uid)).toBe(coreMessage(content, 'noRepairTarget'));
      expect(s.r.character.snapshotState().waitingPractice[s.skillId]).toEqual(s.waitingAfterB);
    }

    // Positive control: legal completion via the same hook raises waitingPractice.
    {
      const s = setupPausedDuplicateRepair(content);
      expect(s.r.character.skills[s.skillId]!).toBeLessThan(s.awardTier);
      s.target.condition = s.belowCeiling;
      expect(s.r.inventory.move(s.workA, { kind: 'hand', side: 'right' }).ok).toBe(true);
      expect(s.r.sim.actions.craft!.finish(s.workA.uid)).toBeUndefined();
      expect(waitingTotal(s.r.character.snapshotState().waitingPractice[s.skillId])).toBeGreaterThan(
        waitingTotal(s.waitingAfterB),
      );
    }
  });

  it('sleep replacing a stopped craft owns Continue instead of the held work', () => {
    const r = make();
    expect(r.commands.start(CRAFT)).toBeUndefined();
    r.sim.actions.stop();
    expect(r.commands.currentUid).toBe(r.inventory.hands.right!.uid);
    expect(r.sim.actions.startRest('sleep', -10, 1)).toBeUndefined();
    expect(r.commands.currentUid).toBeUndefined();
  });
  it('a stopped sleep releases Continue to the held work', () => {
    const r = make();
    expect(r.commands.start(CRAFT)).toBeUndefined();
    r.sim.actions.stop();
    const workUid = r.inventory.hands.right!.uid;
    expect(r.sim.actions.startRest('sleep', -10, 1)).toBeUndefined();
    r.sim.actions.stop();
    expect(r.commands.currentUid).toBe(workUid);
  });
  it.each(['right', 'left'] as const)(
    '%s-dominant work refuses the other slot without changing its owning tree',
    (handedness) => {
      const r = make(handedness);
      expect(r.commands.start(CRAFT)).toBeUndefined();
      r.sim.actions.stop();
      const item = r.inventory.hands[dominantSide(r.character)]!;
      const other = offSide(r.character);
      expect(r.commands.currentUid).toBe(item.uid);
      const before = r.inventory.snapshotState();
      const otherHand = options(item, r.reach()).find(
        (option) => option.kind === 'move' && option.target.kind === 'hand' && option.target.side === other,
      )!;
      const refusal = r.inventory.plan(item, { kind: 'hand', side: other });
      expect(otherHand.plan).toEqual(refusal);
      expect(refusal.ok).toBe(false);
      expect(r.inventory.move(item, { kind: 'hand', side: other })).toEqual(refusal);
      expect(r.inventory.snapshotState()).toEqual(before);
      expect(r.commands.options(item.uid)[0]!.plan.ok).toBe(true);
      expect(r.commands.act(item.uid, 'continue')).toBeUndefined();
    },
  );
  it('refuses a door bar when components are short or sawing is absent at a workbench, then completes with a hand saw and speed bonus', () => {
    const r = make();
    const benchDef = r.inventory.registry.furniture.get('workbench')!;
    expect(benchDef.workstation?.qualities.sawing).toBeUndefined();
    expect(benchDef.workstation?.workFactorBonus ?? 0).toBeGreaterThan(0);

    r.inventory.entities.add({ type: 'workbench', pos: [0, 0, 0], size: [3, 2, 2], facing: 'n' });
    const recipe = r.inventory.registry.recipes.get('door_bar')!;
    const component = recipe.components[0]!.find((part) => 'item' in part)!;
    const saw = r.inventory.create('hand_saw');
    expect(r.inventory.add(saw, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    expect(
      r.inventory.add(r.inventory.create(component!.item, component!.count - 1), { kind: 'pile', pos: [0, 0, 0] }),
    ).toBe(true);

    // With the saw present, shortage of material refuses specifically on componentsShort.
    expect(r.commands.start(recipe.id)).toMatchObject({ key: 'componentsShort' });
    expect(r.sim.actions.job).toBeUndefined();

    expect(r.inventory.add(r.inventory.create(component!.item), { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    expect(r.inventory.consume(saw)).toBe(true);
    // A workbench supplies clamping and a speed bonus, not free sawing, so door_bar refuses until a saw is in reach.
    expect(r.commands.start(recipe.id)).toMatchObject({
      key: 'toolNotInReach',
      slots: { quality: 'sawing' },
    });
    expect(r.sim.actions.job).toBeUndefined();

    expect(r.inventory.add(r.inventory.create('hand_saw'), { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    expect(r.commands.start(recipe.id)).toBeUndefined();
    const work = workOf(r);
    expect(work.duration).toBeLessThan(recipe.timeGameMinutes);
    r.sim.scheduler.advance(Math.ceil(work.duration / r.sim.clock.ratio) + 1);

    expect(r.sim.actions.job).toBeUndefined();
    expect(recipe.result).toMatchObject({ item: r.inventory.hands.right?.type });
  });

  it('native begin checks its own character knowledge before any escrow or compression', () => {
    const id = 'fixture_gated_recipe';
    const recipe = { ...registry.recipes.get(CRAFT)!, id, skillUnlock: { skill: 'crafting' as const, level: 1 } };
    const content = { ...registry, recipes: new Map(registry.recipes).set(id, recipe) };
    const r = make(undefined, content);
    const knowing = new Character(content);
    knowing.learnRecipes([id]);
    const result = planCraft(recipe, r.reach(), knowing);
    if (!('plan' in result)) {
      throw new Error(result.missing.reason);
    }
    expect(r.character.knownRecipes.has(id)).toBe(false);
    const before = r.inventory.snapshotState();
    expect(r.sim.actions.beginCraft(result.plan)).toMatchObject({ key: 'recipeUnknown' });
    expect(r.sim.compression.active).toBe(false);
    expect(r.inventory.snapshotState()).toEqual(before);
  });
  it('native escrow refusal stops compression without creating or moving an item', () => {
    const r = make();
    const result = r.commands.preview(CRAFT)!;
    if (!('plan' in result)) {
      throw new Error(result.missing.reason);
    }
    expect(
      r.inventory.move(r.inventory.pileAt([0, 0, 0])!.items.find(({ item }) => item.type === TOOL)!.item, {
        kind: 'hand',
        side: 'left',
      }).ok,
    ).toBe(true);
    const before = r.inventory.snapshotState();
    expect(r.sim.actions.beginCraft(result.plan)).toBeDefined();
    expect(r.sim.compression.active).toBe(false);
    expect(r.sim.actions.job).toBeUndefined();
    expect(r.inventory.snapshotState()).toEqual(before);
  });

  it('native release-by-UID returns an unreferenced work tree exactly once', () => {
    const r = make();
    const result = r.commands.preview(CRAFT)!;
    if (!('plan' in result)) {
      throw new Error(result.missing.reason);
    }
    const work = r.inventory.beginWork(result.plan)!;
    const uids = work.work!.components.map(({ uid }) => uid).sort();
    expect(r.sim.actions.job).toBeUndefined();
    expect(r.sim.actions.cancelCraft(work.uid)).toBeUndefined();
    expect(
      r.inventory
        .pileAt([0, 0, 0])!
        .items.filter(({ item }) => item.type !== TOOL)
        .map(({ item }) => item.uid)
        .sort(),
    ).toEqual(uids);
    const before = r.inventory.snapshotState();
    expect(r.sim.actions.cancelCraft(work.uid)).toBeDefined();
    expect(r.inventory.snapshotState()).toEqual(before);
  });
  it('releasing a craft with no ground nearby refuses for want of a landing and keeps the work in hand', () => {
    const r = make();
    const result = r.commands.preview(CRAFT)!;
    if (!('plan' in result)) {
      throw new Error(result.missing.reason);
    }
    const work = r.inventory.beginWork(result.plan)!;
    r.inventory.landing = () => undefined;
    expect(r.sim.actions.cancelCraft(work.uid)).toBe(coreMessage(registry, 'noLanding'));
    expect(r.inventory.hands.right).toBe(work);
    expect(work.work).toBeDefined();
  });
  it('refuses occupied hands without creating work or moving any inputs', () => {
    const r = make();
    const held = r.inventory.create(OTHER);
    r.inventory.add(held, { kind: 'hand', side: 'left' });
    const before = r.inventory.snapshotState();
    expect(r.commands.start(CRAFT)).toEqual(r.commands.startReason());
    expect(r.inventory.snapshotState()).toEqual(before);
  });
  it('refuses a pending handling chain before escrowing components', () => {
    const r = make();
    const knife = [...r.inventory.items()].find(({ item }) => item.type === TOOL)!.item;
    expect(r.queue.enqueue(knife, { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(r.commands.start(CRAFT)).toEqual(r.commands.startReason());
    expect(r.inventory.hands.right).toBeUndefined();
    expect(r.queue.jobs).toHaveLength(1);
  });
  it('re-plans a clicked recipe after displayed component stock is replaced', () => {
    const r = make();
    expect(r.commands.preview(CRAFT)).toHaveProperty('plan');
    const wax = [...r.inventory.items()].find(({ item }) => item.type === LAST)!.item;
    r.inventory.consume(wax);
    const replacement = r.inventory.create(LAST);
    r.inventory.add(replacement, { kind: 'pile', pos: [0, 0, 0] });
    expect(r.commands.start(CRAFT)).toBeUndefined();
    expect(workOf(r).components.map((i) => i.uid)).toContain(replacement.uid);
    expect(workOf(r).components.map((i) => i.uid)).not.toContain(wax.uid);
  });
  it('starts a second work tree with free hands while preserving the stopped work on the ground', () => {
    const r = make();
    expect(r.commands.start(CRAFT)).toBeUndefined();
    r.sim.actions.stop();
    const item = r.inventory.hands.right!;
    expect(r.inventory.move(item, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    for (const [type, count] of stockFor(SECOND_CRAFT)) {
      expect(r.inventory.add(r.inventory.create(type, count), { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    }
    expect(r.commands.preview(SECOND_CRAFT)).toHaveProperty('plan');
    const inputs = structuredClone(item.work!.components);
    expect(r.commands.start(SECOND_CRAFT)).toBeUndefined();
    expect(r.inventory.itemByUid(item.uid)).toBe(item);
    expect(item.work!.components).toEqual(inputs);
    expect([...r.inventory.items()].filter((entry) => entry.item.work)).toHaveLength(2);
  });
  it('Continue resumes the held work item, not the last stopped job of a dropped one', () => {
    const r = make();
    expect(r.commands.start(CRAFT)).toBeUndefined();
    r.sim.actions.stop();
    const first = r.inventory.hands.right!;
    expect(r.inventory.move(first, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    for (const [type, count] of stockFor(SECOND_CRAFT)) {
      expect(r.inventory.add(r.inventory.create(type, count), { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    }
    expect(r.commands.start(SECOND_CRAFT)).toBeUndefined();
    r.sim.actions.stop();
    const second = r.inventory.hands.right!;
    expect(second).not.toBe(first);
    expect(r.inventory.move(second, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    expect(r.inventory.move(first, { kind: 'hand', side: 'right' }).ok).toBe(true);

    // The same resolution the continue command uses to pick its target.
    const target = r.commands.currentUid;
    expect(target).toBe(first.uid);
    expect(r.commands.act(target!, 'continue')).toBeUndefined();
    expect(r.sim.actions.job).toMatchObject({ jobType: 'craft', workUid: first.uid, stopped: false });
  });
  it('Continue checks the held root again rather than trusting an earlier enabled option', () => {
    const r = make();
    r.commands.start(CRAFT);
    r.sim.actions.stop();
    const item = r.inventory.hands.right!;
    expect(r.commands.options(item.uid)[0]!.plan.ok).toBe(true);
    expect(r.inventory.move(item, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    const continuePlan = r.commands.options(item.uid).find(({ operation }) => operation === 'continue')!.plan;
    if (continuePlan.ok) {
      throw new Error('continue unexpectedly planned without both hands');
    }
    expect(r.commands.act(item.uid, 'continue')).toBe(continuePlan.reason);
    expect(r.sim.actions.job?.stopped).toBe(true);
    expect(r.inventory.move(item, { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(r.commands.act(item.uid, 'continue')).toBeUndefined();
  });
  it('salvage consumes its source and returns only its authored outputs', () => {
    const r = make();
    const radio = r.inventory.create('portable_radio');
    radio.condition = 0;
    expect(r.inventory.add(radio, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    const sourceType = radio.type;
    const before = new Set([...r.inventory.items()].map(({ item }) => item.uid));
    const option = r.commands.options(radio.uid).find(({ operation }) => operation === 'disassemble')!;
    expect(option.plan.ok, JSON.stringify(option.plan)).toBe(true);
    expect(r.commands.act(radio.uid, 'disassemble')).toBeUndefined();
    const work = r.inventory.hands.right!;
    expect(work.work).toMatchObject({ kind: 'disassembly', source: sourceType });
    r.sim.scheduler.advance(Math.ceil(work.work!.duration / r.sim.clock.ratio) + 1);
    const items = [...r.inventory.items()].map(({ item }) => item);
    const outputs = items
      .filter((item) => !before.has(item.uid))
      .map(({ type, count }) => ({ item: type, count }))
      .sort((a, b) => compareCodeUnits(a.item, b.item));
    const expected = disassemblyOutputs(r.inventory.registry.items.get(sourceType)!, 0).sort((a, b) =>
      compareCodeUnits(a.item, b.item),
    );
    expect(r.inventory.itemByUid(radio.uid)).toBeUndefined();
    expect(items.some(({ type }) => type === sourceType)).toBe(false);
    expect(outputs).toEqual(expected);
  });

  it('disassembly keeps its start-skill yield after skill changes during a stopped action', () => {
    const r = make();
    const { result } = registry.recipes.get(CRAFT)!;
    if (!('item' in result)) {
      throw new Error('Expected an item craft');
    }
    const source = r.inventory.create(result.item);
    expect(r.inventory.add(source, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    const definition = r.inventory.registry.items.get(source.type)!;
    const before = new Set([...r.inventory.items()].map(({ item }) => item.uid));
    const topSkill = Math.max(...definition.disassembly!.yields.map(({ fractions }) => fractions.length - 1));
    const expected = disassemblyOutputs(definition, 0);
    const topOutput = disassemblyOutputs(definition, topSkill);
    expect(expected).not.toEqual(topOutput);

    expect(r.commands.act(source.uid, 'disassemble')).toBeUndefined();
    const work = r.inventory.hands.right!;
    r.sim.actions.stop();
    for (let level = 0; level < topSkill; level += 1) {
      r.character.awardPractice(
        definition.disassembly!.skill,
        practiceForNextLevel(registry, level),
        SKILL_LEVEL_LEGENDARY,
      );
    }
    expect(r.character.skills[definition.disassembly!.skill]).toBe(topSkill);
    expect(r.commands.act(work.uid, 'continue')).toBeUndefined();
    r.sim.scheduler.advance(Math.ceil(work.work!.duration / r.sim.clock.ratio) + 1);

    const items = [...r.inventory.items()].map(({ item }) => item);
    const outputs = items
      .filter(({ uid }) => !before.has(uid))
      .map(({ type, count }) => ({ item: type, count }))
      .sort((a, b) => compareCodeUnits(a.item, b.item));
    expect(r.inventory.itemByUid(source.uid)).toBeUndefined();
    expect(items.some(({ type }) => type === source.type)).toBe(false);
    expect(outputs).toEqual(expected);
  });
  it('does not award craft practice when disassembly finishes', () => {
    const r = make();
    const radio = r.inventory.create('portable_radio');
    expect(r.inventory.add(radio, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    const starting = r.character.snapshotState();
    expect(r.commands.act(radio.uid, 'disassemble')).toBeUndefined();
    const work = r.inventory.hands.right!;
    r.sim.scheduler.advance(Math.ceil(work.work!.duration / r.sim.clock.ratio) + 1);
    expect(r.sim.actions.job).toBeUndefined();
    expect(r.inventory.itemByUid(radio.uid)).toBeUndefined();
    expect(r.character.skills).toEqual(starting.skills);
    expect(r.character.practice).toEqual(starting.practice);
  });

  it('cancelling disassembly returns the exact source item without producing salvage', () => {
    const r = make();
    const radio = r.inventory.create('portable_radio');
    expect(r.inventory.add(radio, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    const before = [...r.inventory.items()].map(({ item }) => item.type);
    expect(r.commands.act(radio.uid, 'disassemble')).toBeUndefined();
    const work = r.inventory.hands.right!;
    r.sim.actions.stop();
    expect(r.commands.act(work.uid, 'apart')).toBeUndefined();
    expect(r.inventory.itemByUid(radio.uid)).toBe(radio);
    expect(radio.work).toBeUndefined();
    expect([...r.inventory.items()].map(({ item }) => item.type)).toEqual(before);
  });
  it('Take apart refuses a work UID outside reach and retains its owned input tree', () => {
    const r = make();
    r.commands.start(CRAFT);
    r.sim.actions.stop();
    const item = r.inventory.hands.right!;
    r.inventory.move(item, { kind: 'pile', pos: [0, 0, 0] });
    r.position[0] = 20;
    const apartPlan = r.commands.options(item.uid).find(({ operation }) => operation === 'apart')!.plan;
    if (apartPlan.ok) {
      throw new Error('take-apart unexpectedly planned outside reach');
    }
    const before = structuredClone(item.work!.components);
    expect(r.commands.act(item.uid, 'apart')).toBe(apartPlan.reason);
    expect(r.inventory.itemByUid(item.uid)!.work!.components).toEqual(before);
    r.position[0] = 0;
    expect(r.commands.act(item.uid, 'apart')).toBeUndefined();
    expect(r.inventory.itemByUid(item.uid)).toBeUndefined();
  });

  it('refuses item disassembly with toolNotInReach on start and resume when mandatory qualities are missing', () => {
    const content = { ...registry, items: new Map(registry.items) };
    const radioDef = content.items.get('portable_radio')!;
    content.items.set('portable_radio', {
      ...radioDef,
      disassembly: {
        timeGameMinutes: gameMinutes(10),
        skill: 'crafting',
        qualities: { screwing: 1 },
        yields: [{ item: 'scrap_steel', count: 2, fractions: [0.5, 1], rounding: 'floor' }],
      },
    });
    const r = make(undefined, content);
    const radio = r.inventory.create('portable_radio');
    expect(r.inventory.add(radio, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);

    const refusedOption = r.commands.options(radio.uid)[0]!;
    expect(refusedOption.plan.ok).toBe(false);
    if (!refusedOption.plan.ok) {
      expect(refusedOption.plan.refusal).toMatchObject({ key: 'toolNotInReach', slots: { quality: 'screwing' } });
    }
    expect(r.commands.act(radio.uid, 'disassemble')).toMatchObject({
      key: 'toolNotInReach',
      slots: { quality: 'screwing' },
    });

    const driver = r.inventory.create('screwdriver');
    expect(r.inventory.add(driver, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    expect(r.commands.act(radio.uid, 'disassemble')).toBeUndefined();
    const work = r.inventory.hands.right!;
    r.sim.actions.stop();

    // Walking away from the mandatory tool on the ground refuses Continue.
    r.position[0] = 20;
    const pausedContinue = r.commands.options(work.uid).find(({ operation }) => operation === 'continue')!;
    expect(pausedContinue.plan.ok).toBe(false);
    if (!pausedContinue.plan.ok) {
      expect(pausedContinue.plan.refusal).toMatchObject({ key: 'toolNotInReach', slots: { quality: 'screwing' } });
    }
    expect(r.commands.act(work.uid, 'continue')).toMatchObject({
      key: 'toolNotInReach',
      slots: { quality: 'screwing' },
    });
  });

  it('gates furniture take-apart on mandatory qualities and excludes the piece from supplying its own workstation quality', () => {
    const content = { ...registry, furniture: new Map(registry.furniture) };
    const benchDef = content.furniture.get('workbench')!;
    const requiredQuality = Object.keys(benchDef.workstation!.qualities)[0]!;
    content.furniture.set('workbench', {
      ...benchDef,
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(10),
          skill: 'crafting',
          qualities: { [requiredQuality]: 1 },
          yields: [{ item: 'wooden_plank', count: 2, fractions: [0.5, 1], rounding: 'floor' }],
        },
      },
    });
    const r = make(undefined, content);
    r.sim.actions.craft = craftActionHooks(r.inventory, r.character, r.reach, {
      feet: () => r.position,
      calendar: () => r.sim.calendar,
      pieces: {
        removalRefusal: () => undefined,
        remove: (entity) => {
          r.inventory.entities.remove(entity);
        },
      },
    });
    const bench = r.inventory.entities.add({ type: 'workbench', pos: [1, 0, 0], size: [3, 2, 2], facing: 'n' })!;

    // The workbench being taken apart cannot supply its own mandatory workstation quality.
    const refused = r.commands.previewTakeApartEntity(bench.uid);
    expect(refused.plan).toBeDefined();
    expect(refused.refusal).toMatchObject({ key: 'toolNotInReach', slots: { quality: requiredQuality } });
    expect(r.commands.takeApartEntity(bench.uid)).toMatchObject({
      key: 'toolNotInReach',
      slots: { quality: requiredQuality },
    });

    // A second separate workbench (or tool) in reach satisfies the mandatory quality.
    const otherBench = r.inventory.entities.add({ type: 'workbench', pos: [1, 0, 2], size: [3, 2, 2], facing: 'n' })!;
    expect(r.commands.previewTakeApartEntity(bench.uid).refusal).toBeUndefined();
    expect(r.commands.takeApartEntity(bench.uid)).toBeUndefined();
    r.sim.actions.stop();

    // Removing the external provider refuses Continue on the hosted piece work.
    r.inventory.entities.remove(otherBench);
    const work = bench.work!;
    expect(r.commands.act(work.uid, 'continue')).toMatchObject({
      key: 'toolNotInReach',
      slots: { quality: requiredQuality },
    });
  });
});
