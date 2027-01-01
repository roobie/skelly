// Core typed contracts for static capability validation (ADR 0017).

import type { Rational } from '../exactLinear.ts';
import type { RegistryReadMemo } from '../registryReads.ts';
import type { TreeShape } from '../treeShapes.ts';

export interface Threshold {
  readonly value: number;
  readonly strict: boolean;
}

export const ZERO_INCLUSIVE: Threshold = Object.freeze({ value: 0, strict: false });
export const ZERO_STRICT: Threshold = Object.freeze({ value: 0, strict: true });

export const compareThreshold = (left: Threshold, right: Threshold): number =>
  left.value === right.value ? Number(left.strict) - Number(right.strict) : left.value - right.value;

export const thresholdKey = (threshold: Threshold): string =>
  `${threshold.strict ? '>' : '>='}${Object.is(threshold.value, -0) ? 0 : threshold.value}`;

export const meetsThreshold = (value: number, threshold: Threshold): boolean =>
  threshold.strict ? value > threshold.value : value >= threshold.value;

export type Stock =
  | { readonly dim: 'item'; readonly type: string; readonly atLeast: Threshold }
  | { readonly dim: 'emptyVessel'; readonly type: string }
  | { readonly dim: 'liquid'; readonly liquid: string }
  | { readonly dim: 'energy'; readonly carrier: string }
  | { readonly dim: 'harvest'; readonly kind: string }
  | { readonly dim: 'repairOpportunity'; readonly target: string; readonly recipe: string }
  | { readonly dim: 'placed'; readonly type: string }
  | { readonly dim: 'vehiclePart'; readonly vehicle: string; readonly fitting: string }
  | { readonly dim: 'housingPart'; readonly housing: string; readonly slot: string };

export const stockKey = (stock: Stock): string => {
  switch (stock.dim) {
    case 'item':
      return `item:${stock.type}:${thresholdKey(stock.atLeast)}`;
    case 'emptyVessel':
      return `emptyVessel:${stock.type}`;
    case 'liquid':
      return `liquid:${stock.liquid}`;
    case 'energy':
      return `energy:${stock.carrier}`;
    case 'harvest':
      return `harvest:${stock.kind}`;
    case 'repairOpportunity':
      return `repairOpportunity:${stock.target}:${stock.recipe}`;
    case 'placed':
      return `placed:${stock.type}`;
    case 'vehiclePart':
      return `vehiclePart:${stock.vehicle}:${stock.fitting}`;
    case 'housingPart':
      return `housingPart:${stock.housing}:${stock.slot}`;
    default: {
      const neverStock: never = stock;
      throw new Error(`Unknown stock dim: ${String(neverStock)}`);
    }
  }
};

export const itemStock = (type: string, atLeast: Threshold = ZERO_INCLUSIVE): Extract<Stock, { dim: 'item' }> => ({
  dim: 'item',
  type,
  atLeast,
});

export const emptyVesselStock = (type: string): Extract<Stock, { dim: 'emptyVessel' }> => ({
  dim: 'emptyVessel',
  type,
});

export const liquidStock = (liquid: string): Extract<Stock, { dim: 'liquid' }> => ({
  dim: 'liquid',
  liquid,
});

export const repairOpportunityStock = (
  target: string,
  recipe: string,
): Extract<Stock, { dim: 'repairOpportunity' }> => ({
  dim: 'repairOpportunity',
  target,
  recipe,
});

/** A standing tree the world planted: one stock shared by every shape, and one per shape it may be. */
export const treeKind = (shape?: TreeShape): string => (shape ? `tree:${shape}` : 'tree');

/** A deposit of this block the world made as ground. */
export const groundKind = (block: string): string => `ground:${block}`;

/** The operation that burns fuel in a heat source, admitted only where one can be made to burn. */
export const fuelBurnOpId = (furniture: string): string => `fuelBurn:${furniture}`;

export const placedStock = (type: string): Extract<Stock, { dim: 'placed' }> => ({
  dim: 'placed',
  type,
});

export const vehiclePartStock = (vehicle: string, fitting: string): Extract<Stock, { dim: 'vehiclePart' }> => ({
  dim: 'vehiclePart',
  vehicle,
  fitting,
});

export const housingPartStock = (housing: string, slot: string): Extract<Stock, { dim: 'housingPart' }> => ({
  dim: 'housingPart',
  housing,
  slot,
});

export type DamageSource =
  | 'meleeContact'
  | 'hostileAttack'
  | 'environmentalImpact'
  | 'attachmentFire'
  | 'pieceStrike'
  | 'terrainStrike';

export type AtomicRequirement =
  | { readonly kind: 'present' | 'usable'; readonly type: string }
  | { readonly kind: 'condition'; readonly type: string; readonly atLeast: Threshold }
  | { readonly kind: 'damageable'; readonly target: string; readonly by?: DamageSource | undefined }
  | {
      readonly kind: 'quality';
      readonly quality: string;
      readonly level: number;
      readonly via?: 'handheld' | 'station' | undefined;
      readonly excludeItem?: string | undefined;
      readonly excludeStation?: string | undefined;
    }
  | {
      readonly kind: 'station';
      readonly stationId: string;
      readonly requireService: boolean;
      readonly sharpeningQualities?: Readonly<Record<string, number>> | undefined;
    }
  | { readonly kind: 'knows'; readonly recipe: string }
  | { readonly kind: 'level'; readonly skill: string; readonly level: number }
  | { readonly kind: 'liquid'; readonly liquid: string; readonly as: 'drawable' | 'transferable' }
  | { readonly kind: 'charge'; readonly carrier: string; readonly microjoules: number }
  | { readonly kind: 'service'; readonly machine: string }
  | { readonly kind: 'placed'; readonly type: string }
  | { readonly kind: 'mayHaveTwo'; readonly type: string }
  | { readonly kind: 'distinctLooseCopy'; readonly type: string; readonly excludeRemovalOp?: string | undefined }
  | { readonly kind: 'litLight'; readonly item: string }
  /** An igniter with an ignition left. */
  | { readonly kind: 'firestarter' }
  /**
   * A fire of at least this level: a heat source that hot, placed, with fuel it takes obtained and lit. With `source`,
   * only that furniture's own fire meets it.
   */
  | { readonly kind: 'heat'; readonly level: number; readonly source?: string | undefined }
  | { readonly kind: 'vehicleEngine'; readonly vehicle: string; readonly fuel?: string | undefined };

export type Requirement = AtomicRequirement | { readonly anyOf: readonly AtomicRequirement[] };

export interface ContentPath {
  readonly section: string;
  readonly id: string;
  readonly path: string;
}

export interface EmptyingCredit {
  readonly vessel: string;
  readonly credit: Rational;
}

export interface OperationAlternative {
  readonly stock: Stock;
  readonly amount: Rational;
  readonly requireEmpty?: boolean | undefined;
  readonly empties?: readonly EmptyingCredit[] | undefined;
  readonly liquidDraw?: { readonly liquid: string; readonly volumeMicrolitres: Rational } | undefined;
  readonly sourceIndex?: number | undefined;
}

export interface OperationGroup {
  readonly alternatives: readonly OperationAlternative[];
}

export interface OperationMint {
  readonly stock: Stock;
  readonly amount: Rational;
  readonly maxCondition?: number | undefined;
  readonly mayBeEmpty?: boolean | undefined;
  readonly maxCharge?: number | undefined;
  readonly recovered?: true | undefined;
}

export interface OperationTransition {
  readonly type: string;
  readonly ceiling: number;
  readonly opportunity: Stock;
}

export interface OperationAward {
  readonly skill: string;
  readonly from: number;
  readonly tier: number;
  readonly rawAmount: number;
  readonly gain: Rational | 'unbounded';
  readonly via: 'awake' | 'waiting';
}

export type OperationKind =
  | 'craft'
  | 'repair'
  | 'sharpen'
  | 'process'
  | 'disassembly'
  | 'salvage'
  | 'liquidRecover'
  | 'pieceTakeApart'
  | 'furnitureRuin'
  | 'boardingRemove'
  | 'rubbleClear'
  | 'fell'
  | 'dig'
  | 'blockBreak'
  | 'blockBurn'
  | 'unpack'
  | 'liquidBurn'
  | 'fuelBurn'
  | 'liquidPour'
  | 'liquidCollect'
  | 'liquidDrain'
  | 'generatorRefuel'
  | 'partRemove'
  | 'partFit'
  | 'trigger';

export interface Operation {
  readonly id: string;
  readonly kind: OperationKind;
  readonly origin: ContentPath;
  readonly source: string;
  readonly requires: readonly Requirement[];
  readonly consumes: readonly OperationGroup[];
  readonly mints: readonly OperationMint[];
  readonly transitions: readonly OperationTransition[];
  readonly empties: readonly EmptyingCredit[];
  readonly awards: readonly OperationAward[];
  readonly selfSource?: Stock | undefined;
  readonly recipeId?: string | undefined;
  readonly bookRoutes?: readonly string[] | undefined;
  readonly skillUnlock?: { readonly skill: string; readonly level: number } | undefined;
  readonly requiredSkills?: Readonly<Record<string, number>> | undefined;
  readonly outputItems?: readonly string[] | undefined;
  readonly retainedDemands?: readonly { readonly stock: Stock; readonly amount: Rational }[] | undefined;
  readonly wholeRunEmptySpec?:
    | {
        readonly vessel: string;
        readonly liquid: string;
        readonly consumesLiquid: boolean;
        readonly playerFitted?: boolean | undefined;
        readonly reusableAfterFit?: boolean | undefined;
        readonly removeQualities?: Readonly<Record<string, number>> | undefined;
      }
    | undefined;
  readonly unlocksDrawableLiquids?: readonly string[] | undefined;
  readonly unlocksUnboundedRepairOpps?: readonly string[] | undefined;
  readonly liquidTransfer?:
    | {
        readonly liquid: string;
        readonly donorItem?: string | undefined;
        readonly receiverItem?: string | undefined;
        readonly looseReceivers?: readonly string[] | undefined;
      }
    | undefined;
  readonly embeddedLiquidSpec?:
    | {
        readonly item: string;
        readonly op: 'disassembly' | 'salvage';
        readonly liquids: readonly { readonly liquid: string; readonly volumeMicrolitres: number }[];
      }
    | undefined;
}

export interface OperationEvidence {
  readonly operation: string;
  readonly alternatives: readonly { readonly group: number; readonly index: number; readonly eligible: boolean }[];
  readonly providers: readonly {
    readonly role:
      | 'tool'
      | 'stationQuality'
      | 'station'
      | 'housing'
      | 'mount'
      | 'addonHost'
      | 'transferDonor'
      | 'transferReceiver';
    readonly type: string;
  }[];
}

export interface BalanceDemand {
  readonly stock: Stock;
  readonly amount: Rational;
  readonly requireEmpty?: boolean | undefined;
}

export interface BalanceGoal {
  readonly directDemands: readonly BalanceDemand[];
  readonly groups: readonly { readonly alternatives: readonly BalanceDemand[] }[];
  readonly requiredLevels: Readonly<Record<string, number>>;
  readonly book?: string | undefined;
}

export interface BalanceLimits {
  readonly maxPivots: number;
  readonly maxNonZeros: number;
  readonly maxBigIntBits: number;
  readonly testSkipFastPath?: boolean | undefined;
  readonly testTamper?: 'primal' | 'dual' | 'rowScale' | undefined;
}

export type BalanceResult =
  | { readonly kind: 'feasible' }
  | { readonly kind: 'shortfall'; readonly scarce: readonly Stock[] }
  | {
      readonly kind: 'internal';
      readonly reason: 'pivot-limit' | 'magnitude-limit' | 'invalid-certificate' | 'unbounded';
    };

export interface FloorRequirement {
  readonly id: string;
  readonly kind: 'usableItem' | 'quality' | 'plankYield' | 'craftedWithRetained';
  readonly item?: string | undefined;
  readonly quality?: string | undefined;
  readonly level?: number | undefined;
  readonly yieldItem?: string | undefined;
  readonly stationId?: string | undefined;
  readonly requiredStationQuality?: string | undefined;
  readonly retainedItem?: string | undefined;
  readonly ablateSources?: readonly string[] | undefined;
}

export interface Milestone {
  readonly id: string;
  readonly kind:
    | 'craftedItem'
    | 'craftedBlock'
    | 'craftedWithCapability'
    | 'independentStation'
    | 'skillLevel'
    | 'powerParts'
    | 'poweredMachine';
  readonly item?: string | undefined;
  readonly block?: string | undefined;
  readonly itemField?: 'light' | undefined;
  readonly stationId?: string | undefined;
  readonly requiredStationQuality?: string | undefined;
  readonly skill?: string | undefined;
  readonly level?: number | undefined;
}

export interface GuaranteePolicy {
  readonly floor: readonly FloorRequirement[];
  readonly mandatoryMilestones: readonly Milestone[];
  readonly stages: readonly number[];
}

export interface CapabilityDiagnostic {
  readonly contract: 'A' | 'B' | 'C' | 'D' | 'internal';
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export interface ReachabilityScope {
  readonly mode: 'any-alternative' | 'all-alternatives';
  readonly siteIds?: readonly string[] | undefined;
  readonly startId?: string | undefined;
  readonly recipeIds?: ReadonlySet<string> | undefined;
  readonly diagnosedRecipeIds?: ReadonlySet<string> | undefined;
  readonly itemIds?: ReadonlySet<string> | undefined;
  readonly startingSkills?: Readonly<Record<string, number>> | undefined;
  readonly startingKnownRecipes?: ReadonlySet<string> | undefined;
  readonly startAttributes?: Readonly<Record<string, number>> | undefined;
  readonly allowBooks?: boolean | undefined;
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly memo?: RegistryReadMemo | undefined;
  readonly limits?: BalanceLimits | undefined;
}
