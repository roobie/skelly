// A job on one terrain cell keeps one saved form for every effect it can have: the target says which.
// See `packages/deadvox/docs/tree-felling.md`.

import type { Vec3 } from './coords.ts';
import type { DisassemblyOutput } from './disassembly.ts';
import type { TreeShape } from './treeShapes.ts';

/** A handheld a job was started with: the quality and level content asked of it, and which item gave them. */
export interface PinnedTool {
  quality: string;
  level: number;
  uid: number;
}

/** What a review reads of a cell, which Start must find unchanged. */
export type CellWorkReview =
  | Readonly<{ kind: 'rubble'; block: string; epoch: number }>
  | Readonly<{ kind: 'fell'; block: string; epoch: number; origin: Readonly<Vec3>; shape: TreeShape }>
  | Readonly<{ kind: 'dig'; block: string; epoch: number }>;

interface TargetCell {
  cell: Vec3;
  block: string;
  /** The episode of the cell's terrain that the job is pinned to. */
  epoch: number;
}

export interface RubbleTarget extends TargetCell {
  kind: 'rubble';
}

/** A standing tree, named by the placement that stamped it, worked from one cell of its trunk. */
export interface FellTarget extends TargetCell {
  kind: 'fell';
  origin: Vec3;
  shape: TreeShape;
  tools: PinnedTool[];
}

/** A deposit of ground, as the world made it. */
export interface DigTarget extends TargetCell {
  kind: 'dig';
}

export type CellWorkTarget = RubbleTarget | FellTarget | DigTarget;

export interface CellDisassemblyPlan {
  kind: 'cellDisassembly';
  target: CellWorkTarget;
  outputs: DisassemblyOutput[];
  timeGameMinutes: number;
}

export const copyCellWorkTarget = (target: CellWorkTarget): CellWorkTarget =>
  target.kind === 'fell'
    ? {
        ...target,
        cell: [...target.cell] as Vec3,
        origin: [...target.origin] as Vec3,
        tools: target.tools.map((tool) => ({ ...tool })),
      }
    : { ...target, cell: [...target.cell] as Vec3 };
