// The player's world body: the figure row's authored models posed about their joints.

import {
  type ArmSegment,
  FIGURE_LIMB_JOINTS,
  FIGURE_LIMBS,
  type FigureDef,
  type FigureJoint,
  type FigureLimb,
  figurePartModels,
  LEG_SEGMENTS,
  type LegSegment,
  type ModelDef,
  mountedArmSegments,
  type Registry,
} from '@skelly/engine/content';
import { defOf, type HandSide, type Inventory, type Item, type WornItems } from '@skelly/engine/inventory';
import {
  FIGURE_BOXES,
  type FigureBox,
  type FigureStancePose,
  figureStancePose,
  type GroundLie,
  type LeanFrame,
  lieRotation,
  type MeleePoseFrame,
  type PlayerAdsPose,
  type PlayerLookPose,
  type PlayerStance,
  playerHeldSeatFrame,
  playerLeanPoint,
  playerLookPose,
  playerPosePoint,
  presentedOptic,
  readyMeleePose,
  wornSoleLiftMetres,
} from '@skelly/engine/pose';
import { type BodyRegion, dominantSide } from '@skelly/engine/sim';
import type { Body, Vec3 } from '@skelly/engine/world';
import { Group, Mesh, Object3D, Quaternion, Vector3 } from 'three';
import { ActorAnimator, type HeldHandlingFrame } from './actorAnimator.ts';
import { type ArmRigSegmentModel, mountArmSegments } from './armRig.ts';
import { HeldPresentation } from './heldPresentation.ts';
import { LENS, type ModelLibrary } from './models.ts';
import { OwnBodyClip } from './ownBodyClip.ts';
import { setShadowCasterClass } from './shadowCasterClasses.ts';
import {
  castsAndReceives,
  inheritLayersOnAdd,
  OPTIC_BODY_LAYER,
  PLAYER_FIGURE_LAYER,
  PLAYER_SELF_MASK_LAYER,
} from './shadowFlags.ts';
import { registerBaseParts, WornModels } from './wornModels.ts';

export interface PlayerFigurePlacement {
  bodyPosition: Vec3;
  /** How far worn soles stand the figure above its body's feet; see `packages/engine/src/core/wornFigure.ts`, `wornSoleLiftMetres`. */
  soleLiftMetres: number;
  yaw: number;
  blockSize: number;
}

/** Places a metre offset from the block-based body base exactly as the world figure is drawn. */
export const setPlayerFigurePosition = (
  target: Vector3,
  placement: PlayerFigurePlacement,
  localPosition: readonly [number, number, number],
): void => {
  const { bodyPosition, soleLiftMetres, yaw, blockSize } = placement;
  const [localX, localY, localZ] = localPosition;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  target.set(
    bodyPosition[0] * blockSize + localX * cos + localZ * sin,
    bodyPosition[1] * blockSize + soleLiftMetres + localY,
    bodyPosition[2] * blockSize - localX * sin + localZ * cos,
  );
};

/** An actor leg box's `at` is its top, at the hip; a region box's `at` is its centre. */
const legRegion = ({ size, at }: FigureBox): FigureBox => ({ size, at: [at[0], at[1] - size[1] / 2, at[2]] });

/** The body regions' boxes in the figure frame; gore lands on them, and the body simulation decides hits. */
export const PLAYER_REGION_BOXES: Readonly<Record<BodyRegion, FigureBox>> = {
  head: FIGURE_BOXES.head,
  torso: FIGURE_BOXES.body,
  leftArm: { size: [0.15, 0.42, 0.16], at: [-0.225, 1.15, 0] },
  rightArm: { size: [0.15, 0.42, 0.16], at: [0.225, 1.15, 0] },
  leftLeg: legRegion(FIGURE_BOXES.leftLeg),
  rightLeg: legRegion(FIGURE_BOXES.rightLeg),
};

export interface WornPresentation {
  registry: Registry;
  worn: Readonly<WornItems<Item>>;
}

type FigurePartName = 'body' | FigureLimb;

/** A figure part placed in the figure frame: its model's origin, the model turned to face -z as the figure does. */
interface FigurePart {
  name: FigurePartName;
  model: string;
  at: Vec3;
}

/** The figure's drawn layout: where each joint sits and where each part's model stands, before any pose. */
interface PlayerFigureLayout {
  hipHeight: number;
  joints: Readonly<Record<FigureJoint, Vec3>>;
  parts: readonly FigurePart[];
}

/**
 * Resolves a figure row against its models' anchors. A model faces +z with its left at +x; turned half round it
 * faces -z, so an anchor's x and z flip. The body stands with its hip anchors' midpoint at the hip height on the
 * centre line, and each limb with its joint anchor on the body's joint.
 */
const playerFigureLayout = (
  figure: FigureDef,
  models: ReadonlyMap<string, Pick<ModelDef, 'anchors'>>,
): PlayerFigureLayout => {
  const anchorOf = (model: string, anchor: string): Vec3 => {
    const point = models.get(model)?.anchors?.[anchor];
    if (!point) {
      throw new Error(`figure "${figure.id}": model "${model}" has no anchor "${anchor}"`);
    }
    return point;
  };
  const hipHeight = figure.hipHeightMetres;
  const { body } = figure;
  const left = anchorOf(body.model, body.joints.leftHip);
  const right = anchorOf(body.model, body.joints.rightHip);
  const at: Vec3 = [(left[0] + right[0]) / 2, hipHeight - (left[1] + right[1]) / 2, (left[2] + right[2]) / 2];
  const bodyPoint = (anchor: string): Vec3 => {
    const point = anchorOf(body.model, anchor);
    return [at[0] - point[0], at[1] + point[1], at[2] - point[2]];
  };
  const jointAt = (joint: FigureJoint): Vec3 => bodyPoint(body.joints[joint]);
  const joints = Object.fromEntries(
    (Object.keys(body.joints) as FigureJoint[]).map((joint) => [joint, jointAt(joint)]),
  ) as Record<FigureJoint, Vec3>;
  const limbs = FIGURE_LIMBS.map((name): FigurePart => {
    const { model, joint } = figure.limbs[name];
    const [x, y, z] = joints[FIGURE_LIMB_JOINTS[name]];
    const point = anchorOf(model, joint);
    return { name, model, at: [x + point[0], y - point[1], z + point[2]] };
  });
  return {
    hipHeight,
    joints,
    parts: [{ name: 'body', model: body.model, at }, ...limbs],
  };
};

/** The models a figure's body and limbs are drawn with. */
export const figureModelIds = (figure: FigureDef): string[] => [
  ...new Set((['body', ...FIGURE_LIMBS] as const).flatMap((part) => figurePartModels(figure, part))),
];

/** Where the first-person view hangs an arm, in the eye's frame (`src/render/hands.ts`, `HeldItems`). */
export const firstPersonShoulder = (figure: FigureDef, side: HandSide): Vec3 => {
  const [x, y, z] = figure.armRig.shoulderFromEye;
  return [side === 'right' ? x : -x, y, z];
};

export const heldBodyShoulder = (
  figure: FigureDef,
  models: ReadonlyMap<string, ModelDef>,
  side: HandSide,
  { eyeMetres, leanDegrees }: { eyeMetres: number; leanDegrees: number },
): Vec3 => {
  const layout = playerFigureLayout(figure, models);
  const [x, y, z] = layout.joints[side === 'right' ? 'rightShoulder' : 'leftShoulder'];
  const lean = (leanDegrees * Math.PI) / 180;
  const aboveHip = y - layout.hipHeight;
  return [
    x,
    layout.hipHeight + aboveHip * Math.cos(lean) + z * Math.sin(lean) - eyeMetres,
    -aboveHip * Math.sin(lean) + z * Math.cos(lean),
  ];
};

interface FigureHeldItems {
  registry: Registry;
  hands: Readonly<Partial<Record<HandSide, Item>>>;
}

/** A seat that carries a figure: where the figure's hips rest in world metres, and how the figure is turned from facing −z. */
export interface FigureSeat {
  readonly hipsMetres: Readonly<Vec3>;
  readonly rotation: readonly [x: number, y: number, z: number, w: number];
}

export interface PlayerFigurePose {
  body: Body;
  yaw: number;
  stepOffset: number;
  gaitPhase: number;
  moving: boolean;
  stance: PlayerStance;
  /** Real seconds since the last sync; the stance pose blends over it. */
  dt: number;
  thirdPerson?: boolean;
  inventory?: Inventory;
  wornItems?: WornPresentation;
  heldItems?: FigureHeldItems;
  holdReady?: boolean;
  /** Draw empty fists through the same ready-pose source as the player's first-person presentation. */
  emptyFists?: boolean;
  eye?: Vec3;
  pitch?: number;
  headYaw?: number;
  headPitch?: number;
  stancePose?: FigureStancePose;
  stanceValue?: ((read: (stance: PlayerStance) => number) => number) | undefined;
  soleLiftMetres?: number;
  ads?: PlayerAdsPose | undefined;
  lean?: LeanFrame | undefined;
  /**
   * The ground a lying body rests along; omitted, the body is upright. What is held stays in the look's own frame, so
   * the sights and the horizon do not cant with the ground.
   */
  lie?: GroundLie | undefined;
  /**
   * The seat carrying the figure: it is drawn in its row's seated pose with its hips on the seat, turned as the seat
   * is, wherever its body stands and whatever its stance. Omitted, the figure is drawn on its body.
   */
  seat?: FigureSeat | undefined;
  /** Where the body lets a held item's lead point sit, in blocks; without it a held item is drawn where its pose puts it. */
  clearHeldPoint?: ((point: Vec3) => Vec3) | undefined;
}

type StancePose = FigureDef['stancePoses']['prone'];
const STANDING_POSE: StancePose = {
  hipDropMetres: 0,
  torsoForwardDegrees: 0,
  legsForwardDegrees: 0,
  kneeBendDegrees: 0,
  ankleDegrees: 0,
  armsForwardDegrees: 0,
  elbowBendDegrees: 0,
  headUpDegrees: 0,
};
const STANCE_POSE_KEYS = Object.keys(STANDING_POSE) as (keyof StancePose)[];
const RADIANS = Math.PI / 180;
const UP = new Vector3(0, 1, 0);

/** A seated body rests on its seat, so it neither walks, lies, leans nor aims, and faces where the seat does. */
const asSeated = (pose: PlayerFigurePose): PlayerFigurePose => ({
  ...pose,
  stance: 'standing',
  moving: false,
  pitch: 0,
  lie: undefined,
  lean: undefined,
  ads: undefined,
});
const ARM_SIDE: Partial<Record<FigurePartName, HandSide>> = { rightArm: 'right', leftArm: 'left' };
const isArm = (name: string): boolean => name === 'leftArm' || name === 'rightArm';
const isLeg = (name: string): boolean => name === 'leftLeg' || name === 'rightLeg';

/**
 * The pivots inside the drawn parts, by name, so tests and later poses find them without knowing the tree. A stance
 * turns the head, knee, ankle and elbow; the wrist carries the hand for poses that turn it.
 */
export const FIGURE_PIVOT: Readonly<Record<'head' | LegSegment | 'elbow' | 'wrist', string>> = {
  head: 'figure-head',
  shin: 'leg-knee',
  foot: 'leg-ankle',
  toes: 'leg-ball',
  elbow: 'figure-elbow',
  wrist: 'figure-wrist',
};

/** Model parts turned together: the name their pivot takes, the parts, and the anchor they turn about. */
interface PivotedParts {
  name: string;
  parts: readonly string[];
  pivot: string;
}

/** Which pivot chain a drawn part carries. */
type PivotedKind = 'body' | 'leg' | 'arm';
const pivotedKind = (name: FigurePartName): PivotedKind => {
  if (isArm(name)) {
    return 'arm';
  }
  return isLeg(name) ? 'leg' : 'body';
};

/**
 * Hangs a model's parts from pivots at their joints, each pivot inside the one before, so turning one turns the parts
 * after it. The parts keep their exported placement, so with every pivot at rest the model draws unchanged.
 */
const hangFromPivots = (
  scene: Object3D,
  anchors: Readonly<Record<string, Vec3>>,
  chain: readonly PivotedParts[],
): Object3D[] => {
  scene.updateMatrixWorld(true);
  const nodes = chain.map(({ parts }) =>
    parts.map((part) => {
      let node: Object3D | undefined;
      scene.traverse((object) => {
        node ??= object.userData.part === part ? object : undefined;
      });
      if (!node) {
        throw new Error(`Figure model has no part "${part}"`);
      }
      return node;
    }),
  );
  let parent = scene;
  return chain.map(({ name, pivot: anchor }, index) => {
    const pivot = new Object3D();
    pivot.name = name;
    pivot.position.set(...anchors[anchor]!);
    scene.add(pivot);
    parent.attach(pivot);
    for (const node of nodes[index]!) {
      pivot.attach(node);
    }
    parent = pivot;
    return pivot;
  });
};

/** A limb's model turned about its joint into the rest its figure row gives it, or the model as it hangs. */
const restOnJoint = (
  scene: Object3D,
  limb: FigureDef['limbs'][FigureLimb] | undefined,
  anchors: Readonly<Record<string, Vec3>>,
): Object3D => {
  if (!limb?.turn) {
    return scene;
  }
  const rest = new Group();
  rest.name = 'figure-limb-rest';
  rest.position.set(...anchors[limb.joint]!);
  rest.quaternion.fromArray(limb.turn);
  scene.position.sub(rest.position);
  rest.add(scene);
  return rest;
};

const hiddenWornGroupNames = new WeakMap<Registry, ReadonlySet<string>>();
const hiddenWornGroupNamesOf = (registry: Registry): ReadonlySet<string> => {
  let names = hiddenWornGroupNames.get(registry);
  if (!names) {
    names = new Set(
      [...registry.wearSlots.values()].filter(({ selfView }) => selfView === 'hidden').map(({ id }) => `worn-${id}`),
    );
    hiddenWornGroupNames.set(registry, names);
  }
  return names;
};

interface FigureModelSources {
  figure: FigureDef;
  modelDefs: ReadonlyMap<string, Pick<ModelDef, 'anchors'>>;
  models: ModelLibrary;
}

const mountFigureArmSegments = (
  part: FigurePart,
  scene: Object3D,
  { figure, modelDefs, models }: FigureModelSources,
): void => {
  const segments = new Map<ArmSegment, ArmRigSegmentModel>(
    mountedArmSegments(figure.armRig).map(([segment, id]) => [
      segment,
      { definition: modelDefs.get(id)!, scene: models.part(id)! },
    ]),
  );
  mountArmSegments({ definition: modelDefs.get(part.model)!, scene }, figure.armRig, segments, ARM_SIDE[part.name]!);
};

/** Hangs both clavicles from the spine pivot at their joints, so they turn with the trunk. */
const mountClavicles = (
  spine: Object3D,
  anchors: Readonly<Record<string, Vec3>>,
  { figure, models }: FigureModelSources,
): void => {
  const { clavicle, spine: spineSegment } = figure.body;
  const spineAt = new Vector3(...anchors[spineSegment.pivot]!);
  for (const side of ['left', 'right'] as const) {
    const scene = models.part(clavicle.model)!;
    scene.name = `figure-clavicle-${side}`;
    const { anchor, mirror } = clavicle.joints[side];
    scene.position.set(...anchors[anchor]!).sub(spineAt);
    scene.scale.x = mirror ? -1 : 1;
    spine.add(scene);
  }
};

/** The actor's common body and held presentation, independent of observing camera. */
export class PlayerMeshes {
  readonly group = new Group();
  private readonly heldFrame = new Group();
  private readonly heldTorso = new Group();
  private animator: ActorAnimator | undefined;
  private readonly figure: FigureDef;
  private readonly ownBodyClip: OwnBodyClip;
  private presentation: HeldPresentation | undefined;
  private lastPose: PlayerFigurePose | undefined;
  private lookPose: PlayerLookPose | undefined;
  private handPose: MeleePoseFrame | undefined;
  private handling: HeldHandlingFrame = { firearms: [] };
  private recoil = 0;
  private readonly layout: PlayerFigureLayout;
  /** Each part's drawn model, once it has loaded. */
  private readonly drawn = new Map<FigurePart, Group>();
  /** Each drawn part's pivots: the body's head, each leg's knee, ankle then ball, each arm's elbow then wrist. */
  private readonly pivots = new Map<FigurePart, Object3D[]>();
  private readonly modelDefs: ReadonlyMap<string, Pick<ModelDef, 'anchors'>>;
  private readonly pivotedParts: Readonly<Record<PivotedKind, readonly PivotedParts[]>>;
  private readonly attachmentFrames = new Map<string, Group>();
  private readonly baseParts = new Map<string, Object3D[]>();
  private readonly worn: WornModels;
  private readonly models: ModelLibrary;
  private layer = PLAYER_FIGURE_LAYER;
  private readonly dummy = new Object3D();
  private readonly jointTurn = new Quaternion();
  private readonly placement: PlayerFigurePlacement;
  private readonly localPosition: Vec3 = [0, 0, 0];
  private readonly stancePoses: FigureDef['stancePoses'];
  private readonly gait: FigureDef['gait'];
  private stance: PlayerStance = 'standing';
  private stanceAds = false;
  /** The drawn pose blends from `blendFrom` to the stance's pose as `blendProgress` runs from 0 to 1. */
  private readonly blendFrom: StancePose = { ...STANDING_POSE };
  private blendProgress = 1;
  private readonly shownPose: StancePose = { ...STANDING_POSE };
  /** Set by `holdPose`: the drawn pose stays put whatever stance a sync names. */
  private fixedPose = false;
  /** The synced figure sits on a seat, which carries the whole figure from where its body stands. */
  private seated = false;
  private readonly seatTurn = new Quaternion();
  private readonly seatHips = new Vector3();
  /** The ground the synced body lies along, with the turn that lays it there and the point it turns about. */
  private lie: GroundLie | undefined;
  private readonly lieTurn = new Quaternion();
  private readonly lieBase = new Vector3();

  constructor(
    blockSize: number,
    figure: FigureDef,
    modelDefs: ReadonlyMap<string, Pick<ModelDef, 'anchors'>>,
    models: ModelLibrary,
  ) {
    this.figure = figure;
    this.ownBodyClip = new OwnBodyClip(figure.aimPose.ads.ownBodyClipMetres);
    this.worn = new WornModels(figure, models, this.attachmentFrames, this.baseParts);
    this.group.layers.set(this.layer);
    inheritLayersOnAdd(this.group);
    setShadowCasterClass(this.group, 'figures');
    setShadowCasterClass(this.heldFrame, 'heldModels');
    this.heldFrame.name = 'world-held-items';
    this.group.add(this.heldFrame);
    this.heldFrame.add(this.heldTorso);
    this.layout = playerFigureLayout(figure, modelDefs);
    this.modelDefs = modelDefs;
    const { body, legRig, armRig } = figure;
    this.pivotedParts = {
      body: [
        { name: 'figure-spine', parts: [body.spine.part], pivot: body.spine.pivot },
        { name: 'figure-neck', parts: [body.neck.part], pivot: body.neck.pivot },
        { name: FIGURE_PIVOT.head, parts: [body.head.part], pivot: body.head.pivot },
      ],
      leg: LEG_SEGMENTS.map((segment) => ({
        name: FIGURE_PIVOT[segment],
        parts: [legRig[segment].part],
        pivot: legRig[segment].pivot,
      })),
      // The body arm bends on the same parts and pivots as the first-person rig, so both views share one arm.
      arm: [
        { name: FIGURE_PIVOT.elbow, parts: armRig.fore.parts, pivot: armRig.fore.pivot },
        {
          name: FIGURE_PIVOT.wrist,
          parts: [...armRig.hand.parts, ...armRig.fingers.parts, ...armRig.thumb.parts],
          pivot: armRig.hand.pivot,
        },
      ],
    };
    this.stancePoses = figure.stancePoses;
    this.gait = figure.gait;
    this.models = models;
    this.placement = { bodyPosition: [0, 0, 0], soleLiftMetres: 0, yaw: 0, blockSize };
  }

  setLayer(layer: number): void {
    this.layer = layer;
    this.group.traverse((object) => object.layers.set(layer));
  }

  /** Whether every part's model has loaded and is drawn. */
  get loaded(): boolean {
    return this.drawn.size === this.layout.parts.length;
  }

  /** Draws `pose` from now on, at once and whatever stance later syncs name, as a body that no longer moves. */
  holdPose(pose: Omit<StancePose, 'hipDropMetres'>): void {
    Object.assign(this.shownPose, pose, { hipDropMetres: 0 });
    this.fixedPose = true;
  }

  /** Whether the drawn pose is an authored one held as it is, which no look, lean or stance blend moves. */
  private get rigidPose(): boolean {
    return this.fixedPose || this.seated;
  }

  sync(given: PlayerFigurePose): void {
    const pose = given.seat ? asSeated(given) : given;
    const { headYaw = 0, headPitch = 0, pitch = 0 } = pose;
    const wasSeated = this.seated;
    this.seated = pose.seat !== undefined;
    this.settleShownPose(pose);
    this.lie = pose.lie;
    if (pose.lie) {
      this.lieTurn.fromArray(lieRotation(pose.lie));
    }
    this.lookPose = playerLookPose({
      figure: this.figure,
      models: this.modelDefs,
      pitch,
      stance: pose.stance,
      stancePose: this.shownPose,
      stanceValue: pose.stanceValue,
      ads: pose.ads,
      lean: pose.lean,
      lying: { lie: pose.lie, yaw: pose.yaw },
    });
    const worn = pose.wornItems ?? pose.inventory;
    this.placement.bodyPosition = pose.body.pos;
    this.placement.soleLiftMetres = pose.soleLiftMetres ?? this.soleLiftFor(worn, pose.stance);
    this.placement.yaw = pose.yaw;
    this.carryToSeat(pose, wasSeated);
    this.syncModels();
    this.worn.sync(worn);
    this.lastPose = pose;
    this.syncHeld(pose);
    this.ownBodyClip.active = this.layer === PLAYER_FIGURE_LAYER && pose.ads !== undefined;
    this.ownBodyClip.attach(this.drawn.values());
    const { kneeBendDegrees, ankleDegrees, headUpDegrees, elbowBendDegrees } = this.shownPose;
    // Models face +z, so turning about +x swings a shin back and tips a toe or the face down; a forearm bends forward
    // the other way. A stance leaves the wrist alone.
    const turns: Readonly<Record<PivotedKind, readonly number[]>> = {
      body: this.rigidPose
        ? [0, 0, -headUpDegrees]
        : [-this.lookPose.spineTurn / RADIANS, -this.lookPose.neckTurn / RADIANS, -this.lookPose.headTurn / RADIANS],
      leg: [kneeBendDegrees, -ankleDegrees],
      arm: [-elbowBendDegrees],
    };
    for (const [part, pivots] of this.pivots) {
      turns[pivotedKind(part.name)].forEach((degrees, index) => {
        pivots[index]!.rotation.x = degrees * RADIANS;
      });
      if (part.name === 'body' && !this.rigidPose) {
        const look = this.lookPose;
        [look.spineRotation, look.neckRotation, look.headRotation].forEach((turn, index) => {
          pivots[index]!.quaternion.set(-turn[0], turn[1], -turn[2], turn[3]);
        });
        const anchors = this.modelDefs.get(part.model)!.anchors!;
        pivots[2]!.position
          .set(...anchors[this.figure.body.head.pivot]!)
          .sub(new Vector3(...anchors[this.figure.body.neck.pivot]!))
          .multiplyScalar(look.neckScale);
        pivots[1]!.getObjectByName('figure-neck-skin')!.scale.y = look.neckScale;
        pivots[1]!.rotateY(headYaw);
        pivots[1]!.rotateX(-headPitch);
      }
    }
    for (const [part, drawn] of this.drawn) {
      const side = ARM_SIDE[part.name];
      drawn.visible = !(side && this.presentation?.arms.has(side));
      this.posePoint(part.at, part.name, pose, part.name === 'body');
      drawn.position.copy(this.dummy.position);
      drawn.quaternion.copy(this.dummy.quaternion);
      drawn.rotateY(Math.PI); // Models face +z and the figure faces -z.
    }
    this.applySelfMask(worn);
  }

  get stockSeats(): PlayerLookPose['stockSeats'] | undefined {
    return this.lookPose?.stockSeats;
  }

  get proneAds(): boolean {
    return this.lookPose?.proneAds ?? false;
  }

  get adsEyes(): PlayerLookPose['eyes'] | undefined {
    return this.lookPose?.eyes;
  }

  dispose(): void {
    this.worn.sync();
    this.animator?.dispose();
    this.animator = undefined;
    this.presentation = undefined;
    this.lastPose = undefined;
  }

  /** Actor action input is independent of the observing camera. */
  syncHeldView(
    handPose: MeleePoseFrame | undefined,
    handling: HeldHandlingFrame,
    recoil = 0,
  ): HeldPresentation | undefined {
    this.handPose = handPose;
    this.handling = handling;
    this.recoil = recoil;
    if (this.lastPose) {
      this.syncHeld(this.lastPose);
      this.applySelfMask(this.lastPose.wornItems ?? this.lastPose.inventory);
    }
    return this.presentation;
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: shared presentation roles and worn mounts resolve in one frame.
  private syncHeld(pose: PlayerFigurePose): void {
    const source = pose.heldItems ?? pose.inventory;
    this.heldFrame.visible = true;
    if (!source) {
      this.animator?.dispose();
      this.animator = undefined;
      this.presentation = undefined;
      return;
    }
    const { registry, hands } = source;
    this.positionHeldFrame(pose);
    const shoulderOf = (side: HandSide): Vector3 => {
      const joint = this.layout.joints[side === 'right' ? 'rightShoulder' : 'leftShoulder'];
      this.posePoint(joint, 'body', pose);
      return this.heldFrame.worldToLocal(this.group.localToWorld(this.dummy.position.clone()));
    };
    const holdingSide = hands.left ? 'left' : 'right';
    const leading = pose.inventory ? dominantSide(pose.inventory.character) : holdingSide;
    const handPose = this.handPose ?? readyMeleePose(pose.holdReady ?? false, this.figure.holds, leading);
    if (this.presentation?.registry !== registry) {
      this.animator?.dispose();
      this.presentation = new HeldPresentation(registry, this.figure, this.models, {
        frame: this.heldFrame,
        torso: this.heldTorso,
      });
      this.animator = new ActorAnimator(source, this.presentation, shoulderOf, {
        emptyFists: false,
        shouldersFollowTorso: false,
      });
    }
    this.presentation!.stockSeats = this.lookPose!.stockSeats;
    this.presentation!.leanRollRadians = this.lookPose!.lateralLean?.frame.rollRadians ?? 0;
    this.presentation!.proneAds = this.lookPose!.proneAds;
    this.presentation!.seatFrame = playerHeldSeatFrame(this.lookPose!);
    this.presentation!.adsEyes = this.lookPose!.eyes;
    this.animator!.setSource(source);
    this.animator!.setShoulders(shoulderOf);
    const readyGun = pose.holdReady && Object.values(hands).find((item) => item && defOf(registry, item.type).firearm);
    const readiness =
      this.handling.readiness ?? (readyGun ? { uid: readyGun.uid, progress: 1, aimingDownSights: false } : undefined);
    let presented: { item: Item; slot: string } | undefined;
    const { blockSize } = this.placement;
    const { clearHeldPoint } = pose;
    this.animator!.update(
      {
        position: this.heldFrame.position.clone(),
        quaternion: this.heldFrame.quaternion.clone(),
        rotation: { x: pose.pitch ?? 0, y: pose.yaw },
      },
      {
        pose: handPose,
        recoil: this.recoil,
        emptyFists: pose.emptyFists ?? false,
        handling: { ...this.handling, ...(readiness ? { readiness } : {}) },
        ...(clearHeldPoint
          ? {
              clearHeldPoint: (metres: Vec3) =>
                clearHeldPoint(metres.map((value) => value / blockSize) as Vec3).map(
                  (value) => value * blockSize,
                ) as Vec3,
            }
          : {}),
        viewPlacement: {
          poseItem: ({ item, modelDefinition, aimingDownSights, handling }) => {
            const optic = presentedOptic(registry, {
              item,
              modelDefinition,
              aimingDownSights,
              zoom: handling.opticZoom,
            });
            presented = optic ? { item, slot: optic.slot } : presented;
          },
        },
      },
    );
    this.heldFrame.traverse((object) => object.layers.set(this.layer));
    if (presented && this.layer === PLAYER_FIGURE_LAYER) {
      this.layerPresentedOptic(this.animator!.slotModelOf(presented.item, presented.slot));
    }
    castsAndReceives(this.heldFrame);
    this.presentation.syncWorn(pose.wornItems ?? pose.inventory);
    this.ownBodyClip.attach(this.presentation.arms.values());
    for (const [part, drawn] of this.drawn) {
      const side = ARM_SIDE[part.name];
      if (side) {
        drawn.visible = !this.presentation!.arms.has(side);
      }
    }
  }

  /**
   * The aimed optic gets its own layer so its window image can leave it out (render/opticLens.ts). Its ADS-only
   * hood would close in around the eye, so own view masks it while external views and the sun still see it.
   */
  private layerPresentedOptic(optic: Object3D | undefined): void {
    optic?.traverse((object) => {
      const hood = object instanceof Mesh && object.geometry.userData.piece === 'optic-ads-housing';
      object.layers.set(hood ? PLAYER_SELF_MASK_LAYER : OPTIC_BODY_LAYER);
    });
  }

  /** Settles the pose this sync draws: the seated one on a seat, else the stance's unless a pose is held. */
  private settleShownPose(pose: PlayerFigurePose): void {
    if (this.seated) {
      Object.assign(this.shownPose, this.figure.seatedPose, { hipDropMetres: 0 });
    } else if (!this.fixedPose && pose.stancePose) {
      Object.assign(this.shownPose, pose.stancePose);
    } else if (!this.fixedPose) {
      this.blendStance(pose.stance, pose.dt, pose.ads !== undefined);
    }
  }

  /**
   * Carries the whole figure, drawn where its body stands, so its hips rest on its seat and it turns as the seat does.
   * The group's placement is the seat's while the figure sits and is cleared once when it leaves; otherwise it is left
   * to whoever owns the group.
   */
  private carryToSeat(pose: PlayerFigurePose, wasSeated: boolean): void {
    const { seat } = pose;
    if (seat) {
      this.posePoint([0, this.layout.hipHeight, 0], 'body', pose, true);
      this.group.quaternion.fromArray(seat.rotation).multiply(this.seatTurn.setFromAxisAngle(UP, pose.yaw).invert());
      this.group.position
        .copy(this.dummy.position)
        .negate()
        .applyQuaternion(this.group.quaternion)
        .add(this.seatHips.fromArray(seat.hipsMetres));
    } else if (wasSeated) {
      this.group.position.set(0, 0, 0);
      this.group.quaternion.identity();
    } else {
      return;
    }
    this.group.updateWorldMatrix(false, false);
  }

  private positionHeldFrame(pose: PlayerFigurePose): void {
    // A seated figure holds things at its seated eye, not at the eye of the body it left standing.
    if (pose.eye && !this.seated) {
      this.heldFrame.position.set(...(pose.eye.map((value) => value * this.placement.blockSize) as Vec3));
    } else {
      setPlayerFigurePosition(this.heldFrame.position, this.placement, this.lookPose!.eye);
      this.layOnGround(this.heldFrame.position);
    }
    this.heldFrame.position.y += pose.stepOffset;
    this.heldFrame.rotation.set(pose.pitch ?? 0, pose.yaw, 0, 'YXZ');
    this.heldFrame.updateMatrixWorld(true);
  }

  private addNeckSkin(part: FigurePart): void {
    if (part.name !== 'body') {
      return;
    }
    const neck = this.pivots.get(part)![1]!;
    const skin = new Group();
    skin.name = 'figure-neck-skin';
    const nodes = neck.children.filter((node) => node.userData.part === this.figure.body.neck.part);
    neck.add(skin);
    for (const node of nodes) {
      skin.attach(node);
    }
  }

  /** Adds each part whose model has loaded since the last sync. */
  private syncModels(): void {
    for (const part of this.layout.parts) {
      if (this.drawn.has(part) || !figurePartModels(this.figure, part.name).every((id) => this.models.has(id))) {
        continue;
      }
      const model = new Group();
      model.name = `figure-${part.name}`;
      const scene = this.models.part(part.model)!;
      const sources = { figure: this.figure, modelDefs: this.modelDefs, models: this.models };
      if (isArm(part.name)) {
        mountFigureArmSegments(part, scene, sources);
      }
      const chain = this.pivotedParts[pivotedKind(part.name)];
      const anchors = this.modelDefs.get(part.model)?.anchors ?? {};
      const pivots = hangFromPivots(scene, anchors, chain);
      this.pivots.set(part, pivots);
      if (part.name === 'body') {
        mountClavicles(pivots[0]!, anchors, sources);
      }
      this.addNeckSkin(part);
      registerBaseParts(this.baseParts, part.name, scene);
      model.add(restOnJoint(scene, part.name === 'body' ? undefined : this.figure.limbs[part.name], anchors));
      model.traverse((object) => object.layers.set(this.layer));
      this.drawn.set(part, model);
      this.group.add(castsAndReceives(model));
      this.addAttachmentFrames(part, scene, chain);
    }
  }

  /** Hangs each attachment frame on `part` from its pivot, or from the part's model when it names none. */
  private addAttachmentFrames(part: FigurePart, scene: Object3D, chain: readonly PivotedParts[]): void {
    for (const [name, entry] of Object.entries(this.figure.attachmentFrames)) {
      if (entry.part !== part.name) {
        continue;
      }
      const index = chain.findIndex((pivot) => pivot.pivot === entry.pivot);
      const parent = entry.pivot === undefined ? scene : this.pivots.get(part)![index]!;
      const frame = new Group();
      frame.name = `wear-frame-${name}`;
      frame.layers.set(this.layer);
      frame.position.set(...entry.at);
      frame.rotation.set(...(entry.turn.map((degrees) => degrees * RADIANS) as Vec3));
      frame.scale.x = entry.mirror ? -1 : 1;
      parent.add(frame);
      this.attachmentFrames.set(name, frame);
    }
  }

  private soleLiftFor(worn: WornPresentation | undefined, stance: PlayerStance): number {
    return worn ? wornSoleLiftMetres(worn.registry, worn.worn, stance) : 0;
  }

  private blendStance(stance: PlayerStance, dt: number, ads: boolean): void {
    if (stance !== this.stance || ads !== this.stanceAds) {
      this.stance = stance;
      this.stanceAds = ads;
      Object.assign(this.blendFrom, this.shownPose);
      this.blendProgress = 0;
    }
    this.blendProgress = Math.min(1, this.blendProgress + dt / this.stancePoses.blendRealSeconds);
    const target = figureStancePose(this.figure, stance, ads);
    for (const key of STANCE_POSE_KEYS) {
      this.shownPose[key] = this.blendFrom[key] + (target[key] - this.blendFrom[key]) * this.blendProgress;
    }
  }

  private applySelfMask(source: WornPresentation | undefined): void {
    if (this.layer !== PLAYER_FIGURE_LAYER) {
      return;
    }
    const adsLayer = this.ownBodyClip.active ? PLAYER_SELF_MASK_LAYER : this.layer;
    for (const role of this.figure.aimPose.ads.ownBodyHide) {
      for (const node of this.baseParts.get(`body/${this.figure.body[role].part}`) ?? []) {
        node.traverse((object) => object.layers.set(adsLayer));
      }
    }
    for (const pivots of this.pivots.values()) {
      const head = pivots.find((pivot) => pivot.name === FIGURE_PIVOT.head);
      head?.traverse((object) => object.layers.set(PLAYER_SELF_MASK_LAYER));
    }
    // Head-mounted gear stays on its own frame; only its optical interior remains transitional.
    for (const [name, frame] of this.attachmentFrames) {
      const entry = this.figure.attachmentFrames[name]!;
      const layer = entry.insideView || this.adsMasksFrame(entry) ? PLAYER_SELF_MASK_LAYER : this.layer;
      frame.traverse((object) => object.layers.set(layer));
    }
    this.applyHiddenSlotMask(source);
  }

  private applyHiddenSlotMask(source: WornPresentation | undefined): void {
    const hidden = source ? hiddenWornGroupNamesOf(source.registry) : undefined;
    if (!hidden?.size) {
      return;
    }
    // Replacement holding arms own additional worn groups outside this.worn, so search the whole figure once.
    this.group.traverse((group) => {
      if (hidden.has(group.name)) {
        group.traverse((object) => object.layers.set(PLAYER_SELF_MASK_LAYER));
      }
    });
  }

  private adsMasksFrame(frame: FigureDef['attachmentFrames'][string]): boolean {
    return (
      this.ownBodyClip.active &&
      frame.part === 'body' &&
      this.figure.aimPose.ads.ownBodyHide.some((role) => this.figure.body[role].pivot === frame.pivot)
    );
  }

  aimDirection(out: Vector3): void {
    this.heldFrame.getWorldDirection(out).negate();
  }

  eyePosition(out: Vector3): void {
    this.heldFrame.getWorldPosition(out);
  }

  shoulderPosition(side: HandSide, out: Vector3): void {
    if (!this.lastPose) {
      return;
    }
    this.posePoint(this.layout.joints[side === 'right' ? 'rightShoulder' : 'leftShoulder'], 'body', this.lastPose);
    this.group.localToWorld(out.copy(this.dummy.position));
  }

  /** The model fitted to `slot` of a held item, for browser stages that check how a fitted optic draws. */
  slotModelOf(item: Item, slot: string): Object3D | undefined {
    return this.animator?.slotModelOf(item, slot);
  }

  private shownModelOf(item: Item): Object3D | undefined {
    const direct = this.animator?.modelOf(item);
    if (direct) {
      return direct;
    }
    const source = this.lastPose?.heldItems ?? this.lastPose?.inventory;
    const contains = (candidate: Item): boolean =>
      candidate === item ||
      Object.values(candidate.slots ?? {}).some((child) => child !== undefined && contains(child));
    const root = Object.values(source?.hands ?? {}).find((entry) => entry && contains(entry));
    if (root) {
      return this.animator?.modelOf(root);
    }
    return this.worn.modelOf(item);
  }

  lensOf(item: Item, out: Vector3): boolean {
    const lens = this.shownModelOf(item)?.getObjectByName(LENS);
    if (!lens) {
      return false;
    }
    this.group.updateMatrixWorld(true);
    lens.getWorldPosition(out);
    return true;
  }

  /**
   * Where a held item is drawn in the world, one place for every viewpoint: the first-person view draws these same
   * models. False while it is in neither hand's drawn model.
   */
  heldPositionOf(item: Item, out: Vector3): boolean {
    const model = this.animator?.modelOf(item);
    if (!model) {
      return false;
    }
    model.updateWorldMatrix(true, false);
    model.getWorldPosition(out);
    return true;
  }

  lightPositionOf(item: Item, out: Vector3): boolean {
    const model = this.shownModelOf(item);
    if (!model) {
      return false;
    }
    this.group.updateMatrixWorld(true);
    if (!this.lensOf(item, out)) {
      model.getWorldPosition(out);
    }
    return true;
  }

  /** A limb's walking swing about its joint, in radians: the legs swing opposite ways, each arm against its leg. */
  private gaitSwing(name: FigurePartName, gaitPhase: number): number {
    const swing = Math.sin(gaitPhase) * RADIANS;
    switch (name) {
      case 'leftLeg':
        return swing * this.gait.legSwingDegrees;
      case 'rightLeg':
        return -swing * this.gait.legSwingDegrees;
      case 'leftArm':
        return -swing * this.gait.armSwingDegrees;
      case 'rightArm':
        return swing * this.gait.armSwingDegrees;
      default:
        return 0;
    }
  }

  /**
   * Puts `dummy` at figure-frame point `at`, posed as part `name`: a limb swings about its joint, then all lean, and a
   * lying body is laid on its ground.
   */
  private posePoint(at: Vec3, name: FigurePartName, pose: PlayerFigurePose, bodyRoot = false): void {
    this.poseUpright(at, name, pose, bodyRoot);
    if (this.lie) {
      this.layOnGround(this.dummy.position);
      this.dummy.quaternion.premultiply(this.lieTurn);
    }
  }

  /** Moves a world point of the upright figure to where it lies once the body rests on its ground. */
  private layOnGround(point: Vector3): void {
    if (!this.lie) {
      return;
    }
    const { bodyPosition, soleLiftMetres, blockSize } = this.placement;
    this.lieBase.set(
      bodyPosition[0] * blockSize,
      bodyPosition[1] * blockSize + soleLiftMetres,
      bodyPosition[2] * blockSize,
    );
    point.sub(this.lieBase).applyQuaternion(this.lieTurn).add(this.lieBase);
    point.y += this.lie.lift * blockSize;
  }

  private poseUpright(at: Vec3, name: FigurePartName, pose: PlayerFigurePose, bodyRoot: boolean): void {
    const { yaw, stepOffset, gaitPhase, moving } = pose;
    const hip = this.layout.hipHeight;
    const { hipDropMetres, torsoForwardDegrees, legsForwardDegrees, armsForwardDegrees } = this.shownPose;
    let pivot: Vec3 = [0, hip, 0];
    let stride = 0;
    if (name !== 'body') {
      pivot = this.layout.joints[FIGURE_LIMB_JOINTS[name]];
      stride = (moving ? this.gaitSwing(name, gaitPhase) : 0) + (isArm(name) ? armsForwardDegrees * RADIANS : 0);
    }
    const [, pivotY, pivotZ] = pivot;
    const localY = pivotY + (at[1] - pivotY) * Math.cos(stride) - (at[2] - pivotZ) * Math.sin(stride);
    const localZ = pivotZ + (at[1] - pivotY) * Math.sin(stride) + (at[2] - pivotZ) * Math.cos(stride);
    // The stance swings the legs and the upper body about the hip, then lowers the hip.
    if (!(isLeg(name) || bodyRoot || this.rigidPose)) {
      const point = playerPosePoint(this.lookPose!, [at[0], localY, localZ], 'torso');
      point[1] += stepOffset;
      setPlayerFigurePosition(this.dummy.position, this.placement, point);
      this.dummy.rotation.set(0, yaw, 0, 'YXZ');
      if (this.lookPose!.lateralLean) {
        this.dummy.quaternion.multiply(this.jointTurn.fromArray(this.lookPose!.lateralLean.rotation));
      }
      this.dummy.rotateX(this.lookPose!.hipTurn);
      this.dummy.quaternion.multiply(this.jointTurn.fromArray(this.lookPose!.spineRotation));
      this.dummy.rotateX(stride);
      return;
    }
    const upperSwing = this.rigidPose ? -torsoForwardDegrees * RADIANS : this.lookPose!.hipTurn;
    const swing = isLeg(name) ? legsForwardDegrees * RADIANS : upperSwing;
    const aboveHip = localY - hip;
    this.localPosition[0] = at[0];
    this.localPosition[1] = stepOffset + hip - hipDropMetres + aboveHip * Math.cos(swing) - localZ * Math.sin(swing);
    this.localPosition[2] = aboveHip * Math.sin(swing) + localZ * Math.cos(swing);
    const lateral = bodyRoot && !this.rigidPose ? this.lookPose!.lateralLean : undefined;
    if (lateral) {
      this.localPosition[1] -= stepOffset;
      const leaned = playerLeanPoint(this.lookPose!, this.localPosition);
      leaned[1] += stepOffset;
      setPlayerFigurePosition(this.dummy.position, this.placement, leaned);
      this.dummy.rotation.set(0, yaw, 0, 'YXZ');
      this.dummy.quaternion.multiply(this.jointTurn.fromArray(lateral.rotation));
      this.dummy.rotateX(stride + swing);
    } else {
      setPlayerFigurePosition(this.dummy.position, this.placement, this.localPosition);
      this.dummy.rotation.order = 'YXZ';
      this.dummy.rotation.set(stride + swing, yaw, 0);
    }
  }
}
