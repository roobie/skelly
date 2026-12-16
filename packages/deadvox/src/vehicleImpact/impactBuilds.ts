import { type OrientedBox, orientedPiece } from '@skelly/engine/vehicles';
import { GEAR_GROUPS, type ImpactApi, type ImpactBody, type ImpactCollider, type ImpactWorld } from './groups.ts';

type Vec3 = readonly [number, number, number];

/** What a collider of a build is, by gameplay identity: the record names what struck, never a solver handle. */
export interface ColliderTag {
  readonly buildId: number;
  /** The fitting the collider belongs to. */
  readonly fittingId: string;
  /** The part, as content identifies it. */
  readonly partId: string;
  /** A hull piece rides with the body; running gear is placed on its wheel; a fitting moves within the build. */
  readonly role: 'hull' | 'gear' | 'fitting';
}

/** A box in a build's frame, in metres. */
export interface LocalBox {
  readonly half: Vec3;
  readonly centre: Vec3;
}

export interface BuildCollider {
  readonly collider: ImpactCollider;
  readonly tag: ColliderTag;
  readonly half: Vec3;
  /** Where its box sits in the build's frame. */
  centre: Vec3;
  /** Where it sat on the last step, so a moving fitting's swept volume is known. */
  previousCentre: Vec3;
}

export interface Build {
  readonly id: number;
  readonly body: ImpactBody;
  readonly colliders: BuildCollider[];
  /** Where the running gear can be, whether or not it is in the solve, so a participant is near it before it is. */
  readonly gearReach: readonly LocalBox[];
}

const turn = ([qx, qy, qz, qw]: readonly [number, number, number, number], [x, y, z]: Vec3): Vec3 => {
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx)];
};

/** The moving builds of a vehicle world and the collider each of their tags names, in one order for every enumeration. */
export class ImpactBuilds {
  private readonly api: ImpactApi;
  private readonly world: ImpactWorld;
  private readonly builds = new Map<number, Build>();
  private readonly tags = new Map<number, ColliderTag>();

  constructor(api: ImpactApi, world: ImpactWorld) {
    this.api = api;
    this.world = world;
  }

  /** Builds in identity order. */
  all(): Build[] {
    return [...this.builds.values()].sort((a, b) => a.id - b.id);
  }

  get(id: number): Build | undefined {
    return this.builds.get(id);
  }

  tagOf(collider: ImpactCollider): ColliderTag | undefined {
    return this.tags.get(collider.handle);
  }

  add(id: number, body: ImpactBody, gearReach: readonly LocalBox[] = []): Build {
    const build: Build = { id, body, colliders: [], gearReach };
    this.builds.set(id, build);
    return build;
  }

  /** Registers a collider the host made on a build's body, or makes one for a box of the build's running gear. */
  attach(build: Build, collider: ImpactCollider, tag: ColliderTag, { half, centre }: LocalBox): BuildCollider {
    const entry: BuildCollider = { collider, tag, half, centre, previousCentre: centre };
    build.colliders.push(entry);
    this.tags.set(collider.handle, tag);
    return entry;
  }

  /** A box of the build's running gear, which meets participants and nothing else. */
  attachGear(build: Build, tag: ColliderTag, box: LocalBox): BuildCollider {
    const { half, centre } = box;
    const { ColliderDesc, ActiveCollisionTypes } = this.api;
    const collider = this.world.createCollider(
      ColliderDesc.cuboid(half[0], half[1], half[2])
        .setTranslation(centre[0], centre[1], centre[2])
        .setDensity(0)
        .setCollisionGroups(GEAR_GROUPS)
        .setActiveCollisionTypes(ActiveCollisionTypes.DYNAMIC_DYNAMIC),
      build.body,
    );
    return this.attach(build, collider, tag, box);
  }

  /** Places a collider of the build in its frame; a fitting that moves, or a wheel as its suspension moves it. */
  place(entry: BuildCollider, centre: Vec3): void {
    entry.previousCentre = entry.centre;
    entry.centre = centre;
    entry.collider.setTranslationWrtParent({ x: centre[0], y: centre[1], z: centre[2] });
  }

  /** Takes a collider of the build out of the solve; the build's other colliders and its motion are as they were. */
  detach(build: Build, entry: BuildCollider): void {
    build.colliders.splice(build.colliders.indexOf(entry), 1);
    this.tags.delete(entry.collider.handle);
    this.world.removeCollider(entry.collider, false);
  }

  remove(id: number): void {
    const build = this.builds.get(id);
    if (!build) {
      return;
    }
    for (const { collider } of build.colliders) {
      this.tags.delete(collider.handle);
    }
    this.builds.delete(id);
  }

  /** A collider's box in the world as the build stands now, with its centre `centre` in the build's frame. */
  boxOf(build: Build, { half }: BuildCollider, centre: Vec3): OrientedBox {
    const { x, y, z } = build.body.translation();
    const { x: qx, y: qy, z: qz, w: qw } = build.body.rotation();
    const rotation = [qx, qy, qz, qw] as const;
    const [cx, cy, cz] = turn(rotation, centre);
    return { centre: [x + cx, y + cy, z + cz], half, rotation };
  }

  /** The exact geometry of a build as it stands, for engine motion that must not enter it. */
  piecesOf(build: Build) {
    return build.colliders.map((entry) => orientedPiece(this.boxOf(build, entry, entry.centre)));
  }

  /** The smallest sphere about the body's origin that holds every collider, in metres, over where its fittings move. */
  radiusOf(build: Build): number {
    const length = ([x, y, z]: Vec3): number => Math.sqrt(x * x + y * y + z * z);
    return Math.max(
      0,
      ...build.colliders.map(
        ({ half, centre, previousCentre }) => Math.max(length(centre), length(previousCentre)) + length(half),
      ),
      ...build.gearReach.map(({ half, centre }) => length(centre) + length(half)),
    );
  }

  /** Where each box of a build is now, as an oriented box, for a probe independent of the solver. */
  boxes(build: Build): OrientedBox[] {
    return build.colliders.map((entry) => this.boxOf(build, entry, entry.centre));
  }
}
