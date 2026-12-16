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
import { Id, Name, Positive } from './primitives.ts';

const chain = pipe(array(BoneName), nonEmpty());
const CrowdFitSchema = strictObject({
  bones: chain,
  byPlan: optional(record(Id, chain)),
  carrier: optional(record(Id, BoneName)),
  axis: picklist(['up', 'down', 'sole']),
  centre: Vec3Schema,
  size: tuple([Positive, Positive, Positive]),
  mirror: optional(boolean()),
  reverse: optional(boolean()),
  rigidAt: optional(Vec3Schema),
});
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
