import {
  array,
  boolean,
  check,
  finite,
  type InferOutput,
  nonEmpty,
  number,
  optional,
  picklist,
  pipe,
  record,
  strictObject,
  tuple,
} from 'valibot';
import { BoneName, Vec3Schema } from './actors.ts';
import { capabilityClaimsField } from './capability.ts';
import { Id, Name, NonNegative, Positive } from './primitives.ts';

const chain = pipe(array(BoneName), nonEmpty());
const CrowdFitSchema = pipe(
  strictObject({
    bones: chain,
    byPlan: optional(record(Id, chain)),
    carrier: optional(record(Id, BoneName)),
    axis: picklist(['up', 'down', 'sole']),
    centre: Vec3Schema,
    size: tuple([Positive, Positive, Positive]),
    mirror: optional(boolean()),
    reverse: optional(boolean()),
    /**
     * Where a rigid load mounts, as fractions of the box's size from its centre. A wrapped fit rests the load on the
     * surface along the load's own height, so there only the face it names counts.
     */
    rigidAt: optional(Vec3Schema),
    /**
     * Shrinkwrap onto the body's own surface along the chain; `clearance` is the gap in metres left above it.
     * `doll` names the naked doll's model parts the garment was modelled over, each moved by `at` into the box's frame.
     */
    wrap: optional(
      strictObject({
        clearance: NonNegative,
        doll: pipe(array(strictObject({ model: Id, part: Id, at: Vec3Schema })), nonEmpty()),
      }),
    ),
  }),
  check((fit) => !(fit.wrap && fit.axis === 'sole'), 'a sole fit stands on its box, so it cannot wrap'),
);
export type CrowdFit = InferOutput<typeof CrowdFitSchema>;

export const WearSlotSchema = pipe(
  strictObject({
    id: Id,
    label: Name,
    attachmentFrames: pipe(
      array(Id),
      nonEmpty('needs an attachment frame'),
      check((frames) => new Set(frames).size === frames.length, 'attachment frames must be unique'),
    ),
    crowdFit: optional(record(Id, CrowdFitSchema)),
    inventory: strictObject({
      visibility: picklist(['always', 'occupied']),
      order: pipe(number(), finite()),
    }),
    selfView: picklist(['frame', 'hidden']),
    capability: capabilityClaimsField('wearSlots'),
  }),
  check(
    (slot) => !slot.capability?.includes('slungLongGun') || slot.capability.length === 1,
    'a slung long gun slot cannot claim ordinary equipment capabilities',
  ),
);
