// Evidence-based Contract D source/sink compatibility lints.
// Uses ClosureResult.evidenceOf (eligible alternatives, mandatory-station-shadow rule, serviceable hosts)
// rather than raw presence so short alternatives, shadowed tools, and unserviceable hosts cannot hide orphans.

import { bashBlock } from '../blockDamage.ts';
import type { DamageKind } from '../body.ts';
import { type CargoCells, cargoSpaceItem } from '../cargoSpace.ts';
import { compareCodeUnits } from '../codeUnitOrder.ts';
import { batteryMicrojoulesCovers, consumableFits } from '../consumable.ts';
import type { FurnitureDef, ItemDef, Registry } from '../content.ts';
import { pieceRecoveryWork } from '../disassembly.ts';
import { ONE_RAT } from '../exactLinear.ts';
import { housingBlueprint } from '../housing.ts';
import { ItemFactory } from '../items.ts';
import { isMachine } from '../machineWork.ts';
import { magazineSpec } from '../magazine.ts';
import { recipeSkillRequirements } from '../recipeSkills.ts';
import { fallenWith, legalAddonPlacements } from '../vehicleBlueprint.ts';
import { surelyGone } from '../vehicleState.ts';
import { isAblated, type VehiclePlacementSpec, type WorldBounds } from './bounds.ts';
import { type ClosureResult, collectCraftedOutputs } from './closure.ts';
import { type CapabilityDiagnostic, itemStock, type Operation, ZERO_INCLUSIVE } from './contract.ts';
import { compatibleAttachmentsForGun } from './operations.ts';
import { getActorStaticSummary, partNeedsLiftingGear, spentCaseId } from './staticIndex.ts';
import {
  extractVehicleSources,
  type VehicleMountSinkDescriptor,
  type VehicleRestorableFitting,
  type VehicleRuntimeDescriptor,
} from './vehicleSources.ts';

export interface SourceSinkLintInput {
  readonly bounds: WorldBounds;
  readonly closure: ClosureResult;
  readonly vehicleDescriptors?: readonly VehicleRuntimeDescriptor[] | undefined;
  readonly withoutSources?: ReadonlySet<string> | undefined;
}

const lintInputs = new WeakMap<object, SourceSinkLintInput>();

/** Associates internal closure/bound data with an eager ReachabilityResult without exposing them on the result. */
export const attachSourceSinkLintInput = (result: object, input: SourceSinkLintInput): void => {
  lintInputs.set(result, input);
};

const isDirectLintInput = (value: object): value is SourceSinkLintInput => 'bounds' in value && 'closure' in value;

export interface SourceSinkLintOptions {
  readonly itemIds?: ReadonlySet<string> | undefined;
}

interface SinkContext {
  readonly registry: Registry;
  readonly bounds: WorldBounds;
  readonly closure: ClosureResult;
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly sunkItems: Set<string>;
  readonly drawnLiquids: Set<string>;
}

interface PresentGunInfo {
  readonly def: ItemDef;
  readonly calibre: string | undefined;
  readonly attachments: ReadonlySet<string>;
}

const isDirectlyUsableItem = (def: ItemDef): boolean =>
  Boolean(
    def.food ||
      def.serving ||
      def.treatment ||
      def.analgesic ||
      def.readable ||
      def.paperMap ||
      def.heldDisplay ||
      def.alarm ||
      def.light ||
      def.igniter ||
      def.explosive ||
      def.trap ||
      def.weapon ||
      def.firearm ||
      def.wearable ||
      def.container ||
      def.doorBar ||
      def.remote ||
      def.casting ||
      (def.modifiers && def.modifiers.length > 0),
  );

const cutToolStrikeFuel = (registry: Registry, def: ItemDef): number => {
  const slot = def.consumableSlot;
  const cut = def.tool?.cut;
  if (!(slot && cut && slot.drainPerGameHour > 0)) {
    return 0;
  }
  const clockRatio = registry.dayCycle?.clockRatio ?? 1;
  const span = Math.round(cut.strikeIntervalSimSeconds * clockRatio * 1e6) / 1e6;
  return slot.drainPerGameHour * span;
};

const bestQualityLevel = (registry: Registry, closure: ClosureResult, quality: string): number => {
  let best = 0;
  for (const id of closure.usableItems) {
    best = Math.max(best, registry.items.get(id)?.tool?.qualities[quality] ?? 0);
  }
  for (const id of closure.placedTypes) {
    const def = registry.furniture.get(id);
    if (def?.workstation && !isMachine(def)) {
      best = Math.max(best, def.workstation.qualities[quality] ?? 0);
    }
  }
  return best;
};

const qualitiesMetInClosure = (
  registry: Registry,
  closure: ClosureResult,
  required: Readonly<Record<string, number>> | undefined,
): boolean => {
  if (!required) {
    return true;
  }
  return Object.entries(required).every(([quality, level]) => bestQualityLevel(registry, closure, quality) >= level);
};

const creditQualityTools = (
  ctx: SinkContext,
  required: Readonly<Record<string, number>> | undefined,
  excludeItem?: string,
): void => {
  if (!required) {
    return;
  }
  const { registry, closure, sunkItems } = ctx;
  for (const [quality, level] of Object.entries(required)) {
    if (level <= 0) {
      continue;
    }
    for (const itemId of closure.usableItems) {
      if (itemId === excludeItem && !closure.mayHaveTwo(itemId)) {
        continue;
      }
      if ((registry.items.get(itemId)?.tool?.qualities[quality] ?? 0) >= level) {
        sunkItems.add(itemId);
      }
    }
  }
};

const creditRecoveryBonusTools = (
  ctx: SinkContext,
  yields: readonly {
    readonly toolModifier?: { readonly quality: string; readonly bonusByLevel: readonly number[] } | undefined;
  }[],
  excludeItem?: string,
): void => {
  const { registry, closure, sunkItems } = ctx;
  for (const row of yields) {
    const mod = row.toolModifier;
    if (!mod) {
      continue;
    }
    for (const itemId of closure.usableItems) {
      if (itemId === excludeItem && !closure.mayHaveTwo(itemId)) {
        continue;
      }
      const level = registry.items.get(itemId)?.tool?.qualities[mod.quality] ?? 0;
      if (level >= 1 && (mod.bonusByLevel[Math.min(level - 1, mod.bonusByLevel.length - 1)] ?? 0) > 0) {
        sunkItems.add(itemId);
      }
    }
  }
};

const creditLiquidRecoverBonus = (ctx: SinkContext, spec: NonNullable<Operation['embeddedLiquidSpec']>): void => {
  const def = ctx.registry.items.get(spec.item);
  if (!def) {
    return;
  }
  if (spec.op === 'disassembly') {
    const rows = [
      ...(def.disassembly?.yields ?? []),
      ...(def.disassembly?.liquidRecovery ? [def.disassembly.liquidRecovery] : []),
    ];
    creditRecoveryBonusTools(ctx, rows, def.id);
    return;
  }
  if (def.salvageLiquidRecovery) {
    creditRecoveryBonusTools(ctx, [def.salvageLiquidRecovery], def.id);
  }
};

const creditOpRecoveryBonus = (ctx: SinkContext, op: Operation): void => {
  if (op.kind === 'disassembly' && op.selfSource?.dim === 'item') {
    const def = ctx.registry.items.get(op.selfSource.type);
    if (def?.disassembly) {
      creditRecoveryBonusTools(ctx, def.disassembly.yields, def.id);
    }
    return;
  }
  if (op.kind === 'liquidRecover' && op.embeddedLiquidSpec) {
    creditLiquidRecoverBonus(ctx, op.embeddedLiquidSpec);
    return;
  }
  if (op.kind === 'pieceTakeApart' && op.id.startsWith('pieceTakeApart:')) {
    const work = pieceRecoveryWork(ctx.registry, op.id.slice('pieceTakeApart:'.length), undefined);
    if (work) {
      creditRecoveryBonusTools(ctx, work.yields);
    }
    return;
  }
  if (op.kind === 'boardingRemove' && op.id.startsWith('boardingRemove:')) {
    const work = ctx.registry.boardings.get(op.id.slice('boardingRemove:'.length))?.takeApart;
    if (work) {
      creditRecoveryBonusTools(ctx, work.yields);
    }
  }
};

const creditEligibleAlternatives = (
  ctx: SinkContext,
  op: Operation,
  alternatives: readonly { readonly group: number; readonly index: number; readonly eligible: boolean }[],
): void => {
  for (const altEv of alternatives) {
    const group = altEv.eligible ? op.consumes[altEv.group] : undefined;
    const alt = group?.alternatives.find((candidate, idx) => (candidate.sourceIndex ?? idx) === altEv.index);
    if (!alt) {
      continue;
    }
    if (alt.stock.dim === 'item') {
      ctx.sunkItems.add(alt.stock.type);
    } else if (alt.liquidDraw) {
      ctx.drawnLiquids.add(alt.liquidDraw.liquid);
    }
  }
};

const creditOperationEvidence = (ctx: SinkContext, op: Operation): void => {
  const ev = ctx.closure.evidenceOf(op.id);
  creditEligibleAlternatives(ctx, op, ev.alternatives);
  for (const prov of ev.providers) {
    if (prov.role === 'tool' || prov.role === 'transferDonor' || prov.role === 'transferReceiver') {
      ctx.sunkItems.add(prov.type);
    }
  }
  if (op.kind === 'liquidBurn' && op.wholeRunEmptySpec?.vessel) {
    ctx.sunkItems.add(op.wholeRunEmptySpec.vessel);
  }
  if (op.kind === 'repair' || op.kind === 'sharpen') {
    for (const tr of op.transitions) {
      if (ctx.registry.items.has(tr.type)) {
        ctx.sunkItems.add(tr.type);
      }
    }
  }
  creditOpRecoveryBonus(ctx, op);
};

const collectOperationEvidenceSinks = (ctx: SinkContext): void => {
  for (const op of ctx.closure.admittedOps.values()) {
    creditOperationEvidence(ctx, op);
  }
};

const housingSlotHasSeededPart = (
  ctx: SinkContext,
  slot: NonNullable<ReturnType<typeof housingBlueprint>>['slots'][number],
  among: readonly string[],
): boolean => {
  const alwaysFails = among.length === 1 && among[0] === slot.id;
  const initOk = Boolean(slot.initial && !alwaysFails && !isAblated(ctx.withoutSources, 'item', slot.initial.item));
  const failOk = Boolean(
    slot.failed && among.includes(slot.id) && !isAblated(ctx.withoutSources, 'item', slot.failed.item),
  );
  return initOk || failOk;
};

const creditHousingSlots = (ctx: SinkContext, furnId: string): void => {
  const bp = housingBlueprint(ctx.registry, furnId);
  if (!bp) {
    return;
  }
  const among = bp.failure?.among ?? [];
  for (const slot of bp.slots) {
    const skillsOk = recipeSkillRequirements(ctx.registry, { skills: slot.service.skills }).every(
      ({ skill, level }) => (ctx.closure.achievableSkillLevels.get(skill) ?? 0) >= level,
    );
    if (!(skillsOk && qualitiesMetInClosure(ctx.registry, ctx.closure, slot.service.qualities))) {
      continue;
    }
    const spares = slot.accepts.filter((part) => ctx.closure.presentItems.has(part));
    for (const part of spares) {
      ctx.sunkItems.add(part);
    }
    if (spares.length > 0 || housingSlotHasSeededPart(ctx, slot, among)) {
      creditQualityTools(ctx, slot.service.qualities);
    }
  }
};

const cellCoversFuel = (ctx: SinkContext, cellId: string, fuel: number): boolean => {
  const charge = ctx.closure.itemCharge.get(cellId) ?? 0;
  if (ctx.registry.items.get(cellId)?.consumable?.rechargeable === undefined) {
    return charge >= fuel;
  }
  const rawCharge = ctx.closure.itemRawCharge.get(cellId);
  return batteryMicrojoulesCovers(ctx.registry, cellId, charge, fuel) || (rawCharge !== undefined && rawCharge >= fuel);
};

const toolMeetsForcingMethod = (
  ctx: SinkContext,
  itemId: string,
  method: { readonly quality: string; readonly level: number; readonly fuel?: number | undefined },
): boolean => {
  const itemDef = ctx.registry.items.get(itemId);
  if ((itemDef?.tool?.qualities[method.quality] ?? 0) < method.level) {
    return false;
  }
  if (!method.fuel || method.fuel <= 0) {
    return true;
  }
  const accepts = itemDef?.consumableSlot?.accepts ?? [];
  return accepts.some((cellId) => ctx.closure.presentItems.has(cellId) && cellCoversFuel(ctx, cellId, method.fuel!));
};

const collectDoorForcingAndLockDiagnostics = (params: {
  readonly ctx: SinkContext;
  readonly furnId: string;
  readonly def: FurnitureDef;
  readonly lockedIds: ReadonlySet<string> | undefined;
  readonly reachableKeysByLock: ReadonlySet<string>;
}): CapabilityDiagnostic[] => {
  const { ctx, furnId, def, lockedIds, reachableKeysByLock } = params;
  const placedLocks = ctx.bounds.placed.get(furnId)?.locks;
  const hasKeyableDoor = Boolean(placedLocks && [...placedLocks].some((l) => reachableKeysByLock.has(l)));
  if (!(lockedIds || hasKeyableDoor)) {
    return [];
  }
  let anyForcingRoute = false;
  for (const method of Object.values(def.door?.methods ?? {})) {
    for (const itemId of ctx.closure.usableItems) {
      if (toolMeetsForcingMethod(ctx, itemId, method)) {
        ctx.sunkItems.add(itemId);
        anyForcingRoute = true;
      }
    }
  }
  if (!lockedIds || anyForcingRoute) {
    return [];
  }
  const diagnostics: CapabilityDiagnostic[] = [];
  for (const lockId of [...lockedIds].sort(compareCodeUnits)) {
    if (!reachableKeysByLock.has(lockId)) {
      diagnostics.push({
        contract: 'D',
        code: 'lock-unopenable',
        path: `furniture:${furnId}`,
        message: `has no reachable use: locked door "${furnId}" (lock "${lockId}") has neither a reachable key nor a compatible forcing route`,
      });
    }
  }
  return diagnostics;
};

const collectPlacedLocksAndKeys = (
  ctx: SinkContext,
): { readonly lockedDoorsByFurniture: Map<string, Set<string>>; readonly reachableKeysByLock: Set<string> } => {
  const allPlacedLocks = new Set<string>();
  const lockedDoorsByFurniture = new Map<string, Set<string>>();
  for (const [furnId, placed] of ctx.bounds.placed) {
    if (placed.count === 0) {
      continue;
    }
    for (const lockId of placed.locks) {
      allPlacedLocks.add(lockId);
    }
    if (placed.lockedLocks.size > 0) {
      lockedDoorsByFurniture.set(furnId, new Set(placed.lockedLocks));
    }
  }
  const reachableKeysByLock = new Set<string>();
  for (const itemId of ctx.closure.presentItems) {
    const keyLock = ctx.registry.items.get(itemId)?.key?.lock;
    if (keyLock && allPlacedLocks.has(keyLock)) {
      ctx.sunkItems.add(itemId);
      reachableKeysByLock.add(keyLock);
    }
  }
  return { lockedDoorsByFurniture, reachableKeysByLock };
};

const collectHousingAndFurnitureSinks = (
  ctx: SinkContext,
): { readonly hasSocketedFurniture: boolean; readonly lockDiagnostics: CapabilityDiagnostic[] } => {
  let hasSocketedFurniture = false;
  const lockDiagnostics: CapabilityDiagnostic[] = [];
  const { lockedDoorsByFurniture, reachableKeysByLock } = collectPlacedLocksAndKeys(ctx);

  for (const furnId of ctx.closure.placedTypes) {
    const def = ctx.registry.furniture.get(furnId);
    if (!def) {
      continue;
    }
    if ((def.power?.sockets?.length ?? 0) > 0) {
      hasSocketedFurniture = true;
    }
    creditHousingSlots(ctx, furnId);
    lockDiagnostics.push(
      ...collectDoorForcingAndLockDiagnostics({
        ctx,
        furnId,
        def,
        lockedIds: lockedDoorsByFurniture.get(furnId),
        reachableKeysByLock,
      }),
    );
  }
  return { hasSocketedFurniture, lockDiagnostics };
};

const restoredPartInClosure = (ctx: SinkContext, rest: VehicleRestorableFitting): string | undefined => {
  const part = rest.parts.find((p) => ctx.closure.presentItems.has(p));
  if (
    !(
      part &&
      rest.supportGroups.every((g) => g.some((p) => ctx.closure.presentItems.has(p))) &&
      qualitiesMetInClosure(ctx.registry, ctx.closure, rest.qualities)
    )
  ) {
    return undefined;
  }
  return part;
};

const stubPartType = (
  ctx: SinkContext,
  descriptor: VehicleRuntimeDescriptor | undefined,
  gone: ReadonlySet<string>,
  site: { readonly id: string; readonly part?: string | undefined },
): string | undefined => {
  if (site.part !== undefined && !gone.has(site.id)) {
    return site.part;
  }
  const rest = descriptor?.restorableFittings.get(site.id);
  return rest ? restoredPartInClosure(ctx, rest) : undefined;
};

const buildAddonStubFittings = (
  ctx: SinkContext,
  spec: VehiclePlacementSpec,
  descriptor: VehicleRuntimeDescriptor | undefined,
) => {
  const blueprint = ctx.registry.vehicleBlueprints.get(spec.blueprint);
  if (!blueprint) {
    return;
  }
  const state = spec.state ? ctx.registry.vehicleStates.get(spec.state) : undefined;
  const gone = state
    ? surelyGone(ctx.registry, state, blueprint, spec)
    : fallenWith(blueprint.fittings, spec.removed ?? []);
  const kept: Parameters<typeof legalAddonPlacements>[2]['fittings'][number][] = [];
  for (const f of [...blueprint.fittings, ...(blueprint.emptySites ?? [])]) {
    const partType = stubPartType(ctx, descriptor, gone, f);
    if (!partType) {
      continue;
    }
    const cargo = 'cargo' in f ? f.cargo : undefined;
    kept.push({
      id: f.id,
      at: f.at,
      mirror: f.mirror,
      supportedBy: f.supportedBy,
      item: {
        uid: kept.length + 1,
        type: partType,
        count: 1,
        condition: 1,
        ...(cargo ? { cargo: [...cargo] as [number, number, number] } : {}),
      },
    });
  }
  return kept;
};

const createAddonStubItem = (factory: ItemFactory, registry: Registry, addonDef: ItemDef) => {
  if (!addonDef.vehicle?.cargoSpace) {
    return factory.create(registry, addonDef.id, 1);
  }
  const sampleCargo: CargoCells = [...registry.vehicleBlueprints.values()]
    .flatMap((bp) => bp.fittings)
    .find((f) => f.part === addonDef.id && f.cargo)?.cargo ?? [1, 1, 1];
  return cargoSpaceItem(factory, registry, addonDef.id, sampleCargo);
};

const collectVehicleAddonSinks = (ctx: SinkContext, descriptors: readonly VehicleRuntimeDescriptor[]): void => {
  const { registry, bounds, closure } = ctx;
  const addonItems = [...closure.presentItems]
    .map((id) => registry.items.get(id))
    .filter((def): def is ItemDef =>
      Boolean(
        def?.vehicle?.addon &&
          def.vehicle.service &&
          def.vehicle.mount === def.vehicle.service.mount &&
          !partNeedsLiftingGear(registry, def.id),
      ),
    );
  if (addonItems.length === 0 || bounds.vehicles.size === 0) {
    return;
  }
  const bySpecKey = new Map(descriptors.map((d) => [d.specKey, d]));
  for (const [specKey, { spec, count }] of bounds.vehicles) {
    const stubFittings = count === 0 ? undefined : buildAddonStubFittings(ctx, spec, bySpecKey.get(specKey));
    if (!stubFittings) {
      continue;
    }
    const factory = new ItemFactory(stubFittings.length + 1);
    for (const addonDef of addonItems) {
      const svcQuals = addonDef.vehicle!.service!.qualities;
      if (!qualitiesMetInClosure(registry, closure, svcQuals)) {
        continue;
      }
      const stubItem = createAddonStubItem(factory, registry, addonDef);
      if (legalAddonPlacements(registry, stubItem, { fittings: stubFittings }).some((p) => p.cells.length > 0)) {
        ctx.sunkItems.add(addonDef.id);
        creditQualityTools(ctx, svcQuals);
      }
    }
  }
};

const mountSupportsReady = (ctx: SinkContext, mount: VehicleMountSinkDescriptor): boolean =>
  mount.supportsCanStay ||
  Boolean(mount.requiredSupportGroups?.every((g) => g.some((p) => ctx.closure.presentItems.has(p))));

const mountSupportsAddon = (ctx: SinkContext, mount: VehicleMountSinkDescriptor, itemId: string): boolean => {
  const addonReq = ctx.registry.items.get(itemId)?.vehicle?.addon?.requires;
  if (!addonReq || mount.supportsCanStay) {
    return true;
  }
  return (mount.directSupportGroups ?? []).every((g) =>
    g.some(
      (p) => ctx.closure.presentItems.has(p) && ctx.registry.items.get(p)?.vehicle?.capabilities.includes(addonReq),
    ),
  );
};

const creditVehicleMountSink = (ctx: SinkContext, mount: VehicleMountSinkDescriptor): void => {
  if (!(mountSupportsReady(ctx, mount) && mount.siteProviderAvailable && mount.coverClearable)) {
    return;
  }
  const canClearExisting =
    mount.canBeAbsentWithSupports ||
    (mount.removable && qualitiesMetInClosure(ctx.registry, ctx.closure, mount.removeQualities));
  if (!(canClearExisting && qualitiesMetInClosure(ctx.registry, ctx.closure, mount.fitQualities))) {
    return;
  }
  let matchedAny = false;
  for (const itemId of ctx.closure.presentItems) {
    if (!(mount.compatibleItems.has(itemId) && mountSupportsAddon(ctx, mount, itemId))) {
      continue;
    }
    ctx.sunkItems.add(itemId);
    matchedAny = true;
  }
  if (matchedAny) {
    creditQualityTools(ctx, mount.fitQualities);
    if (!mount.canBeAbsentWithSupports) {
      creditQualityTools(ctx, mount.removeQualities);
    }
  }
};

const collectVehicleHostSinks = (ctx: SinkContext, descriptors: readonly VehicleRuntimeDescriptor[]): void => {
  for (const veh of descriptors) {
    for (const mount of veh.mounts) {
      creditVehicleMountSink(ctx, mount);
    }
  }
  collectVehicleAddonSinks(ctx, descriptors);
};

const pairCanCoexist = (closure: ClosureResult, a: string, b: string): boolean => {
  if (a === b) {
    return closure.mayHaveTwo(a);
  }
  return (
    closure.queryGoal({
      directDemands: [
        { stock: itemStock(a, ZERO_INCLUSIVE), amount: ONE_RAT },
        { stock: itemStock(b, ZERO_INCLUSIVE), amount: ONE_RAT },
      ],
      groups: [],
      requiredLevels: {},
    }).kind === 'feasible'
  );
};

const collectPresentGuns = (registry: Registry, closure: ClosureResult): PresentGunInfo[] =>
  [...closure.presentItems].flatMap((id) => {
    const def = registry.items.get(id);
    if (!def?.firearm) {
      return [];
    }
    const model = def.model ? registry.models.get(def.model) : undefined;
    return [{ def, calibre: model?.gun?.calibre, attachments: new Set(compatibleAttachmentsForGun(registry, def)) }];
  });

const collectSolidBlockMaterials = (registry: Registry, closure: ClosureResult) =>
  [...closure.placedTypes]
    .filter((t) => t.startsWith('block:'))
    .map((t) => {
      const idx = registry.blockIds.get(t.slice('block:'.length));
      const b = idx === undefined ? undefined : registry.blocks[idx];
      return b?.solid ? registry.blockMaterials.get(b.material) : undefined;
    })
    .filter((m): m is NonNullable<typeof m> => m !== undefined);

const cutToolHasUsableTarget = (
  ctx: SinkContext,
  itemId: string,
  def: ItemDef,
  solidBlocks: ReturnType<typeof collectSolidBlockMaterials>,
): boolean => {
  if (!(def.tool?.cut && ctx.closure.usableItems.has(itemId))) {
    return false;
  }
  const strikeFuel = cutToolStrikeFuel(ctx.registry, def);
  const hasFuel =
    strikeFuel <= 0 ||
    (def.consumableSlot?.accepts.some(
      (cellId) => ctx.closure.presentItems.has(cellId) && cellCoversFuel(ctx, cellId, strikeFuel),
    ) ??
      false);
  if (!hasFuel) {
    return false;
  }
  const blow = { strength: def.tool.cut.strength, kind: def.tool.cut.damageKind as DamageKind };
  return solidBlocks.some((material) => bashBlock({ material, damage: 0 }, blow).outcome !== 'resisted');
};

const itemMatchesPresentGun = (
  ctx: SinkContext,
  itemId: string,
  def: ItemDef,
  presentGuns: readonly PresentGunInfo[],
): boolean => {
  if (
    def.ammo &&
    presentGuns.some((g) => g.calibre === def.ammo!.calibre && pairCanCoexist(ctx.closure, itemId, g.def.id))
  ) {
    return true;
  }
  const mag = magazineSpec(ctx.registry, itemId);
  if (mag && presentGuns.some((g) => g.calibre === mag.calibre && pairCanCoexist(ctx.closure, itemId, g.def.id))) {
    return true;
  }
  return presentGuns.some((g) => g.attachments.has(itemId) && pairCanCoexist(ctx.closure, itemId, g.def.id));
};

const creditSingleItemEquipmentSink = (params: {
  readonly ctx: SinkContext;
  readonly itemId: string;
  readonly def: ItemDef;
  readonly hasSocketedFurniture: boolean;
  readonly presentGuns: readonly PresentGunInfo[];
  readonly solidBlocks: ReturnType<typeof collectSolidBlockMaterials>;
}): void => {
  const { ctx, itemId, def, hasSocketedFurniture, presentGuns, solidBlocks } = params;
  if (
    isDirectlyUsableItem(def) ||
    def.book?.recipes.some((rId) => ctx.closure.admittedRecipes.has(rId)) ||
    (def.cable && hasSocketedFurniture)
  ) {
    ctx.sunkItems.add(itemId);
  }
  if (
    def.consumable &&
    [...ctx.closure.presentItems].some(
      (hostId) => consumableFits(ctx.registry, hostId, itemId) && pairCanCoexist(ctx.closure, itemId, hostId),
    )
  ) {
    ctx.sunkItems.add(itemId);
  }
  if (itemMatchesPresentGun(ctx, itemId, def, presentGuns) || cutToolHasUsableTarget(ctx, itemId, def, solidBlocks)) {
    ctx.sunkItems.add(itemId);
  }
};

const vesselHoldsDrawnLiquid = (ctx: SinkContext, itemId: string): boolean => {
  for (const liq of ctx.closure.readView.itemFilledLiquids.get(itemId) ?? []) {
    if (ctx.drawnLiquids.has(liq)) {
      return true;
    }
  }
  return false;
};

const creditVesselSinks = (ctx: SinkContext): void => {
  if (ctx.drawnLiquids.size === 0) {
    return;
  }
  for (const itemId of ctx.closure.usableItems) {
    if (ctx.sunkItems.has(itemId)) {
      continue;
    }
    const def = ctx.registry.items.get(itemId);
    if (def?.vessel && vesselHoldsDrawnLiquid(ctx, itemId)) {
      ctx.sunkItems.add(itemId);
    }
  }
};

const collectEquipmentAndVesselSinks = (ctx: SinkContext, hasSocketedFurniture: boolean): void => {
  for (const actorId of ctx.bounds.actors.keys()) {
    const dis = ctx.registry.actors.get(actorId)?.downed?.dismember;
    if (dis) {
      creditQualityTools(ctx, { [dis.quality]: dis.level });
    }
  }
  const presentGuns = collectPresentGuns(ctx.registry, ctx.closure);
  const solidBlocks = collectSolidBlockMaterials(ctx.registry, ctx.closure);
  for (const itemId of ctx.closure.presentItems) {
    const def = ctx.registry.items.get(itemId);
    if (def) {
      creditSingleItemEquipmentSink({ ctx, itemId, def, hasSocketedFurniture, presentGuns, solidBlocks });
    }
  }
  creditVesselSinks(ctx);
};

const collectBlockRubbleEmissions = (registry: Registry, bounds: WorldBounds, emissions: Set<string>): void => {
  for (const blockId of bounds.blocks.keys()) {
    const idx = registry.blockIds.get(blockId);
    const block = idx === undefined ? undefined : registry.blocks[idx];
    const mat = block?.material ? registry.blockMaterials.get(block.material) : undefined;
    for (const row of mat?.rubble ?? []) {
      emissions.add(row.item);
    }
  }
};

const isPassiveOnlyInBounds = (bounds: WorldBounds, itemId: string): boolean => {
  const entry = bounds.items.get(itemId);
  if (!entry) {
    return true;
  }
  return entry.origins.size > 0 && [...entry.origins].every((origin) => origin.endsWith(':severed'));
};

const collectPassiveExemptions = (
  registry: Registry,
  bounds: WorldBounds,
  closure: ClosureResult,
): { readonly spentCases: Set<string>; readonly unrolledEmissions: Set<string> } => {
  const spentCases = new Set<string>();
  const emissions = new Set<string>();
  const { items: craftedItems } = collectCraftedOutputs(registry, closure);
  for (const itemId of closure.presentItems) {
    const def = registry.items.get(itemId);
    const cal = def?.firearm && def.model ? registry.models.get(def.model)?.gun?.calibre : undefined;
    if (cal) {
      spentCases.add(spentCaseId(cal));
    }
    if (def?.serving?.empty) {
      emissions.add(def.serving.empty);
    }
  }
  for (const actorId of bounds.actors.keys()) {
    for (const severedId of getActorStaticSummary(registry, actorId)?.severedItemIds ?? []) {
      emissions.add(severedId);
    }
  }
  collectBlockRubbleEmissions(registry, bounds, emissions);
  const unrolledEmissions = new Set(
    [...emissions].filter((id) => !craftedItems.has(id) && isPassiveOnlyInBounds(bounds, id)),
  );
  return { spentCases, unrolledEmissions };
};

export const checkSourceSinkLints = (
  registry: Registry,
  target: object,
  options: SourceSinkLintOptions = {},
): CapabilityDiagnostic[] => {
  const input = isDirectLintInput(target) ? target : lintInputs.get(target);
  if (!input) {
    return [
      {
        contract: 'internal',
        code: 'reachability-internal',
        path: '',
        message: 'validator could not decide: missing closure evidence for source/sink lints',
      },
    ];
  }
  const { bounds, closure } = input;
  const internalDiagnostic = (err: { readonly goalId: string; readonly reason: string }): CapabilityDiagnostic[] => [
    {
      contract: 'internal',
      code: 'reachability-internal',
      path: err.goalId,
      message: `validator could not decide: internal error on goal "${err.goalId}" (${err.reason})`,
    },
  ];
  const initErr = closure.getInternalError();
  if (initErr) {
    return internalDiagnostic(initErr);
  }
  const ctx: SinkContext = {
    registry,
    bounds,
    closure,
    withoutSources: input.withoutSources,
    sunkItems: new Set<string>(),
    drawnLiquids: new Set<string>(),
  };
  collectOperationEvidenceSinks(ctx);
  const postOpErr = closure.getInternalError();
  if (postOpErr) {
    return internalDiagnostic(postOpErr);
  }
  const { hasSocketedFurniture, lockDiagnostics } = collectHousingAndFurnitureSinks(ctx);
  const descriptors =
    input.vehicleDescriptors ?? extractVehicleSources(registry, bounds, input.withoutSources).vehicleDescriptors;
  collectVehicleHostSinks(ctx, descriptors);
  collectEquipmentAndVesselSinks(ctx, hasSocketedFurniture);
  const lateErr = closure.getInternalError();
  if (lateErr) {
    return internalDiagnostic(lateErr);
  }

  const { spentCases, unrolledEmissions } = collectPassiveExemptions(registry, bounds, closure);
  const candidates = options.itemIds ?? closure.presentItems;
  const issues: CapabilityDiagnostic[] = [...lockDiagnostics];
  for (const itemId of [...candidates].sort(compareCodeUnits)) {
    const def = registry.items.get(itemId);
    if (
      !def ||
      def.workInProgress ||
      spentCases.has(itemId) ||
      unrolledEmissions.has(itemId) ||
      ctx.sunkItems.has(itemId)
    ) {
      continue;
    }
    issues.push({
      contract: 'D',
      code: 'orphan-source',
      path: `items:${itemId}`,
      message: `has no reachable use: item "${itemId}" has no compatible sink in this world`,
    });
  }
  return issues;
};
