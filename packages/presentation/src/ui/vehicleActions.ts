// What a tap and a hold do to an aimed vehicle part, so the hint that names them and the press that acts agree.
import type { ReplayActionPayload } from '@skelly/engine/input';
import type { Inventory, Item } from '@skelly/engine/inventory';
import type { SeatAdmission, Session } from '@skelly/engine/session';
import { type InteractionTarget, type RadialAction, radialEntries } from '@skelly/engine/sim';
import { fillText } from '@skelly/engine/text';
import { fittedOpening, stowedKit, underRemoval } from '@skelly/engine/vehicles';
import type { LiquidPourPayload, TankDraw } from './tankPours.ts';

/**
 * The stowed item a press on a vehicle target takes: the aimed slot's, or that of a part with a single slot, since
 * such a holder lies across what it holds and a player aiming at the one meets the other. A part with several slots
 * gives only what is aimed at.
 */
export const targetKit = (
  { registry, vehicles }: Pick<Inventory, 'registry' | 'vehicles'>,
  { vehicleId, fittingId, slot, filler }: Extract<InteractionTarget, { kind: 'vehicle' }>,
): { readonly slot: string; readonly item: Item } | undefined => {
  const owner = vehicles.get(vehicleId)?.fittings.find(({ id }) => id === fittingId)?.item;
  if (!owner || filler) {
    return undefined;
  }
  const slots = registry.items.get(owner.type)?.container?.pockets.filter((pocket) => pocket.slot !== undefined) ?? [];
  const wanted = slot ?? (slots.length === 1 ? slots[0]!.slot : undefined);
  return stowedKit(registry, owner).find((kit) => kit.slot === wanted);
};

/**
 * What the presses on an aimed part can act on. The kit is what a press there takes. Getting in and opening are asked
 * of the holder, wherever on it or its kit the look met it. A part that a paused removal holds in work refuses both, so
 * it offers none of the three and the Work on screen is left.
 */
export const vehicleOffers = (
  inventory: Inventory,
  seat: Pick<Session['seat'], 'seatOf' | 'admission'>,
  target: Extract<InteractionTarget, { kind: 'vehicle' }>,
) => {
  const { vehicleId, fittingId } = target;
  const fitted = fittedOpening(inventory, vehicleId, fittingId);
  const inWork = underRemoval(inventory.vehicles.get(vehicleId), fittingId);
  const seatId = inWork ? undefined : seat.seatOf(vehicleId, fittingId);
  return {
    kit: inWork ? undefined : targetKit(inventory, target),
    verbs: inWork ? undefined : fitted?.opening?.verbs,
    open: fitted?.open === true,
    admission: seatId === undefined ? undefined : seat.admission(vehicleId, seatId),
  };
};

/**
 * What a ring over a vehicle was opened at, by what a press there acts on: the part or its cap, and the very item a
 * press takes, so a holder and its one piece of kit are one thing. A ring lasts while the look finds the same.
 */
export const vehicleRingAim = (
  inventory: Pick<Inventory, 'registry' | 'vehicles'>,
  target: InteractionTarget | undefined,
): string | undefined =>
  target?.kind === 'vehicle'
    ? JSON.stringify([target.vehicleId, target.fittingId, target.filler?.port, targetKit(inventory, target)?.item.uid])
    : undefined;

/** How a ring words and places a choice the core may refuse. */
export interface RefusableRing {
  /** The line with `{action}` and `{reason}` that a refused choice reads. */
  readonly blocked: string;
  readonly directions: Parameters<typeof radialEntries>[1];
}

/** A ring's entry for one choice, greyed out with the reason when it is refused. */
export const refusableEntries = (
  { id, label, refusal }: { readonly id: string; readonly label: string; readonly refusal: string | undefined },
  { blocked, directions }: RefusableRing,
): RadialAction[] => {
  const refused = refusal !== undefined;
  const entries = radialEntries(
    [{ id, label: refused ? fillText(blocked, { action: label, reason: refusal }) : label }],
    directions,
  );
  return refused ? entries.map((entry) => ({ ...entry, unavailable: true as const })) : entries;
};

/**
 * The draw a hold at a filler cap offers, into the first vessel in hand the core admits, else the first. Both ends are
 * fixed here: confirming sends the transfer the choice was shown for, whatever the hands hold by then, and the core
 * refuses one that no longer holds.
 */
export const tankDrawMenu = (draws: () => readonly TankDraw[], ring: RefusableRing) => {
  const all = draws();
  const shown = all.find((draw) => draw.refusal === undefined) ?? all[0];
  return {
    entries: shown ? refusableEntries({ id: 'drawOut', label: shown.label, refusal: shown.refusal }, ring) : [],
    payload: (id: string | undefined): LiquidPourPayload | undefined => (id === 'drawOut' ? shown?.payload : undefined),
  };
};
export type TankDrawMenu = ReturnType<typeof tankDrawMenu>;

/**
 * What a hold at a part offers. A seat with a way in offers getting into it instead of opening the Work on screen. A
 * refused one is greyed out with its reason beside other choices; alone it still acts, so the press gets the engine's
 * answer. Where the tap takes stowed kit that choice leads, and what the tap and hold would otherwise have
 * done stays beside it: working a part that opens, the Work on screen and the inventory that lists the kit.
 */
export const vehicleHeldEntries = (
  {
    admission,
    kit,
    operate,
  }: {
    readonly admission: SeatAdmission | undefined;
    /** A tap takes stowed kit. */
    readonly kit: boolean;
    /** The verb of a part that opens. */
    readonly operate?: string | undefined;
  },
  labels: {
    readonly take: string;
    readonly getIn: string;
    readonly work: string;
    readonly inventory: string;
    /** See `RefusableRing`. */
    readonly blocked: string;
  },
  directions: Parameters<typeof radialEntries>[1],
): RadialAction[] => {
  const entries = [
    { id: 'take', label: kit ? labels.take : undefined },
    { id: 'get_in', label: admission === undefined || admission.kind === 'noWayIn' ? undefined : labels.getIn },
    { id: 'operate', label: kit ? operate : undefined },
    { id: 'work', label: kit ? labels.work : undefined },
    { id: 'inventory', label: kit ? labels.inventory : undefined },
  ];
  return entries.flatMap(({ id, label }) =>
    label === undefined
      ? []
      : refusableEntries(
          { id, label, refusal: id === 'get_in' && admission?.kind === 'refused' ? admission.reason : undefined },
          { blocked: labels.blocked, directions },
        ),
  );
};

/** The command a press or a choice sends; none for one that opens a screen, or for one that no longer holds. */
export const vehicleChoicePayload = (
  chosen: string | undefined,
  {
    vehicleId,
    fittingId,
    kit,
    seatId,
    draws,
    feet,
  }: {
    readonly vehicleId: number;
    readonly fittingId: string;
    readonly kit: Item | undefined;
    readonly seatId: string | undefined;
    readonly draws: TankDrawMenu;
    readonly feet: () => [number, number, number];
  },
): ReplayActionPayload | undefined => {
  switch (chosen) {
    // Into the hands by the act that takes a loose item there, so one set of rules and refusals serves both.
    case 'take':
      return kit && { kind: 'item.pickup', itemUid: kit.uid, mode: 'wield', feet: feet() };
    case 'operate':
      return { kind: 'vehicle.part', vehicleId, fittingId };
    case 'get_in':
      return seatId === undefined ? undefined : { kind: 'vehicle.seat', vehicleId, fittingId: seatId };
    default:
      return draws.payload(chosen);
  }
};

interface VehiclePartPresses {
  /** The tap takes stowed kit. */
  readonly kit: boolean;
  /** The verbs of a part that opens, which its tap works; undefined for any other. */
  readonly verbs: { readonly open: string; readonly close: string } | undefined;
  readonly open: boolean;
  /** What the hold offers besides opening the Work on screen. */
  readonly held: readonly RadialAction[];
  /** The answer the offer of getting in was made from, on a seat. */
  readonly admission?: SeatAdmission | undefined;
}

/**
 * The line that names the presses, the verb of the tap on a part that opens, and why the seat refuses where that line
 * would otherwise offer to get in. A refused seat's line names the tap alone. The kit's line offers its ring, which
 * says why itself.
 */
export const vehiclePartHintLine = ({
  kit,
  verbs,
  open,
  held,
  admission,
}: VehiclePartPresses): { readonly refusal?: string | undefined } & (
  | { readonly line: 'operate' | 'operateTap' | 'operateSeat'; readonly action: string }
  | { readonly line: 'stowed' | 'seat' | 'tank' | 'work' }
) => {
  if (kit) {
    return { line: 'stowed' };
  }
  const refusal = admission?.kind === 'refused' ? admission.reason : undefined;
  const getIn = held.find(({ id }) => id === 'get_in');
  const getsIn = getIn !== undefined && !getIn.unavailable;
  if (verbs) {
    const refusedLine = getIn ? 'operateTap' : 'operate';
    return {
      line: getsIn ? 'operateSeat' : refusedLine,
      action: (open ? verbs.close : verbs.open).toLowerCase(),
      refusal,
    };
  }
  if (getsIn) {
    return { line: 'seat' };
  }
  return { line: held.some(({ id }) => id !== 'get_in') ? 'tank' : 'work', refusal };
};

/** A part that shuts a doorway, as its record says it stands. */
interface DoorwayLeaf {
  readonly closure: string;
  readonly open: boolean;
  readonly verbs: { readonly open: string; readonly close: string };
}

/**
 * The line that names the presses on a doorway of the player's own seat, with the part the tap works next and its verb.
 * While a leaf is being worked no press is taken, so no press is named. On a car under way nobody gets out, so the tap
 * is named alone, by the line for a shut door, and a bare side, which has no tap, gets none.
 */
export const doorwayHintLine = ({
  leafBusy,
  vehicleMoving,
  leaves,
}: {
  readonly leafBusy: boolean;
  readonly vehicleMoving: boolean;
  readonly leaves: readonly DoorwayLeaf[];
}):
  | { readonly line: 'doorMoving' }
  | { readonly line: 'doorwayBare' }
  | { readonly line: 'doorwayOpen' | 'doorwayShut'; readonly action: string; readonly closure: string }
  | undefined => {
  if (leafBusy) {
    return { line: 'doorMoving' };
  }
  const next = leaves.find((leaf) => !leaf.open) ?? leaves[0];
  if (!next) {
    return vehicleMoving ? undefined : { line: 'doorwayBare' };
  }
  const { closure, open, verbs } = next;
  return {
    line: open && !vehicleMoving ? 'doorwayOpen' : 'doorwayShut',
    action: (open ? verbs.close : verbs.open).toLowerCase(),
    closure,
  };
};

/** What a press of the use key on a vehicle part does. */
export type VehiclePress = 'confirm' | 'take' | 'operate' | 'menu' | 'work';

/** Which of a part's uses a press takes: the first that applies, the Work on screen at the part when none does. */
export const vehiclePress = ({
  menuOpen,
  kit,
  mode,
  opens,
  held,
}: {
  /** The vehicle's action menu is open. */
  readonly menuOpen: boolean;
  /** A tap takes stowed kit. */
  readonly kit: boolean;
  /** A tap pockets and a hold wields. */
  readonly mode: 'pocket' | 'wield';
  /** The part opens and shuts. */
  readonly opens: boolean;
  /** The part has held actions to offer, such as getting into a seat or drawing from a tank. */
  readonly held: boolean;
}): VehiclePress => {
  if (menuOpen) {
    return 'confirm';
  }
  if (kit && mode === 'pocket') {
    return 'take';
  }
  if (mode === 'pocket' && opens) {
    return 'operate';
  }
  return mode === 'wield' && held ? 'menu' : 'work';
};
