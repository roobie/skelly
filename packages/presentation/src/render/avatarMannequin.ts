// Debug mannequin: a second world body, drawn by the player's own figure code, stood near the player so
// each avatar pose can be judged from outside. It is a drawing only: no simulation, collision or save knows it.

import type { FigureDef, ModelDef, Registry, WearSlot, WieldMotionFiles } from '@skelly/engine/content';
import type { Item } from '@skelly/engine/inventory';
import type { PlayerStance } from '@skelly/engine/pose';
import type { Body, Vec3 } from '@skelly/engine/world';
import { Group, type Object3D } from 'three';
import { heldItemPoses, type ItemHoldPose } from './heldPresentation.ts';
import type { ModelLibrary } from './models.ts';
import { type PlayerFigurePose, PlayerMeshes } from './playerFigure.ts';

/** Radians of gait phase per real second while the mannequin walks. */
const GAIT_RATE = 6;

/** One way the world body can be drawn: a stance, standing still or walking. */
export interface AvatarPose {
  name: string;
  stance: PlayerStance;
  moving: boolean;
  /** Whether this ordinary hold is derived from `heldItemPoses`. */
  catalogue?: boolean;
  hold?: ItemHoldPose;
  secondaryHold?: ItemHoldPose;
  /** Overrides the selected hold's ordinary readiness for a debug comparison pose. */
  ready?: boolean;
  /** Displays firearm aim using the same readiness owner as the player. */
  aim?: boolean;
  emptyFists?: boolean;
}

/** Every pose the figure row defines: standing and each stance it poses, each still and walking. */
const avatarPoses = (figure: FigureDef, registry: Registry): AvatarPose[] => {
  const posed = Object.keys(figure.stancePoses).filter((key) => key !== 'blendRealSeconds') as PlayerStance[];
  const stances = (['standing', ...posed] as PlayerStance[]).flatMap((stance) => [
    { name: stance, stance, moving: false },
    { name: `${stance}-walking`, stance, moving: true },
  ]);
  const enGarde = (name: string, hold?: ItemHoldPose, secondaryHold?: ItemHoldPose): AvatarPose => ({
    name,
    stance: 'standing',
    moving: false,
    ...(hold ? { hold } : {}),
    ...(secondaryHold ? { secondaryHold } : {}),
    ready: true,
    emptyFists: true,
  });
  const candidates = [...registry.items.values()];
  const handItem = candidates.find(
    (item) => item.model && !item.twoHanded && !item.firearm && !item.heldDisplay && !item.weapon?.melee,
  );
  const meleeItem = candidates.find((item) => item.weapon?.melee && !item.twoHanded) ?? handItem;
  const handHold = (item: NonNullable<typeof handItem>, side: 'right' | 'left'): ItemHoldPose => ({
    name: `${item.id}-${side}-ready`,
    itemType: item.id,
    side,
    ready: true,
  });
  const guardSamples = meleeItem && handItem ? [handHold(meleeItem, 'right'), handHold(handItem, 'left')] : undefined;
  const firearm = candidates.find((item) => item.id === 'revolver_357');
  const firearmAim = firearm ? handHold(firearm, 'right') : undefined;
  return [
    ...stances,
    enGarde('en-garde'),
    ...(firearmAim
      ? [{ name: 'aim-firearm', stance: 'standing' as const, moving: false, hold: firearmAim, aim: true }]
      : []),
    ...(guardSamples
      ? [
          enGarde('en-garde-crowbar-right', guardSamples[0]),
          enGarde('en-garde-canned-beans-left', guardSamples[1]),
          enGarde('en-garde-crowbar-right-canned-beans-left', ...guardSamples),
        ]
      : []),
    ...heldItemPoses(registry).map(
      (hold): AvatarPose => ({
        name: hold.name,
        stance: 'standing',
        moving: false,
        catalogue: true,
        hold,
      }),
    ),
  ];
};

export interface MannequinFigure {
  registry: Registry;
  debug: boolean;
  blockSize: number;
  figure: FigureDef;
  modelDefs: ReadonlyMap<string, Pick<ModelDef, 'anchors'>>;
  models: ModelLibrary;
  wieldMotionFiles?: WieldMotionFiles | undefined;
}

/** The mannequin a debug run asks for and what it wears, as the product read them from its page. */
export interface MannequinRequest {
  readonly mannequin?: string | undefined;
  readonly mannequinWear?: readonly string[] | undefined;
}

/** The requested mannequin, added to the scene; undefined when debug is off or none is requested. */
export const createAvatarMannequin = (
  scene: Object3D,
  { debug, blockSize, figure, modelDefs, models, registry, wieldMotionFiles }: MannequinFigure,
  { mannequin: requested, mannequinWear = [] }: MannequinRequest = {},
): AvatarMannequin | undefined => {
  if (!debug || requested === undefined) {
    return undefined;
  }
  const meshes = new PlayerMeshes(blockSize, figure, modelDefs, models, wieldMotionFiles);
  const mannequin = new AvatarMannequin(meshes, avatarPoses(figure, registry), {
    registry,
    blockSize,
    placement: figure.mannequinPlacement,
    requested,
    wear: mannequinWear.filter(Boolean),
  });
  scene.add(mannequin.group);
  return mannequin;
};

export class AvatarMannequin {
  readonly group = new Group();
  readonly poses: readonly AvatarPose[];
  private readonly blockSize: number;
  private readonly registry: Registry;
  private readonly samples = new Map<string, Item>();
  private readonly placement: FigureDef['mannequinPlacement'];
  private readonly meshes: PlayerMeshes;
  private index: number;
  private placed = false;
  private readonly body: Body = { pos: [0, 0, 0], vel: [0, 0, 0], halfWidth: 0, height: 0, onGround: true };
  private readonly figurePose: PlayerFigurePose;
  /** The player as last synced, which `place` stands the mannequin by. */
  private readonly playerPosition: Vec3 = [0, 0, 0];
  private playerYaw = 0;

  constructor(
    meshes: PlayerMeshes,
    poses: readonly AvatarPose[],
    {
      blockSize,
      placement,
      requested,
      registry,
      wear = [],
    }: {
      blockSize: number;
      placement: FigureDef['mannequinPlacement'];
      requested: string;
      registry: Registry;
      wear?: readonly string[];
    },
  ) {
    this.blockSize = blockSize;
    this.registry = registry;
    this.placement = placement;
    this.meshes = meshes;
    this.poses = poses;
    this.index = Math.max(
      0,
      poses.findIndex((pose) => pose.name === requested),
    );
    this.figurePose = {
      body: this.body,
      yaw: 0,
      stepOffset: 0,
      gaitPhase: 0,
      moving: false,
      stance: 'standing',
      dt: 0,
      thirdPerson: true,
    };
    const worn: Partial<Record<WearSlot, Item>> = Object.create(null);
    for (const type of wear) {
      const slot = registry.items.get(type)?.wearable?.slot;
      if (!slot || worn[slot]) {
        throw new Error(`Invalid or overlapping mannequin garment: ${type}`);
      }
      worn[slot] = this.sample(type);
    }
    this.figurePose.wornItems = { registry, worn };
    this.group.add(meshes.group);
  }

  dispose(): void {
    this.meshes.dispose();
  }

  get pose(): AvatarPose {
    return this.poses[this.index]!;
  }

  /** Where the mannequin stands, in blocks. */
  get position(): Readonly<Vec3> {
    return this.body.pos;
  }

  /** Moves to the next pose, or the previous one for a negative `delta`, wrapping round. */
  step(delta: number): void {
    this.index = (this.index + delta + this.poses.length) % this.poses.length;
  }

  /** Stands the mannequin ahead and aside of the player as last synced, facing back, and keeps it there. */
  place(): void {
    const [x, y, z] = this.playerPosition;
    const yaw = this.playerYaw;
    const ahead = this.placement.aheadMetres / this.blockSize;
    const aside = this.placement.asideMetres / this.blockSize;
    this.body.pos[0] = x - Math.sin(yaw) * ahead + Math.cos(yaw) * aside;
    this.body.pos[1] = y;
    this.body.pos[2] = z - Math.cos(yaw) * ahead - Math.sin(yaw) * aside;
    this.figurePose.yaw = yaw + Math.PI;
  }

  /** The first call places the mannequin by the player; later calls keep it where it stands. */
  sync(playerPosition: Vec3, playerYaw: number, dt: number): void {
    const { figurePose } = this;
    this.playerPosition[0] = playerPosition[0];
    this.playerPosition[1] = playerPosition[1];
    this.playerPosition[2] = playerPosition[2];
    this.playerYaw = playerYaw;
    if (!this.placed) {
      this.placed = true;
      this.place();
    }
    const { moving, stance, hold, secondaryHold, ready, aim, emptyFists } = this.pose;
    const hands: Partial<Record<'right' | 'left', Item>> = {};
    for (const sample of [hold, secondaryHold]) {
      if (!sample) {
        continue;
      }
      hands[sample.side] = this.sample(sample.itemType);
    }
    figurePose.heldItems = { registry: this.registry, hands };
    const aimed = aim && hold ? { uid: hands[hold.side]!.uid, progress: 1, aimingDownSights: false } : undefined;
    figurePose.holdReady = ready ?? hold?.ready ?? emptyFists ?? false;
    figurePose.emptyFists = emptyFists ?? false;
    figurePose.gaitPhase += dt * GAIT_RATE;
    figurePose.moving = moving;
    figurePose.stance = stance;
    figurePose.dt = dt;
    this.meshes.sync(figurePose);
    this.meshes.syncHeldView(undefined, { firearms: [], ...(aimed ? { readiness: aimed } : {}) });
  }

  private sample(type: string): Item {
    let item = this.samples.get(type);
    if (!item) {
      // Samples are presentation only, with no simulation ownership or persistence.
      item = { uid: this.samples.size + 1, type, count: 1, condition: 1 };
      this.samples.set(type, item);
    }
    return item;
  }
}
