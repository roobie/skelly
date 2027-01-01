// Digging a deposit as one job: what the block's content pays and asks, and what a job asks of the world. See
// `packages/deadvox/docs/digging.md`.

import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { Refusal } from './coreText.ts';
import type { DisassemblyOutput } from './disassembly.ts';

export interface DigWork {
  readonly outputs: DisassemblyOutput[];
  readonly timeGameMinutes: number;
}

/** What content asks to dig this block, and pays for it. */
export const digWork = (registry: Registry, block: string): DigWork | undefined => {
  const dig = registry.blocks[registry.blockIds.get(block) ?? -1]?.dig;
  return (
    dig && {
      outputs: dig.outputs.map(({ item, count }) => ({ item, count })),
      timeGameMinutes: dig.timeGameMinutes,
    }
  );
};

/** What of the world a dig job asks. Nothing here changes it but `dig`. */
export interface Digging {
  /** The block at `cell` if it declares digging; says nothing of whether this one may be dug. */
  readonly depositAt: (cell: Readonly<Vec3>) => string | undefined;
  /** The deposit at `cell`, if it is still the ground the world made there. */
  readonly identify: (cell: Readonly<Vec3>) => { readonly block: string } | Refusal;
  /** Why the deposit could not be dug for these outputs now; it changes nothing. */
  readonly obstruction: (cell: Readonly<Vec3>, outputs: readonly DisassemblyOutput[]) => Refusal | undefined;
  /** Digs the cell and lays its outputs in it, or changes nothing and says why. */
  readonly dig: (cell: Readonly<Vec3>, outputs: readonly DisassemblyOutput[]) => Refusal | undefined;
}
