import type { Registry } from './content.ts';
import type { Item } from './items.ts';
import type { LiquidContents } from './schema.ts';

export interface LiquidAmount {
  liquid: string;
  volumeMicrolitres: number;
}
export interface LiquidRecoveryChoices {
  receivers?: { liquid: string; uid: number }[];
  spillApproval?: LiquidAmount[];
}

export const validLiquidRecoveryChoices = (
  liquids: readonly LiquidAmount[],
  { receivers = [], spillApproval = [] }: LiquidRecoveryChoices,
): boolean => {
  const kinds = new Set(liquids.map(({ liquid }) => liquid));
  return (
    kinds.size === liquids.length &&
    liquids.every(({ volumeMicrolitres }) => Number.isSafeInteger(volumeMicrolitres) && volumeMicrolitres > 0) &&
    new Set(receivers.map(({ liquid }) => liquid)).size === receivers.length &&
    new Set(receivers.map(({ uid }) => uid)).size === receivers.length &&
    receivers.every(({ liquid, uid }) => kinds.has(liquid) && Number.isSafeInteger(uid) && uid > 0) &&
    new Set(spillApproval.map(({ liquid }) => liquid)).size === spillApproval.length &&
    spillApproval.every(
      ({ liquid, volumeMicrolitres }) =>
        kinds.has(liquid) && Number.isSafeInteger(volumeMicrolitres) && volumeMicrolitres >= 0,
    )
  );
};

export type LiquidTransferRefusal =
  | 'missing-endpoint'
  | 'same-endpoint'
  | 'not-vessel'
  | 'unserviceable'
  | 'invalid-contents'
  | 'invalid-limit'
  | 'empty-source'
  | 'incompatible-liquid'
  | 'full-receiver'
  | 'unreachable'
  | 'inaccessible'
  | 'short';

export type LiquidTransferPlan =
  | { ok: false; reason: LiquidTransferRefusal }
  | {
      ok: true;
      volumeMicrolitres: number;
      sourceContents: LiquidContents;
      receiverContents: LiquidContents;
    };

/** The one acceptance rule. It does not check that the liquid is loaded: `'any'` means any liquid the stack loads. */
export const vesselAccepts = (vessel: { readonly accepts: 'any' | readonly string[] }, liquid: string): boolean =>
  vessel.accepts === 'any' || vessel.accepts.includes(liquid);

const validContents = (registry: Registry, item: Item): boolean => {
  const vessel = registry.items.get(item.type)?.vessel;
  const contents = item.liquidContents;
  return Boolean(
    vessel &&
      contents &&
      (contents.kind === 'empty' ||
        (registry.liquids.has(contents.liquid) &&
          vesselAccepts(vessel, contents.liquid) &&
          Number.isSafeInteger(contents.volumeMicrolitres) &&
          contents.volumeMicrolitres > 0 &&
          contents.volumeMicrolitres <= vessel.capacityMicrolitres)),
  );
};

const serviceable = (item: Item): boolean => !item.on && item.condition > 0;
const validLimit = (limit: number | undefined): boolean =>
  limit === undefined || (Number.isSafeInteger(limit) && limit > 0);
const sameKind = (contents: LiquidContents, liquid: string): boolean =>
  contents.kind === 'empty' || contents.liquid === liquid;
const volumeOf = (contents: LiquidContents): number => (contents.kind === 'empty' ? 0 : contents.volumeMicrolitres);
export const vesselFillShare = (item: Item, vessel: { readonly capacityMicrolitres: number }): number =>
  (item.liquidContents ? volumeOf(item.liquidContents) : 0) / vessel.capacityMicrolitres;

const afterDebit = (contents: Extract<LiquidContents, { kind: 'filled' }>, remaining: number): LiquidContents =>
  remaining === 0 ? { kind: 'empty' } : { ...contents, volumeMicrolitres: remaining };

export type LiquidDrawPlan =
  | { ok: false; reason: LiquidTransferRefusal }
  | { ok: true; sourceContents: LiquidContents };

export const planLiquidDraw = (
  registry: Registry,
  source: Item | undefined,
  liquid: string,
  volumeMicrolitres: number,
): LiquidDrawPlan => {
  if (!source) {
    return { ok: false, reason: 'missing-endpoint' };
  }
  if (!registry.items.get(source.type)?.vessel) {
    return { ok: false, reason: 'not-vessel' };
  }
  if (!serviceable(source)) {
    return { ok: false, reason: 'unserviceable' };
  }
  if (!validContents(registry, source)) {
    return { ok: false, reason: 'invalid-contents' };
  }
  if (!Number.isSafeInteger(volumeMicrolitres) || volumeMicrolitres <= 0) {
    return { ok: false, reason: 'invalid-limit' };
  }
  const contents = source.liquidContents!;
  if (contents.kind === 'empty') {
    return { ok: false, reason: 'empty-source' };
  }
  if (contents.liquid !== liquid) {
    return { ok: false, reason: 'incompatible-liquid' };
  }
  if (contents.volumeMicrolitres < volumeMicrolitres) {
    return { ok: false, reason: 'short' };
  }
  return { ok: true, sourceContents: afterDebit(contents, contents.volumeMicrolitres - volumeMicrolitres) };
};

export type LiquidReceivePlan =
  | { ok: false; reason: LiquidTransferRefusal }
  | { ok: true; accepted: number; receiverContents: LiquidContents };

export const planLiquidReceive = (
  registry: Registry,
  receiver: Item | undefined,
  liquid: string,
  volumeMicrolitres: number,
): LiquidReceivePlan => {
  if (!receiver) {
    return { ok: false, reason: 'missing-endpoint' };
  }
  const vessel = registry.items.get(receiver.type)?.vessel;
  if (!vessel) {
    return { ok: false, reason: 'not-vessel' };
  }
  if (!serviceable(receiver)) {
    return { ok: false, reason: 'unserviceable' };
  }
  if (!validContents(registry, receiver)) {
    return { ok: false, reason: 'invalid-contents' };
  }
  if (!Number.isSafeInteger(volumeMicrolitres) || volumeMicrolitres <= 0) {
    return { ok: false, reason: 'invalid-limit' };
  }
  const contents = receiver.liquidContents!;
  if (!(registry.liquids.has(liquid) && vesselAccepts(vessel, liquid) && sameKind(contents, liquid))) {
    return { ok: false, reason: 'incompatible-liquid' };
  }
  const volume = volumeOf(contents);
  const accepted = Math.min(volumeMicrolitres, vessel.capacityMicrolitres - volume);
  return {
    ok: true,
    accepted,
    receiverContents:
      accepted === 0 ? { ...contents } : { kind: 'filled', liquid, volumeMicrolitres: volume + accepted },
  };
};

/** One side of a transfer: what it holds, how much it can hold and what it takes, wherever that is kept. */
export interface LiquidEnd {
  readonly contents: LiquidContents;
  readonly capacityMicrolitres: number;
  readonly accepts: 'any' | readonly string[];
}

export type VesselEnds =
  | { ok: false; reason: LiquidTransferRefusal }
  | { ok: true; source: LiquidEnd; receiver: LiquidEnd };

export type VesselEnd = { ok: false; reason: LiquidTransferRefusal } | { ok: true; end: LiquidEnd };

/** A vessel item as one end of a transfer, or why it cannot be one. */
export const vesselEnd = (registry: Registry, item: Item | undefined): VesselEnd => {
  if (!item) {
    return { ok: false, reason: 'missing-endpoint' };
  }
  const vessel = registry.items.get(item.type)?.vessel;
  if (!vessel) {
    return { ok: false, reason: 'not-vessel' };
  }
  if (!serviceable(item)) {
    return { ok: false, reason: 'unserviceable' };
  }
  if (!validContents(registry, item)) {
    return { ok: false, reason: 'invalid-contents' };
  }
  return { ok: true, end: { ...vessel, contents: item.liquidContents! } };
};

/** The two ends of a transfer between vessel items, or why one of the items cannot be one. */
export const vesselEnds = (registry: Registry, source: Item | undefined, receiver: Item | undefined): VesselEnds => {
  if (!(source && receiver)) {
    return { ok: false, reason: 'missing-endpoint' };
  }
  if (source.uid === receiver.uid) {
    return { ok: false, reason: 'same-endpoint' };
  }
  const sourceVessel = registry.items.get(source.type)?.vessel;
  const receiverVessel = registry.items.get(receiver.type)?.vessel;
  if (!(sourceVessel && receiverVessel)) {
    return { ok: false, reason: 'not-vessel' };
  }
  if (!(serviceable(source) && serviceable(receiver))) {
    return { ok: false, reason: 'unserviceable' };
  }
  if (!(validContents(registry, source) && validContents(registry, receiver))) {
    return { ok: false, reason: 'invalid-contents' };
  }
  return {
    ok: true,
    source: { ...sourceVessel, contents: source.liquidContents! },
    receiver: { ...receiverVessel, contents: receiver.liquidContents! },
  };
};

export const planLiquidTransfer = (
  source: LiquidEnd,
  receiver: LiquidEnd,
  limitMicrolitres?: number,
): LiquidTransferPlan => {
  if (!validLimit(limitMicrolitres)) {
    return { ok: false, reason: 'invalid-limit' };
  }
  const { contents } = source;
  const destination = receiver.contents;
  if (contents.kind === 'empty') {
    return { ok: false, reason: 'empty-source' };
  }
  if (!(vesselAccepts(receiver, contents.liquid) && sameKind(destination, contents.liquid))) {
    return { ok: false, reason: 'incompatible-liquid' };
  }
  const receiverVolume = volumeOf(destination);
  const room = receiver.capacityMicrolitres - receiverVolume;
  if (room === 0) {
    return { ok: false, reason: 'full-receiver' };
  }
  const volumeMicrolitres = Math.min(contents.volumeMicrolitres, room, limitMicrolitres ?? contents.volumeMicrolitres);
  const remaining = contents.volumeMicrolitres - volumeMicrolitres;
  return {
    ok: true,
    volumeMicrolitres,
    sourceContents: afterDebit(contents, remaining),
    receiverContents: {
      kind: 'filled',
      liquid: contents.liquid,
      volumeMicrolitres: receiverVolume + volumeMicrolitres,
    },
  };
};
