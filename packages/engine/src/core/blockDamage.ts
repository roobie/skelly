import { type Blow, strengthPast } from './blow.ts';
import type { CanonicalTerrain } from './canonicalTerrain.ts';
import type { Registry } from './content.ts';
import { toChunk, type Vec3 } from './coords.ts';
import { coreRefusal, type Refusal } from './coreText.ts';
import { resolveDestructibleHit } from './destructibleHit.ts';
import { damageAtCondition } from './items.ts';
import type { BlockMaterialDef } from './schema.ts';
import { freezeSnapshot, warnRestoreIssue } from './snapshotData.ts';
import { NOT_LOADED, type TerrainRead } from './terrainRead.ts';
import type { World } from './world.ts';

const STRENGTH_ROUNDING = 1e-9;

export interface BlockBash {
  outcome: 'resisted' | 'damaged' | 'broken';
  damage: number;
}

/**
 * A material gives to a blow that gets its minimum strength past its resistance. `together`, the blows of a crowd with
 * the striker's own among them, asks that of their sum instead; the cell is still hurt by `blow` alone. `takes` is the
 * damage that breaks the cell under such blows. It scales their harm onto the material's durability, so that the cell
 * keeps one record of damage for every kind of blow.
 */
export const bashBlock = (
  cell: { material: BlockMaterialDef; damage: number },
  blow: Blow,
  together?: readonly Blow[],
  takes = cell.material.durability,
): BlockBash => {
  const { material, damage } = cell;
  if (
    !(
      Number.isFinite(blow.strength) &&
      blow.strength >= 0 &&
      Number.isFinite(damage) &&
      damage >= 0 &&
      damage <= material.durability
    )
  ) {
    throw new Error('Invalid block blow or damage');
  }
  const strength = strengthPast(blow, material.resistance);
  // The breakable flag is the author's contract, so an unbreakable material refuses every blow, not only weak ones.
  if (!material.breakable) {
    return { outcome: 'resisted', damage };
  }
  const asked = together?.reduce((sum, each) => sum + strengthPast(each, material.resistance), 0) ?? strength;
  // A crowd's blows that add up to the minimum on paper must not fall short of it by a rounding error.
  if (strength <= 0 || asked < material.minimumStrength - (together ? STRENGTH_ROUNDING : 0)) {
    return { outcome: 'resisted', damage };
  }
  const result = resolveDestructibleHit(
    damage,
    // The ratio first, so that a blow with no `takes` of its own does exactly its strength.
    { force: strength * (material.durability / takes), continuation: 0 },
    {
      // The minimum is asked above, of the sum where there is one.
      minimumForce: 0,
      breakForce: material.durability,
      forceTaken: material.durability,
    },
  );
  return { outcome: result.outcome, damage: result.damage };
};

/** What stands at a cell the repair owner reads: the block's id and the damage it retains. */
export interface CellDamageState {
  readonly block: string;
  readonly damage: number;
  readonly durability: number;
  /** The damage episode's identity: replacement clears it and fresh damage mints a new one. */
  readonly epoch: number;
}

/**
 * The solid block at `cell` and the share of its material's durability it has left, 1 when undamaged; undefined where
 * no solid block stands. Blocks share the condition bands of pieces and items, so one reading serves every target.
 */
export const cellCondition = (
  world: TerrainRead & Pick<World, 'blockDamage'>,
  registry: Registry,
  cell: Readonly<Vec3>,
): { readonly name: string; readonly condition: number } | undefined => {
  const id = world.getBlock(...cell);
  const block = id === NOT_LOADED ? undefined : registry.blocks[id];
  const material = block?.solid ? registry.blockMaterials.get(block.material) : undefined;
  return block && material
    ? { name: block.name, condition: 1 - (world.blockDamage.get(cell)?.damage ?? 0) / material.durability }
    : undefined;
};

/** The world's say over repairing a damaged terrain cell, bound to one world and registry by the game. */
export interface CellRepair {
  /** The solid block at the cell and the damage it retains, or undefined where no solid block stands there. */
  readonly state: (cell: Readonly<Vec3>) => CellDamageState | undefined;
  /** Why the cell cannot be repaired now, at Start, at each resume and at completion alike; `epoch` pins the damage
   * episode the job is for, so a replacement block's fresh damage is a different target. */
  readonly refusal: (
    cell: Readonly<Vec3>,
    epoch: number,
    block: string | undefined,
    effect: { amount: number; ceiling: number },
  ) => Refusal | undefined;
  /** Applies the repair to the pinned damage episode, up to the condition `ceiling`; false leaves the damage untouched. */
  readonly repair: (cell: Readonly<Vec3>, epoch: number, amount: number, ceiling: number) => boolean;
}

/** Binds the cell-repair owner to a world: the named block must still stand there, damaged, for a job to touch it. */
export const worldCellRepair = (world: TerrainRead & Pick<World, 'blockDamage'>, registry: Registry): CellRepair => {
  const state = (cell: Readonly<Vec3>): CellDamageState | undefined => {
    const id = world.getBlock(...cell);
    const block = id === NOT_LOADED ? undefined : registry.blocks[id];
    const material = block?.solid ? registry.blockMaterials.get(block.material) : undefined;
    const entry = world.blockDamage.get(cell);
    return block && material && entry
      ? { block: block.id, damage: entry.damage, durability: material.durability, epoch: entry.epoch }
      : undefined;
  };
  return {
    state,
    refusal: (cell, epoch, block, { amount, ceiling }) => {
      const at = state(cell);
      if (
        at &&
        at.block === block &&
        at.epoch === epoch &&
        Number.isFinite(amount) &&
        amount > 0 &&
        at.damage > damageAtCondition(ceiling, at.durability)
      ) {
        return;
      }
      return { ...coreRefusal(registry, 'repairTargetGone'), cells: [[...cell]] };
    },
    repair: (cell, epoch, amount, ceiling) => {
      const at = state(cell);
      return (
        at !== undefined && world.blockDamage.repair(cell, epoch, amount, damageAtCondition(ceiling, at.durability))
      );
    },
  };
};

export interface DamageEntry {
  readonly damage: number;
  readonly epoch: number;
}

export interface GeneratedBlockDamage {
  readonly has: (cell: Readonly<Vec3>) => boolean;
  readonly get: (cell: Readonly<Vec3>) => number | undefined;
  readonly cells: () => Iterable<Vec3>;
  readonly ensure: (cell: Readonly<Vec3>) => void;
}

export interface SavedBlockDamage {
  nextEpoch: number;
  entries: { cell: Vec3; damage: number; epoch: number }[];
}

const keyOf = (cell: Readonly<Vec3>): string => cell.join(',');
const validCell = (cell: Readonly<Vec3>): boolean => cell.length === 3 && cell.every(Number.isSafeInteger);
const materialAt = (world: World, registry: Registry, cell: Readonly<Vec3>): BlockMaterialDef | undefined => {
  const [x, y, z] = cell;
  if (!world.getChunk(toChunk(x), toChunk(y), toChunk(z))) {
    return undefined;
  }
  const block = registry.blocks[world.getBlock(x, y, z)];
  return block?.solid ? registry.blockMaterials.get(block.material) : undefined;
};

const savedDamageFits = (
  world: World,
  registry: Registry,
  { cell, damage, epoch }: DamageEntry & { readonly cell: Readonly<Vec3> },
): boolean => {
  if (!(validCell(cell) && Number.isFinite(damage))) {
    return false;
  }
  if (damage === 0) {
    return epoch === 0 && world.getChunk(toChunk(cell[0]), toChunk(cell[1]), toChunk(cell[2])) !== undefined;
  }
  const material = materialAt(world, registry, cell);
  return material !== undefined && damage > 0 && damage <= material.durability;
};

/** World-owned damaged-cell identities. Full damage is retained until destruction is admitted. */
export class BlockDamage {
  private readonly entries = new Map<string, DamageEntry>();
  private nextEpoch = 1;
  private generated?: GeneratedBlockDamage;

  bindGenerated(source: GeneratedBlockDamage): void {
    this.generated = source;
    this.version += 1;
  }
  /** Goes up whenever any cell's damage changes, so a view redraws damage only then. */
  version = 0;

  private readonly world: World;

  constructor(world: World) {
    this.world = world;
  }

  get(cell: Readonly<Vec3>): Readonly<DamageEntry> | undefined {
    const changed = this.entries.get(keyOf(cell));
    if (changed) {
      return changed.damage > 0 ? changed : undefined;
    }
    const damage = this.generated?.get(cell);
    return damage !== undefined && damage > 0 ? { damage, epoch: 0 } : undefined;
  }

  /** Every damaged cell with its damage, in no set order. */
  *damaged(): Generator<readonly [Vec3, Readonly<DamageEntry>]> {
    for (const [key, entry] of this.entries) {
      if (entry.damage > 0) {
        yield [key.split(',').map(Number) as Vec3, entry];
      }
    }
    for (const cell of this.generated?.cells() ?? []) {
      if (!this.entries.has(keyOf(cell))) {
        const entry = this.get(cell);
        if (entry) {
          yield [cell, entry];
        }
      }
    }
  }

  record(terrain: CanonicalTerrain, registry: Registry, cell: Readonly<Vec3>, damage: number): Readonly<DamageEntry> {
    if (terrain.world !== this.world || !validCell(cell)) {
      throw new Error('Invalid block damage world or cell');
    }
    const block = registry.blocks[terrain.getBlock(...cell)];
    const material = block?.solid ? registry.blockMaterials.get(block.material) : undefined;
    if (!(material && Number.isFinite(damage) && damage > 0 && damage <= material.durability)) {
      throw new Error('Invalid block damage');
    }
    const epoch = this.get(cell)?.epoch ?? this.nextEpoch;
    if (epoch === this.nextEpoch && this.nextEpoch >= Number.MAX_SAFE_INTEGER) {
      throw new Error('Block damage epochs exhausted');
    }
    terrain.ensureCell(...cell);
    if (epoch === this.nextEpoch) {
      this.nextEpoch += 1;
    }
    const entry = Object.freeze({ damage, epoch });
    this.entries.set(keyOf(cell), entry);
    this.version += 1;
    this.world.touchColumn(toChunk(cell[0]), toChunk(cell[2]));
    return entry;
  }

  /** Replacement and completed repair end the identity, even when the same block is later rebuilt here. */
  clear(cell: Readonly<Vec3>): void {
    const changed = this.entries.delete(keyOf(cell));
    // An explicit zero suppresses the generated baseline after repair or replacement, including across saves.
    const generated = this.generated?.has(cell) === true;
    if (generated) {
      this.generated!.ensure(cell);
      this.entries.set(keyOf(cell), Object.freeze({ damage: 0, epoch: 0 }));
    }
    if (changed || generated) {
      this.version += 1;
      this.world.touchColumn(toChunk(cell[0]), toChunk(cell[2]));
    }
  }

  /** Mending reduces retained damage without a new identity; a fully mended cell ends the identity, as replacement
   * does. `epoch` pins which damage episode may be mended, so a replacement block's fresh damage refuses. `floor` is
   * the damage the repair's condition ceiling leaves; mending stops there. */
  repair(cell: Readonly<Vec3>, epoch: number, amount: number, floor = 0): boolean {
    const entry = this.get(cell);
    if (
      !(validCell(cell) && entry && entry.epoch === epoch && Number.isFinite(amount) && amount > 0) ||
      entry.damage <= floor
    ) {
      return false;
    }
    const remaining = Math.max(floor, entry.damage - amount);
    if (remaining === 0) {
      this.clear(cell);
      return true;
    }
    this.generated?.ensure(cell);
    this.entries.set(keyOf(cell), Object.freeze({ damage: remaining, epoch: entry.epoch }));
    this.version += 1;
    this.world.touchColumn(toChunk(cell[0]), toChunk(cell[2]));
    return true;
  }

  snapshotState(): Readonly<SavedBlockDamage> {
    const entries = [...this.entries].map(([key, entry]) => ({ cell: key.split(',').map(Number) as Vec3, ...entry }));
    entries.sort((a, b) => a.cell[1] - b.cell[1] || a.cell[0] - b.cell[0] || a.cell[2] - b.cell[2]);
    return freezeSnapshot({ nextEpoch: this.nextEpoch, entries });
  }

  /** Restore columns first so overrides can be checked against retained blocks. */
  restoreState(
    state: Readonly<SavedBlockDamage>,
    registry: Registry,
    report: (issue: string) => void = warnRestoreIssue,
  ): string[] {
    if (this.entries.size > 0 || this.nextEpoch !== 1) {
      throw new Error('Cannot restore over block damage');
    }
    const issues: string[] = [];
    if (!Number.isSafeInteger(state.nextEpoch) || state.nextEpoch < 1) {
      throw new Error('Invalid next block damage epoch');
    }
    const epochs = new Set<number>();
    for (const { cell, damage, epoch } of state.entries) {
      const key = keyOf(cell);
      if (
        !(savedDamageFits(this.world, registry, { cell, damage, epoch }) && Number.isSafeInteger(epoch)) ||
        epoch < 0 ||
        epoch >= state.nextEpoch ||
        (epoch > 0 && epochs.has(epoch)) ||
        this.entries.has(key)
      ) {
        issues.push(`Dropped invalid block damage at ${key}`);
        continue;
      }
      this.entries.set(key, Object.freeze({ damage, epoch }));
      this.version += 1;
      if (epoch > 0) {
        epochs.add(epoch);
      }
      this.world.touchColumn(toChunk(cell[0]), toChunk(cell[2]));
    }
    this.nextEpoch = state.nextEpoch;
    for (const issue of issues) {
      report(issue);
    }
    return issues;
  }
}
