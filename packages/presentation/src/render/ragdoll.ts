import { hash3 } from '@skelly/engine/math';
import {
  applyPoint,
  type Bone,
  type BuiltBone,
  bodySkeleton,
  boneTransforms,
  boneVoxelCentres,
  type Mat3,
  massProperties,
  mat3ToQuat,
  mulMM,
  mulMV,
  type Pose,
  quatToMat3,
  rotY,
  type Transform,
  transpose,
  type Vec3,
  voxelBounds,
} from '@skelly/engine/pose';
import { type RampCell, rampPrisms } from '@skelly/engine/world';
import RAPIER from './ragdollRapier.ts';
import { angularVelocity, type RigidBody, type RigidWorld } from './rigidImpulse.ts';

/** How a corpse is launched: speeds, lift and spread of the body's first motion. */
interface Motion {
  launchSpeed: number;
  upwardLift: number;
  spinSpeed: number;
  seedSpread: number;
  hitDirectionWeight: number;
}

/** A bone group the solver moves as one body, and the limits of its joint to its parent group. */
interface RagdollGroupRule {
  readonly bones: readonly string[];
  readonly limits: readonly (readonly number[])[] | null;
}

/**
 * The product's corpse physics tuning, which the product entry passes in; presentation names no product path.
 * See `docs/decisions/0009-content-defined-products.md`, "Package boundaries".
 */
export interface RagdollConfig {
  readonly timestepRealSeconds: number;
  readonly maxStepsPerFrame: number;
  readonly stepBudget: number;
  readonly density: number;
  readonly friction: number;
  readonly linearDamping: number;
  readonly angularDamping: number;
  readonly footprintMetres: readonly number[];
  readonly downedDriftMetres: number;
  readonly motion: Readonly<Motion>;
  readonly kindMotion: Readonly<Record<string, Partial<Motion>>>;
  readonly groups: readonly RagdollGroupRule[];
  readonly modelGroups: Readonly<Record<string, readonly RagdollGroupRule[]>>;
  readonly shortenedLegs: { readonly absent: readonly string[]; readonly omit: readonly string[] };
  readonly compound: {
    readonly root: string;
    readonly memberRoot: string;
    readonly limits: readonly (readonly number[])[];
  };
  readonly debris: {
    readonly impulseScale: number;
    readonly friction: number;
    readonly linearDamping: number;
    readonly angularDamping: number;
  };
  readonly crawlFall: {
    readonly fallRealSeconds: number;
    readonly blendRealSeconds: number;
    readonly motion: Partial<Motion>;
    readonly motionScale: Partial<Motion>;
  };
  /** The debug ragdoll sweep's corpse budget and how long its corpses lie. */
  readonly sweep: { readonly capacity: number; readonly lieSimSeconds: number };
}

export function ragdollMotion(
  base: Motion,
  kind: Partial<Motion>,
  override: Partial<Motion>,
  scale: Partial<Motion>,
): Motion {
  const motion = { ...base, ...kind, ...override };
  for (const key of Object.keys(scale) as (keyof Motion)[]) {
    motion[key] *= scale[key]!;
  }
  return motion;
}
const vector = (v: Vec3) => ({ x: v[0], y: v[1], z: v[2] });
const array = (v: { x: number; y: number; z: number }): [number, number, number] => [v.x, v.y, v.z];
const scaled = (v: Vec3, factor: number): Vec3 => [v[0] * factor, v[1] * factor, v[2] * factor];
const rotation = (r: Transform['r']) => {
  const q = mat3ToQuat(r);
  return { x: q[0], y: q[1], z: q[2], w: q[3] };
};
const matrix = (q: { x: number; y: number; z: number; w: number }) => quatToMat3([q.x, q.y, q.z, q.w]);

export interface RagdollGroup {
  readonly indices: readonly number[];
  readonly parent: number | undefined;
  readonly root: Bone;
  readonly limits: readonly (readonly number[])[] | null;
}

/** A model's own corpse groups where its content authors them, else the shared humanoid groups. */
export const authoredRagdollGroups = (config: RagdollConfig, model: string): readonly RagdollGroupRule[] =>
  config.modelGroups[model] ?? config.groups;

export function ragdollGroups(
  config: RagdollConfig,
  bones: readonly Bone[],
  excluded: ReadonlySet<number> = new Set(),
  authored = config.groups,
): RagdollGroup[] {
  const { shortenedLegs, compound } = config;
  const ordinary = shortenedLegs.absent.every((id) => !bones.some((bone) => bone.id === id))
    ? authored.filter((group) => !group.bones.some((id) => shortenedLegs.omit.includes(id)))
    : authored;
  const definitions: readonly RagdollGroupRule[] =
    bones[0]?.id === compound.root
      ? [
          { bones: [compound.root], limits: null },
          ...bones
            .filter((bone) => bone.parent === compound.root)
            .flatMap((root) => {
              if (!root.id.endsWith(compound.memberRoot)) {
                throw new Error('Invalid compound ragdoll root');
              }
              const prefix = root.id.slice(0, -compound.memberRoot.length);
              return authored.map((group) => ({
                bones: group.bones.map((id) => prefix + id),
                limits: group.limits ?? compound.limits,
              }));
            }),
        ]
      : ordinary;
  const owners = new Map<string, number>();
  definitions.forEach((group, index) => {
    for (const id of group.bones) {
      if (owners.has(id) || !bones.some((bone) => bone.id === id)) {
        throw new Error(`Invalid ragdoll bone ownership: ${id}`);
      }
      owners.set(id, index);
    }
  });
  if (bones.some((bone) => !owners.has(bone.id))) {
    throw new Error('Ragdoll grouping must cover every bone');
  }
  const groups = definitions.map((group, index) => {
    const members = bones.filter((bone) => owners.get(bone.id) === index);
    const roots = members.filter((bone) => bone.parent === null || owners.get(bone.parent) !== index);
    if (roots.length !== 1) {
      throw new Error('Ragdoll group must be a connected skeleton subtree');
    }
    const root = roots[0]!;
    const parent = root.parent === null ? undefined : owners.get(root.parent);
    if ((parent === undefined) !== (group.limits === null)) {
      throw new Error('Every ragdoll group link requires limits');
    }
    return {
      indices: members.map((bone) => bones.indexOf(bone)).filter((boneIndex) => !excluded.has(boneIndex)),
      root,
      parent,
      limits: group.limits,
    };
  });
  const retained = groups.filter((group) => group.indices.length > 0);
  return retained.map((group) => ({
    ...group,
    parent: group.parent === undefined ? undefined : retained.indexOf(groups[group.parent]!),
  }));
}

/** The built-body fields a ragdoll reads: bones in index order and their rest voxel centres. */
export interface RagdollBody {
  readonly bones: readonly BuiltBone[];
  readonly voxelSize: number;
}

const groupBounds = (body: RagdollBody, indices: readonly number[]) =>
  voxelBounds(boneVoxelCentres(body, indices), body.voxelSize);

const groupMass = (body: RagdollBody, indices: readonly number[], density: number): number =>
  massProperties(boneVoxelCentres(body, indices), body.voxelSize, density).mass;

interface Part {
  readonly body: InstanceType<typeof RAPIER.RigidBody>;
  readonly sources: Map<number, Transform>;
  readonly initial: Transform;
}

export interface Ragdoll {
  readonly transforms: Map<number, Transform>;
  readonly excluded: Set<number>;
  readonly parts: Part[];
  readonly anchors: InstanceType<typeof RAPIER.RigidBody>[];
  readonly ground: Set<string>;
  readonly joints: InstanceType<typeof RAPIER.ImpulseJoint>[];
  search?: {
    low: Vec3;
    high: Vec3;
    indices: readonly number[];
    corners: ReadonlyMap<number, readonly Vec3[]>;
    position: Vec3;
  };
  steps: number;
  settled: boolean;
  removed: boolean;
  sleepSteps?: number;
}

const blockCollider = (size: number, [x, y, z]: Vec3) =>
  RAPIER.ColliderDesc.cuboid(size / 2, size / 2, size / 2).setTranslation(
    (x + 0.5) * size,
    (y + 0.5) * size,
    (z + 0.5) * size,
  );

/**
 * A slope's colliders, from the solids every collider world builds its slopes of; see
 * `packages/engine/src/core/rampSurface.ts`, `rampPrisms`. Each is placed by its ground block, as a block's own
 * collider is, so the solver's single precision costs a slope no more than it costs a block far from the origin.
 */
const slopeColliders = (slope: RampCell, size: number) =>
  rampPrisms(slope, size).flatMap((points) => {
    const hull = RAPIER.ColliderDesc.convexHull(Float32Array.from(points));
    return hull ? [hull.setTranslation(slope.x * size, (slope.y + 1) * size, slope.z * size)] : [];
  });

let initialization: Promise<void> | undefined;
export const initializeRagdollPhysics = (): Promise<void> => {
  initialization ??= RAPIER.init();
  return initialization;
};
interface RagdollSpawn {
  body: RagdollBody;
  model?: string;
  pose: Pose;
  position: Vec3;
  yaw: number;
  /** The turn that laid the yawed body along the ground it lay on, so the fall starts from the body as drawn. */
  lie?: Mat3 | undefined;
  direction: number;
  seed: number;
  ground: RigidWorld;
  excluded?: ReadonlySet<number>;
  launch?: Vec3;
  reach?: number;
  search?: { low: Vec3; high: Vec3; indices: readonly number[] };
  scale?: number;
  motion?: Partial<Motion>;
  motionScale?: Partial<Motion>;
}
export class RagdollWorld {
  readonly ready: Promise<void>;
  failed = false;
  private world: InstanceType<typeof RAPIER.World> | undefined;
  private readonly corpses = new Set<Ragdoll>();
  private readonly debris = new Map<Ragdoll, { body: RigidBody; ground: RigidWorld; cell: string }>();
  private readonly terrain = new Map<Ragdoll, { ground: RigidWorld; cell: string }>();
  private readonly cells = new Map<string, { colliders: InstanceType<typeof RAPIER.Collider>[]; users: number }>();
  /** Ground switched off under bodies, to remove once none is left; see `releaseCell`. */
  private readonly retired: InstanceType<typeof RAPIER.Collider>[] = [];
  private remainder = 0;
  private disposed = false;

  private readonly config: RagdollConfig;

  constructor(gravityMetresPerSimSecondSquared: number, config: RagdollConfig) {
    if (!Number.isFinite(gravityMetresPerSimSecondSquared)) {
      throw new Error('RagdollWorld requires world gravity');
    }
    this.config = config;
    this.ready = initializeRagdollPhysics()
      .then(() => {
        if (!this.disposed) {
          this.world = new RAPIER.World({ x: 0, y: -gravityMetresPerSimSecondSquared, z: 0 });
          this.world.timestep = this.config.timestepRealSeconds;
        }
      })
      .catch((error: unknown) => {
        // biome-ignore lint/suspicious/noConsole: a failed presentation solver must not disappear without diagnostic evidence.
        console.warn('Ragdoll physics initialization failed; corpse physics is unavailable.', error);
        this.failed = true;
      });
  }

  spawn(input: RagdollSpawn): Ragdoll {
    const { body, pose, position, yaw, lie } = input;
    const scale = input.scale ?? 1;
    const yawMatrix = rotY((yaw * 180) / Math.PI);
    const turn = lie ? mulMM(lie, yawMatrix) : yawMatrix;
    const posed = boneTransforms(bodySkeleton(body), pose);
    const transforms = new Map<number, Transform>();
    body.bones.forEach((bone, index) => {
      const source = posed.get(bone.id)!;
      const t = mulMV(turn, scaled(source.t, scale));
      transforms.set(index, {
        r: mulMM(turn, source.r),
        t: [t[0] + position[0], t[1] + position[1], t[2] + position[2]],
      });
    });
    const corpse: Ragdoll = {
      transforms,
      excluded: new Set(input.excluded),
      parts: [],
      anchors: [],
      ground: new Set(),
      joints: [],
      steps: 0,
      settled: false,
      removed: false,
    };
    if (input.search) {
      corpse.search = {
        ...input.search,
        corners: new Map(
          input.search.indices.map((index) => [
            index,
            groupBounds(body, [index]).corners.map((corner) => scaled(corner, scale)),
          ]),
        ),
        position: [...position],
      };
    }
    this.corpses.add(corpse);
    this.constrain(corpse);
    void this.ready.then(() => {
      if (!corpse.removed && this.world) {
        this.build(corpse, input);
      }
    });
    return corpse;
  }

  private build(
    corpse: Ragdoll,
    {
      body,
      model = 'humanoid',
      position,
      yaw,
      direction,
      seed,
      ground,
      launch,
      reach,
      scale = 1,
      motion: override,
      motionScale,
    }: RagdollSpawn,
  ): void {
    const world = this.world!;
    let groups = ragdollGroups(
      this.config,
      bodySkeleton(body),
      corpse.excluded,
      authoredRagdollGroups(this.config, model),
    );
    if (corpse.search) {
      const merged = new Set<number>([0]);
      groups.forEach((group, index) => {
        if (!group.indices.some((boneIndex) => corpse.search!.indices.includes(boneIndex))) {
          return;
        }
        let at: number | undefined = index;
        while (at !== undefined && !merged.has(at)) {
          merged.add(at);
          at = groups[at]!.parent;
        }
      });
      const retained = groups.flatMap((group, index) => (merged.has(index) ? [] : [{ group, index }]));
      const remap = new Map(retained.map(({ index }, offset) => [index, offset + 1]));
      const root = {
        ...groups[0]!,
        indices: groups.flatMap((group, index) => (merged.has(index) ? group.indices : [])),
      };
      groups = [
        root,
        ...retained.map(({ group }) => ({
          ...group,
          parent: group.parent === undefined ? undefined : (remap.get(group.parent) ?? 0),
        })),
      ];
    }
    const motion = ragdollMotion(
      this.config.motion,
      this.config.kindMotion[model] ?? {},
      override ?? {},
      motionScale ?? {},
    );
    const directed = launch && Math.hypot(...launch) > 0;
    const weight = directed ? motion.hitDirectionWeight : 0;
    const spread = (hash3(seed, 0, 0, 0) - 0.5) * motion.seedSpread;
    const fallback = mulMV(rotY((yaw * 180) / Math.PI), [0, 0, -direction]);
    const blend = (axis: number) =>
      fallback[axis]! * (1 - weight) + (directed ? (launch[axis]! / Math.hypot(...launch)) * weight : 0);
    const aim: Vec3 = [blend(0), blend(1), blend(2)];
    const length = Math.hypot(...aim) || 1;
    const spin = (axis: number) => (hash3(seed, axis, 1, 0) - 0.5) * 2 * motion.spinSpeed;
    const across = Math.hypot(aim[0], aim[2]);
    const velocity: Vec3 = [
      (aim[0] * motion.launchSpeed) / length + (across > 0 ? (-aim[2] * spread) / across : 0),
      (aim[1] * motion.launchSpeed) / length + motion.upwardLift,
      (aim[2] * motion.launchSpeed) / length + (across > 0 ? (aim[0] * spread) / across : 0),
    ];
    for (const group of groups) {
      const source = corpse.transforms.get(group.indices[0]!)!;
      const bounds = groupBounds(body, group.indices);
      const center = applyPoint(source, scaled(bounds.center, scale));
      const initial: Transform = { r: source.r, t: center };
      const rigid = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(...center)
          .setRotation(rotation(source.r))
          .setLinearDamping(this.config.linearDamping)
          .setAngularDamping(this.config.angularDamping),
      );
      rigid.setLinvel(vector(velocity), true);
      rigid.setAngvel(vector([spin(0), spin(1), spin(2)]), true);
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(...scaled(bounds.halfExtents, scale))
          .setMass(groupMass(body, group.indices, this.config.density))
          .setFriction(this.config.friction),
        rigid,
      );
      corpse.parts.push({
        body: rigid,
        initial,
        sources: new Map(group.indices.map((index) => [index, corpse.transforms.get(index)!])),
      });
    }
    groups.forEach((group, index) => {
      if (group.parent === undefined) {
        return;
      }
      const parent = corpse.parts[group.parent]!;
      const child = corpse.parts[index]!;
      const anchor = applyPoint(corpse.transforms.get(group.indices[0]!)!, scaled(group.root.head, scale));
      const local = (part: Part) =>
        vector(
          mulMV(transpose(part.initial.r), [
            anchor[0] - part.initial.t[0],
            anchor[1] - part.initial.t[1],
            anchor[2] - part.initial.t[2],
          ]),
        );
      const joint = world.createImpulseJoint(
        RAPIER.JointData.generic(
          local(parent),
          local(child),
          { x: 1, y: 0, z: 0 },
          RAPIER.JointAxesMask.LinX | RAPIER.JointAxesMask.LinY | RAPIER.JointAxesMask.LinZ,
        ),
        parent.body,
        child.body,
        true,
      );
      corpse.joints.push(joint);
      joint.setFrameX2(rotation(mulMM(transpose(child.initial.r), parent.initial.r)));
      joint.setContactsEnabled(false);
      // The JS generic-joint wrapper lacks angular limits; Rapier's public raw set owns them.
      group.limits!.forEach((limits, axis) => {
        world.impulseJoints.raw.jointSetLimits(joint.handle, axis + 3, limits[0]!, limits[1]!);
      });
    });
    if (reach !== undefined && corpse.parts[0]) {
      const trunk = corpse.parts[0].body;
      const anchor = world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed().setTranslation(
          corpse.search?.position[0] ?? position[0],
          trunk.translation().y,
          corpse.search?.position[2] ?? position[2],
        ),
      );
      corpse.anchors.push(anchor);
      corpse.joints.push(
        world.createImpulseJoint(
          RAPIER.JointData.rope(reach, vector([0, 0, 0]), vector([0, 0, 0])),
          anchor,
          trunk,
          true,
        ),
      );
    }
    this.terrain.set(corpse, { ground, cell: this.cellAt(position, ground.blockSize) });
    this.buildGround(corpse, position, ground);
  }

  spawnRigid(body: RigidBody, ground: RigidWorld): Ragdoll {
    const piece: Ragdoll = {
      transforms: new Map(),
      excluded: new Set(),
      parts: [],
      anchors: [],
      ground: new Set(),
      joints: [],
      steps: 0,
      settled: false,
      removed: false,
    };
    this.corpses.add(piece);
    this.debris.set(piece, { body, ground, cell: this.cellAt(body.center, ground.blockSize) });
    void this.ready.then(() => {
      if (piece.removed || !this.world) {
        return;
      }
      const rigid = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(...body.center)
          .setRotation({
            x: body.orientation[0],
            y: body.orientation[1],
            z: body.orientation[2],
            w: body.orientation[3],
          })
          .setLinvel(...body.velocity)
          .setAngvel(vector(angularVelocity(body)))
          .setLinearDamping(this.config.debris.linearDamping)
          .setAngularDamping(this.config.debris.angularDamping)
          .setCcdEnabled(true),
      );
      const half = [0, 1, 2].map((axis) => Math.max(...body.corners.map((corner) => Math.abs(corner[axis]!))));
      this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(half[0]!, half[1]!, half[2]!)
          .setMass(body.mass)
          .setFriction(this.config.debris.friction),
        rigid,
      );
      piece.parts.push({
        body: rigid,
        sources: new Map(),
        initial: { r: matrix(rigid.rotation()), t: [...body.center] },
      });
      this.buildGround(piece, body.center, ground);
    });
    return piece;
  }

  /** Holds the ground around `position` for a body and gives up the rest, which may lie `underBodies` when the ground itself changed. */
  private buildGround(corpse: Ragdoll, position: Vec3, ground: RigidWorld, underBodies = false): void {
    const size = ground.blockSize;
    const origin = position.map((value) => Math.floor(value / size));
    const desired = new Set<string>();
    const radius = this.config.footprintMetres.map((value) => Math.ceil(value / size));
    const rows = [origin[1]! - radius[1]!, origin[1]! + radius[1]!] as const;
    for (let x = origin[0]! - radius[0]!; x <= origin[0]! + radius[0]!; x++) {
      for (let z = origin[2]! - radius[2]!; z <= origin[2]! + radius[2]!; z++) {
        for (const key of this.retainColumn(corpse, ground, [x, z], rows)) {
          desired.add(key);
        }
      }
    }
    for (const key of corpse.ground) {
      if (!desired.has(key)) {
        this.releaseCell(key, underBodies);
        corpse.ground.delete(key);
      }
    }
  }

  /** Retains the ground of one column's rows, `lowest` to `highest`, for a body, and returns its cells' keys. */
  private retainColumn(
    corpse: Ragdoll,
    ground: RigidWorld,
    [x, z]: readonly [number, number],
    [lowest, highest]: readonly [number, number],
  ): string[] {
    const size = ground.blockSize;
    const keys: string[] = [];
    // A slope lies only in an open cell over ground, so only those cells ask for one.
    let overGround = ground.isSolid(x, lowest - 1, z);
    for (let y = lowest; y <= highest; y++) {
      const solid = ground.isSolid(x, y, z);
      const slope = solid || !overGround ? undefined : ground.slopeAt?.(x, y, z);
      overGround = solid;
      if (solid) {
        keys.push(`${size}:${x}:${y}:${z}`);
        this.retainCell(corpse, keys.at(-1)!, () => [blockCollider(size, [x, y, z])]);
      } else if (slope) {
        keys.push(`slope:${size}:${x}:${y}:${z}`);
        this.retainCell(corpse, keys.at(-1)!, () => slopeColliders(slope, size));
      }
    }
    return keys;
  }

  private retainCell(corpse: Ragdoll, key: string, shapes: () => InstanceType<typeof RAPIER.ColliderDesc>[]): void {
    if (corpse.ground.has(key)) {
      return;
    }
    let cell = this.cells.get(key);
    if (!cell) {
      cell = {
        users: 0,
        colliders: shapes().map((shape) => this.world!.createCollider(shape.setFriction(this.config.friction))),
      };
      this.cells.set(key, cell);
    }
    cell.users += 1;
    corpse.ground.add(key);
  }

  /**
   * Brings every body's ground up to date after the world's slopes went or came, and lets the bodies at rest fall
   * again, so none is left lying on a slope that is gone or under one that arrived. A body whose colliders are hidden
   * holds no ground and stays.
   */
  groundChanged(): void {
    for (const corpse of this.corpses) {
      const [trunk] = corpse.parts;
      const ground = (this.terrain.get(corpse) ?? this.debris.get(corpse))?.ground;
      if (!(trunk?.body.isEnabled() && ground)) {
        continue;
      }
      if (corpse.settled) {
        corpse.settled = false;
        corpse.steps = 0;
        for (const part of corpse.parts) {
          part.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
        }
      }
      this.buildGround(corpse, array(trunk.body.translation()), ground, true);
    }
  }

  private cellAt(position: Vec3, size: number): string {
    return position.map((value) => Math.floor(value / size)).join(':');
  }

  /**
   * Gives up one body's hold on a cell of ground, which goes with its last holder. Ground that goes from `underBodies`
   * is switched off and kept until no body is left, because the solver panics some steps after a collider is removed
   * that a jointed body was resting on, and switching it off does not (#2239). The kept ground does not build up in
   * play: only the debug action flips the slope switch after the world is set up.
   */
  private releaseCell(key: string, underBodies = false): void {
    const cell = this.cells.get(key)!;
    cell.users -= 1;
    if (cell.users > 0) {
      return;
    }
    this.cells.delete(key);
    for (const collider of cell.colliders) {
      if (underBodies) {
        collider.setEnabled(false);
        this.retired.push(collider);
      } else {
        this.world?.removeCollider(collider, false);
      }
    }
  }

  private removeRetired(): void {
    if (this.world?.bodies.len() === 0) {
      for (const collider of this.retired.splice(0)) {
        this.world.removeCollider(collider, false);
      }
    }
  }

  advance(realDt: number): void {
    if (!this.world) {
      return;
    }
    this.remainder += realDt;
    let steps = 0;
    while (this.remainder >= this.config.timestepRealSeconds && steps < this.config.maxStepsPerFrame) {
      this.world.step();
      this.remainder -= this.config.timestepRealSeconds;
      steps += 1;
      for (const corpse of this.corpses) {
        this.finishStep(corpse);
        this.refreshCorpseTerrain(corpse);
        this.syncRigid(corpse);
      }
    }
  }

  private refreshCorpseTerrain(corpse: Ragdoll): void {
    const terrain = this.terrain.get(corpse);
    const center = corpse.parts[0]?.body.translation();
    if (!(terrain && center) || corpse.settled) {
      return;
    }
    const position = array(center);
    const cell = this.cellAt(position, terrain.ground.blockSize);
    if (cell !== terrain.cell) {
      terrain.cell = cell;
      this.buildGround(corpse, position, terrain.ground);
    }
  }

  private syncRigid(corpse: Ragdoll): void {
    const target = this.debris.get(corpse);
    const [part] = corpse.parts;
    if (!(target && part)) {
      return;
    }
    target.body.center = array(part.body.translation());
    const q = part.body.rotation();
    target.body.orientation = [q.x, q.y, q.z, q.w];
    target.body.velocity = array(part.body.linvel());
    target.body.asleep = corpse.settled;
    const cell = this.cellAt(target.body.center, target.ground.blockSize);
    if (cell !== target.cell && !corpse.settled) {
      target.cell = cell;
      this.buildGround(corpse, target.body.center, target.ground);
    }
  }

  private finishStep(corpse: Ragdoll): void {
    if (corpse.settled || corpse.parts.length === 0) {
      return;
    }
    corpse.steps += 1;
    this.readback(corpse);
    this.constrain(corpse);
    const asleep = corpse.parts.every((part) => part.body.isSleeping());
    if (asleep || corpse.steps >= this.config.stepBudget) {
      if (asleep) {
        corpse.sleepSteps = corpse.steps;
      }
      corpse.settled = true;
      for (const part of corpse.parts) {
        part.body.setBodyType(RAPIER.RigidBodyType.Fixed, false);
      }
    }
  }

  setSearch(corpse: Ragdoll, low: Vec3, high: Vec3, position: Vec3): void {
    const { search } = corpse;
    if (!search) {
      return;
    }
    const delta = position.map((value, axis) => value - search.position[axis]!) as [number, number, number];
    for (const anchor of corpse.anchors) {
      const at = anchor.translation();
      anchor.setTranslation({ x: at.x + delta[0], y: at.y + delta[1], z: at.z + delta[2] }, true);
    }
    this.translateCorpse(corpse, delta);
    if (delta.some((value) => value !== 0)) {
      const terrain = this.terrain.get(corpse);
      if (terrain) {
        this.buildGround(corpse, position, terrain.ground);
      }
    }
    search.low = low;
    search.high = high;
    search.position = [...position];
    this.constrain(corpse);
  }

  private constrain(corpse: Ragdoll): void {
    const { search } = corpse;
    if (!search) {
      return;
    }
    const points = [...search.corners].flatMap(([index, corners]) => {
      if (corpse.excluded.has(index)) {
        return [];
      }
      const transform = corpse.transforms.get(index)!;
      return corners.map((corner) => applyPoint(transform, corner));
    });
    if (points.length === 0) {
      return;
    }
    const delta = torsoContainmentOffset(points, search);
    this.translateCorpse(corpse, delta);
  }

  private translateCorpse(corpse: Ragdoll, delta: readonly number[]): void {
    for (const part of corpse.parts) {
      const at = part.body.translation();
      part.body.setTranslation({ x: at.x + delta[0]!, y: at.y + delta[1]!, z: at.z + delta[2]! }, false);
    }
    for (const [index, transform] of corpse.transforms) {
      corpse.transforms.set(index, {
        ...transform,
        t: transform.t.map((value, axis) => value + delta[axis]!) as [number, number, number],
      });
    }
  }

  private readback(corpse: Ragdoll): void {
    for (const part of corpse.parts) {
      const delta = mulMM(matrix(part.body.rotation()), transpose(part.initial.r));
      const center = array(part.body.translation());
      for (const [index, source] of part.sources) {
        const offset = mulMV(delta, [
          source.t[0] - part.initial.t[0],
          source.t[1] - part.initial.t[1],
          source.t[2] - part.initial.t[2],
        ]);
        corpse.transforms.set(index, {
          r: mulMM(delta, source.r),
          t: [center[0] + offset[0], center[1] + offset[1], center[2] + offset[2]],
        });
      }
    }
  }

  sever(corpse: Ragdoll, body: RagdollBody, excluded: ReadonlySet<number>, scale = 1): void {
    for (const index of excluded) {
      corpse.excluded.add(index);
    }
    for (const part of [...corpse.parts]) {
      if (![...excluded].some((index) => part.sources.has(index))) {
        continue;
      }
      for (const index of excluded) {
        part.sources.delete(index);
      }
      if (part.sources.size === 0) {
        this.world?.removeRigidBody(part.body);
        corpse.parts.splice(corpse.parts.indexOf(part), 1);
        continue;
      }
      const indices = [...part.sources.keys()];
      const bounds = groupBounds(body, indices);
      const source = corpse.transforms.get(indices[0]!)!;
      const center = applyPoint(source, scaled(bounds.center, scale));
      const bodyCenter = array(part.body.translation());
      const offset = mulMV(transpose(matrix(part.body.rotation())), [
        center[0] - bodyCenter[0],
        center[1] - bodyCenter[1],
        center[2] - bodyCenter[2],
      ]);
      const collider = part.body.collider(0);
      collider.setShape(new RAPIER.Cuboid(...scaled(bounds.halfExtents, scale)));
      collider.setTranslationWrtParent(vector(offset));
      collider.setMass(groupMass(body, indices, this.config.density));
    }
  }

  /**
   * Takes a body out of the physics, past meeting the ground. It gives up its ground too: ground it still held would
   * stay under the bodies beside it after a change of the world's slopes took it from them.
   */
  hideColliders(corpse: Ragdoll): void {
    for (const part of corpse.parts) {
      part.body.setEnabled(false);
    }
    for (const key of corpse.ground) {
      this.releaseCell(key);
    }
    corpse.ground.clear();
  }

  counts(): { bodies: number; colliders: number; joints: number } {
    return {
      bodies: this.world?.bodies.len() ?? 0,
      colliders: this.world?.colliders.len() ?? 0,
      joints: this.world?.impulseJoints.len() ?? 0,
    };
  }

  remove(corpse: Ragdoll): void {
    if (corpse.removed) {
      return;
    }
    corpse.removed = true;
    for (const part of corpse.parts) {
      this.world?.removeRigidBody(part.body);
    }
    for (const anchor of corpse.anchors) {
      this.world?.removeRigidBody(anchor);
    }
    for (const key of corpse.ground) {
      this.releaseCell(key);
    }
    this.corpses.delete(corpse);
    this.debris.delete(corpse);
    this.terrain.delete(corpse);
    this.removeRetired();
  }

  dispose(): void {
    this.disposed = true;
    this.world?.free();
    this.world = undefined;
    this.corpses.clear();
    this.cells.clear();
    this.retired.length = 0;
    this.debris.clear();
    this.terrain.clear();
  }
}

export function torsoContainmentOffset(points: readonly Vec3[], search: { readonly low: Vec3; readonly high: Vec3 }) {
  if (points.length === 0) {
    return [0, 0, 0];
  }
  const low = [0, 1, 2].map((axis) => Math.min(...points.map((point) => point[axis]!)));
  const high = [0, 1, 2].map((axis) => Math.max(...points.map((point) => point[axis]!)));
  const delta = [0, 1, 2].map((axis) => {
    const minimum = search.low[axis]! - low[axis]!;
    const maximum = search.high[axis]! - high[axis]!;
    if (minimum > maximum + 1e-9) {
      throw new Error('Prone envelope cannot contain its torso');
    }
    return Math.max(minimum, Math.min(0, maximum));
  });
  return delta;
}
