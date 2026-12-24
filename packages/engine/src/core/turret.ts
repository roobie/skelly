// Turrets (`packages/engine/src/core/schema/furniture.ts`, `TurretSchema`): choose, turn, lock, fire, and hold fire
// for the player. No random numbers, and pieces and enemies are taken in id order, so a run repeats.
// A turret looks and fires along lines from its pivot, a cell the content check keeps clear; the lens is only the
// point on that line where the beam is drawn and heard from, so it can neither stand past a wall nor bend the aim.

import { rayBoxEntry } from './actorRegions.ts';
import type { SightLook, SightMemory } from './actorSystem.ts';
import type { BlockEntities, BlockEntity } from './blockEntities.ts';
import type { Vec3 } from './coords.ts';
import type { EntityId } from './entities.ts';
import { bodyCentre } from './explosive.ts';
import { type Rotation, rotatedPoint, rotationOf } from './orientation.ts';
import type { Body } from './physics.ts';
import type { FurnitureDef } from './schema.ts';

type TurretDef = NonNullable<FurnitureDef['turret']>;

/** A head that is not at rest, saved on its piece. Angles are radians from the piece's front, turns toward its right. */
export interface TurretState {
  yaw: number;
  pitch: number;
  target?: EntityId | undefined;
  /** Sim seconds the head has been on the target. */
  lock: number;
  /** Sim seconds until it may fire again. */
  wait: number;
}

export interface TurretContacts {
  /** The simulation's clock at the end of this step. */
  nowSimSeconds: number;
  blockSize: number;
  player: Body;
  /** Whether the ground a piece stands on is ready; a turret on any other does nothing. */
  ready: (piece: BlockEntity) => boolean;
  powered: (piece: BlockEntity) => boolean;
  /** Standing enemies' bodies. */
  enemies: () => Iterable<readonly [EntityId, Body]>;
  /** A standing enemy's body; none for one that is down or gone. */
  enemy: (id: EntityId) => Body | undefined;
  /** The point where a beam from `from` meets an enemy, among those admitted; none when it is hidden. */
  sight: (from: Vec3, id: EntityId, look: Required<SightLook>) => Vec3 | undefined;
  /**
   * Fires along a unit direction by the same rule as `sight`; returns how far the beam went before it struck, none
   * when it struck nothing.
   */
  fire: (shot: {
    from: Vec3;
    direction: Vec3;
    rangeBlocks: number;
    damage: number;
    kind: string;
  }) => number | undefined;
}

/** One shot of this step, in blocks, for sound and picture. */
export interface TurretShot {
  readonly entityUid: number;
  readonly from: Vec3;
  readonly to: Vec3;
  readonly beam: TurretDef['beam'];
}

const LOOKS_PER_SIM_SECOND = 4;
const DEGREES = Math.PI / 180;
/** Slack for sums of step lengths that should reach a whole number of steps exactly. */
const EPSILON = 1e-9;
/** How far past the point aimed at the beam may go, so that rounding never stops it short of that point. */
const REACH_SLACK_BLOCKS = 1e-6;

/** A turret as it stands for one step. */
interface Mount {
  readonly uid: number;
  readonly def: TurretDef;
  readonly pivot: Vec3;
  readonly rotation: Rotation;
  readonly memory: SightMemory;
}

/** A target the head can fire on now: the line from the pivot and the head's angles along it. */
interface Aim {
  readonly id: EntityId;
  readonly direction: Vec3;
  readonly distance: number;
  readonly yaw: number;
  readonly pitch: number;
}

/** A standing enemy as every turret of one step sees it. */
interface Enemy {
  readonly id: EntityId;
  readonly centre: Vec3;
}

const between = (from: Readonly<Vec3>, to: Readonly<Vec3>): { direction: Vec3; distance: number } => {
  const distance = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  const scale = 1 / (distance || 1);
  return {
    direction: [(to[0] - from[0]) * scale, (to[1] - from[1]) * scale, (to[2] - from[2]) * scale],
    distance,
  };
};

const along = (axis: readonly number[], [x, y, z]: Vec3): number => axis[0]! * x + axis[1]! * y + axis[2]! * z;

/** A world direction's turn and elevation in the piece's own axes, whose front is -z. */
const anglesOf = (rotation: Rotation, direction: Vec3): { yaw: number; pitch: number } => {
  const x = along(rotation[0]!, direction);
  const y = along(rotation[1]!, direction);
  const z = along(rotation[2]!, direction);
  return { yaw: Math.atan2(x, -z), pitch: Math.atan2(y, Math.hypot(x, z)) };
};

const inWedge = ({ widthDegrees, downDegrees, upDegrees }: TurretDef['wedge'], yaw: number, pitch: number): boolean =>
  Math.abs(yaw) <= (widthDegrees / 2) * DEGREES + EPSILON &&
  pitch >= -downDegrees * DEGREES - EPSILON &&
  pitch <= upDegrees * DEGREES + EPSILON;

const playerInLine = (player: Body, clearance: number, from: Vec3, { direction, distance }: Aim): boolean => {
  const centre = bodyCentre(player);
  const entry = rayBoxEntry(from.map((value, axis) => value - centre[axis]!) as Vec3, direction, [
    player.halfWidth + clearance,
    player.height / 2 + clearance,
    (player.halfDepth ?? player.halfWidth) + clearance,
  ]);
  return entry !== undefined && entry <= distance;
};

/** A point's squared distance from the pivot in blocks, or none when the head's range or wedge leaves it out. */
const covered = ({ def, pivot, rotation }: Mount, point: Vec3, blockSize: number): number | undefined => {
  const toward: Vec3 = [point[0] - pivot[0], point[1] - pivot[1], point[2] - pivot[2]];
  const squared = toward[0] * toward[0] + toward[1] * toward[1] + toward[2] * toward[2];
  if (squared > (def.rangeMetres / blockSize) ** 2) {
    return undefined;
  }
  // The angles of a direction do not depend on its length.
  const { yaw, pitch } = anglesOf(rotation, toward);
  return inWedge(def.wedge, yaw, pitch) ? squared : undefined;
};

/** The aim at a covered enemy, or none while no covered point of it shows or the player is in the line. */
const aimAt = (mount: Mount, id: EntityId, contacts: TurretContacts): Aim | undefined => {
  const { def, pivot, rotation, memory } = mount;
  const admits = (met: Vec3): boolean => covered(mount, met, contacts.blockSize) !== undefined;
  const point = contacts.sight(pivot, id, { admits, memory });
  if (!point) {
    return undefined;
  }
  const line = between(pivot, point);
  const aim = { id, ...line, ...anglesOf(rotation, line.direction) };
  return playerInLine(contacts.player, def.holdFireClearanceMetres / contacts.blockSize, pivot, aim) ? undefined : aim;
};

/** The aim at the target a turret already holds. */
const aimAtHeld = (mount: Mount, id: EntityId, contacts: TurretContacts): Aim | undefined => {
  const body = contacts.enemy(id);
  return body && covered(mount, bodyCentre(body), contacts.blockSize) !== undefined
    ? aimAt(mount, id, contacts)
    : undefined;
};

/** The nearest enemy it can fire on, equal distances settled by the lower id. */
const choose = (mount: Mount, contacts: TurretContacts, enemies: readonly Enemy[]): Aim | undefined => {
  const nearestFirst: { id: EntityId; squared: number }[] = [];
  for (const { id, centre } of enemies) {
    const squared = covered(mount, centre, contacts.blockSize);
    if (squared !== undefined) {
      nearestFirst.push({ id, squared });
    }
  }
  nearestFirst.sort((a, b) => a.squared - b.squared || a.id - b.id);
  for (const { id } of nearestFirst) {
    const aim = aimAt(mount, id, contacts);
    if (aim) {
      return aim;
    }
  }
  return undefined;
};

/** Turns the head toward the angles by at most `step`; returns whether it got there. */
const turn = (state: TurretState, toward: { yaw: number; pitch: number }, width: number, step: number): boolean => {
  // Only a head that sees all round may take the short way past its back.
  const swing = toward.yaw - state.yaw;
  const yaw = width >= 360 ? Math.atan2(Math.sin(swing), Math.cos(swing)) : swing;
  const pitch = toward.pitch - state.pitch;
  const reached = Math.abs(yaw) <= step + EPSILON && Math.abs(pitch) <= step + EPSILON;
  state.yaw = Math.abs(yaw) <= step ? toward.yaw : state.yaw + Math.sign(yaw) * step;
  state.pitch = Math.abs(pitch) <= step ? toward.pitch : state.pitch + Math.sign(pitch) * step;
  return reached;
};

/** Whether this step is one on which this turret looks for a target; turrets take their turns by id. */
const looks = (uid: number, time: number, dt: number): boolean =>
  (Math.round(time / dt) + uid) % Math.max(1, Math.round(1 / (dt * LOOKS_PER_SIM_SECOND))) === 0;

/** The aim for this step: at the held target while it can still be fired on, else at one found on a look. */
const track = (
  mount: Mount,
  state: TurretState,
  { contacts, dt, enemies }: { contacts: TurretContacts; dt: number; enemies: () => readonly Enemy[] },
): Aim | undefined => {
  const held = state.target === undefined ? undefined : aimAtHeld(mount, state.target, contacts);
  if (held) {
    return held;
  }
  state.target = undefined;
  state.lock = 0;
  const found = looks(mount.uid, contacts.nowSimSeconds, dt) ? choose(mount, contacts, enemies()) : undefined;
  state.target = found?.id;
  return found;
};

export class Turrets {
  private readonly entities: Pick<BlockEntities, 'turretPieces' | 'defOf'>;

  /** What hid each actor from each turret, gone with the turret's piece. */
  private readonly memories = new WeakMap<BlockEntity, SightMemory>();

  constructor(entities: Pick<BlockEntities, 'turretPieces' | 'defOf'>) {
    this.entities = entities;
  }

  step(dt: number, contacts: TurretContacts): TurretShot[] {
    let standing: readonly Enemy[] | undefined;
    // Listed once for every turret, and only on a step on which one of them looks.
    const enemies = (): readonly Enemy[] => {
      standing ??= Array.from(contacts.enemies(), ([id, body]) => ({ id, centre: bodyCentre(body) }));
      return standing;
    };
    const shots: TurretShot[] = [];
    for (const piece of this.entities.turretPieces().sort((a, b) => a.uid - b.uid)) {
      const shot = contacts.ready(piece) ? this.stepPiece(piece, { contacts, dt, enemies }) : undefined;
      if (shot) {
        shots.push(shot);
      }
    }
    return shots;
  }

  private memoryOf(piece: BlockEntity): SightMemory {
    const memory: SightMemory = this.memories.get(piece) ?? new WeakMap();
    this.memories.set(piece, memory);
    return memory;
  }

  private stepPiece(
    piece: BlockEntity,
    step: { contacts: TurretContacts; dt: number; enemies: () => readonly Enemy[] },
  ): TurretShot | undefined {
    const { contacts, dt } = step;
    const furniture = this.entities.defOf(piece);
    const def = furniture.turret!;
    const state = piece.turret ?? { yaw: 0, pitch: 0, lock: 0, wait: 0 };
    state.wait = state.wait - dt > EPSILON ? state.wait - dt : 0;
    const rotation = rotationOf(piece);
    const pivot = rotatedPoint(def.pivot, furniture.size, rotation).map(
      (value, axis) => value + piece.pos[axis]!,
    ) as Vec3;
    let aim: Aim | undefined;
    if (contacts.powered(piece)) {
      aim = track({ uid: piece.uid, def, pivot, rotation, memory: this.memoryOf(piece) }, state, step);
    } else {
      state.target = undefined;
      state.lock = 0;
    }
    const onTarget = turn(
      state,
      aim ?? { yaw: 0, pitch: 0 },
      def.wedge.widthDegrees,
      def.turnDegreesPerSimSecond * DEGREES * dt,
    );
    let shot: TurretShot | undefined;
    if (aim && onTarget) {
      state.lock = Math.min(def.lockSimSeconds, state.lock + dt);
      if (state.lock >= def.lockSimSeconds - EPSILON && state.wait === 0) {
        state.wait = def.intervalSimSeconds;
        shot = this.shoot({ uid: piece.uid, def, pivot }, aim, contacts);
      }
    }
    const atRest = state.target === undefined && state.yaw === 0 && state.pitch === 0 && state.wait === 0;
    if (atRest) {
      piece.turret = undefined;
    } else {
      // A save holds no key without a value.
      const { target, ...head } = state;
      piece.turret = target === undefined ? head : state;
    }
    return shot;
  }

  private shoot(
    { uid, def: { beam, lensBlocks }, pivot }: Pick<Mount, 'uid' | 'def' | 'pivot'>,
    aim: Aim,
    contacts: TurretContacts,
  ): TurretShot {
    const { direction, distance } = aim;
    // The beam ends at what was aimed at, so whoever stands behind it is safe.
    const struck = contacts.fire({
      from: pivot,
      direction,
      rangeBlocks: distance + REACH_SLACK_BLOCKS,
      damage: beam.damage,
      kind: beam.kind,
    });
    const end = struck ?? distance;
    const at = (blocks: number): Vec3 => pivot.map((value, axis) => value + direction[axis]! * blocks) as Vec3;
    return { entityUid: uid, from: at(Math.min(lensBlocks, end)), to: at(end), beam };
  }
}
