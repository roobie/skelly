// A stowage slot seats one item by a word it accepts (`packages/skelly-assets/docs/decisions/0017-stowage-slots.md`).

import type { ModelBox } from '@skelly/thing-core/schema';
import type { Registry } from './content.ts';
import { type ConvexSource, piecesOf, transformSource } from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import { type Item, liquidWeightGrams, weightOf } from './items.ts';
import { type ModelPartShape, massCentre, modelBodyParts, modelPartShapes } from './modelMass.ts';
import { cross } from './spatial.ts';
import type { MassBody } from './vehicleBlueprint.ts';
import type { VehicleFitting } from './vehicleInstances.ts';
import { applyPose, poseBox, type RigidPose } from './vehiclePose.ts';

/** The seats of an item type's model. */
const seatsOf = (registry: Registry, type: string) => {
  const model = registry.items.get(type)?.model;
  return (model === undefined ? undefined : registry.models.get(model)?.stowage?.seats) ?? [];
};

/** The words an item type stows by: the standards of its model's seats. */
const seatWords = (registry: Registry, type: string): readonly string[] =>
  seatsOf(registry, type).map(({ standard }) => standard);

/** The slot `slot` of an item type's model, if its model lists one. */
export const stowageSlot = (registry: Registry, ownerType: string, slot: string) => {
  const model = registry.items.get(ownerType)?.model;
  return (model === undefined ? undefined : registry.models.get(model)?.stowage?.slots)?.find(({ id }) => id === slot);
};

/** A stowage port's frame in its model, metres: its point, the normal out of its surface, and its up. */
interface PortFrame {
  readonly position: Readonly<Vec3>;
  readonly normal: Readonly<Vec3>;
  readonly up: Readonly<Vec3>;
}

/** A port's axes: x along its normal, y along its up, z = normal × up. */
const axesOf = ({ normal, up }: PortFrame): readonly [Vec3, Vec3, Vec3] => [
  [...normal],
  [...up],
  cross([...normal], [...up]),
];

/** A far-side twin's slot: its point reflected across x, its axes turned half a turn about y. */
const farSlot = ({ position, normal, up }: PortFrame): PortFrame => {
  const turn = ([across, along, ahead]: Readonly<Vec3>): Vec3 => [-across, along, -ahead];
  return { position: [-position[0], position[1], position[2]], normal: turn(normal), up: turn(up) };
};

/** An item stowed in slot `slot` of part `owner`, by type, on a site that `mirror`s the part or not. */
export interface Seating {
  readonly owner: string;
  readonly slot: string;
  readonly item: string;
  readonly mirror: boolean;
}

/**
 * The pose that seats an item in a part's slot, in the frame the part's model is drawn in before any mirror: the item's
 * seat meets the slot as ports mate, its normal against the slot's and its up along the slot's. On a mirrored part the
 * slot is the far twin's (`farSlot`), because stowed kit is a real thing and is never reflected
 * (`packages/skelly-assets/docs/decisions/0017-stowage-slots.md`). Content and saves seat only an item with a seat the
 * slot accepts (`slotRefusal`), so anything else throws.
 */
export const seatedPose = (registry: Registry, { owner, slot, item, mirror }: Seating): RigidPose => {
  const port = stowageSlot(registry, owner, slot);
  const seat = seatsOf(registry, item).find(({ standard }) => port?.accepts.includes(standard));
  if (!(port && seat)) {
    throw new Error(`"${item}" has no seat for "${owner}" slot "${slot}"`);
  }
  const frame = mirror ? farSlot(port.frame) : port.frame;
  const [normal, up, side] = axesOf(frame);
  // Each seat axis goes onto its partner in the slot; the seat's normal faces the slot's, so its x and z reverse.
  const into = [normal.map((value) => -value), up, side.map((value) => -value)] as const;
  const from = axesOf(seat.frame);
  const entry = (row: number, column: number) =>
    into[0][row]! * from[0][column]! + into[1][row]! * from[1][column]! + into[2][row]! * from[2][column]!;
  const rotation: RigidPose['rotation'] = [
    entry(0, 0),
    entry(0, 1),
    entry(0, 2),
    entry(1, 0),
    entry(1, 1),
    entry(1, 2),
    entry(2, 0),
    entry(2, 1),
    entry(2, 2),
  ];
  const turned = applyPose({ rotation, translation: [0, 0, 0] }, [...seat.frame.position]);
  return { rotation, translation: [0, 1, 2].map((axis) => frame.position[axis]! - turned[axis]!) as Vec3 };
};

/** What a part holds in its stowage slots: each slot pocket's item, with the slot it sits in. */
export const stowedKit = (registry: Registry, owner: Item): { readonly slot: string; readonly item: Item }[] =>
  (registry.items.get(owner.type)?.container?.pockets ?? []).flatMap(({ slot }, pocket) => {
    const item = owner.pockets?.[pocket]?.[0]?.item;
    return slot !== undefined && item ? [{ slot, item }] : [];
  });

/** One item seated in a slot of a fitting, as a body in the vehicle frame. */
export interface StowedBody extends MassBody {
  /** The convex pieces inside `collision`, seated with it. */
  readonly pieces: readonly ConvexSource[];
  /** Which of `collision` and `pieces` each of the item's model parts gave. */
  readonly modelParts: readonly ModelPartShape[];
  /**
   * The boxes it is aimed at and outlined by: `collision`, or the bounds it is drawn in when its model bakes no box,
   * since a hand tool blocks nothing and is still taken by looking at it.
   */
  readonly aim: readonly ModelBox[];
  readonly slot: string;
  readonly item: Item;
}

/** A fitting where it is built in the vehicle frame, and the part fitted there. */
type SeatingFitting = Pick<VehicleFitting<Item>, 'at' | 'mirror' | 'item'>;

/** A fitting where it is built, by the type of its part alone, as a blueprint names it. */
type SeatOwner = Pick<VehicleFitting<Pick<Item, 'type'>>, 'at' | 'mirror' | 'item'>;

/**
 * The body parts of an item type's model, and the pose that seats them in slot `slot` of a fitting in the vehicle
 * frame, the part at rest. Content gives every stowable item a body (`content.ts`, `checkItemMass`), so one without
 * throws.
 */
const seatedModel = (registry: Registry, { at, mirror, item: owner }: SeatOwner, slot: string, type: string) => {
  const model = registry.models.get(registry.items.get(type)?.model ?? '');
  if (model?.parts === undefined) {
    throw new Error(`Stowed "${type}" has no model parts to place it by`);
  }
  const seated = seatedPose(registry, { owner: owner.type, slot, item: type, mirror: mirror === true });
  const pose = { ...seated, translation: seated.translation.map((value, axis) => value + at[axis]!) as Vec3 };
  const named = modelBodyParts(model);
  const body = Object.values(named);
  const boxes = body.flatMap(({ collision }) => (collision ?? []).map((box) => poseBox(pose, box)));
  const drawn = model.drawnBounds;
  return {
    pose,
    body,
    modelParts: modelPartShapes(named),
    collision: boxes,
    aim: boxes.length > 0 || !drawn ? boxes : [poseBox(pose, drawn)],
    pieces: body.flatMap((part) =>
      piecesOf(part).map((piece) => transformSource(piece, (vertex) => applyPose(pose, vertex))),
    ),
  };
};

/**
 * The boxes an item of type `type` would take up seated in slot `slot` of a fitting, in the vehicle frame with the part
 * at rest, as `stowedBodies` places kit that is there.
 */
export const seatedBoxes = (
  registry: Registry,
  fitting: SeatOwner,
  { slot, type }: { readonly slot: string; readonly type: string },
): ModelBox[] => seatedModel(registry, fitting, slot, type).collision;

/** The convex pieces of an item type seated as `seatedBoxes` seats its boxes. */
export const seatedPieces = (
  registry: Registry,
  fitting: SeatOwner,
  { slot, type }: { readonly slot: string; readonly type: string },
): ConvexSource[] => seatedModel(registry, fitting, slot, type).pieces;

/**
 * What a fitting holds in its stowage slots, each item as a body seated in its slot, in the vehicle frame: its body's
 * boxes, which it blocks by, the boxes it is aimed at, and the item and everything it holds as a mass at its body's mass centre and
 * spread over those boxes, since its contents have no place of their own. Kit is seated as its part stands at rest, as
 * the part's own body is placed.
 */
export const stowedBodies = (registry: Registry, fitting: SeatingFitting): StowedBody[] =>
  stowedKit(registry, fitting.item).map(({ slot, item }) => {
    const { pose, body, collision, aim, pieces, modelParts } = seatedModel(registry, fitting, slot, item.type);
    return {
      aim,
      slot,
      item,
      massKg: weightOf(registry, item) / 1000,
      centreOfMass: applyPose(pose, massCentre(body)),
      collision,
      pieces,
      modelParts,
    };
  });

/** How far up from a cargo space's floor its load reaches. Fixed, so a taller roof never raises what lies on it. */
const CARGO_LOAD_METRES = 0.1;

/**
 * What a fitting holds that no seat places, as one mass with nothing to meet, draw or aim at: its own liquid, and what
 * lies in pockets that are no stowage slot. Over a cargo space's floor, low down, and otherwise at its part's own mass
 * centre.
 */
export const looseBodies = (
  registry: Registry,
  { item }: SeatingFitting,
  { centreOfMass, reserved }: Pick<MassBody, 'centreOfMass' | 'reserved'>,
): MassBody[] => {
  const pockets = registry.items.get(item.type)?.container?.pockets;
  const grams = (item.pockets ?? [])
    .flatMap((held, pocket) => (pockets?.[pocket]?.slot === undefined ? held : []))
    .reduce((sum, held) => sum + weightOf(registry, held.item), liquidWeightGrams(registry, item));
  if (grams === 0) {
    return [];
  }
  const massKg = grams / 1000;
  if (!reserved) {
    return [{ massKg, centreOfMass, collision: [] }];
  }
  const {
    min: [left, floor, back],
    max: [right, , front],
  } = reserved;
  return [
    {
      massKg,
      centreOfMass: [(left + right) / 2, floor + CARGO_LOAD_METRES / 2, (back + front) / 2],
      collision: [],
      reserved: { min: [left, floor, back], max: [right, floor + CARGO_LOAD_METRES, front] },
    },
  ];
};

/** Why a slot will not seat an item: something already sits there, or the item has no seat the slot accepts. */
export type SlotRefusal = 'slotTaken' | 'slotNotFor';

/**
 * Why the slot `slot.id` of an item type `slot.owner` will not take `incoming.count` of `incoming.type` beside what it
 * holds. A slot seats a single item. Whether the item stays inside the slot's envelope is not checked, since the engine
 * keeps no item bounds.
 */
export const slotRefusal = (
  registry: Registry,
  slot: { readonly owner: string; readonly id: string },
  incoming: Pick<Item, 'type' | 'count'>,
  inside: readonly Pick<Item, 'count'>[],
): SlotRefusal | undefined => {
  const accepts = stowageSlot(registry, slot.owner, slot.id)?.accepts ?? [];
  if (!seatWords(registry, incoming.type).some((word) => accepts.includes(word))) {
    return 'slotNotFor';
  }
  return incoming.count + inside.reduce((sum, { count }) => sum + count, 0) > 1 ? 'slotTaken' : undefined;
};
