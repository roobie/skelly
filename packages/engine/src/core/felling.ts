// Felling a standing tree as one job: what the trunk's content asks and pays, which handhelds serve it, and what a
// job asks of the world. See `packages/deadvox/docs/tree-felling.md`.

import type { FellTarget, PinnedTool } from './cellWork.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { coreRefusal, type Refusal } from './coreText.ts';
import { indexCraftReach } from './crafting.ts';
import type { DisassemblyOutput } from './disassembly.ts';
import type { ReachSnapshot } from './reach.ts';
import type { StandingTree } from './treeHarvest.ts';
import type { TreeShape } from './treeShapes.ts';

export interface FellQuality {
  readonly quality: string;
  readonly level: number;
}

export interface FellWork {
  /** Every one is needed; none means bare hands. */
  readonly qualities: readonly FellQuality[];
  readonly outputs: DisassemblyOutput[];
  readonly timeGameMinutes: number;
}

/** What content asks to fell a tree of this shape from this trunk block, and pays for it. */
export const fellWork = (registry: Registry, block: string, shape: TreeShape): FellWork | undefined => {
  const fell = registry.blocks[registry.blockIds.get(block) ?? -1]?.fell;
  const work = fell?.shapes[shape];
  return (
    fell &&
    work && {
      qualities: Object.entries(fell.qualities).map(([quality, level]) => ({ quality, level })),
      outputs: work.outputs.map(({ item, count }) => ({ item, count })),
      timeGameMinutes: work.timeGameMinutes,
    }
  );
};

/** The handhelds in reach giving a quality at a level, the least able first so a better one stays free. */
const providers = (index: ReturnType<typeof indexCraftReach>, { quality, level }: FellQuality) =>
  (index.qualities.get(quality) ?? [])
    .filter((provider) => provider.level >= level)
    .sort((a, b) => a.level - b.level || a.entry.item.uid - b.entry.item.uid);

const toolRefusal = (registry: Registry, key: 'fellNeedsTool' | 'fellToolUnusable', quality: string): Refusal =>
  coreRefusal(registry, key, { tool: registry.toolQualities.get(quality)!.name });

/** What a review shows of each quality a job asks: the most any handheld in reach gives. */
export const fellQualityLevels = (
  registry: Registry,
  qualities: readonly FellQuality[],
  snapshot: ReachSnapshot,
): { name: string; required: number; available: number }[] => {
  const index = indexCraftReach(snapshot);
  return qualities.map(({ quality, level }) => ({
    name: registry.toolQualities.get(quality)!.name,
    required: level,
    available: Math.max(0, ...(index.qualities.get(quality) ?? []).map((provider) => provider.level)),
  }));
};

/** The tools a job starts with, or the first quality nothing in reach gives. */
export const pinTools = (
  registry: Registry,
  qualities: readonly FellQuality[],
  snapshot: ReachSnapshot,
): PinnedTool[] | Refusal => {
  const index = indexCraftReach(snapshot);
  const tools: PinnedTool[] = [];
  for (const asked of qualities) {
    const [best] = providers(index, asked);
    if (!best) {
      return toolRefusal(registry, 'fellNeedsTool', asked.quality);
    }
    tools.push({ ...asked, uid: best.entry.item.uid });
  }
  return tools;
};

/** Why a job's own tools no longer serve it: another one in reach does not stand in. */
export const pinnedToolRefusal = (
  registry: Registry,
  tools: readonly PinnedTool[],
  snapshot: ReachSnapshot,
): Refusal | undefined => {
  const index = indexCraftReach(snapshot);
  const lost = tools.find((tool) => !providers(index, tool).some(({ entry }) => entry.item.uid === tool.uid));
  return lost && toolRefusal(registry, 'fellToolUnusable', lost.quality);
};

/** What of the world a fell job asks. Nothing here changes it but `fell`. */
export interface Felling {
  /** The block at `cell` if it declares felling; says nothing of whether a tree stands there. */
  readonly trunkAt: (cell: Readonly<Vec3>) => string | undefined;
  /** The intact tree whose trunk is at `cell`, and the block standing there. */
  readonly identify: (cell: Readonly<Vec3>) => { readonly tree: StandingTree; readonly block: string } | Refusal;
  /** The target's tree as it stands now. */
  readonly standing: (target: FellTarget) => StandingTree | Refusal;
  /** Why the target's tree stands no longer; read again only after the world changed. */
  readonly stillStanding: (target: FellTarget) => Refusal | undefined;
  /** Why the tree could not come down for these outputs now. Dear for a large tree: never ask it every frame. */
  readonly obstruction: (tree: StandingTree, outputs: readonly DisassemblyOutput[]) => Refusal | undefined;
  /** Takes the tree down and lays its outputs at the foot of the trunk, or changes nothing and says why. */
  readonly fell: (tree: StandingTree, outputs: readonly DisassemblyOutput[]) => Refusal | undefined;
}
