import type { Actor } from './actorState.ts';
import type { EntitySpec } from './blockEntities.ts';
import { claimed } from './capabilities.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { FUSED_MASS_FIGURE_SEED } from './fusedMassFigure.ts';
import { type Item, type ItemState, restoreItem, snapshotItem } from './items.ts';
import type { WornItems } from './itemTree.ts';
import type { Body } from './physics.ts';
import { humanProneSearchBody } from './proneBody.ts';
import { humanBodyDimensions } from './spawnClearance.ts';
import { validateWornState } from './wornState.ts';

export type DeadBodyLook = { actor: string; figureSeed: number } | { figure: string; type: string };
export interface DeadBody {
  readonly id: number;
  /** The body budget brings it forward; see `Inventory.enforceBodyBudget`. */
  rotAtSimTimestamp: number;
  readonly look: DeadBodyLook;
  readonly body: Body;
  readonly facing: Vec3;
  readonly wounds: Record<string, number>;
  readonly severed: string[];
  readonly carved: number[];
  readonly worn: WornItems<Item>;
  readonly carry: Item[];
  searched: boolean;
  /** Only the first presentation transition uses this; it is not saved. */
  sourceActorId?: number;
}
export interface DeadBodyState {
  id: number;
  rotAtSimTimestamp: number;
  look: DeadBodyLook;
  pos: Vec3;
  facing: Vec3;
  wounds: Record<string, number>;
  severed: string[];
  carved: number[];
  worn: WornItems<ItemState>;
  carry: ItemState[];
  searched: boolean;
}
export const snapshotDeadBody = (record: DeadBody, foodAt?: number): DeadBodyState => ({
  id: record.id,
  rotAtSimTimestamp: record.rotAtSimTimestamp,
  look: { ...record.look },
  pos: [...record.body.pos],
  facing: [...record.facing],
  wounds: { ...record.wounds },
  severed: [...record.severed],
  carved: [...record.carved],
  searched: record.searched,
  worn: Object.fromEntries(Object.entries(record.worn).map(([slot, item]) => [slot, snapshotItem(item!, foodAt)])),
  carry: record.carry.map((item) => snapshotItem(item, foodAt)),
});
export const restoreDeadBody = (registry: Registry, state: DeadBodyState): DeadBody => {
  if (
    !Number.isSafeInteger(state.id) ||
    state.id < 1 ||
    !Number.isFinite(state.rotAtSimTimestamp) ||
    state.rotAtSimTimestamp < 0 ||
    !state.pos.every(Number.isFinite) ||
    !state.facing.every(Number.isFinite)
  ) {
    throw new Error('Invalid dead body placement');
  }
  if ('actor' in state.look) {
    const type = registry.actors.get(state.look.actor);
    if (
      !type ||
      (type.model === 'fused-mass'
        ? state.look.figureSeed !== FUSED_MASS_FIGURE_SEED
        : !type.figureSeeds?.includes(state.look.figureSeed))
    ) {
      throw new Error('Invalid dead body appearance');
    }
    if (Object.keys(state.worn).length > 0 && type.model !== 'humanoid') {
      throw new Error('Invalid dead body wear');
    }
  } else if (
    !registry.figures.has(state.look.figure) ||
    registry.furniture.get(state.look.type)?.corpse?.figure !== state.look.figure
  ) {
    throw new Error('Invalid dead human figure');
  }
  validateWornState(registry, state.worn);
  return {
    ...state,
    look: { ...state.look },
    body: { pos: [...state.pos], vel: [0, 0, 0], ...humanBodyDimensions(1), onGround: false },
    facing: [...state.facing],
    wounds: { ...state.wounds },
    severed: [...state.severed],
    carved: [...state.carved],
    worn: Object.fromEntries(Object.entries(state.worn).map(([slot, item]) => [slot, restoreItem(registry, item!)])),
    carry: state.carry.map((item) => restoreItem(registry, item)),
  };
};

export const deadActor = (id: number, actorId: number, actor: Actor, rotAtSimTimestamp: number): DeadBody => {
  const record: DeadBody = {
    id,
    rotAtSimTimestamp,
    sourceActorId: actorId,
    look: { actor: actor.type.id, figureSeed: actor.figureSeed },
    body: { ...actor.body, pos: [...actor.body.pos], vel: [0, actor.body.vel[1], 0] },
    facing: [...actor.facing],
    wounds: { ...actor.regions },
    severed: [...actor.severed],
    carved: [...actor.carved],
    worn: { ...actor.worn },
    carry: [...actor.carry],
    searched: actor.searched === true,
  };
  for (const slot of Object.keys(actor.worn)) {
    delete actor.worn[slot];
  }
  actor.carry.splice(0);
  return record;
};

/** An authored corpse seeds its body centred on its piece's footprint, at the piece's feet, and leaves no piece. */
export const authoredBodyPos = ({ pos, size }: Pick<EntitySpec, 'pos' | 'size'>): Vec3 => [
  pos[0] + size[0] / 2,
  pos[1],
  pos[2] + size[2] / 2,
];

/** The box a human figure's body is searched in, wherever it settled within its drift. */
export const humanBodySearchBox = (registry: Registry, figure: string, pos: Vec3, blockSize: number): Body =>
  humanProneSearchBody(
    { figure: registry.figures.get(figure)!, models: registry.models },
    pos,
    blockSize,
    claimed(registry.inventory, 'player')!.deadBodies.driftMetres,
  );
