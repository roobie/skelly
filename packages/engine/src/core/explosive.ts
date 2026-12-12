import { rayBoxEntry } from './actorRegions.ts';
import { BLAST_MATERIAL_TARGETS } from './blastSelection.ts';
import type { Blow } from './blow.ts';
import type { BodyRegion } from './body.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { Item } from './items.ts';
import type { Body } from './physics.ts';
import type { Rng } from './random.ts';
import { type RayAt, raycast, type SolidAt } from './raycast.ts';
import type { BodyTuningDef, ItemDef } from './schema.ts';

/** A thrown charge's content (`packages/deadvox/DESIGN.md`, "Hand grenade"). */
export type ExplosiveSpec = NonNullable<ItemDef['explosive']>;

/** Where an explosive's pin and fuse stand: pin in, pin pulled while still held, or fuse burning. */
export type PinState = 'in' | 'pulled' | 'burning';

/**
 * Explosives with the pin pulled, and the fuses burning. Pin and fuse are saved on the item, so a restored game
 * picks up the ones it finds in `items` where they left off.
 */
export class Fuses {
  private readonly burning = new Set<number>();
  /** Pin pulled, fuse waiting for the item to leave the hand. */
  private readonly live = new Set<number>();
  private readonly registry: Registry;
  private readonly pinMoved: () => void;
  private readonly resolve: (uid: number) => Item | undefined;
  private initialItems: (() => Iterable<Item>) | undefined;

  /** `pinMoved` hears each pull or push of a pin, which changes how the item draws. */
  constructor(
    registry: Registry,
    owner: {
      items: () => Iterable<Item>;
      resolve: (uid: number) => Item | undefined;
    },
    pinMoved: () => void,
  ) {
    this.registry = registry;
    this.resolve = owner.resolve;
    this.pinMoved = pinMoved;
    this.initialItems = owner.items;
  }

  /** The pin's state, or undefined for an item that isn't an explosive. */
  state(item: Item): PinState | undefined {
    if (!this.registry.items.get(item.type)?.explosive) {
      return undefined;
    }
    if (item.fuseRemainingSimSeconds !== undefined) {
      return 'burning';
    }
    return item.pinPulled ? 'pulled' : 'in';
  }

  /** Pulls the pin, or pushes a pulled one back in; nothing stops a burning fuse. Returns the state after. */
  togglePin(item: Item): PinState | undefined {
    const state = this.state(item);
    if (state === 'in') {
      item.pinPulled = true;
      this.live.add(item.uid);
      this.pinMoved();
      return 'pulled';
    }
    if (state === 'pulled') {
      item.pinPulled = undefined;
      this.live.delete(item.uid);
      this.pinMoved();
      return 'in';
    }
    return state;
  }

  /**
   * Pulls the pin of an explosive no hand holds and lights its fuse at once, so a recovery or save that follows
   * finds it burning rather than waiting to leave a hand. Returns the state after.
   */
  pullInPlace(item: Item): PinState | undefined {
    const state = this.state(item);
    if (state !== 'in') {
      return state;
    }
    item.pinPulled = true;
    item.fuseRemainingSimSeconds = this.registry.items.get(item.type)!.explosive!.fuseSimSeconds;
    this.burning.add(item.uid);
    this.pinMoved();
    return 'burning';
  }

  private discover(): void {
    // World owners finish restoring after session construction, before the first scheduler step.
    for (const item of this.initialItems?.() ?? []) {
      if (item.fuseRemainingSimSeconds !== undefined) {
        this.burning.add(item.uid);
      } else if (item.pinPulled) {
        this.live.add(item.uid);
      }
    }
    this.initialItems = undefined;
  }

  /**
   * Burns every fuse by `dt` Sim seconds, then lights the fuse of each explosive with its pin pulled that is no
   * longer `held`, telling `lit` about each. Returns the explosives whose fuse ran out, by uid.
   */
  advance(dt: number, held: (item: Item) => boolean, lit?: (item: Item) => void): Item[] {
    this.discover();
    const done: Item[] = [];
    for (const uid of this.burning) {
      const item = this.resolve(uid);
      if (item?.fuseRemainingSimSeconds === undefined) {
        this.burning.delete(uid);
        continue;
      }
      item.fuseRemainingSimSeconds = Math.max(0, item.fuseRemainingSimSeconds - dt);
      if (item.fuseRemainingSimSeconds === 0) {
        this.burning.delete(uid);
        done.push(item);
      }
    }
    for (const uid of this.live) {
      const item = this.resolve(uid);
      if (!item?.pinPulled || item.fuseRemainingSimSeconds !== undefined) {
        this.live.delete(uid);
        continue;
      }
      if (!held(item)) {
        this.live.delete(uid);
        item.fuseRemainingSimSeconds = this.registry.items.get(item.type)!.explosive!.fuseSimSeconds;
        this.burning.add(uid);
        lit?.(item);
      }
    }
    return done.sort((a, b) => a.uid - b.uid);
  }
}

/** The share of a blast's damage and push at a distance: all of it at the centre, falling linearly to none at the radius. */
export const blastShare = ({ radiusMetres }: ExplosiveSpec['blast'], distanceMetres: number): number =>
  Math.max(0, 1 - distanceMetres / radiusMetres);

export interface BlastCell {
  readonly cell: Vec3;
  readonly share: number;
}

/**
 * Solid cells whose centres lie inside the blast's radius and which the blast can reach. The target cell is excluded
 * from the sight blocker so its near face admits the blast while another solid still shields it.
 */
export function* blastCells({
  origin,
  blast,
  blockSize,
  isSolid,
}: {
  origin: Vec3;
  blast: ExplosiveSpec['blast'];
  blockSize: number;
  isSolid: SolidAt;
}): Generator<BlastCell> {
  const radiusBlocks = blast.radiusMetres / blockSize;
  const reach = Math.ceil(radiusBlocks);
  for (let x = Math.floor(origin[0] - reach); x <= Math.floor(origin[0] + reach); x++) {
    for (let y = Math.floor(origin[1] - reach); y <= Math.floor(origin[1] + reach); y++) {
      for (let z = Math.floor(origin[2] - reach); z <= Math.floor(origin[2] + reach); z++) {
        if (!isSolid(x, y, z)) {
          continue;
        }
        const cell: Vec3 = [x, y, z];
        const centre: Vec3 = [x + 0.5, y + 0.5, z + 0.5];
        const sight: Vec3 = [
          Math.max(x, Math.min(origin[0], x + 1)),
          Math.max(y, Math.min(origin[1], y + 1)),
          Math.max(z, Math.min(origin[2], z + 1)),
        ];
        const distanceBlocks = Math.hypot(centre[0] - origin[0], centre[1] - origin[1], centre[2] - origin[2]);
        const share = blastShare(blast, distanceBlocks * blockSize);
        if (
          share > 0 &&
          inSight(origin, sight, (sightX, sightY, sightZ) =>
            sightX === x && sightY === y && sightZ === z ? false : isSolid(sightX, sightY, sightZ),
          )
        ) {
          yield { cell, share };
        }
      }
    }
  }
}

/** Material contacts captured before any blast damage changes the world. */
interface BlastMaterialPlan<Piece> {
  readonly cells: readonly { readonly cell: Vec3; readonly blow: Readonly<Blow> }[];
  readonly pieces: readonly { readonly piece: Piece; readonly blow: Readonly<Blow> }[];
}

/**
 * A supported charge adds its explicit contacts without sight or radius clipping. Union by owner, taking the
 * greatest strength, so overlapping cells cannot hit a piece repeatedly or add the radial share twice.
 */
export const blastMaterialTargets = <Piece>({
  origin,
  blast,
  blockSize,
  isTerrain,
  pieces,
  pieceVisible,
  piecesInCell,
  support,
}: {
  origin: Vec3;
  blast: ExplosiveSpec['blast'];
  blockSize: number;
  isTerrain: SolidAt;
  pieces: Iterable<{ piece: Piece; centre: Vec3 }>;
  pieceVisible: (piece: Piece) => boolean;
  piecesInCell: (cell: Vec3) => Iterable<Piece>;
  support?: { cell: Vec3; piece?: Piece };
}): BlastMaterialPlan<Piece> => {
  const cells = new Map<string, { cell: Vec3; blow: Readonly<Blow> }>();
  const pieceBlows = new Map<Piece, Readonly<Blow>>();
  const blowAt = (share: number): Readonly<Blow> => ({
    strength: blast.materialStrength * share,
    kind: blast.materialKind,
  });
  const addPiece = (piece: Piece, share: number): void => {
    const blow = blowAt(share);
    if (blow.strength > (pieceBlows.get(piece)?.strength ?? 0)) {
      pieceBlows.set(piece, blow);
    }
  };
  for (const { cell, share } of blastCells({ origin, blast, blockSize, isSolid: isTerrain })) {
    cells.set(cell.join(','), { cell, blow: blowAt(share) });
  }
  for (const { piece, centre } of pieces) {
    const share = blastShare(
      blast,
      Math.hypot(centre[0] - origin[0], centre[1] - origin[1], centre[2] - origin[2]) * blockSize,
    );
    if (share > 0 && pieceVisible(piece)) {
      addPiece(piece, share);
    }
  }
  const selected = support ? BLAST_MATERIAL_TARGETS[blast.materialTargets](support.cell) : [];
  if (selected.length > 0 && support?.piece !== undefined) {
    addPiece(support.piece, 1);
  }
  for (const cell of selected) {
    if (isTerrain(...cell)) {
      cells.set(cell.join(','), { cell, blow: blowAt(1) });
    }
    for (const piece of piecesInCell(cell)) {
      addPiece(piece, 1);
    }
  }
  return { cells: [...cells.values()], pieces: [...pieceBlows].map(([piece, blow]) => ({ piece, blow })) };
};

/** A body's centre, in blocks. */
export const bodyCentre = (body: Body): Vec3 => [body.pos[0], body.pos[1] + body.height / 2, body.pos[2]];

/** Whether nothing solid lies on the straight line between two points, in blocks. */
export const inSight = (from: Vec3, to: Vec3, isSolid: SolidAt): boolean => {
  const delta: Vec3 = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const distance = Math.hypot(...delta);
  return (
    distance === 0 ||
    raycast(
      from,
      [delta[0] / distance, delta[1] / distance, delta[2] / distance],
      Math.max(0, distance - 1e-6),
      isSolid,
    ) === undefined
  );
};

/** `count` directions drawn uniformly at random over the sphere. */
export const fragmentDirections = (rng: Rng, count: number): Vec3[] =>
  Array.from({ length: count }, (): Vec3 => {
    const y = 2 * rng.next() - 1;
    const angle = 2 * Math.PI * rng.next();
    const ring = Math.sqrt(1 - y * y);
    return [ring * Math.cos(angle), y, ring * Math.sin(angle)];
  });

/**
 * The regions of an upright body that fragments strike, one per hit: each ray that enters the body's box within
 * range with nothing solid before it. The struck height picks the region, and the side of the body's centre picks
 * a leg; arms aren't told apart from the torso.
 */
export const fragmentHitsOnBody = ({
  origin,
  directions,
  rangeBlocks,
  body,
  isSolid,
  regionHeights,
}: {
  origin: Vec3;
  directions: readonly Vec3[];
  rangeBlocks: number;
  body: Body;
  isSolid: RayAt;
  regionHeights: BodyTuningDef['fragmentRegionHeights'];
}): BodyRegion[] => {
  const centre = bodyCentre(body);
  const local: Vec3 = [origin[0] - centre[0], origin[1] - centre[1], origin[2] - centre[2]];
  const half = [body.halfWidth, body.height / 2, body.halfDepth ?? body.halfWidth];
  return directions.flatMap((direction) => {
    const distance = rayBoxEntry(local, direction, half);
    if (distance === undefined || distance > rangeBlocks || raycast(origin, direction, distance, isSolid)) {
      return [];
    }
    const height = (local[1] + direction[1] * distance) / body.height + 0.5;
    if (height >= regionHeights.head) {
      return ['head'];
    }
    if (height >= regionHeights.torso) {
      return ['torso'];
    }
    return [local[0] + direction[0] * distance < 0 ? 'leftLeg' : 'rightLeg'];
  });
};
