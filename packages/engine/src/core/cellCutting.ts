// A cut is a run of blows a carried tool lands on a terrain cell. The cell's resistance decides which tools cut it, and
// the damage the cell retains is the cut's only progress, so a stopped cut resumes with any tool that cuts it.

import { bashBlock } from './blockDamage.ts';
import type { Blow } from './blow.ts';
import { consumableCovers, consumableRefusal, drainOver } from './consumableSlot.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { coreMessage } from './coreText.ts';
import type { Inventory } from './inventory.ts';
import { defOf, type Item } from './items.ts';
import { standingRubble } from './rubble.ts';
import type { BlockMaterialDef } from './schema.ts';
import type { SoundId } from './soundEvents.ts';
import { NOT_LOADED, type TerrainRead } from './terrainRead.ts';
import { type ClockConversion, gameSeconds, simSeconds, simToGameSeconds } from './time.ts';
import type { World } from './world.ts';

export type CutWorld = TerrainRead & Pick<World, 'blockDamage'>;

export type CellCutPlan =
  | {
      ok: true;
      tool: Item;
      blow: Blow;
      strikeIntervalSimSeconds: number;
      strikeSound: SoundId;
      /** Consumable fill the next strike spends from `tool`. */
      strikeFuel: number;
      /** Consumable fill a whole strike spends at the present pace. */
      wholeStrikeFuel: number;
    }
  /** `dry`: a carried tool cuts the cell but its consumable holds too little for one strike. */
  | { ok: false; reason: string; dry?: true };

/** The solid block a blow meets at a cell, by its material and the damage it retains; rubble and air meet none. */
const cutTarget = (
  world: CutWorld,
  registry: Registry,
  cell: Readonly<Vec3>,
): { material: BlockMaterialDef; damage: number } | undefined => {
  const id = world.getBlock(...cell);
  const block = id === NOT_LOADED ? undefined : registry.blocks[id];
  const material = block?.solid ? registry.blockMaterials.get(block.material) : undefined;
  return material && !standingRubble(world, registry, cell)
    ? { material, damage: world.blockDamage.get(cell)?.damage ?? 0 }
    : undefined;
};

/** Work done towards a strike: its Sim seconds, and the Game seconds they ran over at the pace of their own time. */
export interface StrikeProgress {
  readonly simSeconds: number;
  readonly gameSeconds: number;
}

type StrikeProgressOf = (toolUid: number, strikeIntervalSimSeconds: number) => StrikeProgress | undefined;

/** A strike's price: the part worked as it ran, and the part left at the present pace. */
const strikeFuelOf = (
  registry: Registry,
  clock: ClockConversion,
  tool: Item,
  { intervalSimSeconds, progress }: { intervalSimSeconds: number; progress: StrikeProgress | undefined },
): number => {
  const left = Math.max(0, intervalSimSeconds - (progress?.simSeconds ?? 0));
  const span = (progress?.gameSeconds ?? 0) + simToGameSeconds(clock, simSeconds(left));
  // Worked ticks sum with rounding error, and a consumable that holds exactly one strike must still cover it.
  return drainOver(registry, tool, gameSeconds(Math.round(span * 1e6) / 1e6));
};

const strikeOf = (registry: Registry, clock: ClockConversion, tool: Item, progressOf: StrikeProgressOf) => {
  const cut = defOf(registry, tool.type).tool?.cut;
  if (!cut) {
    return;
  }
  const intervalSimSeconds = cut.strikeIntervalSimSeconds;
  const progress = progressOf(tool.uid, intervalSimSeconds);
  return {
    blow: { strength: cut.strength, kind: cut.damageKind },
    strikeIntervalSimSeconds: intervalSimSeconds,
    strikeSound: cut.strikeSound,
    strikeFuel: strikeFuelOf(registry, clock, tool, { intervalSimSeconds, progress }),
    wholeStrikeFuel: strikeFuelOf(registry, clock, tool, { intervalSimSeconds, progress: undefined }),
  };
};

/** How many more strikes of this tool break the cell; undefined when more than `atMost`, or none ever would. */
export const strikesToCut = (
  registry: Registry,
  world: CutWorld,
  cell: Readonly<Vec3>,
  { tool, atMost }: { readonly tool: Item | undefined; readonly atMost: number },
): number | undefined => {
  const target = cutTarget(world, registry, cell);
  const cut = tool && defOf(registry, tool.type).tool?.cut;
  if (!(target && cut)) {
    return undefined;
  }
  let { damage } = target;
  for (let strikes = 1; strikes <= atMost; strikes++) {
    const bash = bashBlock({ material: target.material, damage }, { strength: cut.strength, kind: cut.damageKind });
    if (bash.outcome === 'broken') {
      return strikes;
    }
    // A resisted blow, or one too weak to change the sum, never breaks the cell however often it lands.
    if (bash.damage <= damage) {
      return undefined;
    }
    ({ damage } = bash);
  }
  return undefined;
};

/**
 * The carried tool that cuts the cell now, or why none does; `toolUid` pins the tool a resumed cut asks for, and
 * `clock` turns a strike's Sim seconds into the Game time its consumable drains over, less what `progressOf` says
 * is already worked.
 */
export const cellCutPlan = (
  inventory: Inventory,
  world: CutWorld,
  cell: Readonly<Vec3>,
  {
    clock,
    toolUid,
    progressOf = () => undefined,
  }: {
    readonly clock: ClockConversion;
    readonly toolUid?: number | undefined;
    readonly progressOf?: StrikeProgressOf;
  },
): CellCutPlan => {
  const { registry } = inventory;
  const refuse = (key: 'broken' | 'gone' | 'tooFar' | 'nothingToCut'): CellCutPlan => ({
    ok: false,
    reason: coreMessage(registry, key),
  });
  const target = cutTarget(world, registry, cell);
  if (!target) {
    return refuse(standingRubble(world, registry, cell) ? 'broken' : 'gone');
  }
  if (!inventory.canReachCell(cell)) {
    return refuse('tooFar');
  }
  const capable = inventory
    .carriedTools()
    .filter((item) => toolUid === undefined || item.uid === toolUid)
    .flatMap((tool) => {
      const strike = strikeOf(registry, clock, tool, progressOf);
      return strike && bashBlock(target, strike.blow).outcome !== 'resisted' ? [{ tool, ...strike }] : [];
    });
  const usable = capable.find(({ tool, strikeFuel }) => consumableCovers(registry, tool, strikeFuel));
  if (usable) {
    return { ok: true, ...usable };
  }
  return capable.length > 0
    ? {
        ok: false,
        reason: consumableRefusal(
          registry,
          capable.map(({ tool }) => tool),
        ),
        dry: true,
      }
    : refuse('nothingToCut');
};
