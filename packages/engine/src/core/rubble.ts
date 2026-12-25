// Rubble is a material's fallen form as solid terrain: it gives cover and blocks paths until take apart
// clears it (`packages/deadvox/DESIGN.md`, "Damage, destruction and dismemberment"). A cell is rubble by the
// block standing in it, never by damage or repair state, so a rubble cell is not a damaged wall in another coat.

import type { Registry } from './content.ts';
import { toChunk, type Vec3 } from './coords.ts';
import { coreRefusal, type Refusal } from './coreText.ts';
import type { DisassemblyOutput } from './disassembly.ts';
import { type PlacedState, snapshotPlaced } from './items.ts';
import type { BlockDef, BlockMaterialDef } from './schema.ts';
import { freezeSnapshot, warnRestoreIssue } from './snapshotData.ts';
import { NOT_LOADED, type TerrainRead } from './terrainRead.ts';
import type { World } from './world.ts';

/** Block overrides and material defaults share one failure rule. */
export const blockFallResult = (registry: Registry, block: BlockDef): BlockMaterialDef['fallsTo'] =>
  block.fallsTo ?? registry.blockMaterials.get(block.material)!.fallsTo;

export const blockBreakYields = (registry: Registry, block: BlockDef): BlockMaterialDef['rubble'] => {
  const result = blockFallResult(registry, block);
  return 'yields' in result ? result.yields : registry.blockMaterials.get(block.material)!.rubble;
};

export interface BlockTransitionStep {
  readonly yields: readonly { readonly route: string; readonly items: BlockMaterialDef['rubble'] }[];
  readonly nextBlocks: readonly string[];
}

const solidBlockTransitions = (
  registry: Registry,
  block: BlockDef,
  material: BlockMaterialDef,
): BlockTransitionStep => {
  const yields: { readonly route: string; readonly items: BlockMaterialDef['rubble'] }[] = [];
  const nextBlocks: string[] = [];
  if (material.breakable || material.crumblesUnderLoad) {
    const broken = blockBreakYields(registry, block);
    if (broken.length > 0) {
      yields.push({ route: 'block break', items: broken });
    }
  }
  const fallsTo = blockFallResult(registry, block);
  if ('yields' in fallsTo) {
    if (fallsTo.yields.length > 0) {
      yields.push({ route: 'block collapse', items: fallsTo.yields });
    }
  } else if (fallsTo.block !== block.id && registry.blockIds.has(fallsTo.block)) {
    nextBlocks.push(fallsTo.block);
  }
  return { yields, nextBlocks };
};

/**
 * Runtime-attainable item drops and block transitions for one block type: rubble clearing,
 * direct break or impact crumbling (only where breakable or crumbling), support collapse,
 * and fire conversion. Shared by conservation and reversible-family audits.
 */
export const blockTransitions = (
  registry: Registry,
  id: string,
  rubbleIds: ReadonlySet<string>,
): BlockTransitionStep => {
  const block = registry.blocks[registry.blockIds.get(id) ?? -1];
  const material = registry.blockMaterials.get(block?.material ?? '');
  if (!(block && material)) {
    return { yields: [], nextBlocks: [] };
  }
  const yields: { readonly route: string; readonly items: BlockMaterialDef['rubble'] }[] = [];
  const nextBlocks: string[] = [];
  if (rubbleIds.has(id) && material.rubble.length > 0) {
    yields.push({ route: 'rubble clear', items: material.rubble });
  }
  if (block.solid) {
    const solid = solidBlockTransitions(registry, block, material);
    yields.push(...solid.yields);
    nextBlocks.push(...solid.nextBlocks);
  }
  if (material.flammability) {
    const burnTarget = block.burnsTo ?? material.flammability.burnsTo;
    if (burnTarget !== block.id && registry.blockIds.has(burnTarget) && !nextBlocks.includes(burnTarget)) {
      nextBlocks.push(burnTarget);
    }
  }
  return { yields, nextBlocks };
};

/** A registry's content is fixed, and searches ask this of every cell they read. */
const RUBBLE_IDS = new WeakMap<Registry, ReadonlySet<string>>();

/** Fallen and burnt remnants share clearing, even when burning and falling name different results. */
export const rubbleBlockIds = (registry: Registry): ReadonlySet<string> => {
  let ids = RUBBLE_IDS.get(registry);
  if (!ids) {
    ids = new Set([
      ...[...registry.blockMaterials.values()].flatMap(({ fallsTo, flammability }) => [
        ...('block' in fallsTo ? [fallsTo.block] : []),
        ...(flammability ? [flammability.burnsTo] : []),
      ]),
      ...registry.blocks.flatMap(({ fallsTo }) => (fallsTo && 'block' in fallsTo ? [fallsTo.block] : [])),
    ]);
    RUBBLE_IDS.set(registry, ids);
  }
  return ids;
};

/** The rubble block standing at a cell, when rubble stands there in a loaded column. */
export const standingRubble = (world: TerrainRead, registry: Registry, cell: Readonly<Vec3>): string | undefined => {
  const id = world.getBlock(...cell);
  const block = id === NOT_LOADED ? undefined : registry.blocks[id];
  return block && rubbleBlockIds(registry).has(block.id) ? block.id : undefined;
};

/** The yield clearing one rubble cell gives and the game minutes it takes, from its material's break yields. */
export interface RubbleClearWork {
  readonly outputs: DisassemblyOutput[];
  readonly timeGameMinutes: number;
}

/** Clearing yields the material's break yields, so rubble never gains a second yield table of its own. */
export const rubbleClearWork = (registry: Registry, block: string): RubbleClearWork | undefined => {
  const def = registry.blocks[registry.blockIds.get(block) ?? -1];
  const material = def && rubbleBlockIds(registry).has(block) ? registry.blockMaterials.get(def.material) : undefined;
  return material
    ? {
        outputs: material.rubble.map(({ item, count }) => ({ item, count })),
        timeGameMinutes: material.rubbleClearTimeGameMinutes,
      }
    : undefined;
};

/** A job clearing one rubble cell, retaining the episode it pins at Start. */
export interface CellDisassemblyPlan extends RubbleClearWork {
  kind: 'cellDisassembly';
  cell: Vec3;
  /** The rubble block the job names; another block at the cell ends the job's target. */
  block: string;
  epoch: number;
}

/** A job's identity for the rubble standing at a cell. */
export interface RubbleEpisode {
  readonly block: string;
  readonly epoch: number;
}

export interface SavedRubble {
  nextEpoch: number;
  /** Cell-change stamps also retain ended episodes, so a read-only review detects replacement before a job pins. */
  entries: { cell: Vec3; epoch: number; buried?: PlacedState[] | undefined }[];
}

const keyOf = (cell: Readonly<Vec3>): string => cell.join(',');
const validCell = (cell: Readonly<Vec3>): boolean => cell.length === 3 && cell.every(Number.isSafeInteger);

/**
 * Retained cell-change stamps let an unstarted review reject replacement without minting state by looking.
 * The standing block still decides what is rubble; a stamp alone never makes a cell rubble.
 */
export class Rubble {
  private readonly entries = new Map<string, SavedRubble['entries'][number]>();
  private nextEpoch = 1;

  private readonly world: World;

  constructor(world: World) {
    this.world = world;
  }

  get itemRoots(): Iterable<SavedRubble['entries'][number]> {
    return this.entries.values();
  }

  contentsChanged(cell: Readonly<Vec3>): void {
    this.world.touchColumn(toChunk(cell[0]), toChunk(cell[2]));
  }

  consume(cell: Readonly<Vec3>, placed: PlacedState): void {
    const buried = this.entries.get(keyOf(cell))?.buried;
    const index = buried?.indexOf(placed) ?? -1;
    if (index < 0) {
      throw new Error('Item is not buried at this cell');
    }
    buried!.splice(index, 1);
    this.contentsChanged(cell);
  }

  contents(cell: Readonly<Vec3>): readonly PlacedState[] {
    return this.entries.get(keyOf(cell))?.buried ?? [];
  }

  bury(cell: Readonly<Vec3>, items: readonly PlacedState[]): void {
    if (items.length === 0) {
      return;
    }
    const entry = this.entries.get(keyOf(cell));
    if (!entry) {
      throw new Error('Burial needs a changed rubble cell');
    }
    entry.buried = [...(entry.buried ?? []), ...structuredClone(items)];
    this.world.touchColumn(toChunk(cell[0]), toChunk(cell[2]));
  }

  release(cell: Readonly<Vec3>): PlacedState[] {
    const entry = this.entries.get(keyOf(cell));
    const items = entry?.buried ?? [];
    if (entry) {
      entry.buried = undefined;
      this.world.touchColumn(toChunk(cell[0]), toChunk(cell[2]));
    }
    return items;
  }

  /** Read-only replacement stamp; absent on an unchanged cell without a pinned job. */
  get(cell: Readonly<Vec3>): number | undefined {
    return this.entries.get(keyOf(cell))?.epoch;
  }

  /** Pins work only at Start; a read-only review of an unchanged cell needs no saved entry. */
  pin(registry: Registry, cell: Readonly<Vec3>): RubbleEpisode | undefined {
    if (!validCell(cell)) {
      return undefined;
    }
    const block = standingRubble(this.world, registry, cell);
    if (!block) {
      return undefined;
    }
    const existing = this.entries.get(keyOf(cell));
    if (existing) {
      return { block, epoch: existing.epoch };
    }
    if (this.nextEpoch >= Number.MAX_SAFE_INTEGER) {
      throw new Error('Rubble episodes exhausted');
    }
    const entry = { cell: [...cell] as Vec3, epoch: this.nextEpoch };
    this.entries.set(keyOf(cell), entry);
    this.nextEpoch += 1;
    this.world.touchColumn(toChunk(cell[0]), toChunk(cell[2]));
    return { block, epoch: entry.epoch };
  }

  /** Retain a replacement stamp even without a job: a preview must detect an unpinned cell replaced and rebuilt. */
  noteChange(cell: Readonly<Vec3>): void {
    if (this.nextEpoch >= Number.MAX_SAFE_INTEGER) {
      throw new Error('Rubble episodes exhausted');
    }
    this.entries.set(keyOf(cell), { ...this.entries.get(keyOf(cell)), cell: [...cell] as Vec3, epoch: this.nextEpoch });
    this.nextEpoch += 1;
  }

  /** `foodAt` settles the copy's food to that game millisecond, as `snapshotItem` does. */
  snapshotState(foodAt?: number): Readonly<SavedRubble> {
    const entries = [...this.entries].map(([key, entry]) => ({
      cell: key.split(',').map(Number) as Vec3,
      epoch: entry.epoch,
      ...(entry.buried ? { buried: entry.buried.map((placed) => snapshotPlaced(placed, foodAt)) } : {}),
    }));
    entries.sort((a, b) => a.cell[1] - b.cell[1] || a.cell[0] - b.cell[0] || a.cell[2] - b.cell[2]);
    return freezeSnapshot({ nextEpoch: this.nextEpoch, entries });
  }

  /** Columns are restored first. Corrupt entries are reported and dropped, never regenerated. */
  restoreState(
    state: Readonly<SavedRubble>,
    registry: Registry,
    report: (issue: string) => void = warnRestoreIssue,
  ): string[] {
    if (this.entries.size > 0 || this.nextEpoch !== 1) {
      throw new Error('Cannot restore over rubble episodes');
    }
    const issues: string[] = [];
    if (!Number.isSafeInteger(state.nextEpoch) || state.nextEpoch < 1) {
      throw new Error('Invalid next rubble episode');
    }
    const epochs = new Set<number>();
    for (const { cell, epoch, buried } of state.entries) {
      const key = keyOf(cell);
      if (
        !(
          validCell(cell) &&
          this.world.getChunk(toChunk(cell[0]), toChunk(cell[1]), toChunk(cell[2])) !== undefined &&
          registry.blocks[this.world.getBlock(...cell)] !== undefined &&
          Number.isSafeInteger(epoch) &&
          epoch >= 1 &&
          epoch < state.nextEpoch &&
          !epochs.has(epoch) &&
          !this.entries.has(key)
        )
      ) {
        issues.push(`Dropped invalid rubble episode at ${key}`);
        continue;
      }
      if (buried && !standingRubble(this.world, registry, cell)) {
        throw new Error(`Buried contents without rubble at ${key}`);
      }
      this.entries.set(key, { cell: [...cell] as Vec3, epoch, ...(buried ? { buried: structuredClone(buried) } : {}) });
      epochs.add(epoch);
      this.world.touchColumn(toChunk(cell[0]), toChunk(cell[2]));
    }
    this.nextEpoch = state.nextEpoch;
    for (const issue of issues) {
      report(issue);
    }
    return issues;
  }
}

/**
 * The world's say over clearing a rubble cell, bound to one world and registry by the game. Without `epoch` the
 * refusal judges only whether rubble stands there and nothing rests on it, as at a job's Start; with it, the
 * pinned episode must still be the one standing.
 */
export interface RubbleClearing {
  /** The rubble block standing at a cell, where rubble stands there and its column is loaded. */
  readonly standing: (cell: Readonly<Vec3>) => string | undefined;
  readonly review: (cell: Readonly<Vec3>) => Readonly<{ block: string; epoch: number }> | undefined;
  readonly contents: (cell: Readonly<Vec3>) => readonly PlacedState[];
  /** Pins the cell's rubble episode for a job, minting one where rubble stands unrecorded. */
  readonly pin: (cell: Readonly<Vec3>) => RubbleEpisode | undefined;
  readonly refusal: (cell: Readonly<Vec3>, epoch?: number) => Refusal | undefined;
}

const reviewRubble = (
  world: TerrainRead & { readonly rubble: Pick<Rubble, 'get'> },
  registry: Registry,
  cell: Readonly<Vec3>,
): Readonly<{ block: string; epoch: number }> | undefined => {
  const block = standingRubble(world, registry, cell);
  return block === undefined ? undefined : { block, epoch: world.rubble.get(cell) ?? 0 };
};

/** Binds the clearing owner to a world; `resting` names why something resting on the cell blocks clearing it. */
export const worldRubbleClearing = (
  world: TerrainRead & Pick<World, 'rubble'>,
  registry: Registry,
  resting: (cell: Readonly<Vec3>) => string | undefined = () => undefined,
  prepare: (cell: Readonly<Vec3>) => void = () => undefined,
): RubbleClearing => {
  const refusal = (cell: Readonly<Vec3>, epoch?: number): Refusal | undefined => {
    const block = standingRubble(world, registry, cell);
    if (!(block && (epoch === undefined || world.rubble.get(cell) === epoch))) {
      return { ...coreRefusal(registry, 'rubbleGone'), cells: [[...cell]] };
    }
    return resting(cell) ? { ...coreRefusal(registry, 'rubbleBlocked'), cells: [[...cell]] } : undefined;
  };
  return {
    standing: (cell) => standingRubble(world, registry, cell),
    contents: (cell) => world.rubble.contents(cell),
    review: (cell) => reviewRubble(world, registry, cell),
    pin: (cell) => {
      if (standingRubble(world, registry, cell) === undefined) {
        return;
      }
      prepare(cell);
      return world.rubble.pin(registry, cell);
    },
    refusal,
  };
};
