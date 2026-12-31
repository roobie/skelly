// Where an aim meets liquid that a vessel can be filled from: a second question of the same ray as the interaction pick,
// which liquid does not stop.

import type { Vec3 } from './coords.ts';
import { raycast } from './raycast.ts';
import type { BlockDef } from './schema.ts';
import { type BlockRead, NOT_LOADED } from './terrainRead.ts';

/** A contact on the top of a collectible liquid cell, as plain data a held job can pin. */
export interface LiquidSurfaceHit {
  readonly cell: Vec3;
  /** The id of the block in `cell`. */
  readonly block: string;
  readonly liquid: string;
  /** Where the aim met the surface, in blocks. */
  readonly point: Vec3;
}

export interface LiquidSurfaceView {
  /** The eye, in blocks. */
  readonly origin: Vec3;
  /** The use reach, in blocks. */
  readonly maxDistance: number;
  readonly blocks: readonly BlockDef[];
  /** The live block of a cell, edits included. */
  readonly blockAt: (x: number, y: number, z: number) => BlockRead;
  /**
   * How far along a unit direction the first thing stands that the player can't reach through: solid or opaque terrain,
   * a piece of furniture, a vehicle part, or an item or body that the ordinary pick would take. Liquid itself is not one.
   */
  readonly obstructionAlong: (origin: Vec3, direction: Vec3, maxDistance: number) => number | undefined;
}

export type LiquidSurfaceLoss = 'not-loaded' | 'gone' | 'out-of-reach' | 'hidden';

/** Distances this close are a tie: a contact on a cell's edge is met by its neighbours at the same distance. */
const TIE = 1e-9;

const mediumAlong = ({ origin, blocks, blockAt }: LiquidSurfaceView, direction: Vec3, length: number) =>
  raycast(origin, direction, length, (x, y, z) => {
    const id = blockAt(x, y, z);
    return id === NOT_LOADED || blocks[id]?.liquid !== undefined;
  });

/** The pinned facts of a cell whose liquid can be taken from above; only air leaves its top exposed. */
const exposedLiquid = (
  { blocks, blockAt }: LiquidSurfaceView,
  [x, y, z]: Vec3,
): Pick<LiquidSurfaceHit, 'block' | 'liquid'> | LiquidSurfaceLoss => {
  const id = blockAt(x, y, z);
  const above = blockAt(x, y + 1, z);
  if (id === NOT_LOADED || above === NOT_LOADED) {
    return 'not-loaded';
  }
  const def = blocks[id];
  return def?.collectsLiquid !== undefined && above === 0 ? { block: def.id, liquid: def.collectsLiquid } : 'gone';
};

const obstructed = (view: LiquidSurfaceView, direction: Vec3, distance: number): boolean => {
  const at = view.obstructionAlong(view.origin, direction, view.maxDistance);
  return at !== undefined && at <= distance + TIE;
};

/** A surface is dipped into only from above it, not level with it. */
const above = (origin: Vec3, top: number): boolean => origin[1] > top;

/** The collectible surface the aim meets first, if nothing stands in front of it. */
export const pickLiquidSurface = (aim: Vec3, view: LiquidSurfaceView): LiquidSurfaceHit | undefined => {
  const magnitude = Math.hypot(...aim);
  if (magnitude === 0) {
    return undefined;
  }
  const direction = aim.map((value) => value / magnitude) as Vec3;
  const hit = mediumAlong(view, direction, view.maxDistance);
  // Entered through its top: an eye inside a medium, or an aim at its side, is not dipping into it.
  if (!(hit && direction[1] < 0 && hit.normal[1] === 1 && above(view.origin, hit.block[1] + 1))) {
    return undefined;
  }
  const source = exposedLiquid(view, hit.block);
  if (typeof source === 'string' || obstructed(view, direction, hit.distance)) {
    return undefined;
  }
  const point = view.origin.map((value, axis) => value + direction[axis]! * hit.distance) as Vec3;
  point[1] = hit.block[1] + 1;
  return { cell: hit.block, ...source, point };
};

/** Why a pinned surface can't be taken from now, from the view's eye; it never moves on to another cell. */
export const liquidSurfaceLoss = (
  surface: LiquidSurfaceHit,
  view: LiquidSurfaceView,
): LiquidSurfaceLoss | undefined => {
  const { origin, maxDistance } = view;
  const toward = surface.point.map((value, axis) => value - origin[axis]!) as Vec3;
  const distance = Math.hypot(...toward);
  if (distance > maxDistance + TIE) {
    return 'out-of-reach';
  }
  const source = exposedLiquid(view, surface.cell);
  if (typeof source === 'string') {
    return source;
  }
  if (source.block !== surface.block || source.liquid !== surface.liquid) {
    return 'gone';
  }
  if (!above(origin, surface.point[1])) {
    return 'hidden';
  }
  const direction = toward.map((value) => value / distance) as Vec3;
  const medium = mediumAlong(view, direction, distance);
  if (medium && medium.distance < distance - TIE) {
    return view.blockAt(...medium.block) === NOT_LOADED ? 'not-loaded' : 'hidden';
  }
  return obstructed(view, direction, distance) ? 'hidden' : undefined;
};
