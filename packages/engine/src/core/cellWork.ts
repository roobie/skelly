// A job on one terrain cell keeps one saved form for every effect it can have: the target says which.

import type { Vec3 } from './coords.ts';
import type { DisassemblyOutput } from './disassembly.ts';

/** What a review reads of a cell, which Start must find unchanged. */
export type CellWorkReview = Readonly<{ kind: 'rubble'; block: string; epoch: number }>;

/** The cell a job works on, with the episode of its terrain that the job is pinned to. */
export interface CellWorkTarget {
  kind: 'rubble';
  cell: Vec3;
  block: string;
  epoch: number;
}

export interface CellDisassemblyPlan {
  kind: 'cellDisassembly';
  target: CellWorkTarget;
  outputs: DisassemblyOutput[];
  timeGameMinutes: number;
}

export const copyCellWorkTarget = (target: CellWorkTarget): CellWorkTarget => ({
  ...target,
  cell: [...target.cell] as Vec3,
});
