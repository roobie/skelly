import { type FigureDef, figurePartModels, HELD_DISPLAY_KIND, type ModelDef } from '@skelly/engine/content';
import {
  actionClock,
  defOf,
  type HandSide,
  hasHinge,
  Inventory,
  type Item,
  isBoltAction,
  type Job,
  openClock,
} from '@skelly/engine/inventory';
import {
  type AimFrame,
  blendHeldFirearmTransforms,
  type FirearmAimOffHand,
  firearmAimHandPose,
  firearmAimOffHand,
  heldAnchorOffset,
  heldLoweredPitch,
  type interpolateHandPose,
  type MeleePoseFrame,
  modelToView,
  NEUTRAL_AIM,
  type OpticZoomFrame,
  type PressCheckSample,
  readyFirearmPose,
  readyMeleePose,
  revolverChamberPoint,
  sightedFirearmModel,
  throwStanceHandOffset,
} from '@skelly/engine/pose';
import { dominantSide, firearmsCombatTuning } from '@skelly/engine/sim';
import type { Vec3 } from '@skelly/engine/world';
import { Box3, Euler, Group, MathUtils, Matrix4, type Mesh, Object3D, Quaternion, Vector3 } from 'three';
import { type CableReach, createReachMotion, type ReachPose } from './cableReach.ts';
import { createCompass } from './compass.ts';
import {
  type ActionPose,
  type FirearmAction,
  type FirearmMode,
  type HeldActionPart,
  magazineMotion,
  partMatrixAt,
  partPointAt,
  posePartShares,
  poseParts,
  poseRevolverParts,
  pressCheckWithCover,
  rackGrip,
  revolverOpenAmount,
  sampleActionPose,
  shutCoverClock,
  slideTravel,
} from './firearmModel.ts';
import { grabPose } from './grabPose.ts';
import { handlingRotation, handlingShift } from './handlingTurn.ts';
import type { HeldPresentation, HeldPresentationFrame } from './heldPresentation.ts';
import { itemLook } from './itemLook.ts';
import { disposeItemState } from './itemStateLook.ts';
import {
  createMagazineLoadFrame,
  createMagazinePress,
  createMagazineRaise,
  MAGAZINE_LOAD_POSE,
  magazinePress,
  readMagazineLoadFrame,
  stepMagazineRaise,
} from './magazineLoadPose.ts';
import { ModelFlames } from './modelFlame.ts';
import { type ComposedHeld, heldModelFrame, LENS, type ModelLibrary } from './models.ts';
import type { RemoteLamps } from './remoteLamp.ts';
import { rummageFrame, rummageGrip } from './rummagePose.ts';
import { shellLoadPose } from './shellLoadPose.ts';

const TORSO_Y_AXIS = new Vector3(0, 1, 0);
const VIEW_X_AXIS = new Vector3(1, 0, 0);

const addShadowReceiver = (parent: Object3D, child: Object3D): void => {
  parent.add(child);
  child.traverse((object) => {
    if ((object as Mesh).isMesh) {
      object.receiveShadow = true;
    }
  });
};
/** A torso arm places its held item from its own position, so it needs no separate offset. */
const ARM_PLACED = { offset: [0, 0, 0] as Vec3 };
/**
 * Presentation estimate: the pressing wrist sits beside the round, on its own side and a little above, in view
 * metres for a magazine in the right hand; the left mirrors it. Beside, not over, so the round stays in view.
 */
const THUMB_PRESS_WRIST: Vec3 = [-0.05, 0.012, 0.01];

export interface HeldFirearmPose {
  readonly uid: number;
  readonly mode: FirearmMode | 'load' | 'magazine' | 'press-check' | 'shut-cover' | 'revolver';
  readonly revolver?: import('@skelly/engine/inventory').RevolverFrame;
  readonly elapsed: number;
  readonly duration?: number;
  readonly roundType?: string;
  readonly actionOpen?: boolean;
  readonly magazine?: { readonly removeShare: number; readonly incoming?: string };
}

/** A world point the off hand reaches for, and how far it has gone from its grip there. */
interface OffHandGrip {
  readonly point: Vector3;
  readonly reach: number;
}

export interface HeldHandlingFrame extends HeldPresentationFrame {
  readonly sourceEyeMetres?: Vec3;
  readonly stockSeats?: Readonly<Record<HandSide, Vec3>> | undefined;
  readonly proneAds?: boolean | undefined;
  readonly adsEyes?: Readonly<Record<HandSide, Vec3>> | undefined;
  readonly firearms: readonly HeldFirearmPose[];
  readonly opticZoom?: OpticZoomFrame | undefined;
  readonly throwing?: { readonly chargeProgress: number };
  readonly job?: Readonly<Job> | undefined;
  readonly grab?: { readonly progress: number };
  /** The cable or pairing job a hand reaches out for. */
  readonly reach?: CableReach | undefined;
  readonly reachPose?: ReachPose | undefined;
  readonly remoteLamps?: RemoteLamps | undefined;
  /** The frame's real seconds, for the motions that outlast their job: a loading magazine's raise, a reach's return. */
  readonly dt?: number;
  /** Metres the arms and held item are raised, to show a blow deflected. */
  readonly lift?: number;
  /** How far through a climb the body is: the held item drops out of the way and the free arm braces. */
  readonly climbing?: number | undefined;
  readonly magazineRaise?: Readonly<ReturnType<typeof createMagazineRaise>>;
}

/** Metres the held item drops, and the free hand rises and reaches, through a climb. */
const CLIMB_ITEM_DROP = 0.18;
const CLIMB_BRACE_RISE = 0.12;
const CLIMB_BRACE_REACH = 0.22;

/** The arms' share of the climb pose: in over the first part of a climb and out over the last. */
const climbEnvelope = (progress: number | undefined): number =>
  progress === undefined ? 0 : Math.max(0, Math.min(1, progress / 0.15, (1 - progress) / 0.2));

/** Advance actor-owned smoothing once, then give both presentation adapters the same snapshot. */
export const createHeldAnimation = () => {
  const raise = createMagazineRaise();
  const magazine = createMagazineLoadFrame();
  const reachMotion = createReachMotion();
  return {
    advance(inventory: Inventory, handling: HeldHandlingFrame): HeldHandlingFrame {
      const running = readMagazineLoadFrame(inventory, handling.job, magazine) ? magazine : undefined;
      stepMagazineRaise(raise, running, handling.dt ?? 0);
      return {
        ...handling,
        magazineRaise: { ...raise },
        reachPose: reachMotion(handling.reach, handling.dt ?? 0),
      };
    },
  };
};

export interface ActorEyeFrame {
  readonly position: Vector3;
  readonly quaternion: Quaternion;
  readonly rotation: { readonly x?: number; readonly y: number };
}

export interface ActorViewPlacement {
  readonly poseItem: (frame: ActorItemPose) => void;
}

export interface ActorItemPose {
  readonly item: Item;
  readonly modelDefinition: ModelDef | undefined;
  readonly aimingDownSights: boolean;
  readonly firearmPose: ReturnType<HeldPresentation['firearmTransform']> | undefined;
  readonly transform: ReturnType<typeof interpolateHandPose>;
  readonly rotation: Quaternion;
  readonly handling: HeldHandlingFrame;
}

export interface HandGripReach {
  readonly palmGapMetres: number;
  readonly fullTravelGapMetres: number;
}

/** Physical movers shared by world and transitional view presentations. */
/** The held gun's readiness state: whether this item is the readiness item, and how far the aim is carried. */
const heldReadinessState = (
  readiness: HeldPresentationFrame['readiness'],
  item: Item | undefined,
  readyAmount: number,
) => {
  const isReadinessItem = readiness?.uid === item?.uid;
  const aimingDownSights = Boolean(item && isReadinessItem && readiness?.aimingDownSights);
  // The view carries the aim from hip to sights by the acquisition's share, so the gun rises with it
  // instead of switching poses when the sights complete.
  const adsAim = item && isReadinessItem ? (readiness?.adsAim ?? (aimingDownSights ? 1 : 0)) : 0;
  return { firearmReadiness: isReadinessItem ? readyAmount : 0, aimingDownSights, adsAim };
};

export class ActorAnimator {
  private readonly flames = new ModelFlames('held-light-flame');
  inventory: Pick<Inventory, 'registry' | 'hands'>;
  private simulation: Inventory | undefined;
  private readonly models: ModelLibrary | undefined;
  private readonly view: Object3D;
  private readonly torso: Object3D;
  private shoulderOf: (side: HandSide) => Vector3;
  private viewPlacement: ActorViewPlacement | undefined;
  private readonly emptyFists: boolean;
  private readonly shouldersFollowTorso: boolean;
  private drawn = '';
  /** What's drawn for each held item, by uid. */
  private readonly shown = new Map<number, Object3D>();
  private readonly compasses = new Map<number, ReturnType<typeof createCompass>>();
  private readonly firearmParts = new Map<number, { action?: FirearmAction; parts: readonly HeldActionPart[] }>();
  private readonly cylinderRounds = new Map<number, { key: string; group: Group }>();
  private readonly pumpModels = new Map<number, ModelDef>();
  /** Each held gun's slots, with what is really fitted there (`packages/deadvox/DESIGN.md`, "Piles and item models"). */
  private readonly fittedSlots = new Map<number, ComposedHeld['slots']>();
  private readonly incomingMagazines = new Map<number, { object: Object3D; model: string }>();
  private readonly loadingShells = new Map<number, Object3D>();
  /** Each held magazine's top round seat, in its model's frame, with that round's tilt. */
  private readonly magazineSeats = new Map<number, { readonly seat: Object3D; readonly tiltRadians: number }>();
  /** Each held item's lead point, the one kept out of walls: a gun's muzzle, anything else's lens. */
  private readonly leadPoints = new Map<number, Object3D>();
  /** The round the off hand presses into a magazine or strips from it; one at a time. */
  private magazineRound: { object: Object3D; type: string; uid: number } | undefined;
  private readonly magazineFrame = createMagazineLoadFrame();
  private readonly magazineRaise = createMagazineRaise();
  private readonly magazinePressPose = createMagazinePress();
  private readonly magazineTarget = new Vector3();
  private readonly magazineWrist = new Vector3();
  private readonly magazineTilt = new Quaternion();
  readonly presentation: HeldPresentation;
  private get arms() {
    return this.presentation.arms;
  }
  private get armRigs() {
    return this.presentation.armRigs;
  }
  private get handBases() {
    return this.presentation.handBases;
  }
  private get gripAnchors() {
    return this.presentation.gripAnchors;
  }
  private get holds() {
    return this.presentation.holds;
  }
  /** The sides whose hand has left its hold this frame, to work the gun; the hand then follows its forearm. */
  private readonly handsOff = new Set<HandSide>();
  private get heldByHand() {
    return this.presentation.heldByHand;
  }
  private get displayPalms() {
    return this.presentation.displayPalms;
  }
  private readonly relativeCamera = new Quaternion();
  private readonly lockedCamera = new Quaternion();
  private readonly poseRotation = new Quaternion();
  private readonly recoilRotation = new Quaternion();
  private readonly rackRotation = new Quaternion();
  private readonly aimRotation = new Quaternion();
  private readonly poseMatrix = new Matrix4();
  private readonly poseEuler = new Euler();
  private readonly handPosition = new Vector3();
  private rummageSupportRest: { arm: Group; position: Vector3 } | undefined;

  /** The player's figure row: names the arm models and how the view bends them. */
  private readonly figure: FigureDef;

  constructor(
    inventory: Pick<Inventory, 'registry' | 'hands'>,
    presentation: HeldPresentation,
    shoulderOf: (side: HandSide) => Vector3,
    { emptyFists = true, shouldersFollowTorso = true } = {},
  ) {
    this.emptyFists = emptyFists;
    this.shouldersFollowTorso = shouldersFollowTorso;
    this.inventory = inventory;
    this.simulation = inventory instanceof Inventory ? inventory : undefined;
    this.models = presentation.models;
    this.figure = presentation.figure;
    this.presentation = presentation;
    this.view = presentation.frame;
    this.torso = presentation.torso;
    this.shoulderOf = shoulderOf;
  }

  setSource(source: Pick<Inventory, 'registry' | 'hands'>): void {
    this.inventory = source;
    this.simulation = source instanceof Inventory ? source : undefined;
  }

  setShoulders(shoulderOf: (side: HandSide) => Vector3): void {
    this.shoulderOf = shoulderOf;
  }

  /** Samples simulation-owned action time and poses in the actor's eye frame. */
  update(
    main: ActorEyeFrame,
    {
      pose,
      recoil = 0,
      handling = { firearms: [] },
      viewPlacement,
      emptyFists = this.emptyFists,
      poseSource,
      clearHeldPoint,
    }: {
      emptyFists?: boolean;
      pose?: MeleePoseFrame | undefined;
      recoil?: number;
      handling?: HeldHandlingFrame;
      viewPlacement?: ActorViewPlacement;
      poseSource?: HeldPresentation | undefined;
      /** Where the holder's body lets a held item's lead point sit, in the scene's units. */
      clearHeldPoint?: ((point: Vec3) => Vec3) | undefined;
    } = {},
  ): void {
    this.viewPlacement = viewPlacement;
    const { firearms: firearmPoses, readiness } = handling;
    const renderPose = handling.grab ? grabPose(pose ?? readyMeleePose(false), handling.grab.progress) : pose;
    const baseCameraQuaternion = main.quaternion.clone();
    this.restoreRummageSupport();
    const activeEmpty =
      emptyFists ||
      Boolean(
        readiness ||
          pose?.guarding ||
          pose?.viewOrientation ||
          handling.grab ||
          handling.job ||
          handling.throwing ||
          handling.reachPose ||
          firearmPoses.length > 0,
      );
    this.sync(activeEmpty);
    this.handsOff.clear();
    this.poseFirearms(firearmPoses);
    const { loweredPitchRadians } = firearmsCombatTuning(this.inventory.registry);
    const leadingSide = this.leadingSide();
    const readyPose = readiness ? readyFirearmPose(leadingSide, this.figure.holds) : undefined;
    const aimOffHand = firearmAimOffHand(this.inventory.hands, readiness, this.firearmSupportMounted(readiness));
    const readyAmount = readiness ? Math.max(0, Math.min(1, readiness.progress)) : 0;
    const easedReady = readyAmount * readyAmount * (3 - 2 * readyAmount);
    this.torso.rotation.y = renderPose?.torsoYaw ?? 0;
    for (const side of ['right', 'left'] as const) {
      this.poseHeldHand({
        side,
        main,
        pose: renderPose,
        recoil,
        handling,
        leadingSide,
        readyPose,
        aimOffHand,
        readyAmount,
        easedReady,
        loweredPitchRadians,
      });
    }
    this.view.position.copy(main.position);
    this.view.quaternion.copy(baseCameraQuaternion);
    this.view.updateMatrixWorld(true);
    this.presentation.lightLamps(handling.remoteLamps);
    if (!poseSource) {
      this.moveHeld(handling.reachPose, clearHeldPoint);
    }
    // After the pull-back, so the support hand reaches for where the gun is drawn.
    if (aimOffHand?.mode === 'support') {
      this.placeFirearmAimSupport(aimOffHand, readiness!.uid, easedReady);
      this.view.updateMatrixWorld(true);
    }
    for (const [uid, { parts }] of this.firearmParts) {
      this.poseBoltHand(
        uid,
        firearmPoses.find((frame) => frame.uid === uid),
        parts,
      );
    }
    this.poseRummage(renderPose, handling);
    this.poseMagazineLoad(handling);
    this.poseRevolverHands(firearmPoses);
    for (const compass of this.compasses.values()) {
      compass.update(main.rotation.y);
    }
    if (poseSource) {
      this.presentation.copyPose(poseSource);
    }
    this.poseArms(firearmPoses, poseSource);
    this.view.updateMatrixWorld(true);
  }

  /** Moves the hands off their pose with what they hold: out to a job's point, then back from any wall. */
  private moveHeld(reach: ReachPose | undefined, clearHeldPoint: ((point: Vec3) => Vec3) | undefined): void {
    if (reach) {
      this.reachOut(reach);
    }
    if (clearHeldPoint) {
      this.pullHeldClear(clearHeldPoint);
    }
  }

  /** Carries a hand, and what it holds, towards a socket or box, as far as the arm goes. */
  private reachOut({ hand, point, amount }: ReachPose): void {
    const arm = this.arms.get(hand);
    const reach = this.presentation.armReach(hand);
    if (!(arm && reach)) {
      return;
    }
    const shoulder = this.view.localToWorld(this.shoulderOf(hand).clone());
    const target = new Vector3(...point).sub(shoulder).clampLength(0, reach).add(shoulder);
    const eased = amount * amount * (3 - 2 * amount);
    this.presentation.shiftHeld(hand, target.sub(arm.getWorldPosition(new Vector3())).multiplyScalar(eased));
    this.view.updateMatrixWorld(true);
  }

  /**
   * Slides each held item, with the hand on it, back toward the body until its lead point clears the wall, before
   * anything reads where the item is; see `packages/deadvox/docs/body-point-clearance.md`, "Where it lives".
   */
  private pullHeldClear(clearHeldPoint: (point: Vec3) => Vec3): void {
    for (const side of this.heldByHand.keys()) {
      const uid = this.inventory.hands[side]?.uid;
      const lead = uid === undefined ? undefined : this.leadPoints.get(uid);
      if (!lead) {
        continue;
      }
      const posed = lead.getWorldPosition(new Vector3());
      const cleared = new Vector3(...clearHeldPoint([posed.x, posed.y, posed.z]));
      if (!cleared.equals(posed)) {
        this.presentation.shiftHeld(side, cleared.sub(posed));
      }
    }
    this.view.updateMatrixWorld(true);
  }

  /** Bends each arm to its grip point, with the hand frame its hold gives it, after every mover has placed the arm. */
  private poseArms(firearmPoses: readonly HeldFirearmPose[], poseSource?: HeldPresentation): void {
    for (const [side, arm] of this.arms) {
      if (poseSource?.armRigs.has(side)) {
        continue;
      }
      const revolver = this.revolverGripFrame(side, firearmPoses);
      const displayPalm = revolver ? undefined : this.displayPalms.get(side);
      // A hand off its hold (working the action, loading) grips where its arm was moved to, not at the hold.
      const hold = this.handsOff.has(side) ? undefined : this.holds.get(side);
      const anchor = this.gripAnchors.get(side);
      anchor?.position.set(...(hold?.at ?? [0, 0, 0]));
      this.updateArmChain(side, arm, revolver ?? displayPalm ?? (hold ? anchor : undefined));
    }
  }

  private firearmSupportMounted(readiness: HeldPresentationFrame['readiness']): boolean {
    if (!readiness) {
      return false;
    }
    const firearmSide = (['right', 'left'] as const).find((hand) => this.inventory.hands[hand]?.uid === readiness.uid);
    if (!firearmSide) {
      return false;
    }
    const side = firearmSide === 'right' ? 'left' : 'right';
    const arm = this.arms.get(side);
    return arm !== undefined && arm.parent !== this.torso;
  }

  private placeFirearmAimSupport({ side, firearmSide }: FirearmAimOffHand, uid: number, easedReady: number): void {
    const arm = this.arms.get(side);
    const held = this.shown.get(uid);
    if (!(arm?.parent && held)) {
      return;
    }
    const [x, y, z] = this.figure.holds.supportForward;
    const target = held.localToWorld(new Vector3(firearmSide === 'right' ? x : -x, y, z));
    arm.position.lerp(arm.parent.worldToLocal(target), easedReady);
    this.handsOff.add(side);
  }

  private poseHeldHand({
    side,
    main,
    pose,
    recoil,
    handling,
    leadingSide,
    readyPose,
    aimOffHand,
    readyAmount,
    easedReady,
    loweredPitchRadians,
  }: {
    side: HandSide;
    main: ActorEyeFrame;
    pose: MeleePoseFrame | undefined;
    recoil: number;
    handling: HeldHandlingFrame;
    leadingSide: HandSide;
    readyPose: ReturnType<typeof readyMeleePose> | undefined;
    aimOffHand: FirearmAimOffHand | undefined;
    readyAmount: number;
    easedReady: number;
    loweredPitchRadians: number;
  }): void {
    const neutral = { offset: [0, 0, 0] as Vec3, rotation: [0, 0, 0] as Vec3 };
    const activeHand = firearmAimHandPose({ side, aimOffHand, readyPose, holds: this.figure.holds, easedReady });
    const hand = activeHand ?? pose?.[side] ?? neutral;
    const itemInHand = this.inventory.hands[side];
    const restingItem = itemInHand && handling.readiness?.uid !== itemInHand.uid && !activeHand;
    const target = restingItem ? undefined : readyPose?.[side];
    const stanceHand =
      !activeHand && target
        ? {
            offset: hand.offset.map((value, index) => value + (target.offset[index]! - value) * easedReady) as Vec3,
            rotation: hand.rotation.map(
              (value, index) => value + (target.rotation[index]! - value) * easedReady,
            ) as Vec3,
          }
        : hand;
    const base = this.handBases.get(side);
    const arm = this.arms.get(side);
    if (!(base && arm)) {
      return;
    }
    const transform = this.presentation.handTransform(side, stanceHand)!;
    this.poseRotation.setFromEuler(this.poseEuler.set(...transform.rotation, 'YXZ'));
    this.applyViewPose(main, pose, transform);
    this.lockCutBladeRoll(side, pose);
    const item = this.inventory.hands[side];
    const itemDefinition = item && defOf(this.inventory.registry, item.type);
    this.poseHeldItem({
      side,
      lookPitchRadians: main.rotation.x ?? 0,
      recoil,
      handling,
      leadingSide,
      readyAmount,
      loweredPitchRadians,
      transform,
      item,
      itemDefinition,
    });
  }

  private poseHeldItem({
    side,
    lookPitchRadians,
    recoil,
    handling,
    leadingSide,
    readyAmount,
    loweredPitchRadians,
    transform,
    item,
    itemDefinition,
  }: {
    side: HandSide;
    lookPitchRadians: number;
    recoil: number;
    handling: HeldHandlingFrame;
    leadingSide: HandSide;
    readyAmount: number;
    loweredPitchRadians: number;
    transform: ReturnType<typeof interpolateHandPose>;
    item: Item | undefined;
    itemDefinition: ReturnType<typeof defOf> | undefined;
  }): void {
    const presentation = this.heldFirearmPresentation({
      side,
      lookPitchRadians,
      handling,
      leadingSide,
      readyAmount,
      loweredPitchRadians,
      item,
      itemDefinition,
    });
    const { firearmPose, firearmReadiness, aimingDownSights, handlingTurn, modelDefinition } = presentation;
    if (firearmPose) {
      transform.offset = [...firearmPose.rootOffset];
      this.poseMatrix.makeBasis(
        new Vector3(...firearmPose.rootRotation[0]),
        new Vector3(...firearmPose.rootRotation[1]),
        new Vector3(...firearmPose.rootRotation[2]),
      );
      this.poseRotation.setFromRotationMatrix(this.poseMatrix);
    }
    const [turnPitch, turnYaw, turnRoll] = handlingTurn;
    const loweredPitch = itemDefinition?.firearm
      ? heldLoweredPitch(modelDefinition, firearmReadiness, loweredPitchRadians)
      : 0;
    const readyAim = handling.readiness?.uid === item?.uid && readyAmount >= 1 ? handling.aim : undefined;
    if (!firearmPose) {
      this.poseAim(item, readyAim);
      this.rackRotation.setFromEuler(this.poseEuler.set(loweredPitch + turnPitch, turnYaw, turnRoll, 'YXZ'));
      this.poseRotation.multiply(this.rackRotation);
    }
    const strength = Math.max(0, Math.min(1, recoil));
    const throwOffset = throwStanceHandOffset(
      side,
      handling.throwing !== undefined,
      handling.throwing?.chargeProgress ?? 0,
    );
    transform.offset = transform.offset.map((value, axis) => value + throwOffset[axis]!) as Vec3;
    transform.offset[1] += 0.012 * strength + Math.max(0, handling.lift ?? 0);
    transform.offset[2] += 0.025 * strength;
    const climb = climbEnvelope(handling.climbing);
    if (climb > 0) {
      const [drop, reach] = item ? [-CLIMB_ITEM_DROP, 0] : [CLIMB_BRACE_RISE, -CLIMB_BRACE_REACH];
      transform.offset[1] += drop * climb;
      transform.offset[2] += reach * climb;
    }
    this.recoilRotation.setFromEuler(this.poseEuler.set(-0.08 * strength, 0, 0, 'YXZ'));
    this.poseRotation.multiply(this.recoilRotation);
    this.presentation.place(side, transform, {
      rotation: this.poseRotation,
      shoulder: this.shoulderOf(side),
      firearm: Boolean(firearmPose),
    });
    if (item && itemDefinition?.firearm) {
      this.viewPlacement?.poseItem({
        item,
        modelDefinition,
        aimingDownSights,
        firearmPose,
        transform,
        rotation: this.poseRotation,
        handling,
      });
    }
  }

  /** The view's firearm pose: the aim's share of the hip pose and the sighted one, handling turn and shift included. */
  private blendedFirearmPose(
    poseInput:
      | {
          model: ModelDef;
          holds: FigureDef['holds'];
          side: HandSide;
          leadingSide: HandSide;
          twoHanded: boolean;
          progress: number;
          aimFrame: AimFrame;
          lookPitchRadians: number;
          loweredPitchRadians: number;
        }
      | undefined,
    adsAim: number,
    handling: { readonly turn: Vec3; readonly shift: Vec3 } | undefined,
  ) {
    const poseAt = (aiming: boolean) =>
      poseInput
        ? this.presentation.firearmTransform({
            ...poseInput,
            aimingDownSights: aiming,
            ...(handling ? { handlingTurn: handling.turn, handlingShift: handling.shift } : {}),
          })
        : undefined;
    const hip = poseAt(false);
    const sighted = adsAim > 0 ? poseAt(true) : undefined;
    return hip && sighted ? blendHeldFirearmTransforms(hip, sighted, adsAim) : hip;
  }

  private heldFirearmPresentation({
    side,
    lookPitchRadians,
    handling,
    leadingSide,
    readyAmount,
    loweredPitchRadians,
    item,
    itemDefinition,
  }: {
    side: HandSide;
    lookPitchRadians: number;
    handling: HeldHandlingFrame;
    leadingSide: HandSide;
    readyAmount: number;
    loweredPitchRadians: number;
    item: Item | undefined;
    itemDefinition: ReturnType<typeof defOf> | undefined;
  }) {
    const baseModel = itemDefinition?.model ? this.inventory.registry.models.get(itemDefinition.model) : undefined;
    const modelDefinition =
      item && itemDefinition?.firearm ? sightedFirearmModel(this.inventory.registry, item) : baseModel;
    const { firearmReadiness, aimingDownSights, adsAim } = heldReadinessState(handling.readiness, item, readyAmount);
    const poseInput =
      itemDefinition?.firearm && modelDefinition
        ? {
            model: modelDefinition,
            holds: this.figure.holds,
            side,
            leadingSide,
            twoHanded: Boolean(itemDefinition.twoHanded),
            progress: firearmReadiness,
            aimFrame: handling.aim ?? NEUTRAL_AIM,
            lookPitchRadians,
            loweredPitchRadians,
          }
        : undefined;
    const shown = this.blendedFirearmPose(poseInput, adsAim, undefined);
    const frame = item && handling.firearms.find((entry) => entry.uid === item.uid);
    const handlingTurn = handlingRotation(modelDefinition, side, frame, {
      x: shown?.rootOffset[0] ?? 0,
      y: shown?.rootOffset[1] ?? 0,
    });
    const firearmPose = this.blendedFirearmPose(poseInput, adsAim, {
      turn: handlingTurn,
      shift: handlingShift(modelDefinition, side, frame),
    });
    return { firearmPose, firearmReadiness, aimingDownSights, handlingTurn, modelDefinition };
  }

  private restoreRummageSupport(): void {
    // A support arm parented to an item needs its local rest restored before projecting the next frame.
    if (this.rummageSupportRest) {
      this.rummageSupportRest.arm.position.copy(this.rummageSupportRest.position);
      this.rummageSupportRest = undefined;
    }
  }

  private poseRummage(pose: MeleePoseFrame | undefined, handling: HeldHandlingFrame): void {
    if (handling.firearms.length > 0 || (handling.readiness?.progress ?? 0) > 0 || pose?.viewOrientation) {
      return;
    }
    const frame = rummageFrame(this.inventory, handling.job);
    if (!frame) {
      return;
    }
    const rests = new Map<HandSide, Vec3>();
    for (const [side, arm] of this.arms) {
      const rest = this.view.worldToLocal(arm.getWorldPosition(new Vector3()));
      rests.set(side, [rest.x, rest.y, rest.z]);
    }
    const otherSide = frame.holdingSide === 'right' ? 'left' : 'right';
    for (const side of [frame.holdingSide, otherSide] as const) {
      const arm = this.arms.get(side);
      const rest = rests.get(side);
      if (!(arm?.parent && rest)) {
        continue;
      }
      const grip = rummageGrip(rest, side, frame);
      if (arm.parent !== this.torso) {
        this.rummageSupportRest = { arm, position: arm.position.clone() };
      }
      arm.position.copy(arm.parent.worldToLocal(this.view.localToWorld(new Vector3(...grip))));
      const held = this.heldByHand.get(side);
      if (held) {
        this.placeHeldItem(held, arm, { offset: grip });
      }
      this.view.updateMatrixWorld(true);
    }
  }

  /**
   * Raises a held magazine while rounds go in or out of it, and has the other hand press each round from its job's
   * progress, so the press never shows a round the simulation hasn't moved (`packages/deadvox/DESIGN.md`, "Hands: what you see is what's there").
   */
  private magazineLoading(handling: HeldHandlingFrame) {
    const running = readMagazineLoadFrame(
      {
        hands: this.inventory.hands,
        itemByUid: (uid) => this.itemByUid(uid),
      },
      handling.job,
      this.magazineFrame,
    )
      ? this.magazineFrame
      : undefined;
    if (handling.magazineRaise) {
      Object.assign(this.magazineRaise, handling.magazineRaise);
    } else {
      stepMagazineRaise(this.magazineRaise, running, handling.dt ?? 0);
    }
    return running;
  }

  private poseMagazineLoad(handling: HeldHandlingFrame): void {
    const running = this.magazineLoading(handling);
    const { side, uid, weight } = this.magazineRaise;
    const arm = side && this.arms.get(side);
    const held = uid === undefined ? undefined : this.shown.get(uid);
    if (!(side && arm && held && weight > 0 && arm.parent === this.torso && this.inventory.hands[side]?.uid === uid)) {
      this.hideMagazineRound();
      return;
    }
    const [x, y, z] = MAGAZINE_LOAD_POSE.raised;
    this.magazineTarget.set(side === 'right' ? x : -x, y, z).applyAxisAngle(TORSO_Y_AXIS, -this.torso.rotation.y);
    const eased = weight * weight * (3 - 2 * weight);
    arm.position.lerp(this.magazineTarget, eased);
    arm.quaternion.multiply(
      this.magazineTilt.setFromAxisAngle(VIEW_X_AXIS, MAGAZINE_LOAD_POSE.raisedTiltRadians * eased),
    );
    this.placeHeldItem(held, arm, ARM_PLACED);
    this.view.updateMatrixWorld(true);
    const seat = uid === undefined ? undefined : this.magazineSeats.get(uid);
    const offArm = this.arms.get(side === 'right' ? 'left' : 'right');
    if (!(running && seat && offArm?.parent)) {
      this.hideMagazineRound();
      return;
    }
    const press = this.magazinePressPose;
    magazinePress(running, press);
    // The fingers hold the round at `press.round`; the wrist sits beside it, where the thumb presses.
    seat.seat.localToWorld(this.magazineTarget.set(...press.round));
    const [wristX, wristY, wristZ] = THUMB_PRESS_WRIST;
    this.magazineWrist.set(side === 'right' ? wristX : -wristX, wristY, wristZ).applyQuaternion(this.view.quaternion);
    this.magazineTarget.add(this.magazineWrist);
    offArm.position.lerp(offArm.parent.worldToLocal(this.magazineTarget), press.reach);
    const offHeld = this.heldByHand.get(side === 'right' ? 'left' : 'right');
    if (offHeld) {
      this.placeHeldItem(offHeld, offArm, ARM_PLACED);
    }
    this.view.updateMatrixWorld(true);
    const round = this.pressedRound(running.uid, seat, running.roundType);
    if (round) {
      // The round rides in the fingers until it seats, without becoming a second inventory item.
      offArm.getWorldPosition(this.magazineTarget).sub(this.magazineWrist);
      round.position.copy(seat.seat.worldToLocal(this.magazineTarget));
      round.visible = press.visible;
    }
  }

  /** The round model under the thumb, built once per magazine and round type. */
  private pressedRound(
    uid: number,
    seat: { readonly seat: Object3D; readonly tiltRadians: number },
    type: string | undefined,
  ): Object3D | undefined {
    const current = this.magazineRound;
    if (current && current.uid === uid && current.type === type) {
      return current.object;
    }
    current?.object.removeFromParent();
    this.magazineRound = undefined;
    const modelId = type === undefined ? undefined : defOf(this.inventory.registry, type).model;
    const object = modelId === undefined ? undefined : this.models?.part(modelId);
    if (!(type && object)) {
      return undefined;
    }
    // Tilt turns about the magazine's right, its file's -x.
    object.rotation.x = -seat.tiltRadians;
    addShadowReceiver(seat.seat, object);
    this.magazineRound = { object, type, uid };
    return object;
  }

  private hideMagazineRound(): void {
    if (this.magazineRound) {
      this.magazineRound.object.visible = false;
    }
  }

  private poseAim(item: Item | undefined, aim: AimFrame | undefined): void {
    if (!(item && aim && defOf(this.inventory.registry, item.type).firearm)) {
      return;
    }
    this.aimRotation.setFromEuler(this.poseEuler.set(aim.pitch, aim.yaw, 0, 'YXZ'));
    this.poseRotation.premultiply(this.aimRotation);
  }

  private poseFirearms(frames: readonly HeldFirearmPose[]): void {
    for (const [uid, data] of this.firearmParts) {
      this.poseFirearm(
        uid,
        data,
        frames.find((entry) => entry.uid === uid),
      );
    }
  }

  private poseFirearm(
    uid: number,
    { action, parts }: { action?: FirearmAction; parts: readonly HeldActionPart[] },
    frame: HeldFirearmPose | undefined,
  ): void {
    const item = this.itemByUid(uid);
    const modelId = item && defOf(this.inventory.registry, item.type).model;
    const definition = modelId ? this.inventory.registry.models.get(modelId) : undefined;
    if (definition?.gun?.revolver && item?.firearm?.cylinder) {
      poseRevolverParts(parts, definition.gun.revolver, item.firearm.cylinder, frame);
      this.updateRevolver(item, definition, frame);
      return;
    }
    if (!action) {
      return;
    }
    // The port cover stands as the gun's shared state says, never as one view of it does.
    const coverNode = definition?.gun?.portCover?.node;
    const cover = coverNode ? { node: coverNode, open: item?.firearm?.portCoverOpen === true } : undefined;
    if (this.poseCoverJob(uid, parts, frame, { clip: definition?.gun?.pressCheck, cover })) {
      return;
    }
    const pose = sampleActionPose(action, frame);
    const coverClock = cover?.open ? 1 : 0;
    poseParts(parts, (part) => (part.id === cover?.node ? coverClock : pose.clockOf(part)));
    this.updatePump(uid, frame, pose);
    const held = this.shown.get(uid);
    if (held && !this.pumpModels.has(uid)) {
      const magazineGrip = this.poseMagazine(uid, frame);
      this.reachOffHand(
        uid,
        held,
        pose.mode === 'hand' && action ? this.rackHandGrip(held, action, parts, frame!) : magazineGrip,
      );
    }
  }

  private poseBoltHand(uid: number, frame: HeldFirearmPose | undefined, parts: readonly HeldActionPart[]): void {
    const knob = parts.find((part) => part.id === 'knob' && hasHinge(part.motion));
    if (!knob) {
      return;
    }
    const side = this.inventory.hands.right?.uid === uid ? 'right' : 'left';
    const arm = this.arms.get(side);
    if (!arm?.parent) {
      return;
    }
    if (frame?.mode === 'hand') {
      knob.node.updateWorldMatrix(true, true);
      const point = new Box3().setFromObject(knob.node).getCenter(new Vector3());
      arm.position.copy(arm.parent.worldToLocal(point));
      this.handsOff.add(side);
    }
  }

  /**
   * Moves each action part by its share of its stroke and the off hand from its grip toward the charging handle's grip
   * point, which rides the handle, and the ejection port, by the clip's weight on each.
   */
  private posePressCheck(uid: number, parts: readonly HeldActionPart[], sample: PressCheckSample): void {
    posePartShares(parts, sample.parts);
    const held = this.shown.get(uid);
    if (!held) {
      return;
    }
    held.updateMatrixWorld(true);
    const reach = sample.offHand.handle + sample.offHand.port;
    const point = new Vector3();
    const handle = parts.find((part) => part.handGrip && !part.modes.includes('fire'));
    if (handle?.node.parent && sample.offHand.handle > 0) {
      const grip = handle.node.parent.localToWorld(partPointAt(handle, handle.handGrip!, sample.parts[handle.id] ?? 0));
      point.addScaledVector(grip, sample.offHand.handle);
    }
    const port = this.portPoint(uid);
    if (port && sample.offHand.port > 0) {
      point.addScaledVector(port, sample.offHand.port);
    }
    this.reachOffHand(uid, held, reach > 0 ? { point: point.divideScalar(reach), reach } : undefined);
  }

  /** Poses a press check or a shut-cover job, the jobs whose hand works the port; false when neither is playing. */
  private poseCoverJob(
    uid: number,
    parts: readonly HeldActionPart[],
    frame: HeldFirearmPose | undefined,
    {
      clip,
      cover,
    }: {
      readonly clip: NonNullable<ModelDef['gun']>['pressCheck'];
      readonly cover: { readonly node: string; readonly open: boolean } | undefined;
    },
  ): boolean {
    if (clip && frame?.mode === 'press-check') {
      this.posePressCheck(uid, parts, pressCheckWithCover(clip, frame, cover));
      return true;
    }
    if (cover && frame?.mode === 'shut-cover') {
      this.poseShutCover(uid, parts, cover.node, frame);
      return true;
    }
    return false;
  }

  /** The shut-cover job: the cover eases shut while the off hand rests at the port that shuts it. */
  private poseShutCover(uid: number, parts: readonly HeldActionPart[], node: string, frame: HeldFirearmPose): void {
    const clock = shutCoverClock(frame);
    poseParts(parts, (part) => (part.id === node ? clock : 0));
    const held = this.shown.get(uid);
    if (!held) {
      return;
    }
    held.updateMatrixWorld(true);
    const port = this.portPoint(uid);
    this.reachOffHand(uid, held, port ? { point: port, reach: 1 } : undefined);
  }

  /** The held gun's ejection port in world space, from its model's anchor. */
  private portPoint(uid: number): Vector3 | undefined {
    const item = this.itemByUid(uid);
    const modelId = item && defOf(this.inventory.registry, item.type).model;
    const anchor = modelId ? this.inventory.registry.models.get(modelId)?.anchors?.ejection : undefined;
    const root = this.shown.get(uid)?.children[0];
    return anchor && root ? heldModelFrame(root).localToWorld(new Vector3(...anchor)) : undefined;
  }

  /** Where the off hand holds the charging handle through a hand cycle: on its middle, rearmost once it lets go. */
  private rackHandGrip(
    held: Object3D,
    action: FirearmAction,
    parts: readonly HeldActionPart[],
    frame: HeldFirearmPose,
  ): OffHandGrip | undefined {
    // A handle of its own moves only by hand; otherwise the hand works the carrier, as on an AK.
    const handle =
      parts.find((part) => part.modes.includes('hand') && !part.modes.includes('fire')) ??
      parts.find((part) => part.modes.includes('hand'));
    const { reach, simSeconds } = rackGrip(action, frame.elapsed, frame.duration);
    const parent = handle?.node.parent;
    if (!(handle?.motion && parent && reach > 0)) {
      return undefined;
    }
    held.updateMatrixWorld(true);
    const clock = actionClock(action, 'hand', handle.motion.stops, simSeconds);
    if (handle.handGrip) {
      return { point: parent.localToWorld(partPointAt(handle, handle.handGrip, clock)), reach };
    }
    const middle = new Box3().setFromObject(handle.node).getCenter(new Vector3());
    const now = parent.localToWorld(handle.node.position.clone());
    const gripped = parent.localToWorld(new Vector3().setFromMatrixPosition(partMatrixAt(handle, clock)));
    return { point: middle.add(gripped.sub(now)), reach };
  }

  /** Plays a magazine job on the held gun: the fitted one leaves the well, the new one seats; returns the hand's grip. */
  private poseMagazine(uid: number, frame: HeldFirearmPose | undefined): OffHandGrip | undefined {
    const slot = this.fittedSlots.get(uid)?.magazine;
    if (!slot) {
      return undefined;
    }
    const motion =
      frame?.mode === 'magazine' && frame.magazine && frame.duration !== undefined
        ? magazineMotion(frame.elapsed, frame.duration, frame.magazine.removeShare)
        : undefined;
    const fitted = slot.model && slot.modelId ? { object: slot.model, model: slot.modelId } : undefined;
    if (fitted) {
      fitted.object.visible = motion === undefined || motion.outgoing !== undefined;
      this.placeMagazine(fitted, motion?.outgoing ?? 0);
    }
    const incoming = this.incomingMagazine(
      uid,
      slot.frame,
      motion?.incoming === undefined ? undefined : frame?.magazine?.incoming,
    );
    if (incoming) {
      this.placeMagazine(incoming, motion!.incoming!);
    }
    const moving = motion?.outgoing === undefined ? incoming : fitted;
    const bounds = moving && this.models?.partBounds(moving.model);
    if (!(moving && bounds && motion && motion.reach > 0)) {
      return undefined;
    }
    moving.object.updateWorldMatrix(true, false);
    return { point: moving.object.localToWorld(bounds.getCenter(new Vector3())), reach: motion.reach };
  }

  /** Slides a magazine out of its well along the slot's down axis by its own height, so it just clears. */
  private placeMagazine({ object, model }: { object: Object3D; model: string }, out: number): void {
    const bounds = this.models?.partBounds(model);
    const height = bounds ? bounds.max.y - bounds.min.y : 0;
    object.position.set(0, -out * height, 0);
  }

  /** The magazine a change is seating, drawn in the slot until the job ends; none outside its insert phase. */
  private incomingMagazine(
    uid: number,
    slot: Object3D,
    model: string | undefined,
  ): { object: Object3D; model: string } | undefined {
    const current = this.incomingMagazines.get(uid);
    if (current && current.model === model) {
      return current;
    }
    current?.object.removeFromParent();
    this.incomingMagazines.delete(uid);
    const object = model === undefined ? undefined : this.models?.part(model);
    if (!(model && object)) {
      return undefined;
    }
    addShadowReceiver(slot, object);
    const entry = { object, model };
    this.incomingMagazines.set(uid, entry);
    return entry;
  }

  /** Moves a two-handed gun's off hand from its grip toward `grip`, or back onto its grip without one. */
  private reachOffHand(uid: number, held: Object3D, grip: OffHandGrip | undefined): void {
    const side = this.inventory.hands.right?.uid === uid ? 'left' : 'right';
    const arm = this.arms.get(side);
    const base = this.handBases.get(side);
    if (!(arm && base && arm.parent === held)) {
      return;
    }
    arm.position.set(...base);
    if (grip) {
      held.updateMatrixWorld(true);
      arm.position.lerp(held.worldToLocal(grip.point.clone()), grip.reach);
      this.handsOff.add(side);
    }
  }

  private cylinderRoundGroup(item: Item, model: ModelDef): Group {
    const roundModels = item.firearm!.cylinder!.chambers.map((chamber) => {
      if (chamber.state === 'empty') {
        return null;
      }
      if (chamber.state === 'round') {
        return defOf(this.inventory.registry, chamber.roundType).model;
      }
      return [...this.inventory.registry.models.values()].find(
        (candidate) => candidate.gun?.calibre === model.gun?.calibre && candidate.id.startsWith('case_'),
      )?.id;
    });
    const key = JSON.stringify(roundModels.map((id) => [id, id && this.models?.has(id)]));
    const current = this.cylinderRounds.get(item.uid);
    if (current?.key === key) {
      return current.group;
    }
    current?.group.removeFromParent();
    const group = new Group();
    roundModels.forEach((id, index) => {
      const object = id ? this.models?.part(id) : undefined;
      if (object) {
        object.userData.chamber = index;
        group.add(object);
      }
    });
    heldModelFrame(this.shown.get(item.uid)!.children[0]!).add(group);
    this.cylinderRounds.set(item.uid, { key, group });
    return group;
  }

  private updateRevolver(item: Item, model: ModelDef, frame: HeldFirearmPose | undefined): void {
    const cylinder = item.firearm!.cylinder!;
    const data = model.gun!.revolver!;
    const target = frame?.revolver?.chamber ?? cylinder.aligned;
    const progress = Math.min(1, (frame?.elapsed ?? 0) / (frame?.duration ?? 1));
    const opening = revolverOpenAmount(cylinder.open, frame?.revolver?.step, progress);
    for (const object of this.cylinderRoundGroup(item, model).children) {
      object.position.set(
        ...revolverChamberPoint(
          data,
          Number(object.userData.chamber),
          cylinder.open ? target : cylinder.aligned,
          opening,
        ),
      );
      object.quaternion.setFromAxisAngle(new Vector3(...data.crane.axis), data.crane.openRadians * opening);
    }
  }

  private poseRevolverHands(frames: readonly HeldFirearmPose[]): void {
    for (const item of Object.values(this.inventory.hands)) {
      const modelId = item && defOf(this.inventory.registry, item.type).model;
      const model = modelId ? this.inventory.registry.models.get(modelId) : undefined;
      if (item?.firearm?.cylinder && model?.gun?.revolver) {
        this.revolverLoadingHand(
          item,
          model,
          frames.find((frame) => frame.uid === item.uid),
        );
      }
    }
  }

  private revolverGripFrame(side: HandSide, frames: readonly HeldFirearmPose[]): Object3D | undefined {
    const loading = frames.find((frame) => frame.revolver?.step === 'load');
    return loading && !this.inventory.hands[side] ? this.shown.get(loading.uid) : undefined;
  }

  private revolverLoadingHand(item: Item, model: ModelDef, frame: HeldFirearmPose | undefined): void {
    const held = this.shown.get(item.uid)!;
    const side = this.inventory.hands.right?.uid === item.uid ? 'left' : 'right';
    const cylinder = item.firearm!.cylinder!;
    const target = frame?.revolver?.chamber ?? cylinder.aligned;
    const point = revolverChamberPoint(model.gun!.revolver!, target, target, cylinder.open ? 1 : 0);
    const port = modelToView(model, point.map((value, index) => value - model.grip!.at[index]!) as Vec3);
    const arm = this.arms.get(side);
    held.updateWorldMatrix(true, false);
    const rest = arm?.parent ? (held.worldToLocal(arm.getWorldPosition(new Vector3())).toArray() as Vec3) : undefined;
    const tuning = defOf(this.inventory.registry, item.type).firearm!.revolver!.loadPose;
    const feed =
      frame?.revolver?.step === 'load' && rest
        ? shellLoadPose(rest, port, side, { ...frame, feed: tuning })
        : undefined;
    const reaching = feed?.wrist ?? (frame?.revolver?.step === 'pick' ? port : undefined);
    if (arm?.parent && reaching && !this.inventory.hands[side]) {
      arm.position.copy(arm.parent.worldToLocal(held.localToWorld(new Vector3(...reaching))));
      this.handsOff.add(side);
    }
    this.poseLoadingShell(item.uid, held, frame?.roundType, feed);
  }

  private updatePump(uid: number, frame: HeldFirearmPose | undefined, pose: ActionPose): void {
    const model = this.pumpModels.get(uid);
    const held = this.shown.get(uid);
    if (!(model && held)) {
      return;
    }
    const side = this.inventory.hands.right?.uid === uid ? 'left' : 'right';
    const arm = this.arms.get(side);
    const base = this.handBases.get(side);
    const part = model.gun?.action?.parts.forend;
    if (arm && base) {
      arm.position.set(...base);
      if (part) {
        const [x, y, z] = slideTravel(part.motion);
        const clock = pose.clockOf(part);
        arm.position.add(new Vector3(...modelToView(model, [x * clock, y * clock, z * clock])));
      }
    }
    const feed =
      frame?.mode === 'load' && arm && base
        ? shellLoadPose(base, heldAnchorOffset(model, 'loading_port'), side, {
            ...frame,
            topFeed: model.gun?.action !== undefined && isBoltAction(model.gun.action),
          })
        : undefined;
    if (feed) {
      arm?.position.set(...feed.wrist);
      this.handsOff.add(side);
    }
    this.poseLoadingShell(uid, held, frame?.roundType, feed);
  }

  private poseLoadingShell(
    uid: number,
    held: Object3D,
    roundType: string | undefined,
    feed: ReturnType<typeof shellLoadPose>,
  ): void {
    if (!feed) {
      this.loadingShells.get(uid)?.removeFromParent();
      this.loadingShells.delete(uid);
      return;
    }
    let shell = this.loadingShells.get(uid);
    if (!shell && roundType) {
      const id = defOf(this.inventory.registry, roundType).model;
      shell = id ? this.models?.held(id)?.root : undefined;
      if (shell) {
        addShadowReceiver(held, shell);
        this.loadingShells.set(uid, shell);
      }
    }
    if (shell) {
      // The round follows the feeding wrist until seated, without becoming a second inventory item.
      shell.position.set(...feed.shell);
      const model = this.pumpModels.get(uid);
      if (model?.gun?.action && isBoltAction(model.gun.action)) {
        const direction = new Vector3(...heldAnchorOffset(model, 'loading_port')).sub(shell.position);
        if (direction.lengthSq() > 0) {
          shell.quaternion.setFromUnitVectors(new Vector3(1, 0, 0), direction.normalize());
        }
      }
      shell.visible = feed.visible;
    }
  }

  /** Keep the cutting edge's rest orientation while preserving the target forward axis. */
  private lockCutBladeRoll(side: HandSide, pose: MeleePoseFrame | undefined): void {
    const item = this.inventory.hands[side];
    const kind = item && defOf(this.inventory.registry, item.type).weapon?.melee?.type;
    if (!kind || this.inventory.registry.meleeClasses.get(kind)?.pose !== 'cut') {
      return;
    }
    const rest = readyMeleePose(true, this.figure.holds, this.leadingSide())[side];
    const restOrientation = new Quaternion().setFromEuler(this.poseEuler.set(...rest.rotation, 'YXZ'));
    if (pose?.viewOrientation) {
      restOrientation.premultiply(this.relativeCamera);
    }
    const restForward = new Vector3(0, 0, -1).applyQuaternion(restOrientation).normalize();
    const currentForward = new Vector3(0, 0, -1).applyQuaternion(this.poseRotation).normalize();
    const swing = new Quaternion().setFromUnitVectors(restForward, currentForward);
    this.poseRotation.copy(swing.multiply(restOrientation));
  }

  private applyViewPose(
    main: ActorEyeFrame,
    pose: MeleePoseFrame | undefined,
    transform: ReturnType<typeof interpolateHandPose>,
  ): void {
    if (!pose?.viewOrientation) {
      return;
    }
    this.lockedCamera.setFromEuler(this.poseEuler.set(pose.viewOrientation.pitch, pose.viewOrientation.yaw, 0, 'YXZ'));
    this.relativeCamera.copy(main.quaternion).invert().multiply(this.lockedCamera);
    this.handPosition.set(...transform.offset).applyQuaternion(this.relativeCamera);
    transform.offset = [this.handPosition.x, this.handPosition.y, this.handPosition.z];
    this.poseRotation.premultiply(this.relativeCamera);
  }

  private placeHeldItem(held: Object3D, arm: Group, transform: { offset: Vec3 }): void {
    this.presentation.placeHeld(held, arm, transform, this.poseRotation);
  }

  private itemByUid(uid: number): Item | undefined {
    return (
      this.simulation?.itemByUid(uid) ?? Object.values(this.inventory.hands).find((candidate) => candidate?.uid === uid)
    );
  }

  private leadingSide(): HandSide {
    if (this.simulation) {
      return dominantSide(this.simulation.character);
    }
    return this.inventory.hands.left ? 'left' : 'right';
  }

  modelOf(item: Item): Object3D | undefined {
    return this.shown.get(item.uid);
  }

  /**
   * How far the palm on `side` sits from a held firearm's hand-grip contact, and how far that part sits from its
   * full travel, for browser stages that check a hand rack carries the part all the way.
   */
  handGripReach(uid: number, side: HandSide): HandGripReach | undefined {
    const part = this.firearmParts.get(uid)?.parts.find((candidate) => candidate.handGrip);
    const parent = part?.node.parent;
    const rig = this.presentation.armRigs.get(side);
    if (!(part?.handGrip && parent && rig)) {
      return undefined;
    }
    const open = openClock(part.motion);
    const contact = parent.localToWorld(partPointAt(part, part.handGrip, open));
    return {
      palmGapMetres: rig.hand.getWorldPosition(new Vector3()).distanceTo(contact),
      fullTravelGapMetres: part.node.position.distanceTo(new Vector3().setFromMatrixPosition(partMatrixAt(part, open))),
    };
  }

  slotModelOf(item: Item, slot: string): Object3D | undefined {
    return this.fittedSlots.get(item.uid)?.[slot]?.model;
  }

  /** Rebuilds what's held when the hands changed or a model loaded. */
  private sync(activeEmpty: boolean): void {
    const { right, left } = this.inventory.hands;
    // Charge drain and unrelated model loads must not discard the materials' compiled programs. An arm is rigged only
    // once every model it is made of has loaded, the ones mounted on it too.
    const version = JSON.stringify([
      ...(['rightArm', 'leftArm'] as const).map((part) =>
        figurePartModels(this.figure, part).map((id) => this.models?.has(id)),
      ),
      ...[right, left].map((item) => {
        if (!item) {
          return null;
        }
        const look = itemLook(this.inventory.registry, item);
        return [
          item.uid,
          item.type,
          look?.key,
          look && [look.model, ...look.slots.flatMap((slot) => slot.model ?? [])].map((id) => this.models?.has(id)),
        ];
      }),
      activeEmpty,
    ]);
    if (version === this.drawn) {
      return;
    }
    this.drawn = version;
    this.disposeCompasses();
    this.clearArms();
    this.shown.clear();
    this.firearmParts.clear();
    this.cylinderRounds.clear();
    this.pumpModels.clear();
    this.fittedSlots.clear();
    this.incomingMagazines.clear();
    this.loadingShells.clear();
    this.magazineSeats.clear();
    this.leadPoints.clear();
    this.magazineRound = undefined;
    this.handBases.clear();
    this.heldByHand.clear();
    this.displayPalms.clear();
    const { hands } = this.inventory;
    this.syncHand('right', hands.right);
    this.syncHand('left', hands.left);
    if (activeEmpty) {
      this.syncFistHand('right');
      this.syncFistHand('left');
    }
  }

  private disposeCompasses(): void {
    for (const compass of this.compasses.values()) {
      compass.dispose();
    }
    this.compasses.clear();
  }

  /** Releases the spike's owned display resources on page teardown too. */
  dispose(): void {
    this.disposeCompasses();
    this.clearArms();
    this.presentation.dispose();
    this.flames.dispose();
    this.shown.clear();
    this.heldByHand.clear();
    // A bfcache pageshow may resume this owner; its next update must rebuild disposed displays.
    this.drawn = '';
  }

  /** Detaches the arms before rebuilding the hands scene; their meshes are the model library's shared copies. */
  private clearArms(): void {
    this.presentation.clear();
  }

  /**
   * Bends the arm from its shoulder to its grip point, in the view's frame. The hand takes `gripFrame` when it has
   * one (a screen's back, a revolver being loaded, a long gun's authored hold), else it continues the forearm.
   */
  private updateArmChain(side: HandSide, arm: Group, gripFrame: Object3D | undefined): void {
    if (!this.armRigs.has(side)) {
      return;
    }
    const baseShoulder = this.shoulderOf(side);
    const shoulder =
      this.shouldersFollowTorso && arm.parent === this.torso
        ? this.view.worldToLocal(this.torso.localToWorld(baseShoulder))
        : baseShoulder;
    this.presentation.solve(side, shoulder, gripFrame);
  }

  private syncFistHand(side: HandSide): void {
    if (!this.inventory.hands[side]) {
      this.presentation.addFist(side);
    }
  }

  private syncHand(side: HandSide, item: Item | undefined): void {
    if (!item) {
      return;
    }
    const held = this.presentation.addItem(side, item, (value) => this.shape(value));
    addShadowReceiver(this.view, held);
    this.shown.set(item.uid, held);
    const lead = this.leadPoints.get(item.uid) ?? held.getObjectByName(LENS);
    if (lead) {
      this.leadPoints.set(item.uid, lead);
    }
  }

  private shape(item: Item): Object3D {
    const model = this.presentation.model(item);
    try {
      return this.dressHeld(item, model);
    } catch (error) {
      // Not yet in the held group, so `clear` would not find it.
      if (model) {
        disposeItemState(model.root);
      }
      throw error;
    }
  }

  private dressHeld(item: Item, model: ReturnType<HeldPresentation['model']>): Object3D {
    const def = defOf(this.inventory.registry, item.type);
    // Until its model loads, a held display shows the placeholder any item does.
    if (def.heldDisplay === HELD_DISPLAY_KIND.compass && model) {
      const definition = this.inventory.registry.models.get(def.model!);
      if (!(definition?.display && definition.anchors?.needle_mount && definition.dial)) {
        throw new Error(`Held compass ${item.type} needs a model with a display, a needle_mount anchor and a dial`);
      }
      const compass = createCompass({
        root: model.root,
        display: definition.display,
        needleMount: definition.anchors.needle_mount,
        dial: definition.dial,
      });
      this.compasses.set(item.uid, compass);
      return compass.group;
    }
    if (model) {
      this.flames.onModel(this.inventory.registry, item, model.root, heldModelFrame);
      const [top] = this.inventory.registry.models.get(def.model!)?.gun?.rounds ?? [];
      if (top) {
        const seat = new Object3D();
        seat.position.set(...top.at);
        heldModelFrame(model.root).add(seat);
        this.magazineSeats.set(item.uid, { seat, tiltRadians: MathUtils.degToRad(top.tilt) });
      }
      const muzzle = this.inventory.registry.models.get(def.model!)?.anchors?.muzzle;
      if (muzzle) {
        const lead = new Object3D();
        lead.position.set(...muzzle);
        heldModelFrame(model.root).add(lead);
        this.leadPoints.set(item.uid, lead);
      }
      this.registerFirearmModel(item.uid, this.inventory.registry.models.get(def.model!)!, model);
      return model.root;
    }
    return this.presentation.fallback(item, (color) => this.flames.mesh(color));
  }

  private registerFirearmModel(
    uid: number,
    definition: ModelDef,
    model: NonNullable<ReturnType<ModelLibrary['heldLook']>>,
  ): void {
    const action = definition.gun?.action;
    this.fittedSlots.set(uid, model.slots);
    if (action || definition.gun?.revolver) {
      this.firearmParts.set(uid, { ...(action ? { action } : {}), parts: model.parts });
      if (definition.gun?.internalMagazine) {
        this.pumpModels.set(uid, definition);
      }
    }
  }
}
