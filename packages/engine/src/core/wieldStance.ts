// The doll's wield clips retargeted onto the player figure (slice "doll wields in deadvox", DESIGN.md section 2). The
// doll and the figure are dressed in the same models and their joints coincide, so a retarget only maps bones to the
// figure's segments and turns the basis half round; the figure's own anchors place every joint.

import { decodeFrame } from './actorClips.ts';
import { type Mat3, mat3ToQuat, mulMM, transpose } from './boneMath.ts';
import type { FigureDef, ItemDef, ModelDef } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { HandSide } from './inventory.ts';
import {
  figureBodyFrame,
  type PlayerLookPose,
  type PlayerUpperBodyTurns,
  playerPosePoint,
  playerTorsoRotation,
} from './playerLookPose.ts';
import { boneTransforms } from './pose.ts';
import type { PoseFrame } from './schema/actors.ts';
import type { DollRig, WieldClip, WieldMotions } from './schema/wieldMotions.ts';
import { add, multiplyRotation, type Quaternion, rotateVector, sub } from './spatial.ts';

type Models = ReadonlyMap<string, Pick<ModelDef, 'anchors'>>;

/** The doll's grip class a held melee weapon wields in. Bare fists have none: they stay procedural for now. */
export type WieldGripClass = 'onehand' | 'twohand';

/** The grip class follows from the hands an item takes, so items need no field of their own for it. */
export const meleeGripClass = (item: Pick<ItemDef, 'twoHanded' | 'weapon'>): WieldGripClass | undefined => {
  if (!item.weapon?.melee) {
    return undefined;
  }
  return item.twoHanded ? 'twohand' : 'onehand';
};

/** The class's ready guard: one frame held while the weapon is raised. */
export const wieldGuardClip = (motions: WieldMotions, grip: WieldGripClass): WieldClip | undefined =>
  motions.clips[`${grip}_stance_guard`];

const ARM_SEGMENTS = ['upper', 'fore', 'hand'] as const;
type WieldArmSegment = (typeof ARM_SEGMENTS)[number];

/**
 * Which doll bone drives which figure segment, on the rig revision the loader pins. The chest takes the spine bone's
 * whole turn, so the clip's pelvis folds into it while the hips keep the stance. The fingers drive nothing: the
 * figure's hand is one rigid piece, closed by its grip hand pose.
 */
const DOLL_BONES: {
  readonly chest: string;
  readonly neck: string;
  readonly head: string;
  readonly arms: Readonly<Record<HandSide, Readonly<Record<WieldArmSegment, string>>>>;
} = {
  chest: 'spine',
  neck: 'neck',
  head: 'head',
  arms: {
    right: { upper: 'upperArm.R', fore: 'forearm.R', hand: 'hand.R' },
    left: { upper: 'upperArm.L', fore: 'forearm.L', hand: 'hand.L' },
  },
};

const SIDES: readonly HandSide[] = ['right', 'left'];

/** The doll faces +z and the figure's pose frame -z: the half turn about +y between them. */
const HALF_TURN: Quaternion = [0, 1, 0, 0];
const intoPoseFrame = ([x, y, z, w]: Quaternion): Quaternion => [-x, y, -z, w];

/** Whether the clip turns any bone of that side's arm, so a free off hand can play it. */
export const wieldClipPosesArm = (clip: WieldClip, side: HandSide): boolean =>
  clip.frames.some(({ rotations }) =>
    ARM_SEGMENTS.some((segment) => {
      const turn = rotations[DOLL_BONES.arms[side][segment]];
      return turn !== undefined && (turn[0] !== 0 || turn[1] !== 0 || turn[2] !== 0);
    }),
  );

/**
 * One arm in the figure's pre-chest frame. Each turn takes the arm model, as it hangs from the shoulder, to that
 * segment; the joints follow from the figure's own anchors, so the arm keeps the figure's proportions.
 */
export interface WieldArm {
  readonly shoulder: Vec3;
  readonly elbow: Vec3;
  readonly wrist: Vec3;
  /** The arm model's grip anchor, on the palm's midline. */
  readonly grip: Vec3;
  readonly upper: Quaternion;
  readonly fore: Quaternion;
  readonly hand: Quaternion;
}

/** A held weapon's seat: its grip point, and the turn taking its held axes (working end +z, up +y) to the frame. */
export interface WieldSeat {
  readonly side: HandSide;
  readonly at: Vec3;
  readonly turn: Quaternion;
}

export interface WieldHold {
  readonly arms: Readonly<Record<HandSide, WieldArm>>;
  /** Present when the clip seats a weapon. */
  readonly seat?: WieldSeat | undefined;
}

/**
 * One clip frame on the figure. The arms and seat are in the pre-chest frame, the figure's rest frame before any
 * torso turn, because they hang from the chest: once `upperBody` is folded into the look pose, `placeWieldHold`
 * carries them with the drawn torso, look pitch and lean included, as every other torso point is carried.
 */
export interface WieldStance extends WieldHold {
  readonly upperBody: PlayerUpperBodyTurns;
}

/** Where the figure's arm model hangs at rest, in the pose frame: the shoulder anchor on the body's shoulder joint. */
const armRestFrame = (figure: FigureDef, models: Models, side: HandSide): ((anchor: string) => Vec3) => {
  const limb = figure.limbs[side === 'right' ? 'rightArm' : 'leftArm'];
  const anchors = models.get(limb.model)?.anchors;
  const anchor = (name: string): Vec3 => {
    const at = anchors?.[name];
    if (!at) {
      throw new Error(`Figure ${figure.id} needs arm anchor ${name}`);
    }
    return at;
  };
  const joint = figureBodyFrame(figure, models).point(
    figure.body.joints[side === 'right' ? 'rightShoulder' : 'leftShoulder'],
  );
  const hung = anchor(limb.joint);
  return (name) => add(joint, rotateVector(HALF_TURN, sub(anchor(name), hung)));
};

export const retargetWieldPose = ({
  rig,
  frame,
  held,
  figure,
  models,
}: {
  rig: DollRig;
  frame: PoseFrame;
  held?: WieldClip['held'];
  figure: FigureDef;
  models: Models;
}): WieldStance => {
  const posed = boneTransforms(rig.bones, decodeFrame(frame));
  const turnOf = (bone: string): Mat3 => {
    const transform = posed.get(bone);
    if (!transform) {
      throw new Error(`Rig ${rig.id} has no bone ${bone}`);
    }
    return transform.r;
  };
  const within = (parent: string, bone: string): Quaternion =>
    intoPoseFrame(mat3ToQuat(mulMM(transpose(turnOf(parent)), turnOf(bone))));
  const { place } = figureBodyFrame(figure, models);
  const arm = (side: HandSide) => {
    const rest = armRestFrame(figure, models, side);
    const pivots = ARM_SEGMENTS.map((segment) => rest(figure.armRig[segment].pivot));
    const turns = ARM_SEGMENTS.map((segment) => within(DOLL_BONES.chest, DOLL_BONES.arms[side][segment]));
    const joints: Vec3[] = [pivots[0]!];
    for (let index = 1; index < pivots.length; index++) {
      const parent = index - 1;
      joints.push(add(joints[parent]!, rotateVector(turns[parent]!, sub(pivots[index]!, pivots[parent]!))));
    }
    const hand = ARM_SEGMENTS.length - 1;
    const carry = (point: Vec3): Vec3 => add(joints[hand]!, rotateVector(turns[hand]!, sub(point, pivots[hand]!)));
    const [upper, fore, palm] = turns.map((turn) => multiplyRotation(turn, HALF_TURN));
    const placed: WieldArm = {
      shoulder: joints[0]!,
      elbow: joints[1]!,
      wrist: joints[2]!,
      grip: carry(rest(figure.armRig.grip)),
      upper: upper!,
      fore: fore!,
      hand: palm!,
    };
    return { placed, carry };
  };
  const arms = { right: arm('right'), left: arm('left') };
  const seat = ({ bone, at, turn }: NonNullable<WieldClip['held']>): WieldSeat => {
    const side = SIDES.find((candidate) => DOLL_BONES.arms[candidate].hand === bone);
    if (!side) {
      throw new Error(`Rig ${rig.id} seats a weapon on ${bone}, which drives no hand of the figure`);
    }
    return { side, at: arms[side].carry(place(at)), turn: multiplyRotation(arms[side].placed.hand, turn) };
  };
  return {
    upperBody: {
      chest: intoPoseFrame(mat3ToQuat(turnOf(DOLL_BONES.chest))),
      neck: within(DOLL_BONES.chest, DOLL_BONES.neck),
      head: within(DOLL_BONES.neck, DOLL_BONES.head),
    },
    arms: { right: arms.right.placed, left: arms.left.placed },
    ...(held ? { seat: seat(held) } : {}),
  };
};

/** The hold carried from the pre-chest frame into the figure's frame by the look pose that folded its upper body. */
export const placeWieldHold = (hold: WieldHold, look: PlayerLookPose): WieldHold => {
  const torso = playerTorsoRotation(look);
  const point = (at: Vec3): Vec3 => playerPosePoint(look, at, 'torso');
  const turn = (rotation: Quaternion): Quaternion => multiplyRotation(torso, rotation);
  const arm = ({ shoulder, elbow, wrist, grip, upper, fore, hand }: WieldArm): WieldArm => ({
    shoulder: point(shoulder),
    elbow: point(elbow),
    wrist: point(wrist),
    grip: point(grip),
    upper: turn(upper),
    fore: turn(fore),
    hand: turn(hand),
  });
  return {
    arms: { right: arm(hold.arms.right), left: arm(hold.arms.left) },
    ...(hold.seat ? { seat: { side: hold.seat.side, at: point(hold.seat.at), turn: turn(hold.seat.turn) } } : {}),
  };
};
