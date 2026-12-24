// Turrets (`packages/engine/src/core/schema/furniture.ts`, `TurretSchema`): choose, turn, lock, fire, and hold fire
// for the player. No random numbers, and pieces and enemies are taken in id order, so a run repeats.

import { rayBoxEntry } from './actorRegions.ts';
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
  powered: (piece: BlockEntity) => boolean;
  /** Standing enemies' bodies. */
  enemies: () => Iterable<readonly [EntityId, Body]>;
  /** A standing enemy's body; none for one that is down or gone. */
  enemy: (id: EntityId) => Body | undefined;
  /** The point of an enemy a beam from `from` can reach; none when it is hidden. */
  sight: (from: Vec3, id: EntityId) => Vec3 | undefined;
  /** Fires along a unit direction; returns how far the beam went before it struck, none when it struck nothing. */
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

/** A turret as it stands for one step. */
interface Mount {
  readonly uid: number;
  readonly def: TurretDef;
  readonly pivot: Vec3;
  readonly rotation: Rotation;
}

/** A target the head can fire on now: the beam's ends and the head's angles toward it. */
interface Aim {
  readonly id: EntityId;
  readonly from: Vec3;
  readonly direction: Vec3;
  readonly distance: number;
  readonly yaw: number;
  readonly pitch: number;
}

const distanceBetween = (from: Readonly<Vec3>, to: Readonly<Vec3>): number =>
  Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);

const between = (from: Readonly<Vec3>, to: Readonly<Vec3>): { direction: Vec3; distance: number } => {
  const distance = distanceBetween(from, to);
  const scale = 1 / (distance || 1);
  return {
    direction: [(to[0] - from[0]) * scale, (to[1] - from[1]) * scale, (to[2] - from[2]) * scale],
    distance,
  };
};

const along = (axis: readonly number[], [x, y, z]: Vec3): number => axis[0]! * x + axis[1]! * y + axis[2]! * z;

/** A world direction's turn and elevation in the piece's own axes, whose front is -z. */
const anglesOf = ({ rotation }: Mount, direction: Vec3): { yaw: number; pitch: number } => {
  const x = along(rotation[0]!, direction);
  const y = along(rotation[1]!, direction);
  const z = along(rotation[2]!, direction);
  return { yaw: Math.atan2(x, -z), pitch: Math.atan2(y, Math.hypot(x, z)) };
};

const inWedge = ({ widthDegrees, downDegrees, upDegrees }: TurretDef['wedge'], yaw: number, pitch: number): boolean =>
  Math.abs(yaw) <= (widthDegrees / 2) * DEGREES + EPSILON &&
  pitch >= -downDegrees * DEGREES - EPSILON &&
  pitch <= upDegrees * DEGREES + EPSILON;

const playerInLine = (player: Body, clearance: number, { from, direction, distance }: Aim): boolean => {
  const centre = bodyCentre(player);
  const entry = rayBoxEntry(from.map((value, axis) => value - centre[axis]!) as Vec3, direction, [
    player.halfWidth + clearance,
    player.height / 2 + clearance,
    (player.halfDepth ?? player.halfWidth) + clearance,
  ]);
  return entry !== undefined && entry <= distance;
};

/** The aim at an enemy, or none while it is down, out of range or wedge, hidden, or behind the player. */
const aimAt = (mount: Mount, id: EntityId, contacts: TurretContacts): Aim | undefined => {
  const { def } = mount;
  const body = contacts.enemy(id);
  if (!body) {
    return undefined;
  }
  const toBody = between(mount.pivot, bodyCentre(body));
  const bodyAngles = anglesOf(mount, toBody.direction);
  if (toBody.distance * contacts.blockSize > def.rangeMetres || !inWedge(def.wedge, bodyAngles.yaw, bodyAngles.pitch)) {
    return undefined;
  }
  const from = mount.pivot.map((value, axis) => value + toBody.direction[axis]! * def.lensBlocks) as Vec3;
  const point = contacts.sight(from, id);
  if (!point) {
    return undefined;
  }
  const line = between(from, point);
  const aim = { id, from, ...line, ...anglesOf(mount, line.direction) };
  return playerInLine(contacts.player, def.holdFireClearanceMetres / contacts.blockSize, aim) ? undefined : aim;
};

/** The nearest enemy it can fire on, equal distances settled by the lower id. */
const choose = (mount: Mount, contacts: TurretContacts): Aim | undefined => {
  const nearestFirst = [...contacts.enemies()]
    .map(([id, body]) => ({ id, distance: distanceBetween(mount.pivot, bodyCentre(body)) }))
    .sort((a, b) => a.distance - b.distance || a.id - b.id);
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
const track = (mount: Mount, state: TurretState, contacts: TurretContacts, dt: number): Aim | undefined => {
  const held = state.target === undefined ? undefined : aimAt(mount, state.target, contacts);
  if (held) {
    return held;
  }
  state.target = undefined;
  state.lock = 0;
  const found = looks(mount.uid, contacts.nowSimSeconds, dt) ? choose(mount, contacts) : undefined;
  state.target = found?.id;
  return found;
};

export class Turrets {
  private readonly entities: Pick<BlockEntities, 'turretPieces' | 'defOf'>;

  constructor(entities: Pick<BlockEntities, 'turretPieces' | 'defOf'>) {
    this.entities = entities;
  }

  step(dt: number, contacts: TurretContacts): TurretShot[] {
    const shots: TurretShot[] = [];
    for (const piece of this.entities.turretPieces().sort((a, b) => a.uid - b.uid)) {
      const shot = this.stepPiece(piece, dt, contacts);
      if (shot) {
        shots.push(shot);
      }
    }
    return shots;
  }

  private stepPiece(piece: BlockEntity, dt: number, contacts: TurretContacts): TurretShot | undefined {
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
      aim = track({ uid: piece.uid, def, pivot, rotation }, state, contacts, dt);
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
        shot = this.shoot(piece.uid, def, aim, contacts);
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

  private shoot(entityUid: number, { beam }: TurretDef, aim: Aim, contacts: TurretContacts): TurretShot {
    const { from, direction, distance } = aim;
    // The beam ends at what was aimed at, so whoever stands behind it is safe.
    const struck = contacts.fire({ from, direction, rangeBlocks: distance, damage: beam.damage, kind: beam.kind });
    const to = from.map((value, axis) => value + direction[axis]! * (struck ?? distance)) as Vec3;
    return { entityUid, from, to, beam };
  }
}
