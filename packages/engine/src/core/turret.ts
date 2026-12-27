// Turrets (`packages/engine/src/core/schema/furniture.ts`, `TurretSchema`): choose, turn, lock, fire, and hold fire
// for the player. No random numbers, and pieces and enemies are taken in id order, so a run repeats.
// A turret looks and fires along the line of its gun, from the trunnion: a point inside its own piece that the head
// carries round the pivot, beside it by the gun's offset. The lens is only the point on that line where the beam is
// drawn and heard from, so it can neither stand past a wall nor bend the aim.

import { rayBoxEntry } from './actorRegions.ts';
import type { SightLine, SightLook, SightMemory, Viewpoint } from './actorSystem.ts';
import type { BlockEntities, BlockEntity } from './blockEntities.ts';
import type { Vec3 } from './coords.ts';
import type { EntityId } from './entities.ts';
import { bodyCentre } from './explosive.ts';
import { type Rotation, rotatedPoint, rotationOf } from './orientation.ts';
import type { Body } from './physics.ts';
import type { SolidAt } from './raycast.ts';
import type { FurnitureDef } from './schema.ts';
import type { SoundId } from './soundEvents.ts';

type TurretDef = NonNullable<FurnitureDef['turret']>;

/** A head that is not at rest, saved on its piece. Angles are radians from the piece's front, turns toward its right. */
export interface TurretState {
  yaw: number;
  pitch: number;
  target?: EntityId | undefined;
  /**
   * Where on the target the last look aimed, from its feet; present exactly when `target` is. Between looks the head
   * follows it, so it decides when the turret fires.
   */
  aimOffset?: Vec3 | undefined;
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
  /** The line from `from` to where it meets an enemy, among points admitted; none when the enemy is hidden. */
  sight: (from: Viewpoint, id: EntityId, look: Required<SightLook>) => SightLine | undefined;
  /**
   * Fires along a line by the same rule as `sight`, past the same `own` cells; returns how far the beam went before it
   * struck, none when it struck nothing.
   */
  fire: (shot: {
    from: Vec3;
    direction: Vec3;
    rangeBlocks: number;
    damage: number;
    kind: string;
    own: SolidAt;
  }) => number | undefined;
}

/** One shot of this step, in blocks, for sound and picture. */
export interface TurretShot {
  readonly entityUid: number;
  readonly from: Vec3;
  readonly to: Vec3;
  readonly beam: TurretDef['beam'];
}

/** The sound of one lock while it fills, in blocks: played once, and stopped when it is no longer told of. */
interface TurretWhine {
  /** Names this lock across steps. */
  readonly key: string;
  readonly sound: SoundId;
  readonly pos: Vec3;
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
  readonly memory: SightMemory;
  /** The cells the piece stands in: sight stops at whole cells, so its mount would hide the ground near by from it. */
  readonly own: SolidAt;
}

/** A target and the point on it that a look aimed at, as `TurretState` holds them. */
interface Held {
  readonly id: EntityId;
  readonly aimOffset: Vec3;
}

/** A target the head can fire on now: the line from the trunnion and the head's angles along it. */
interface Aim extends SightLine, Held {
  readonly yaw: number;
  readonly pitch: number;
}

/** A standing enemy as every turret of one step sees it. */
interface Enemy {
  readonly id: EntityId;
  readonly centre: Vec3;
}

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

const playerInLine = (player: Body, clearance: number, { origin, direction, distance }: Aim): boolean => {
  const centre = bodyCentre(player);
  const entry = rayBoxEntry(origin.map((value, axis) => value - centre[axis]!) as Vec3, direction, [
    player.halfWidth + clearance,
    player.height / 2 + clearance,
    (player.halfDepth ?? player.halfWidth) + clearance,
  ]);
  return entry !== undefined && entry <= distance;
};

/** The head laid on a point: its angles, the trunnion they carry the gun to and the line from there, in blocks. */
interface Laid {
  readonly yaw: number;
  readonly pitch: number;
  readonly origin: Vec3;
  readonly squared: number;
}

/**
 * How the head lies so that the gun's own line goes through `point`, whether or not it covers it; none for a point no
 * farther from the turn axis than the gun is, which the line passes by at every yaw. One yaw answers any other point,
 * so a head on a near target cannot waver between two.
 */
const lay = (
  { def: { trunnionRightBlocks: offset }, pivot, rotation }: Mount,
  point: Readonly<Vec3>,
): Laid | undefined => {
  const toward: Vec3 = [point[0] - pivot[0], point[1] - pivot[1], point[2] - pivot[2]];
  const x = along(rotation[0]!, toward);
  const y = along(rotation[1]!, toward);
  const z = along(rotation[2]!, toward);
  const beyond = x * x + z * z - offset * offset;
  if (beyond <= 0) {
    return undefined;
  }
  // How far ahead of the trunnion the point lies, level with the piece's floor.
  const ahead = Math.sqrt(beyond);
  const yaw = Math.atan2(ahead * x + offset * z, offset * x - ahead * z);
  const right: Vec3 = [offset * Math.cos(yaw), 0, offset * Math.sin(yaw)];
  const origin = pivot.map(
    (value, axis) => value + rotation[0]![axis]! * right[0] + rotation[2]![axis]! * right[2],
  ) as Vec3;
  return { yaw, pitch: Math.atan2(y, ahead), origin, squared: beyond + y * y };
};

/** The head laid on a point its range and wedge take in, or none. */
const covered = (mount: Mount, point: Readonly<Vec3>, blockSize: number): Laid | undefined => {
  const laid = lay(mount, point);
  const { rangeMetres, wedge } = mount.def;
  return laid && laid.squared <= (rangeMetres / blockSize) ** 2 && inWedge(wedge, laid.yaw, laid.pitch)
    ? laid
    : undefined;
};

/** The aim at a covered enemy, or none while no covered point of it shows or the player is in the line. */
const aimAt = (mount: Mount, id: EntityId, contacts: TurretContacts): Aim | undefined => {
  const { def, rotation, memory, own } = mount;
  const view: Viewpoint = (toward) => lay(mount, toward)?.origin;
  const admits = (met: Vec3): boolean => covered(mount, met, contacts.blockSize) !== undefined;
  const line = contacts.sight(view, id, { admits, memory, own });
  if (!line) {
    return undefined;
  }
  const feet = contacts.enemy(id)!.pos;
  const aimOffset = line.origin.map(
    (value, axis) => value + line.direction[axis]! * line.distance - feet[axis]!,
  ) as Vec3;
  const aim = { id, aimOffset, ...line, ...anglesOf(rotation, line.direction) };
  if (playerInLine(contacts.player, def.holdFireClearanceMetres / contacts.blockSize, aim)) {
    return undefined;
  }
  return aim;
};

/** The aim between looks: at the same point of the target wherever that has moved, asking neither sight nor player. */
const follow = (mount: Mount, { id, aimOffset }: Held, body: Body, blockSize: number): Aim | undefined => {
  const point = body.pos.map((value, axis) => value + aimOffset[axis]!) as Vec3;
  const laid = covered(mount, point, blockSize);
  if (!laid) {
    return undefined;
  }
  const { origin, yaw, pitch } = laid;
  const toward = point.map((value, axis) => value - origin[axis]!) as Vec3;
  const distance = Math.hypot(...toward);
  const direction = toward.map((value) => value / distance) as Vec3;
  return { id, aimOffset, origin, direction, distance, yaw, pitch };
};

/** The aim at the target a turret already holds: looked at when a look is due, else followed. */
const aimAtHeld = (mount: Mount, held: Held, contacts: TurretContacts, due: boolean): Aim | undefined => {
  const body = contacts.enemy(held.id);
  if (!(body && covered(mount, bodyCentre(body), contacts.blockSize))) {
    return undefined;
  }
  return due ? aimAt(mount, held.id, contacts) : follow(mount, held, body, contacts.blockSize);
};

/** The nearest enemy it can fire on, equal distances settled by the lower id. */
const choose = (mount: Mount, contacts: TurretContacts, enemies: readonly Enemy[]): Aim | undefined => {
  const nearestFirst: { id: EntityId; squared: number }[] = [];
  for (const { id, centre } of enemies) {
    const laid = covered(mount, centre, contacts.blockSize);
    if (laid) {
      nearestFirst.push({ id, squared: laid.squared });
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

/** Fills the lock of a head at rest on its target by a step; returns whether it may fire. */
const lockOn = (state: TurretState, lockSimSeconds: number, dt: number): boolean => {
  state.lock = Math.min(lockSimSeconds, state.lock + dt);
  return state.lock >= lockSimSeconds - EPSILON && state.wait === 0;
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
  const lookStep = looks(mount.uid, contacts.nowSimSeconds, dt);
  // A step that could fire is a look step too: a shot goes only at what is seen then, with the player clear then.
  const due = lookStep || (state.wait === 0 && state.lock + dt >= mount.def.lockSimSeconds - EPSILON);
  const held =
    state.target === undefined
      ? undefined
      : aimAtHeld(mount, { id: state.target, aimOffset: state.aimOffset! }, contacts, due);
  let aim = held;
  if (!aim) {
    state.lock = 0;
    aim = lookStep ? choose(mount, contacts, enemies()) : undefined;
  }
  state.target = aim?.id;
  state.aimOffset = aim?.aimOffset;
  return aim;
};

export class Turrets {
  private readonly entities: Pick<BlockEntities, 'turretPieces' | 'defOf' | 'at'>;

  /**
   * What hid each actor from each turret, gone with the turret's piece. It is not saved: it only spares work, and a
   * look answers the same without it.
   */
  private readonly memories = new WeakMap<BlockEntity, SightMemory>();

  constructor(entities: Pick<BlockEntities, 'turretPieces' | 'defOf' | 'at'>) {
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

  /** The whine of every lock that fills now. The locks alone tell it, so a lost target or a power cut ends one. */
  whines(): TurretWhine[] {
    return this.entities.turretPieces().flatMap((piece) => {
      const { lockSound, lockSimSeconds } = this.entities.defOf(piece).turret!;
      const { target, lock = 0 } = piece.turret ?? {};
      return lockSound !== undefined && lock > 0 && lock < lockSimSeconds - EPSILON
        ? [{ key: `turret-lock:${piece.uid}:${target}`, sound: lockSound, pos: this.pivotOf(piece) }]
        : [];
    });
  }

  private pivotOf(piece: BlockEntity): Vec3 {
    const { turret, size } = this.entities.defOf(piece);
    return rotatedPoint(turret!.pivot, size, rotationOf(piece)).map((value, axis) => value + piece.pos[axis]!) as Vec3;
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
    const def = this.entities.defOf(piece).turret!;
    const state = piece.turret ?? { yaw: 0, pitch: 0, lock: 0, wait: 0 };
    const wait = state.wait - dt;
    // A wait ends within a step. A shot on that step takes what is left of the step off the next wait, which keeps the
    // rate true to the interval; a turret with nothing to fire at then loses it.
    const left = state.wait > 0 && wait <= EPSILON ? -wait : 0;
    state.wait = wait > EPSILON ? wait : 0;
    const mount: Mount = {
      uid: piece.uid,
      def,
      pivot: this.pivotOf(piece),
      rotation: rotationOf(piece),
      memory: this.memoryOf(piece),
      own: (x, y, z) => this.entities.at(x, y, z) === piece,
    };
    let aim: Aim | undefined;
    if (contacts.powered(piece)) {
      aim = track(mount, state, step);
    } else {
      state.target = undefined;
      state.aimOffset = undefined;
      state.lock = 0;
    }
    const onTarget = turn(
      state,
      aim ?? { yaw: 0, pitch: 0 },
      def.wedge.widthDegrees,
      def.turnDegreesPerSimSecond * DEGREES * dt,
    );
    let shot: TurretShot | undefined;
    if (aim && onTarget && lockOn(state, def.lockSimSeconds, dt)) {
      state.wait = Math.max(0, def.intervalSimSeconds - left);
      shot = this.shoot(mount, aim, contacts);
    }
    const atRest = state.target === undefined && state.yaw === 0 && state.pitch === 0 && state.wait === 0;
    if (atRest) {
      piece.turret = undefined;
    } else {
      // A save holds no key without a value.
      const { target, aimOffset, ...head } = state;
      piece.turret = target === undefined ? head : state;
    }
    return shot;
  }

  private shoot({ uid, def: { beam, lensBlocks }, own }: Mount, aim: Aim, contacts: TurretContacts): TurretShot {
    const { origin, direction, distance } = aim;
    // The beam ends at what was aimed at, so whoever stands behind it is safe.
    const struck = contacts.fire({
      from: origin,
      direction,
      rangeBlocks: distance,
      damage: beam.damage,
      kind: beam.kind,
      own,
    });
    const end = struck ?? distance;
    const at = (blocks: number): Vec3 => origin.map((value, axis) => value + direction[axis]! * blocks) as Vec3;
    return { entityUid: uid, from: at(Math.min(lensBlocks, end)), to: at(end), beam };
  }
}
